import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { pruneStaleChunkDirectories } from './src/server/chunkStorage';
import { canReserveRelayStorage, getRelayFileReservationBytes } from './src/server/relayQuota';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// Wi-Fi 5 (IEEE 802.11ac) or newer wireless standards + wired Ethernet for desktop endpoints
const ALLOWED_WIFI_STANDARDS = new Set(['ethernet', '802.11ac', '802.11ax', '802.11be']);
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_SESSIONS = 40;
const DEFAULT_RELAY_STORAGE_LIMIT_BYTES = 20 * 1024 ** 3;
const configuredRelayStorageLimit = process.env.VELA_MAX_RELAY_STORAGE_BYTES;
const MAX_RELAY_STORAGE_BYTES =
  configuredRelayStorageLimit === undefined
    ? DEFAULT_RELAY_STORAGE_LIMIT_BYTES
    : Number(configuredRelayStorageLimit);
if (!Number.isSafeInteger(MAX_RELAY_STORAGE_BYTES) || MAX_RELAY_STORAGE_BYTES <= 0) {
  throw new Error('VELA_MAX_RELAY_STORAGE_BYTES must be a positive safe integer.');
}
const MAX_P2P_FOLDER_FILES = 100_000;
const MAX_ENCRYPTED_MANIFEST_CHARS = 5_000_000;
const MAX_CHUNK_BYTES = 5 * 1024 * 1024; // 5 MB per individual encrypted transport chunk
const CHUNK_STORAGE_ROOT = path.join(os.tmpdir(), 'vela-sftp-chunks');
const DISCOVERY_TTL_MS = 25 * 1000; // 25s heartbeat expiration
const MAX_DISCOVERY_DEVICES = 80;
const MAX_GLOBAL_SHARES = 60;
const MAX_SHARE_TTL_MINUTES = 365 * 24 * 60; // Up to 365 days for manual timing, or null for No Expire
const MAX_P2P_PEERS_PER_SHARE = 8;
const WS_MAX_SIGNAL_PAYLOAD = 64 * 1024; // 64 KB strict cap on SDP/ICE signaling messages

interface PeerInfo {
  id: string;
  role: 'android' | 'desktop';
  deviceName: string;
  wifiStandard: string;
  publicKeyJwk: Record<string, unknown> | null;
  fingerprint: string;
  joinedAt: number;
}

interface StoredChunk {
  ivBase64: string;
  filePath: string;
  byteLength: number;
  receivedAt: number;
}

interface TransferFileRecord {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  totalChunks: number;
  receivedChunks: number;
  sha256: string;
  cipher: string;
  targetPath: string;
  senderRole: 'android' | 'desktop';
  createdAt: number;
  completedAt: number | null;
  chunks: Map<number, StoredChunk>;
  bytesStored: number;
  reservedBytes: number;
  pendingBytes: number;
  writingChunks: Set<number>;
}

interface TransferSession {
  code: string;
  tokens: Map<string, string>; // token -> peerId
  peers: PeerInfo[];
  files: Map<string, TransferFileRecord>;
  hostFingerprint: string;
  createdAt: number;
  lastActivityAt: number;
}

interface NetworkInterfaceSummary {
  name: string;
  medium: 'wifi' | 'ethernet';
  subnet: string;
  address: string;
}

type ProximityMode = 'nfc+bluetooth' | 'bluetooth' | 'nfc' | 'off';
type ProximityRadio = 'nfc' | 'bluetooth';

interface DiscoveredBeacon {
  id: string;
  deviceName: string;
  role: 'android' | 'desktop';
  medium: 'wifi' | 'ethernet' | 'bluetooth' | 'nfc' | 'nfc+bluetooth';
  proximityMode: ProximityMode;
  proximityRadios: ProximityRadio[];
  linkStandard: string;
  linkLabel: string;
  linkSpeedMbps: number;
  ipAddress: string;
  sftpPort: number;
  compliant: boolean;
  sessionCode: string | null;
  fingerprint: string;
  lastSeenAt: number;
  isHostReceiver?: boolean;
  rttMs: number;
}

interface GlobalShareEntry {
  shareId: string;
  deleteToken: string;
  shareType: 'file' | 'folder';
  name: string;
  mimeType: string;
  size: number;
  fileCount: number;
  chunkSizeBytes: number;
  totalChunks: number;
  sha256: string;
  cipher: string;
  passphraseProtected: boolean;
  passwordOnly: boolean;
  pbkdf2Iterations: number;
  pbkdf2SaltBase64: string | null;
  wrappedKeyBase64: string | null;
  wrapIvBase64: string | null;
  encryptedManifestBase64: string | null;
  manifestIvBase64: string | null;
  maxDownloads: number; // 0 = unlimited
  downloadCount: number;
  createdAt: number;
  expiresAt: number | null; // null = No Expire
  hostSocket: WebSocket | null;
  peers: Map<string, WebSocket>;
}

interface RestSignalEvent {
  id: number;
  target: string;
  payload: Record<string, unknown>;
}

interface RestSignalRoom {
  expiresAt: number;
  nextEventId: number;
  events: RestSignalEvent[];
  peerIds: Set<string>;
  hostOnline: boolean;
}

const sessions = new Map<string, TransferSession>();
const globalShares = new Map<string, GlobalShareEntry>();
const signalRooms = new Map<string, RestSignalRoom>();
const joinAttempts = new Map<string, { count: number; resetAt: number }>();
const announceAttempts = new Map<string, { count: number; resetAt: number }>();
const shareAttempts = new Map<string, { count: number; resetAt: number }>();
const exportAttempts = new Map<string, { count: number; resetAt: number }>();
const signalAttempts = new Map<string, { count: number; resetAt: number }>();
const discoveredDevices = new Map<string, DiscoveredBeacon>();
let totalReservedBytes = 0;

// Ensure OS temporary chunk directory exists for paired-session relay transfers
try {
  fs.mkdirSync(CHUNK_STORAGE_ROOT, { recursive: true });
} catch {
  // Handled lazily per transfer directory
}

// Deterministic 64 KB probe payload for real RTT + link bandwidth measurement
const PROBE_PAYLOAD = crypto.randomBytes(64 * 1024);

// Real ephemeral ECDH P-256 identity for the host machine's Ethernet Desktop SFTP Receiver
const hostEcKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const hostPublicKeyJwk = hostEcKeys.publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
const hostPublicDer = hostEcKeys.publicKey.export({ format: 'der', type: 'spki' });
const hostDesktopFingerprint =
  'SHA256:' + crypto.createHash('sha256').update(hostPublicDer).digest('base64').replace(/=+$/, '').slice(0, 32);

function classifyInterfaceMedium(ifName: string): 'wifi' | 'ethernet' {
  const lower = ifName.toLowerCase();
  if (
    lower.startsWith('wl') ||
    lower.includes('wifi') ||
    lower.includes('wi-fi') ||
    lower.includes('wlan') ||
    lower.includes('airport')
  ) {
    return 'wifi';
  }
  return 'ethernet';
}

function isLinkLocalMetadataAddress(address: string): boolean {
  return address.startsWith('169.254.');
}

function getLocalNetworkInterfaces(): NetworkInterfaceSummary[] {
  const raw = os.networkInterfaces();
  const list: NetworkInterfaceSummary[] = [];

  for (const [name, entries] of Object.entries(raw)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      if (isLinkLocalMetadataAddress(entry.address)) continue;

      const octets = entry.address.split('.');
      const subnet =
        octets.length === 4 ? `${octets[0]}.${octets[1]}.${octets[2]}.0/24` : entry.cidr || entry.address;
      list.push({
        name,
        medium: classifyInterfaceMedium(name),
        subnet,
        address: entry.address,
      });
    }
  }

  if (list.length === 0) {
    list.push({
      name: 'eth0',
      medium: 'ethernet',
      subnet: '127.0.0.0/24',
      address: '127.0.0.1',
    });
  }
  return list;
}

function getHostDesktopBeacon(): DiscoveredBeacon {
  const ifaces = getLocalNetworkInterfaces();
  const primary = ifaces.find((i) => i.medium === 'ethernet') ?? ifaces[0];
  const hostLabel = sanitizeDisplayName(os.hostname(), 'Desktop-Host');
  const isWifi = primary.medium === 'wifi';

  return {
    id: 'host-local-sftp-receiver',
    deviceName: `${hostLabel} · SFTP Host`,
    role: 'desktop',
    medium: primary.medium,
    proximityMode: 'off',
    proximityRadios: [],
    linkStandard: isWifi ? '802.11ax' : 'ethernet',
    linkLabel: isWifi ? 'Wi-Fi 6 · 802.11ax' : 'Gigabit Ethernet · 1000BASE-T',
    linkSpeedMbps: isWifi ? 1201 : 1000,
    ipAddress: primary.address,
    sftpPort: 2222,
    compliant: true,
    sessionCode: null,
    fingerprint: hostDesktopFingerprint,
    lastSeenAt: Date.now(),
    isHostReceiver: true,
    rttMs: 1,
  };
}

function pruneStaleBeacons(): void {
  const now = Date.now();
  for (const [id, beacon] of discoveredDevices.entries()) {
    if (now - beacon.lastSeenAt > DISCOVERY_TTL_MS) {
      discoveredDevices.delete(id);
    }
  }
  if (discoveredDevices.size > MAX_DISCOVERY_DEVICES) {
    const sorted = [...discoveredDevices.values()].sort((a, b) => a.lastSeenAt - b.lastSeenAt);
    while (discoveredDevices.size > MAX_DISCOVERY_DEVICES && sorted.length > 0) {
      const oldest = sorted.shift();
      if (oldest) discoveredDevices.delete(oldest.id);
    }
  }
}

function normalizeClientIp(req: Request, fallbackAddress: string): string {
  const raw = req.ip || fallbackAddress;
  const stripped = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  if (stripped === '::1' || stripped === '127.0.0.1' || isLinkLocalMetadataAddress(stripped)) {
    return fallbackAddress;
  }
  return stripped.slice(0, 45);
}

function checkAnnounceRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = announceAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    announceAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= 60) {
    return false;
  }
  entry.count += 1;
  return true;
}

function generatePairingCode(): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
    }
    if (!sessions.has(code)) {
      return code;
    }
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

function sanitizeDisplayName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\x00-\x1f\x7f<>]/g, '').trim().slice(0, 64);
  return cleaned.length > 0 ? cleaned : fallback;
}

function sanitizeFileName(raw: unknown): string {
  if (typeof raw !== 'string') return 'unnamed_file.bin';
  const base = path.posix.basename(raw.replace(/\\/g, '/'));
  const cleaned = base.replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, '_').trim().slice(0, 180);
  return cleaned.length > 0 && cleaned !== '.' && cleaned !== '..' ? cleaned : 'unnamed_file.bin';
}

function sanitizeTargetPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/Desktop/VelaDrops';
  const cleaned = raw
    .replace(/\\/g, '/')
    .replace(/\.\./g, '')
    .replace(/[\x00-\x1f\x7f<>:"|?*]/g, '')
    .trim()
    .slice(0, 140);
  if (!cleaned.startsWith('/')) {
    return '/' + cleaned;
  }
  return cleaned || '/Desktop/VelaDrops';
}

function isValidJwk(raw: unknown): raw is Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  return typeof obj.kty === 'string' && obj.kty.length <= 16;
}

function timingSafeTokenLookup(session: TransferSession, providedToken: string): string | null {
  const providedBuf = Buffer.from(providedToken, 'utf8');
  for (const [storedToken, peerId] of session.tokens.entries()) {
    const storedBuf = Buffer.from(storedToken, 'utf8');
    if (storedBuf.length === providedBuf.length && crypto.timingSafeEqual(storedBuf, providedBuf)) {
      return peerId;
    }
  }
  return null;
}

function evictSession(code: string): void {
  const session = sessions.get(code);
  if (!session) return;
  for (const file of session.files.values()) {
    totalReservedBytes = Math.max(0, totalReservedBytes - file.reservedBytes);
  }
  sessions.delete(code);
  const sessionDir = path.join(CHUNK_STORAGE_ROOT, code);
  void fs.promises.rm(sessionDir, { recursive: true, force: true }).catch((error) => {
    console.error(`Could not remove expired SFTP chunk storage for session ${code}:`, error);
  });
}

function pruneExpiredSessions(): void {
  const now = Date.now();
  for (const [code, session] of sessions.entries()) {
    if (now - session.lastActivityAt > SESSION_TTL_MS) {
      evictSession(code);
    }
  }
  if (sessions.size > MAX_SESSIONS) {
    const sorted = [...sessions.values()].sort((a, b) => a.lastActivityAt - b.lastActivityAt);
    while (sessions.size > MAX_SESSIONS && sorted.length > 0) {
      const oldest = sorted.shift();
      if (oldest) evictSession(oldest.code);
    }
  }
}

function safeWsSend(ws: WebSocket | null | undefined, payload: Record<string, unknown>): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // ignore closed socket race
  }
}

function queueRestSignal(
  room: RestSignalRoom,
  target: string,
  payload: Record<string, unknown>,
): void {
  room.events.push({ id: room.nextEventId++, target, payload });
  if (room.events.length > 1024) room.events.splice(0, room.events.length - 1024);
}

function evictGlobalShare(shareId: string, reason: 'revoked' | 'expired' | 'exhausted' = 'expired'): void {
  const share = globalShares.get(shareId);
  if (!share) return;
  signalRooms.delete(shareId);
  safeWsSend(share.hostSocket, { type: 'share:closed', shareId, reason });
  for (const peerWs of share.peers.values()) {
    safeWsSend(peerWs, { type: 'share:closed', shareId, reason });
    try {
      peerWs.close(1000, reason);
    } catch {
      // ignore
    }
  }
  share.peers.clear();
  share.hostSocket = null;
  globalShares.delete(shareId);
}

function isShareExpired(share: GlobalShareEntry, now = Date.now()): boolean {
  return share.expiresAt !== null && now > share.expiresAt;
}

function pruneExpiredGlobalShares(): void {
  const now = Date.now();
  for (const [id, room] of signalRooms) {
    if (room.expiresAt <= now) signalRooms.delete(id);
  }
  for (const [id, share] of globalShares.entries()) {
    const exhausted = share.maxDownloads > 0 && share.downloadCount >= share.maxDownloads;
    if (isShareExpired(share, now)) {
      evictGlobalShare(id, 'expired');
    } else if (exhausted) {
      evictGlobalShare(id, 'exhausted');
    }
  }
  if (globalShares.size > MAX_GLOBAL_SHARES) {
    const sorted = [...globalShares.values()].sort((a, b) => a.createdAt - b.createdAt);
    while (globalShares.size > MAX_GLOBAL_SHARES && sorted.length > 0) {
      const oldest = sorted.shift();
      if (oldest) evictGlobalShare(oldest.shareId, 'expired');
    }
  }
}

function timingSafeStringMatch(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function checkShareRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = shareAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    shareAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= 40) {
    return false;
  }
  entry.count += 1;
  return true;
}

function checkSignalRateLimit(key: string): boolean {
  const now = Date.now();
  const entry = signalAttempts.get(key);
  if (!entry || now > entry.resetAt) {
    signalAttempts.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= 600) return false;
  entry.count += 1;
  return true;
}

function normalizeProximityMode(raw: unknown): ProximityMode {
  if (raw === 'nfc+bluetooth' || raw === 'bluetooth' || raw === 'nfc' || raw === 'off') {
    return raw;
  }
  return 'nfc+bluetooth';
}

function normalizeProximityRadios(raw: unknown, mode: ProximityMode): ProximityRadio[] {
  if (Array.isArray(raw)) {
    const valid = raw.filter((v): v is ProximityRadio => v === 'nfc' || v === 'bluetooth');
    return Array.from(new Set(valid));
  }
  if (mode === 'nfc+bluetooth') return ['nfc', 'bluetooth'];
  if (mode === 'bluetooth') return ['bluetooth'];
  if (mode === 'nfc') return ['nfc'];
  return [];
}

function requireWifi5OrAbove(req: Request, res: Response, next: NextFunction): void {
  const standard = String(req.header('x-wifi-standard') || '').trim().toLowerCase();
  if (!ALLOWED_WIFI_STANDARDS.has(standard)) {
    res.status(426).json({
      error: 'WIFI_5_REQUIRED',
      message:
        'Transfer blocked: IEEE 802.11ac (Wi-Fi 5) or newer is required for encrypted SFTP transport.',
      receivedStandard: standard || 'unknown',
      allowedStandards: [...ALLOWED_WIFI_STANDARDS],
    });
    return;
  }
  next();
}

function authenticateSession(
  req: Request,
  res: Response
): { session: TransferSession; peerId: string } | null {
  const rawCode = String(req.params.code || '').toUpperCase().trim();
  if (!/^[A-Z0-9]{6}$/.test(rawCode)) {
    res.status(400).json({ error: 'INVALID_SESSION_CODE', message: 'Invalid pairing code format.' });
    return null;
  }

  const session = sessions.get(rawCode);
  if (!session) {
    res.status(404).json({ error: 'SESSION_NOT_FOUND', message: 'Pairing session not found or expired.' });
    return null;
  }

  const authHeader = req.header('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Missing session bearer token.' });
    return null;
  }

  const token = authHeader.slice(7).trim();
  const peerId = timingSafeTokenLookup(session, token);
  if (!peerId) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid session bearer token.' });
    return null;
  }

  session.lastActivityAt = Date.now();
  return { session, peerId };
}

function checkJoinRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = joinAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    joinAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= 20) {
    return false;
  }
  entry.count += 1;
  return true;
}

function checkExportRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = exportAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    exportAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= 12) {
    return false;
  }
  entry.count += 1;
  return true;
}

// --- Zero-Dependency Standards-Compliant ZIP Builder for App Source Export ---
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((Math.floor(date.getSeconds() / 2)) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function buildZipBuffer(entries: Array<{ name: string; data: Buffer; mtime?: Date }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const rawData = entry.data;
    const crc = computeCrc32(rawData);
    const deflated = zlib.deflateRawSync(rawData, { level: 6 });
    const useDeflate = deflated.length < rawData.length;
    const payload = useDeflate ? deflated : rawData;
    const method = useDeflate ? 8 : 0;
    const { dosTime, dosDate } = toDosDateTime(entry.mtime ?? new Date());

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

const EXPORT_ROOT_FILES = [
  'package.json',
  'index.html',
  'server.ts',
  'tsconfig.json',
  'vite.config.ts',
  'metadata.json',
  '.env.example',
  '.gitignore',
] as const;

const EXPORT_README_CONTENT = `# Vela SFTP — Source Package

High-speed encrypted local SFTP, Vela Drop (NFC / Bluetooth / Wi-Fi radar), and direct peer-to-peer global file & folder sharing.

## Quick Start

1. Install Node.js 20+ (or Bun).
2. Install dependencies:
   \`\`\`bash
   npm install
   \`\`\`
3. Run in development mode (port 3000):
   \`\`\`bash
   npm run dev
   \`\`\`
4. Build for production:
   \`\`\`bash
   npm run build
   npm start
   \`\`\`
`;

function collectExportableAppFiles(): Array<{ name: string; data: Buffer; mtime: Date }> {
  const projectRoot = path.resolve(__dirname);
  const rootPrefix = projectRoot + path.sep;
  const entries: Array<{ name: string; data: Buffer; mtime: Date }> = [];

  const tryAddFile = (absPath: string, zipRelPath: string) => {
    const resolved = path.resolve(absPath);
    if (!resolved.startsWith(rootPrefix)) return;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(resolved);
    } catch {
      return;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) return;
    if (stat.size > 5 * 1024 * 1024) return;
    entries.push({
      name: `vela-sftp/${zipRelPath}`,
      data: fs.readFileSync(resolved),
      mtime: stat.mtime,
    });
  };

  for (const relFile of EXPORT_ROOT_FILES) {
    tryAddFile(path.join(projectRoot, relFile), relFile);
  }

  const walkSrc = (dirAbs: string, relBase: string) => {
    const resolvedDir = path.resolve(dirAbs);
    if (!resolvedDir.startsWith(rootPrefix)) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(resolvedDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (item.name.startsWith('.') || item.isSymbolicLink()) continue;
      const childAbs = path.join(resolvedDir, item.name);
      const childRel = `${relBase}/${item.name}`;
      if (item.isDirectory()) {
        walkSrc(childAbs, childRel);
      } else if (item.isFile()) {
        tryAddFile(childAbs, childRel);
      }
    }
  };

  walkSrc(path.join(projectRoot, 'src'), 'src');

  entries.push({
    name: 'vela-sftp/README.md',
    data: Buffer.from(EXPORT_README_CONTENT, 'utf8'),
    mtime: new Date(),
  });

  return entries;
}

async function startServer(): Promise<void> {
  const removedChunkDirectories = await pruneStaleChunkDirectories(CHUNK_STORAGE_ROOT, 0);
  if (removedChunkDirectories > 0) {
    console.info(`Removed ${removedChunkDirectories} orphaned SFTP chunk-storage director${removedChunkDirectories === 1 ? 'y' : 'ies'}.`);
  }

  const app = express();
  app.set('trust proxy', 1);

  // Baseline security headers & Capacitor/LAN CORS support
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const origin = req.header('origin');
    if (origin) {
      const isCapacitorOrLocal =
        origin === 'https://localhost' ||
        origin === 'https://super-teachy.github.io' ||
        origin === 'http://localhost' ||
        origin.startsWith('http://localhost:') ||
        origin.startsWith('https://localhost:') ||
        origin.startsWith('http://127.0.0.1') ||
        origin.startsWith('capacitor://') ||
        /^https?:\/\/(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(origin);

      if (isCapacitorOrLocal || process.env.VELA_ALLOW_ALL_CORS === 'true') {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, X-Wifi-Standard, X-Chunk-IV, X-Turbo-Streams, X-Delete-Token, X-Host-Token, X-Peer-Id'
        );
        res.setHeader('Access-Control-Expose-Headers', 'X-Chunk-IV, X-Probe-Bytes');
        if (req.method === 'OPTIONS') {
          res.status(204).end();
          return;
        }
      }
    }
    next();
  });

  app.use(express.json({ limit: '8mb' }));

  // Periodic cleanup of expired sessions, global share links, and rate-limit buckets
  const cleanupTimer = setInterval(() => {
    pruneExpiredSessions();
    pruneExpiredGlobalShares();
    void pruneStaleChunkDirectories(
      CHUNK_STORAGE_ROOT,
      SESSION_TTL_MS,
      Date.now(),
      new Set(sessions.keys())
    ).catch((error) => {
      console.error('Could not prune stale SFTP chunk storage:', error);
    });
    const now = Date.now();
    for (const map of [joinAttempts, announceAttempts, shareAttempts, exportAttempts, signalAttempts]) {
      for (const [key, entry] of map.entries()) {
        if (now > entry.resetAt) map.delete(key);
      }
    }
  }, 5 * 60 * 1000);
  cleanupTimer.unref();

  // Real link RTT & downlink probe
  app.get('/api/link/probe', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Probe-Bytes', String(PROBE_PAYLOAD.length));
    res.status(200).send(PROBE_PAYLOAD);
  });

  // Auto-Scan Network Discovery: announce this device's Wi-Fi / Ethernet presence on the LAN
  app.post('/api/discovery/announce', (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkAnnounceRateLimit(clientIp)) {
      res.status(429).json({ error: 'RATE_LIMITED', message: 'Discovery heartbeat rate limit exceeded.' });
      return;
    }

    pruneStaleBeacons();

    const rawId = String(req.body?.deviceId || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(rawId) || rawId === 'host-local-sftp-receiver') {
      res.status(400).json({ error: 'INVALID_DEVICE_ID', message: 'Invalid discovery device identifier.' });
      return;
    }

    const role = req.body?.role === 'desktop' ? 'desktop' : 'android';
    const medium = req.body?.medium === 'ethernet' ? 'ethernet' : 'wifi';
    const proximityMode = normalizeProximityMode(req.body?.proximityMode);
    const proximityRadios = normalizeProximityRadios(req.body?.proximityRadios, proximityMode);
    const linkStandard = sanitizeDisplayName(req.body?.linkStandard, medium === 'ethernet' ? 'ethernet' : '802.11ax').toLowerCase();
    const linkLabel = sanitizeDisplayName(
      req.body?.linkLabel,
      medium === 'ethernet' ? 'Gigabit Ethernet · 1000BASE-T' : 'Wi-Fi 6 · 802.11ax'
    );
    const rawSpeed = Number(req.body?.linkSpeedMbps);
    const linkSpeedMbps =
      Number.isFinite(rawSpeed) && rawSpeed >= 1 && rawSpeed <= 40000 ? Math.round(rawSpeed) : 866;

    const rawCode = typeof req.body?.sessionCode === 'string' ? req.body.sessionCode.toUpperCase().trim() : '';
    const sessionCode = /^[A-Z0-9]{6}$/.test(rawCode) && sessions.has(rawCode) ? rawCode : null;

    const rawRtt = Number(req.body?.rttMs);
    const rttMs = Number.isFinite(rawRtt) && rawRtt >= 1 && rawRtt <= 9999 ? Math.round(rawRtt) : 3;

    const ifaces = getLocalNetworkInterfaces();
    const fallbackAddr = ifaces[0]?.address || '127.0.0.1';

    const beacon: DiscoveredBeacon = {
      id: rawId,
      deviceName: sanitizeDisplayName(
        req.body?.deviceName,
        role === 'android' ? 'Android Device' : 'Desktop Workstation'
      ),
      role,
      medium,
      proximityMode,
      proximityRadios,
      linkStandard,
      linkLabel,
      linkSpeedMbps,
      ipAddress: normalizeClientIp(req, fallbackAddr),
      sftpPort: 2222,
      compliant: ALLOWED_WIFI_STANDARDS.has(linkStandard),
      sessionCode,
      fingerprint: sanitizeDisplayName(req.body?.fingerprint, 'SHA256:pending'),
      lastSeenAt: Date.now(),
      rttMs,
    };

    discoveredDevices.set(beacon.id, beacon);
    res.status(200).json({ ok: true, id: beacon.id, expiresInMs: DISCOVERY_TTL_MS });
  });

  // Auto-Scan Network Discovery: remove device beacon gracefully
  app.delete('/api/discovery/leave/:deviceId', (req, res) => {
    const rawId = String(req.params.deviceId || '').trim();
    if (/^[a-zA-Z0-9_-]{8,64}$/.test(rawId)) {
      discoveredDevices.delete(rawId);
    }
    res.status(200).json({ removed: true });
  });

  // Auto-Scan Network Discovery: scan all active Wi-Fi and Ethernet devices on the same network
  app.get('/api/discovery/scan', (_req, res) => {
    pruneStaleBeacons();
    const interfaces = getLocalNetworkInterfaces();
    const hostBeacon = getHostDesktopBeacon();

    const devices: DiscoveredBeacon[] = [
      hostBeacon,
      ...[...discoveredDevices.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt),
    ];

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      scannedAt: Date.now(),
      interfaces,
      devices,
    });
  });

  // 1-Tap Direct Pair with the Host Machine's Local Ethernet Desktop SFTP Receiver
  app.post('/api/discovery/pair-local/:code', requireWifi5OrAbove, (req, res) => {
    const auth = authenticateSession(req, res);
    if (!auth) return;

    const { session } = auth;
    const hostBeacon = getHostDesktopBeacon();
    const existingHost = session.peers.find((p) => p.id === hostBeacon.id);

    if (!existingHost) {
      session.peers.push({
        id: hostBeacon.id,
        role: 'desktop',
        deviceName: hostBeacon.deviceName,
        wifiStandard: hostBeacon.linkStandard,
        publicKeyJwk: hostPublicKeyJwk,
        fingerprint: hostDesktopFingerprint,
        joinedAt: Date.now(),
      });
    }

    session.lastActivityAt = Date.now();
    res.status(200).json({
      paired: true,
      code: session.code,
      hostPeerId: hostBeacon.id,
      peers: session.peers,
    });
  });

  // Create a new paired SFTP session
  app.post('/api/sessions', requireWifi5OrAbove, (req, res) => {
    pruneExpiredSessions();

    const role = req.body?.role === 'desktop' ? 'desktop' : 'android';
    const deviceName = sanitizeDisplayName(
      req.body?.deviceName,
      role === 'android' ? 'Pixel 9 Pro (Android 15)' : 'Desktop Workstation'
    );
    const wifiStandard = String(req.header('x-wifi-standard') || '802.11ax').toLowerCase();
    const publicKeyJwk = isValidJwk(req.body?.publicKeyJwk) ? req.body.publicKeyJwk : null;
    const fingerprint = sanitizeDisplayName(
      req.body?.fingerprint,
      'SHA256:' + crypto.randomBytes(16).toString('base64').replace(/=+$/, '')
    );

    const code = generatePairingCode();
    const token = generateSessionToken();
    const peerId = crypto.randomUUID();
    const hostFingerprint =
      'SHA256:' + crypto.createHash('sha256').update(code + token).digest('base64').replace(/=+$/, '');

    const now = Date.now();
    const session: TransferSession = {
      code,
      tokens: new Map([[token, peerId]]),
      peers: [
        {
          id: peerId,
          role,
          deviceName,
          wifiStandard,
          publicKeyJwk,
          fingerprint,
          joinedAt: now,
        },
      ],
      files: new Map(),
      hostFingerprint,
      createdAt: now,
      lastActivityAt: now,
    };

    sessions.set(code, session);

    res.status(201).json({
      code,
      token,
      peerId,
      hostFingerprint,
      sftpPort: 2222,
      expiresAt: now + SESSION_TTL_MS,
      peers: session.peers,
    });
  });

  // Join an existing SFTP session using a 6-character pairing code
  app.post('/api/sessions/:code/join', requireWifi5OrAbove, (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkJoinRateLimit(clientIp)) {
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: 'Too many pairing attempts. Please wait a minute and try again.',
      });
      return;
    }

    const rawCode = String(req.params.code || '').toUpperCase().trim();
    if (!/^[A-Z0-9]{6}$/.test(rawCode)) {
      res.status(400).json({ error: 'INVALID_SESSION_CODE', message: 'Enter a valid 6-character pairing code.' });
      return;
    }

    const session = sessions.get(rawCode);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND', message: 'No active SFTP session matches that pairing code.' });
      return;
    }

    if (session.peers.length >= 4) {
      res.status(409).json({ error: 'SESSION_FULL', message: 'This pairing session already reached its peer limit.' });
      return;
    }

    const role = req.body?.role === 'android' ? 'android' : 'desktop';
    const deviceName = sanitizeDisplayName(
      req.body?.deviceName,
      role === 'android' ? 'Android Device' : 'Desktop Workstation'
    );
    const wifiStandard = String(req.header('x-wifi-standard') || '802.11ax').toLowerCase();
    const publicKeyJwk = isValidJwk(req.body?.publicKeyJwk) ? req.body.publicKeyJwk : null;
    const fingerprint = sanitizeDisplayName(
      req.body?.fingerprint,
      'SHA256:' + crypto.randomBytes(16).toString('base64').replace(/=+$/, '')
    );

    const token = generateSessionToken();
    const peerId = crypto.randomUUID();
    const peer: PeerInfo = {
      id: peerId,
      role,
      deviceName,
      wifiStandard,
      publicKeyJwk,
      fingerprint,
      joinedAt: Date.now(),
    };

    session.tokens.set(token, peerId);
    session.peers.push(peer);
    session.lastActivityAt = Date.now();

    res.status(200).json({
      code: session.code,
      token,
      peerId,
      hostFingerprint: session.hostFingerprint,
      sftpPort: 2222,
      expiresAt: session.lastActivityAt + SESSION_TTL_MS,
      peers: session.peers,
    });
  });

  // Poll session status, paired peers, and transferred files
  app.get('/api/sessions/:code', (req, res) => {
    const auth = authenticateSession(req, res);
    if (!auth) return;

    const { session, peerId } = auth;
    const files = [...session.files.values()].map((f) => ({
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      size: f.size,
      totalChunks: f.totalChunks,
      receivedChunks: f.receivedChunks,
      sha256: f.sha256,
      cipher: f.cipher,
      targetPath: f.targetPath,
      senderRole: f.senderRole,
      createdAt: f.createdAt,
      completedAt: f.completedAt,
    }));

    res.status(200).json({
      code: session.code,
      peerId,
      hostFingerprint: session.hostFingerprint,
      peers: session.peers,
      files,
      expiresAt: session.lastActivityAt + SESSION_TTL_MS,
    });
  });

  // Register an encrypted file transfer before streaming chunks
  app.post('/api/sessions/:code/files', requireWifi5OrAbove, (req, res) => {
    const auth = authenticateSession(req, res);
    if (!auth) return;

    const { session, peerId } = auth;
    const peer = session.peers.find((p) => p.id === peerId);

    const size = Number(req.body?.size);
    const totalChunks = Number(req.body?.totalChunks);

    if (!Number.isSafeInteger(size) || size < 0) {
      res.status(400).json({
        error: 'INVALID_FILE_SIZE',
        message: 'Invalid file size.',
      });
      return;
    }

    if (!Number.isSafeInteger(totalChunks) || totalChunks < 1) {
      res.status(400).json({ error: 'INVALID_CHUNK_COUNT', message: 'Invalid chunk count.' });
      return;
    }

    const reservedBytes = getRelayFileReservationBytes(size, totalChunks);
    if (reservedBytes === null) {
      res.status(400).json({ error: 'INVALID_FILE_SIZE', message: 'File size is too large.' });
      return;
    }
    if (!canReserveRelayStorage(totalReservedBytes, reservedBytes, MAX_RELAY_STORAGE_BYTES)) {
      res.status(507).json({
        error: 'STORAGE_QUOTA_EXCEEDED',
        message: 'The relay has reached its temporary storage limit. Try again after other transfers expire or are deleted.',
      });
      return;
    }

    const fileId = crypto.randomUUID();
    const record: TransferFileRecord = {
      id: fileId,
      name: sanitizeFileName(req.body?.name),
      mimeType: sanitizeDisplayName(req.body?.mimeType, 'application/octet-stream'),
      size,
      totalChunks,
      receivedChunks: 0,
      sha256: sanitizeDisplayName(req.body?.sha256, ''),
      cipher: sanitizeDisplayName(req.body?.cipher, 'AES-256-GCM'),
      targetPath: sanitizeTargetPath(req.body?.targetPath),
      senderRole: peer?.role === 'desktop' ? 'desktop' : 'android',
      createdAt: Date.now(),
      completedAt: null,
      chunks: new Map(),
      bytesStored: 0,
      reservedBytes,
      pendingBytes: 0,
      writingChunks: new Set(),
    };

    totalReservedBytes += reservedBytes;
    session.files.set(fileId, record);
    res.status(201).json({
      fileId,
      name: record.name,
      targetPath: record.targetPath,
      totalChunks: record.totalChunks,
    });
  });

  // Upload a single AES-256-GCM encrypted chunk (disk-backed & parallel-worker safe for maximum speed)
  app.post(
    '/api/sessions/:code/files/:fileId/chunks/:chunkIndex',
    requireWifi5OrAbove,
    express.raw({ type: 'application/octet-stream', limit: '6mb' }),
    async (req, res) => {
      const auth = authenticateSession(req, res);
      if (!auth) return;

      const { session } = auth;
      const file = session.files.get(String(req.params.fileId || ''));
      if (!file) {
        res.status(404).json({ error: 'FILE_NOT_FOUND', message: 'Transfer file record not found.' });
        return;
      }

      const chunkIndex = Number(req.params.chunkIndex);
      if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= file.totalChunks) {
        res.status(400).json({ error: 'INVALID_CHUNK_INDEX', message: 'Chunk index out of range.' });
        return;
      }

      const ivBase64 = String(req.header('x-chunk-iv') || '').trim();
      if (!/^[A-Za-z0-9+/=]{12,64}$/.test(ivBase64)) {
        res.status(400).json({ error: 'INVALID_IV', message: 'Missing or invalid AES-GCM IV header.' });
        return;
      }

      const bodyBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (bodyBuffer.length === 0 || bodyBuffer.length > MAX_CHUNK_BYTES) {
        res.status(400).json({ error: 'INVALID_CHUNK_PAYLOAD', message: 'Chunk payload size is invalid.' });
        return;
      }

      if (file.writingChunks.has(chunkIndex)) {
        res.status(409).json({
          error: 'CHUNK_WRITE_IN_PROGRESS',
          message: 'This chunk is already being stored. Retry after the current upload finishes.',
        });
        return;
      }

      const existing = file.chunks.get(chunkIndex);
      const deltaBytes = bodyBuffer.length - (existing ? existing.byteLength : 0);
      const pendingIncrease = Math.max(0, deltaBytes);
      if (file.bytesStored + file.pendingBytes + deltaBytes > file.reservedBytes) {
        res.status(413).json({
          error: 'FILE_STORAGE_LIMIT_EXCEEDED',
          message: 'Encrypted chunk data exceeds the registered file size.',
        });
        return;
      }

      file.writingChunks.add(chunkIndex);
      file.pendingBytes += pendingIncrease;
      const fileDir = path.join(CHUNK_STORAGE_ROOT, session.code, file.id);
      const chunkPath = path.join(fileDir, `${chunkIndex}.bin`);

      try {
        await fs.promises.mkdir(fileDir, { recursive: true });
        await fs.promises.writeFile(chunkPath, bodyBuffer);
        const sessionDir = path.join(CHUNK_STORAGE_ROOT, session.code);
        const now = new Date();
        await fs.promises.utimes(sessionDir, now, now);
      } catch {
        file.pendingBytes -= pendingIncrease;
        file.writingChunks.delete(chunkIndex);
        res.status(507).json({
          error: 'STORAGE_WRITE_FAILED',
          message: 'Could not write encrypted chunk to temporary local relay storage.',
        });
        return;
      }

      file.pendingBytes -= pendingIncrease;
      file.writingChunks.delete(chunkIndex);
      if (session.files.get(file.id) !== file) {
        await fs.promises.rm(fileDir, { recursive: true, force: true });
        res.status(404).json({ error: 'FILE_NOT_FOUND', message: 'Transfer file record was removed.' });
        return;
      }

      file.chunks.set(chunkIndex, {
        ivBase64,
        filePath: chunkPath,
        byteLength: bodyBuffer.length,
        receivedAt: Date.now(),
      });
      file.bytesStored += deltaBytes;
      file.receivedChunks = file.chunks.size;
      if (file.receivedChunks === file.totalChunks) {
        file.completedAt = Date.now();
      }

      res.status(200).json({
        fileId: file.id,
        chunkIndex,
        receivedChunks: file.receivedChunks,
        totalChunks: file.totalChunks,
        completed: file.completedAt !== null,
      });
    }
  );

  // Download an encrypted chunk for local Web Crypto decryption on Desktop
  app.get('/api/sessions/:code/files/:fileId/chunks/:chunkIndex', async (req, res) => {
    const auth = authenticateSession(req, res);
    if (!auth) return;

    const { session } = auth;
    const file = session.files.get(String(req.params.fileId || ''));
    if (!file) {
      res.status(404).json({ error: 'FILE_NOT_FOUND', message: 'Transfer file record not found.' });
      return;
    }

    const chunkIndex = Number(req.params.chunkIndex);
    const chunk = file.chunks.get(chunkIndex);
    if (!chunk) {
      res.status(404).json({ error: 'CHUNK_NOT_FOUND', message: 'Requested chunk is not available.' });
      return;
    }

    try {
      const data = await fs.promises.readFile(chunk.filePath);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Chunk-IV', chunk.ivBase64);
      res.status(200).send(data);
    } catch {
      res.status(404).json({ error: 'CHUNK_NOT_FOUND', message: 'Encrypted chunk is no longer available.' });
    }
  });

  // Delete a completed or cancelled file from the relay buffer
  app.delete('/api/sessions/:code/files/:fileId', (req, res) => {
    const auth = authenticateSession(req, res);
    if (!auth) return;

    const { session } = auth;
    const fileId = String(req.params.fileId || '');
    const file = session.files.get(fileId);
    if (!file) {
      res.status(404).json({ error: 'FILE_NOT_FOUND', message: 'File not found.' });
      return;
    }

    totalReservedBytes = Math.max(0, totalReservedBytes - file.reservedBytes);
    session.files.delete(fileId);
    const fileDir = path.join(CHUNK_STORAGE_ROOT, session.code, fileId);
    void fs.promises.rm(fileDir, { recursive: true, force: true }).catch((error) => {
      console.error(`Could not remove deleted SFTP chunk storage for file ${fileId}:`, error);
    });
    res.status(200).json({ deleted: true, fileId });
  });

  // --- Direct Peer-to-Peer (WebRTC) Global Sharing Signaling Registry (/api/shares/*) ---
  // Zero file bytes are ever uploaded to or buffered on this server. Only tiny room metadata
  // and ephemeral WebRTC SDP/ICE signaling messages pass through /ws/signal.

  // Register a new Direct P2P Global Share room (no size limit — any file or folder size; 0 bytes uploaded to server)
  app.post(['/api/shares', '/api/signal/create'], requireWifi5OrAbove, (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkShareRateLimit(clientIp)) {
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: 'Too many share requests. Please wait a minute and try again.',
      });
      return;
    }

    pruneExpiredGlobalShares();

    const shareType: 'file' | 'folder' = req.body?.shareType === 'folder' ? 'folder' : 'file';
    const size = Number(req.body?.size);
    const totalChunks = Number(req.body?.totalChunks);
    const rawFileCount = Number(req.body?.fileCount);
    const rawChunkSize = Number(req.body?.chunkSizeBytes);
    const rawMaxDownloads = Number(req.body?.maxDownloads);
    const rawIterations = Number(req.body?.pbkdf2Iterations);

    if (!Number.isFinite(size) || size <= 0) {
      res.status(400).json({
        error: 'INVALID_FILE_SIZE',
        message: 'Please select a non-empty file or folder to share.',
      });
      return;
    }

    const fileCount =
      shareType === 'folder'
        ? Number.isInteger(rawFileCount) && rawFileCount >= 1 && rawFileCount <= MAX_P2P_FOLDER_FILES
          ? rawFileCount
          : -1
        : 1;

    if (fileCount < 1) {
      res.status(400).json({
        error: 'INVALID_FILE_COUNT',
        message: `Folder shares must contain between 1 and ${MAX_P2P_FOLDER_FILES.toLocaleString()} files.`,
      });
      return;
    }

    const chunkSizeBytes =
      Number.isInteger(rawChunkSize) && rawChunkSize >= 16384 && rawChunkSize <= 65536
        ? rawChunkSize
        : 49152;

    if (!Number.isInteger(totalChunks) || totalChunks < 1) {
      res.status(400).json({ error: 'INVALID_CHUNK_COUNT', message: 'Invalid P2P chunk count.' });
      return;
    }

    const rawExpiresInput = req.body?.expiresInMinutes;
    let expiresAt: number | null = null;
    const now = Date.now();

    if (rawExpiresInput === null || rawExpiresInput === 0 || rawExpiresInput === 'never') {
      expiresAt = null; // No Expire
    } else {
      const parsedMin = Number(rawExpiresInput);
      const expiresInMinutes =
        Number.isFinite(parsedMin) && parsedMin >= 1
          ? Math.min(MAX_SHARE_TTL_MINUTES, Math.round(parsedMin))
          : 60;
      expiresAt = now + expiresInMinutes * 60 * 1000;
    }

    const maxDownloads =
      Number.isInteger(rawMaxDownloads) && rawMaxDownloads >= 0 && rawMaxDownloads <= 100
        ? rawMaxDownloads
        : 5;

    const passphraseProtected = Boolean(req.body?.passphraseProtected);
    const passwordOnly = Boolean(req.body?.passwordOnly);
    const b64Regex = /^[A-Za-z0-9+/=]{12,256}$/;

    if (shareType === 'folder' && !passphraseProtected) {
      res.status(400).json({
        error: 'FOLDER_PASSWORD_REQUIRED',
        message: 'A high-security password is required for direct P2P folder sharing.',
      });
      return;
    }

    const pbkdf2Iterations =
      Number.isInteger(rawIterations) && rawIterations >= 200_000 && rawIterations <= 600_000
        ? rawIterations
        : shareType === 'folder'
          ? 310_000
          : 200_000;

    if (shareType === 'folder' && pbkdf2Iterations < 300_000) {
      res.status(400).json({
        error: 'WEAK_KDF_POLICY',
        message: 'Folder shares require high-security PBKDF2-SHA256 key stretching (310,000+ iterations).',
      });
      return;
    }

    let pbkdf2SaltBase64: string | null = null;
    let wrappedKeyBase64: string | null = null;
    let wrapIvBase64: string | null = null;

    if (passphraseProtected) {
      const salt = String(req.body?.pbkdf2SaltBase64 || '').trim();
      const wrapped = String(req.body?.wrappedKeyBase64 || '').trim();
      const wrapIv = String(req.body?.wrapIvBase64 || '').trim();
      if (!b64Regex.test(salt) || !b64Regex.test(wrapped) || !b64Regex.test(wrapIv)) {
        res.status(400).json({
          error: 'INVALID_KEY_WRAP',
          message: 'Missing or invalid passphrase key-wrapping parameters.',
        });
        return;
      }
      pbkdf2SaltBase64 = salt;
      wrappedKeyBase64 = wrapped;
      wrapIvBase64 = wrapIv;
    }

    let encryptedManifestBase64: string | null = null;
    let manifestIvBase64: string | null = null;
    if (shareType === 'folder') {
      const encManifest = String(req.body?.encryptedManifestBase64 || '').trim();
      const manifestIv = String(req.body?.manifestIvBase64 || '').trim();
      if (
        encManifest.length < 16 ||
        encManifest.length > MAX_ENCRYPTED_MANIFEST_CHARS ||
        !/^[A-Za-z0-9+/=]+$/.test(encManifest) ||
        !b64Regex.test(manifestIv)
      ) {
        res.status(400).json({
          error: 'INVALID_FOLDER_MANIFEST',
          message: 'Missing or invalid encrypted folder manifest.',
        });
        return;
      }
      encryptedManifestBase64 = encManifest;
      manifestIvBase64 = manifestIv;
    }

    const SHORT_SHARE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    let shareId = '';
    for (let attempt = 0; attempt < 16; attempt++) {
      let candidate = '';
      for (let i = 0; i < 6; i++) {
        candidate += SHORT_SHARE_ALPHABET[crypto.randomInt(0, SHORT_SHARE_ALPHABET.length)];
      }
      if (!globalShares.has(candidate)) {
        shareId = candidate;
        break;
      }
    }
    if (!shareId) {
      do {
        shareId = '';
        for (let i = 0; i < 6; i++) {
          shareId += SHORT_SHARE_ALPHABET[crypto.randomInt(0, SHORT_SHARE_ALPHABET.length)];
        }
      } while (globalShares.has(shareId));
    }
    const deleteToken = crypto.randomBytes(32).toString('hex');

    const entry: GlobalShareEntry = {
      shareId,
      deleteToken,
      shareType,
      name: sanitizeFileName(req.body?.name),
      mimeType:
        shareType === 'folder'
          ? 'inode/directory'
          : sanitizeDisplayName(req.body?.mimeType, 'application/octet-stream'),
      size,
      fileCount,
      chunkSizeBytes,
      totalChunks,
      sha256: sanitizeDisplayName(req.body?.sha256, ''),
      cipher:
        shareType === 'folder'
          ? 'AES-256-GCM + PBKDF2-600k + WebRTC DTLS'
          : 'AES-256-GCM + WebRTC DTLS',
      passphraseProtected,
      passwordOnly,
      pbkdf2Iterations,
      pbkdf2SaltBase64,
      wrappedKeyBase64,
      wrapIvBase64,
      encryptedManifestBase64,
      manifestIvBase64,
      maxDownloads,
      downloadCount: 0,
      createdAt: now,
      expiresAt,
      hostSocket: null,
      peers: new Map(),
    };

    globalShares.set(shareId, entry);
    signalRooms.set(shareId, {
      expiresAt: now + SESSION_TTL_MS,
      nextEventId: 1,
      events: [],
      peerIds: new Set(),
      hostOnline: false,
    });

    res.status(201).json({
      shareId,
      deleteToken,
      shareType: entry.shareType,
      name: entry.name,
      size: entry.size,
      fileCount: entry.fileCount,
      chunkSizeBytes: entry.chunkSizeBytes,
      totalChunks: entry.totalChunks,
      maxDownloads: entry.maxDownloads,
      expiresAt: entry.expiresAt,
      passphraseProtected: entry.passphraseProtected,
      passwordOnly: entry.passwordOnly,
      pbkdf2Iterations: entry.pbkdf2Iterations,
      transport: 'webrtc-p2p',
    });
  });

  // Public Global Share room metadata & live sender availability check (0 bytes of file data stored on server)
  app.get('/api/shares/:shareId', (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkShareRateLimit(clientIp)) {
      res.status(429).json({ error: 'RATE_LIMITED', message: 'Too many lookup requests.' });
      return;
    }

    const shareId = String(req.params.shareId || '').trim();
    if (!/^[A-Za-z0-9_-]{6,40}$/.test(shareId)) {
      res.status(400).json({ error: 'INVALID_SHARE_ID', message: 'Invalid global share link.' });
      return;
    }

    const share = globalShares.get(shareId);
    if (!share) {
      res.status(404).json({
        error: 'SHARE_NOT_FOUND',
        message: 'This direct P2P share link has expired, been revoked, or reached its download limit.',
      });
      return;
    }

    if (isShareExpired(share) || (share.maxDownloads > 0 && share.downloadCount >= share.maxDownloads)) {
      evictGlobalShare(shareId, isShareExpired(share) ? 'expired' : 'exhausted');
      res.status(410).json({
        error: 'SHARE_EXPIRED',
        message: 'This direct P2P share link has expired or reached its maximum downloads.',
      });
      return;
    }

    const senderOnline = Boolean(
      (share.hostSocket && share.hostSocket.readyState === WebSocket.OPEN) ||
        signalRooms.get(shareId)?.hostOnline
    );

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      shareId: share.shareId,
      shareType: share.shareType,
      name: share.name,
      size: share.size,
      fileCount: share.fileCount,
      mimeType: share.mimeType,
      chunkSizeBytes: share.chunkSizeBytes,
      totalChunks: share.totalChunks,
      sha256: share.sha256,
      cipher: share.cipher,
      transport: 'webrtc-p2p',
      senderOnline,
      activePeers: Math.max(share.peers.size, signalRooms.get(shareId)?.peerIds.size ?? 0),
      passphraseProtected: share.passphraseProtected,
      passwordOnly: share.passwordOnly,
      pbkdf2Iterations: share.pbkdf2Iterations,
      pbkdf2SaltBase64: share.pbkdf2SaltBase64,
      wrappedKeyBase64: share.wrappedKeyBase64,
      wrapIvBase64: share.wrapIvBase64,
      encryptedManifestBase64: share.encryptedManifestBase64,
      manifestIvBase64: share.manifestIvBase64,
      maxDownloads: share.maxDownloads,
      downloadCount: share.downloadCount,
      createdAt: share.createdAt,
      expiresAt: share.expiresAt,
    });
  });

  app.get('/api/signal/:shareId', (req, res) => {
    const shareId = String(req.params.shareId || '').trim();
    const requestKey = `${req.ip || 'unknown'}:${shareId}`;
    if (!checkSignalRateLimit(requestKey)) {
      res.status(429).json({ error: 'RATE_LIMITED', message: 'Too many signaling polls.' });
      return;
    }
    const share = globalShares.get(shareId);
    const room = signalRooms.get(shareId);
    if (!share || !room || room.expiresAt <= Date.now()) {
      res.status(404).json({ error: 'SIGNAL_ROOM_EXPIRED', message: 'Signaling room not found or expired.' });
      return;
    }

    const hostToken = String(req.header('x-host-token') || '').trim();
    const peerId = String(req.header('x-peer-id') || '').trim();
    const isHost = hostToken && timingSafeStringMatch(share.deleteToken, hostToken);
    const isPeer = peerId && room.peerIds.has(peerId);
    if (!isHost && !isPeer) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'A valid host or peer signaling token is required.' });
      return;
    }

    const sinceRaw = Number(req.query.since ?? 0);
    const since = Number.isSafeInteger(sinceRaw) && sinceRaw >= 0 ? sinceRaw : 0;
    room.expiresAt = Date.now() + SESSION_TTL_MS;
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      events: room.events.filter((event) => event.id > since && event.target === (isHost ? 'host' : peerId)),
      cursor: room.nextEventId - 1,
      expiresAt: room.expiresAt,
    });
  });

  app.post('/api/signal/:shareId', (req, res) => {
    const shareId = String(req.params.shareId || '').trim();
    const requestKey = `${req.ip || 'unknown'}:${shareId}`;
    if (!checkSignalRateLimit(requestKey)) {
      res.status(429).json({ error: 'RATE_LIMITED', message: 'Too many signaling requests.' });
      return;
    }
    if (Buffer.byteLength(JSON.stringify(req.body ?? {}), 'utf8') > WS_MAX_SIGNAL_PAYLOAD) {
      res.status(413).json({ error: 'SIGNAL_TOO_LARGE', message: 'Signaling payload exceeds 64 KB.' });
      return;
    }
    const share = globalShares.get(shareId);
    const room = signalRooms.get(shareId);
    if (!share || !room || room.expiresAt <= Date.now()) {
      res.status(404).json({ error: 'SIGNAL_ROOM_EXPIRED', message: 'Signaling room not found or expired.' });
      return;
    }

    const type = typeof req.body?.type === 'string' ? req.body.type : '';
    const hostToken = String(req.header('x-host-token') || '').trim();
    const peerId = String(req.header('x-peer-id') || '').trim();
    const isHost = hostToken && timingSafeStringMatch(share.deleteToken, hostToken);
    const isPeer = peerId && room.peerIds.has(peerId);
    const now = Date.now();
    room.expiresAt = now + SESSION_TTL_MS;

    if (type === 'ping') {
      res.status(200).json({ response: { type: 'pong', ts: now } });
      return;
    }

    if (type === 'host:register') {
      if (!isHost) {
        res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid sender host token.' });
        return;
      }
      room.hostOnline = true;
      for (const waitingPeerId of room.peerIds) {
        queueRestSignal(room, 'host', { type: 'peer:joined', shareId, peerId: waitingPeerId });
        queueRestSignal(room, waitingPeerId, { type: 'host:online', shareId });
      }
      res.status(200).json({
        response: { type: 'host:registered', shareId, activePeers: room.peerIds.size },
      });
      return;
    }

    if (type === 'host:unregister') {
      if (!isHost) {
        res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid sender host token.' });
        return;
      }
      room.hostOnline = false;
      for (const activePeerId of room.peerIds) {
        queueRestSignal(room, activePeerId, { type: 'host:offline', shareId });
      }
      res.status(200).json({ offline: true });
      return;
    }

    if (type === 'peer:join') {
      if (room.peerIds.size >= MAX_P2P_PEERS_PER_SHARE) {
        res.status(429).json({ error: 'ROOM_FULL', message: 'Too many simultaneous receivers.' });
        return;
      }
      const newPeerId = crypto.randomUUID();
      room.peerIds.add(newPeerId);
      if (room.hostOnline) {
        queueRestSignal(room, 'host', { type: 'peer:joined', shareId, peerId: newPeerId });
        queueRestSignal(room, newPeerId, { type: 'host:online', shareId });
      }
      res.status(200).json({
        peerId: newPeerId,
        response: { type: 'peer:welcome', shareId, peerId: newPeerId, senderOnline: room.hostOnline },
      });
      return;
    }

    if (isHost && type === 'signal:offer') {
      const targetPeerId = String(req.body?.peerId || '').trim();
      if (!room.peerIds.has(targetPeerId) || !req.body?.sdp || typeof req.body.sdp !== 'object') {
        res.status(400).json({ error: 'INVALID_SIGNAL', message: 'Offer target or SDP is invalid.' });
        return;
      }
      queueRestSignal(room, targetPeerId, { type, shareId, peerId: targetPeerId, sdp: req.body.sdp });
      res.status(202).json({ queued: true });
      return;
    }

    if (isHost && type === 'signal:ice') {
      const targetPeerId = String(req.body?.peerId || '').trim();
      if (!room.peerIds.has(targetPeerId) || !req.body?.candidate || typeof req.body.candidate !== 'object') {
        res.status(400).json({ error: 'INVALID_SIGNAL', message: 'ICE target or candidate is invalid.' });
        return;
      }
      queueRestSignal(room, targetPeerId, { type, shareId, peerId: targetPeerId, candidate: req.body.candidate });
      res.status(202).json({ queued: true });
      return;
    }

    if (isPeer && (type === 'signal:answer' || type === 'signal:ice')) {
      if (type === 'signal:answer' && (!req.body?.sdp || typeof req.body.sdp !== 'object')) {
        res.status(400).json({ error: 'INVALID_SIGNAL', message: 'SDP answer is invalid.' });
        return;
      }
      if (type === 'signal:ice' && (!req.body?.candidate || typeof req.body.candidate !== 'object')) {
        res.status(400).json({ error: 'INVALID_SIGNAL', message: 'ICE candidate is invalid.' });
        return;
      }
      queueRestSignal(room, 'host', {
        ...req.body,
        type,
        shareId,
        peerId,
      });
      res.status(202).json({ queued: true });
      return;
    }

    if (isPeer && type === 'signal:ice-restart') {
      queueRestSignal(room, 'host', { type, shareId, peerId });
      res.status(202).json({ queued: true });
      return;
    }

    if (isPeer && type === 'peer:leave') {
      room.peerIds.delete(peerId);
      queueRestSignal(room, 'host', { type: 'peer:left', shareId, peerId, activePeers: room.peerIds.size });
      res.status(200).json({ left: true });
      return;
    }

    res.status(isHost || isPeer ? 400 : 401).json({
      error: isHost || isPeer ? 'INVALID_SIGNAL' : 'UNAUTHORIZED',
      message: isHost || isPeer ? 'Unsupported signaling message.' : 'Invalid signaling credentials.',
    });
  });

  // Record a completed direct P2P recipient download & enforce burn-after-reading limits
  app.post('/api/shares/:shareId/complete', (req, res) => {
    const shareId = String(req.params.shareId || '').trim();
    const share = globalShares.get(shareId);
    if (!share) {
      res.status(404).json({ error: 'SHARE_NOT_FOUND', message: 'Share not found.' });
      return;
    }

    const providedToken = String(req.header('x-delete-token') || '').trim();
    if (!providedToken || !timingSafeStringMatch(share.deleteToken, providedToken)) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid share host token.' });
      return;
    }

    share.downloadCount += 1;
    const exhausted = share.maxDownloads > 0 && share.downloadCount >= share.maxDownloads;
    const remaining = share.maxDownloads > 0 ? Math.max(0, share.maxDownloads - share.downloadCount) : null;

    safeWsSend(share.hostSocket, {
      type: 'share:download-recorded',
      shareId: share.shareId,
      downloadCount: share.downloadCount,
      burned: exhausted,
    });

    if (exhausted) {
      evictGlobalShare(shareId, 'exhausted');
    }

    res.status(200).json({
      downloadCount: share.downloadCount,
      remainingDownloads: remaining,
      burned: exhausted,
    });
  });

  // Creator-authenticated instant revocation of a Direct P2P Global Share Link
  app.delete('/api/shares/:shareId', (req, res) => {
    const shareId = String(req.params.shareId || '').trim();
    const share = globalShares.get(shareId);
    if (!share) {
      res.status(404).json({ error: 'SHARE_NOT_FOUND', message: 'Share link already removed.' });
      return;
    }

    const providedToken = String(req.header('x-delete-token') || '').trim();
    if (!providedToken || !timingSafeStringMatch(share.deleteToken, providedToken)) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid share revocation token.' });
      return;
    }

    evictGlobalShare(shareId, 'revoked');
    res.status(200).json({ revoked: true, shareId });
  });

  // Download clean source ZIP archive of the Vela SFTP app (strict allowlist; excludes secrets/node_modules)
  app.get('/api/export/zip', (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkExportRateLimit(clientIp)) {
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: 'Too many ZIP export requests. Please wait a minute and try again.',
      });
      return;
    }

    try {
      const files = collectExportableAppFiles();
      const zipBuffer = buildZipBuffer(files);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="vela-sftp-app.zip"');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(zipBuffer);
    } catch {
      res.status(500).json({
        error: 'EXPORT_FAILED',
        message: 'Unable to package Vela SFTP ZIP archive right now.',
      });
    }
  });

  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  // Create HTTP server & attach isolated WebRTC signaling WebSocket strictly on /ws/signal
  const httpServer = http.createServer(app);
  const signalWss = new WebSocketServer({
    noServer: true,
    maxPayload: WS_MAX_SIGNAL_PAYLOAD,
  });

  interface SignalSocketMeta {
    role: 'host' | 'peer' | null;
    shareId: string | null;
    peerId: string | null;
    msgWindowStart: number;
    msgCount: number;
    alive: boolean;
  }

  const socketMetaMap = new WeakMap<WebSocket, SignalSocketMeta>();

  // Heartbeat sweep for stale WebSocket connections
  const wsHeartbeat = setInterval(() => {
    for (const client of signalWss.clients) {
      const meta = socketMetaMap.get(client);
      if (!meta) continue;
      if (!meta.alive) {
        client.terminate();
        continue;
      }
      meta.alive = false;
      try {
        client.ping();
      } catch {
        // ignore
      }
    }
  }, 25_000);
  wsHeartbeat.unref();

  signalWss.on('connection', (ws) => {
    const meta: SignalSocketMeta = {
      role: null,
      shareId: null,
      peerId: null,
      msgWindowStart: Date.now(),
      msgCount: 0,
      alive: true,
    };
    socketMetaMap.set(ws, meta);

    ws.on('pong', () => {
      meta.alive = true;
    });

    ws.on('message', (rawData) => {
      // Per-socket sliding-window rate limit (max 240 signaling messages per 10 seconds for trickle ICE)
      const now = Date.now();
      if (now - meta.msgWindowStart > 10_000) {
        meta.msgWindowStart = now;
        meta.msgCount = 1;
      } else {
        meta.msgCount += 1;
        if (meta.msgCount > 240) {
          safeWsSend(ws, { type: 'signal:error', error: 'RATE_LIMITED', message: 'Too many signaling messages.' });
          return;
        }
      }

      let msg: Record<string, unknown>;
      try {
        const text = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        msg = parsed as Record<string, unknown>;
      } catch {
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';
      const shareId = typeof msg.shareId === 'string' ? msg.shareId.trim() : '';

      if (type === 'ping') {
        safeWsSend(ws, { type: 'pong', ts: now });
        return;
      }

      if (!/^[A-Za-z0-9_-]{6,40}$/.test(shareId)) {
        safeWsSend(ws, { type: 'signal:error', error: 'INVALID_SHARE_ID', message: 'Invalid share identifier.' });
        return;
      }

      const share = globalShares.get(shareId);
      if (!share || isShareExpired(share, now) || (share.maxDownloads > 0 && share.downloadCount >= share.maxDownloads)) {
        if (share) evictGlobalShare(shareId, isShareExpired(share, now) ? 'expired' : 'exhausted');
        safeWsSend(ws, {
          type: 'signal:error',
          error: 'SHARE_UNAVAILABLE',
          message: 'This direct P2P share link has expired or been revoked.',
        });
        return;
      }

      // 1. Sender registers as the live P2P host for this shareId (authenticated via deleteToken)
      if (type === 'host:register') {
        const hostToken = typeof msg.hostToken === 'string' ? msg.hostToken.trim() : '';
        if (!hostToken || !timingSafeStringMatch(share.deleteToken, hostToken)) {
          safeWsSend(ws, { type: 'signal:error', error: 'UNAUTHORIZED', message: 'Invalid sender host token.' });
          return;
        }

        // If another old socket was attached as host, detach cleanly
        if (share.hostSocket && share.hostSocket !== ws) {
          try {
            share.hostSocket.close(1000, 'replaced');
          } catch {
            // ignore
          }
        }

        meta.role = 'host';
        meta.shareId = shareId;
        meta.peerId = null;
        share.hostSocket = ws;

        safeWsSend(ws, {
          type: 'host:registered',
          shareId,
          activePeers: share.peers.size,
        });

        // Notify any waiting receivers and prompt host to initiate WebRTC offers
        for (const [waitingPeerId, peerWs] of share.peers.entries()) {
          safeWsSend(peerWs, { type: 'host:online', shareId });
          safeWsSend(ws, { type: 'peer:joined', shareId, peerId: waitingPeerId });
        }
        return;
      }

      // 2. Receiver joins this shareId room to establish a direct WebRTC peer connection
      if (type === 'peer:join') {
        if (share.peers.size >= MAX_P2P_PEERS_PER_SHARE) {
          safeWsSend(ws, {
            type: 'signal:error',
            error: 'ROOM_FULL',
            message: 'Too many simultaneous receivers connected to this sender.',
          });
          return;
        }

        const peerId = crypto.randomUUID();
        meta.role = 'peer';
        meta.shareId = shareId;
        meta.peerId = peerId;
        share.peers.set(peerId, ws);

        const senderOnline = Boolean(share.hostSocket && share.hostSocket.readyState === WebSocket.OPEN);
        safeWsSend(ws, {
          type: 'peer:welcome',
          shareId,
          peerId,
          senderOnline,
        });

        if (senderOnline) {
          safeWsSend(share.hostSocket, {
            type: 'peer:joined',
            shareId,
            peerId,
          });
        }
        return;
      }

      // 3. Strictly room-isolated WebRTC SDP Offer (Host -> Specific Peer)
      if (type === 'signal:offer') {
        if (meta.role !== 'host' || meta.shareId !== shareId || share.hostSocket !== ws) return;
        const targetPeerId = typeof msg.peerId === 'string' ? msg.peerId.trim() : '';
        const peerWs = share.peers.get(targetPeerId);
        if (!peerWs || !msg.sdp || typeof msg.sdp !== 'object') return;
        safeWsSend(peerWs, {
          type: 'signal:offer',
          shareId,
          peerId: targetPeerId,
          sdp: msg.sdp,
        });
        return;
      }

      // 4. Strictly room-isolated WebRTC SDP Answer (Specific Peer -> Host)
      if (type === 'signal:answer') {
        if (meta.role !== 'peer' || meta.shareId !== shareId || !meta.peerId) return;
        if (share.peers.get(meta.peerId) !== ws || !msg.sdp || typeof msg.sdp !== 'object') return;
        safeWsSend(share.hostSocket, {
          type: 'signal:answer',
          shareId,
          peerId: meta.peerId,
          sdp: msg.sdp,
        });
        return;
      }

      // 5. Strictly room-isolated WebRTC ICE Candidate relay (Host <-> Specific Peer)
      if (type === 'signal:ice') {
        if (!msg.candidate || typeof msg.candidate !== 'object') return;
        if (meta.role === 'host' && meta.shareId === shareId && share.hostSocket === ws) {
          const targetPeerId = typeof msg.peerId === 'string' ? msg.peerId.trim() : '';
          const peerWs = share.peers.get(targetPeerId);
          if (!peerWs) return;
          safeWsSend(peerWs, {
            type: 'signal:ice',
            shareId,
            peerId: targetPeerId,
            candidate: msg.candidate,
          });
        } else if (meta.role === 'peer' && meta.shareId === shareId && meta.peerId) {
          if (share.peers.get(meta.peerId) !== ws) return;
          safeWsSend(share.hostSocket, {
            type: 'signal:ice',
            shareId,
            peerId: meta.peerId,
            candidate: msg.candidate,
          });
        }
      }

      if (type === 'signal:ice-restart' && meta.role === 'peer' && meta.shareId === shareId && meta.peerId) {
        if (share.peers.get(meta.peerId) === ws) {
          safeWsSend(share.hostSocket, {
            type: 'signal:ice-restart',
            shareId,
            peerId: meta.peerId,
          });
        }
      }
    });

    ws.on('close', () => {
      if (!meta.shareId) return;
      const share = globalShares.get(meta.shareId);
      if (!share) return;

      if (meta.role === 'host' && share.hostSocket === ws) {
        share.hostSocket = null;
        for (const peerWs of share.peers.values()) {
          safeWsSend(peerWs, { type: 'host:offline', shareId: meta.shareId });
        }
      } else if (meta.role === 'peer' && meta.peerId) {
        if (share.peers.get(meta.peerId) === ws) {
          share.peers.delete(meta.peerId);
          safeWsSend(share.hostSocket, {
            type: 'peer:left',
            shareId: meta.shareId,
            peerId: meta.peerId,
            activePeers: share.peers.size,
          });
        }
      }
    });
  });

  // Proprietary Vela Drop Real-Time Radar & Push-Transfer WebSocket (/ws/drop)
  // Authoritative peer presence & SHAREit/Xender-style instant Send/Receive invitation broker
  const VELA_DROP_PROTOCOL = 'vela-sftp-drop-v1';
  const dropWss = new WebSocketServer({
    noServer: true,
    maxPayload: 128 * 1024,
  });

  type DropDiscoveryMode = 'nfc+bluetooth' | 'bluetooth' | 'wifi' | 'all';
  type DropRoleMode = 'send' | 'receive';

  interface DropPeerSlot {
    ws: WebSocket;
    deviceId: string;
    velaTag: string;
    deviceName: string;
    role: 'android' | 'desktop';
    dropMode: DropRoleMode;
    discoveryMode: DropDiscoveryMode;
    wifiStandard: string;
    linkLabel: string;
    fingerprint: string;
    ipAddress: string;
    joinedAt: number;
    alive: boolean;
    msgWindowStart: number;
    msgCount: number;
  }

  const dropPeers = new Map<string, DropPeerSlot>();
  const dropSocketToId = new WeakMap<WebSocket, string>();

  function normalizeDropDiscoveryMode(raw: unknown): DropDiscoveryMode {
    if (raw === 'nfc+bluetooth' || raw === 'bluetooth' || raw === 'wifi' || raw === 'all') {
      return raw;
    }
    return 'all';
  }

  function serializeDropPeers() {
    return [...dropPeers.values()].map((p) => ({
      id: p.deviceId,
      velaTag: p.velaTag,
      deviceName: p.deviceName,
      role: p.role,
      dropMode: p.dropMode,
      discoveryMode: p.discoveryMode,
      wifiStandard: p.wifiStandard,
      linkLabel: p.linkLabel,
      fingerprint: p.fingerprint,
      ipAddress: p.ipAddress,
      joinedAt: p.joinedAt,
      proprietaryVerified: true,
      source: 'wifi-radar' as const,
    }));
  }

  function broadcastDropPeers(): void {
    const payload = {
      type: 'drop:peers',
      protocol: VELA_DROP_PROTOCOL,
      peers: serializeDropPeers(),
      ts: Date.now(),
    };
    for (const slot of dropPeers.values()) {
      safeWsSend(slot.ws, payload);
    }
  }

  const dropHeartbeat = setInterval(() => {
    let removed = false;
    for (const [id, slot] of dropPeers.entries()) {
      if (!slot.alive) {
        try {
          slot.ws.terminate();
        } catch {
          // ignore
        }
        dropPeers.delete(id);
        removed = true;
        continue;
      }
      slot.alive = false;
      try {
        slot.ws.ping();
      } catch {
        // ignore
      }
    }
    if (removed) {
      broadcastDropPeers();
    }
  }, 25_000);
  dropHeartbeat.unref();

  dropWss.on('connection', (ws, req) => {
    const ifaces = getLocalNetworkInterfaces();
    const fallbackAddr = ifaces[0]?.address || '127.0.0.1';
    const rawIp = String(req.socket.remoteAddress || fallbackAddr);
    const cleanedIp = rawIp.startsWith('::ffff:') ? rawIp.slice(7) : rawIp;
    const clientIp =
      cleanedIp === '::1' || cleanedIp === '127.0.0.1' || isLinkLocalMetadataAddress(cleanedIp)
        ? fallbackAddr
        : cleanedIp.slice(0, 45);

    ws.on('pong', () => {
      const id = dropSocketToId.get(ws);
      if (id) {
        const slot = dropPeers.get(id);
        if (slot) slot.alive = true;
      }
    });

    ws.on('message', (rawData) => {
      let msg: Record<string, unknown>;
      try {
        const text = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        msg = parsed as Record<string, unknown>;
      } catch {
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';
      if (type === 'ping') {
        const id = dropSocketToId.get(ws);
        if (id) {
          const slot = dropPeers.get(id);
          if (slot) slot.alive = true;
        }
        safeWsSend(ws, { type: 'pong', ts: Date.now() });
        return;
      }

      // Proprietary Vela SFTP registration / presence update
      if (type === 'drop:register' || type === 'drop:presence') {
        if (type === 'drop:register' && msg.protocol !== VELA_DROP_PROTOCOL) {
          safeWsSend(ws, {
            type: 'drop:error',
            error: 'INVALID_PROTOCOL',
            message: 'Vela Drop radar accepts authenticated Vela SFTP protocol clients only.',
          });
          return;
        }

        const existingId = dropSocketToId.get(ws);
        const rawDeviceId = existingId || String(msg.deviceId || '').trim();
        if (!/^[a-zA-Z0-9_-]{8,64}$/.test(rawDeviceId)) {
          safeWsSend(ws, {
            type: 'drop:error',
            error: 'INVALID_DEVICE_ID',
            message: 'Invalid Vela Drop device identifier.',
          });
          return;
        }

        const now = Date.now();
        const prevSlot = dropPeers.get(rawDeviceId);
        if (prevSlot && prevSlot.ws !== ws) {
          try {
            prevSlot.ws.close(1000, 'replaced');
          } catch {
            // ignore
          }
        }

        const role = msg.role === 'desktop' ? 'desktop' : 'android';
        const dropMode: DropRoleMode = msg.dropMode === 'receive' ? 'receive' : 'send';
        const discoveryMode = normalizeDropDiscoveryMode(msg.discoveryMode);
        const rawTag = String(msg.velaTag || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 14);
        const velaTag = rawTag.startsWith('VELA-') && rawTag.length >= 7 ? rawTag : `VELA-${rawDeviceId.slice(0, 4).toUpperCase()}`;

        const nextSlot: DropPeerSlot = {
          ws,
          deviceId: rawDeviceId,
          velaTag,
          deviceName: sanitizeDisplayName(
            msg.deviceName,
            role === 'desktop' ? 'Desktop Vela Peer' : 'Android Vela Peer'
          ),
          role,
          dropMode,
          discoveryMode,
          wifiStandard: sanitizeDisplayName(msg.wifiStandard, '802.11ax').toLowerCase(),
          linkLabel: sanitizeDisplayName(msg.linkLabel, 'Wi-Fi 6 · 802.11ax'),
          fingerprint: sanitizeDisplayName(msg.fingerprint, 'SHA256:vela-ephemeral'),
          ipAddress: clientIp,
          joinedAt: prevSlot?.joinedAt ?? now,
          alive: true,
          msgWindowStart: prevSlot?.msgWindowStart ?? now,
          msgCount: prevSlot?.msgCount ?? 0,
        };

        dropPeers.set(rawDeviceId, nextSlot);
        dropSocketToId.set(ws, rawDeviceId);

        safeWsSend(ws, {
          type: 'drop:registered',
          protocol: VELA_DROP_PROTOCOL,
          deviceId: rawDeviceId,
          velaTag,
        });
        broadcastDropPeers();
        return;
      }

      // All subsequent Vela Drop actions require a registered Vela peer socket
      const senderId = dropSocketToId.get(ws);
      if (!senderId) {
        safeWsSend(ws, {
          type: 'drop:error',
          error: 'UNREGISTERED',
          message: 'Register with Vela SFTP Drop protocol before sending invitations.',
        });
        return;
      }
      const senderSlot = dropPeers.get(senderId);
      if (!senderSlot) return;

      // Per-peer sliding-window rate limit
      const now = Date.now();
      if (now - senderSlot.msgWindowStart > 10_000) {
        senderSlot.msgWindowStart = now;
        senderSlot.msgCount = 1;
      } else {
        senderSlot.msgCount += 1;
        if (senderSlot.msgCount > 60) {
          safeWsSend(ws, { type: 'drop:error', error: 'RATE_LIMITED', message: 'Too many Vela Drop requests.' });
          return;
        }
      }

      const targetPeerId = typeof msg.targetPeerId === 'string' ? msg.targetPeerId.trim() : '';
      const targetSlot = dropPeers.get(targetPeerId);
      const offerId = sanitizeDisplayName(msg.offerId, '');

      if (type === 'drop:offer') {
        if (!targetSlot || targetPeerId === senderId) {
          safeWsSend(ws, {
            type: 'drop:error',
            error: 'PEER_OFFLINE',
            offerId,
            message: 'Selected Vela SFTP user is no longer on the radar.',
          });
          return;
        }
        const shareId = typeof msg.shareId === 'string' ? msg.shareId.trim() : '';
        const keyBase64Url = typeof msg.keyBase64Url === 'string' ? msg.keyBase64Url.trim() : '';
        if (!/^[A-Za-z0-9_-]{6,40}$/.test(shareId) || keyBase64Url.length < 16 || keyBase64Url.length > 128) {
          safeWsSend(ws, { type: 'drop:error', error: 'INVALID_OFFER', offerId, message: 'Invalid encrypted drop offer.' });
          return;
        }

        const shareType = msg.shareType === 'folder' ? 'folder' : 'file';
        const rawFiles = Array.isArray(msg.files) ? msg.files.slice(0, 500) : [];
        const sanitizedFiles = rawFiles.map((f: unknown, idx: number) => {
          const item = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
          return {
            id: sanitizeDisplayName(item.id, `f${idx + 1}`),
            name: sanitizeFileName(item.name),
            relativePath: sanitizeDisplayName(item.relativePath, sanitizeFileName(item.name)),
            size: Math.max(0, Number(item.size) || 0),
            mimeType: sanitizeDisplayName(item.mimeType, 'application/octet-stream'),
            totalChunks: Math.max(1, Math.floor(Number(item.totalChunks) || 1)),
            sha256: sanitizeDisplayName(item.sha256, 'stream-gcm-verified'),
          };
        });

        const totalSize = Math.max(0, Number(msg.totalSize) || 0);
        const fileCount = Math.max(1, Math.floor(Number(msg.fileCount) || sanitizedFiles.length || 1));
        const discoveryChannel = sanitizeDisplayName(msg.discoveryChannel, 'Wi-Fi · Vela Radar');

        safeWsSend(targetSlot.ws, {
          type: 'drop:incoming',
          offerId,
          shareId,
          shareType,
          keyBase64Url,
          discoveryChannel,
          totalSize,
          fileCount,
          files: sanitizedFiles,
          sentAt: now,
          fromPeer: {
            id: senderSlot.deviceId,
            velaTag: senderSlot.velaTag,
            deviceName: senderSlot.deviceName,
            role: senderSlot.role,
            linkLabel: senderSlot.linkLabel,
            fingerprint: senderSlot.fingerprint,
          },
        });

        safeWsSend(ws, {
          type: 'drop:offer-sent',
          offerId,
          targetPeerId,
        });
        return;
      }

      if (type === 'drop:accept') {
        if (!targetSlot) return;
        safeWsSend(targetSlot.ws, {
          type: 'drop:accepted',
          offerId,
          fromPeerId: senderId,
          fromDeviceName: senderSlot.deviceName,
          fromVelaTag: senderSlot.velaTag,
        });
        return;
      }

      if (type === 'drop:decline') {
        if (!targetSlot) return;
        safeWsSend(targetSlot.ws, {
          type: 'drop:declined',
          offerId,
          fromPeerId: senderId,
          fromDeviceName: senderSlot.deviceName,
          reason: sanitizeDisplayName(msg.reason, 'Declined by receiver'),
        });
        return;
      }

      if (type === 'drop:cancel') {
        if (!targetSlot) return;
        safeWsSend(targetSlot.ws, {
          type: 'drop:cancelled',
          offerId,
          fromPeerId: senderId,
        });
        return;
      }

      if (type === 'drop:complete') {
        if (!targetSlot) return;
        safeWsSend(targetSlot.ws, {
          type: 'drop:completed',
          offerId,
          fromPeerId: senderId,
          fromDeviceName: senderSlot.deviceName,
          receivedFiles: Math.max(1, Number(msg.receivedFiles) || 1),
          totalBytes: Math.max(0, Number(msg.totalBytes) || 0),
          averageSpeedMBps: Math.max(0, Number(msg.averageSpeedMBps) || 0),
        });
      }
    });

    ws.on('close', () => {
      const id = dropSocketToId.get(ws);
      if (id && dropPeers.get(id)?.ws === ws) {
        dropPeers.delete(id);
        broadcastDropPeers();
      }
    });
  });

  httpServer.on('upgrade', (req, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      pathname = '/';
    }

    if (pathname === '/ws/signal') {
      signalWss.handleUpgrade(req, socket, head, (ws) => {
        signalWss.emit('connection', ws, req);
      });
    } else if (pathname === '/ws/drop') {
      dropWss.handleUpgrade(req, socket, head, (ws) => {
        dropWss.emit('connection', ws, req);
      });
    }
    // Non-application upgrades (if any) are left untouched
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Vela SFTP server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Vela SFTP server:', err);
  process.exit(1);
});
