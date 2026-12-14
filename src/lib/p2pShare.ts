import {
  DEFAULT_PUBLIC_RECEIVER_URL,
  apiUrl,
  getActiveFirebaseSignalBaseUrl,
  getActiveSignalingMode,
  getDefaultPublicReceiverUrl,
  hasConfiguredSignaling,
  isCapacitorNative,
  getConfiguredIceServers,
  shareBaseUrl,
  wsUrl,
} from './serverConfig';

export { DEFAULT_PUBLIC_RECEIVER_URL, getDefaultPublicReceiverUrl, shareBaseUrl };
import {
  clearMqttShareMeta,
  connectMqttBroker,
  decryptMqttPayload,
  encryptMqttPayload,
  fetchMqttShareMeta,
  mqttSignalTopic,
  publishMqttShareMeta,
  type MqttConnection,
} from './mqttSignal';
export { clearMqttShareMeta, fetchMqttShareMeta };
import { computeSha256, formatFileReadError, readBlobSlice } from './sftpCrypto';
import type {
  FolderManifestEntry,
  GlobalSharePublicMeta,
  GlobalShareType,
  P2PSeedingState,
} from '../types/transfer';
import {
  DISK_STREAM_THRESHOLD_BYTES,
  MAX_EAGER_SHA256_BYTES,
  P2P_CHUNK_SIZE_BYTES,
} from './p2pConstants';

// Keep the complete encrypted frame at 64 KB, including its 16-byte header and AES-GCM IV.
export { DISK_STREAM_THRESHOLD_BYTES, MAX_EAGER_SHA256_BYTES, P2P_CHUNK_SIZE_BYTES } from './p2pConstants';

// Unlimited direct peer-to-peer file or folder sharing (no size limit, 0 bytes uploaded to server)
export const P2P_UNLIMITED_SIZE = true;
export const MAX_P2P_SHARE_BYTES = Number.MAX_SAFE_INTEGER;

export interface DiskWritableStream {
  write: (data: BufferSource) => Promise<void>;
  close: () => Promise<void>;
  abort?: () => Promise<void>;
}

/**
 * Attempts to open a native direct-to-disk writable stream (Chromium File System Access API)
 * inside a user gesture so multi-gigabyte P2P downloads stream straight to storage with O(1) RAM.
 * Gracefully returns null inside iframes or browsers that do not support showSaveFilePicker.
 */
function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export async function tryOpenDiskSaveStream(
  suggestedName: string
): Promise<{ stream: DiskWritableStream | null; cancelled: boolean }> {
  if (typeof window !== 'undefined' && typeof (window as any).VelaNative !== 'undefined') {
    const vn = (window as any).VelaNative;
    if (typeof vn.openSaveStream === 'function') {
      try {
        const handleId = vn.openSaveStream(suggestedName, 'application/octet-stream');
        if (handleId && handleId.length > 0) {
          const stream: DiskWritableStream = {
            async write(data: BufferSource) {
              const bytes = new Uint8Array(data as ArrayBuffer);
              const b64 = uint8ArrayToBase64(bytes);
              vn.appendChunkBase64(handleId, b64);
            },
            async close() {
              vn.closeSaveStream(handleId);
            },
            async abort() {
              vn.closeSaveStream(handleId);
            },
          };
          return { stream, cancelled: false };
        }
      } catch {
        // fallback
      }
    }
  }

  if (typeof window === 'undefined' || isCapacitorNative()) {
    return { stream: null, cancelled: false };
  }
  try {
    const win = window as unknown as {
      showSaveFilePicker?: (opts: { suggestedName: string }) => Promise<{
        createWritable: () => Promise<DiskWritableStream>;
      }>;
    };

    if (typeof win.showSaveFilePicker !== 'function') {
      return { stream: null, cancelled: false };
    }
    const handle = await win.showSaveFilePicker({ suggestedName });
    const stream = await handle.createWritable();
    return { stream, cancelled: false };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { stream: null, cancelled: true };
    }
    // SecurityError inside cross-origin iframe or unsupported platform -> seamlessly fall back to Blob
    return { stream: null, cancelled: false };
  }
}

const BUFFER_HIGH_WATERMARK = 1024 * 1024; // 1 MB
const BUFFER_LOW_THRESHOLD = 256 * 1024; // 256 KB
const DATA_CHANNEL_HEARTBEAT_MS = 2_000;

export interface SignalSocketLike {
  readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent<string>) => void) | null;
  onerror: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  send(raw: string): void;
  close(code?: number, reason?: string): void;
}

const SHORT_SHARE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
const FIREBASE_ROOM_TTL_MS = 30 * 60 * 1000;

function randomShareId(length = 6): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let id = '';
  for (let i = 0; i < length; i++) {
    id += SHORT_SHARE_ALPHABET[bytes[i] % SHORT_SHARE_ALPHABET.length];
  }
  return id;
}

function randomHexToken(byteLen = 24): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLen));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function firebaseBase(): string {
  const base = getActiveFirebaseSignalBaseUrl();
  if (!base) {
    throw new Error('Firebase Realtime Database signaling URL is not configured.');
  }
  return base.replace(/\/+$/, '');
}

export interface FirebaseShareCreatePayload {
  shareType: GlobalShareType;
  name: string;
  mimeType: string;
  size: number;
  fileCount: number;
  chunkSizeBytes: number;
  totalChunks: number;
  sha256: string;
  expiresInMinutes: number | null;
  maxDownloads: number;
  passphraseProtected: boolean;
  passwordOnly?: boolean;
  pbkdf2Iterations?: number;
  pbkdf2SaltBase64?: string;
  wrappedKeyBase64?: string;
  wrapIvBase64?: string;
  encryptedManifestBase64?: string;
  manifestIvBase64?: string;
}

export async function createFirebaseShareRoom(
  payload: FirebaseShareCreatePayload
): Promise<{ shareId: string; deleteToken: string; expiresAt: number | null }> {
  const base = firebaseBase();
  const shareId = randomShareId(6);
  const deleteToken = randomHexToken(24);
  const now = Date.now();
  const expiresAt =
    typeof payload.expiresInMinutes === 'number' && payload.expiresInMinutes > 0
      ? now + payload.expiresInMinutes * 60_000
      : now + FIREBASE_ROOM_TTL_MS;

  const record = {
    shareId,
    deleteToken,
    shareType: payload.shareType,
    name: payload.name,
    mimeType: payload.mimeType,
    size: payload.size,
    fileCount: payload.fileCount,
    chunkSizeBytes: payload.chunkSizeBytes,
    totalChunks: payload.totalChunks,
    sha256: payload.sha256,
    cipher:
      payload.shareType === 'folder'
        ? 'AES-256-GCM + PBKDF2-600k + WebRTC DTLS'
        : 'AES-256-GCM + PBKDF2-600k + WebRTC DTLS',
    transport: 'webrtc-p2p',
    passphraseProtected: payload.passphraseProtected,
    passwordOnly: true,
    pbkdf2Iterations: payload.pbkdf2Iterations ?? 600_000,
    pbkdf2SaltBase64: payload.pbkdf2SaltBase64 ?? null,
    wrappedKeyBase64: payload.wrappedKeyBase64 ?? null,
    wrapIvBase64: payload.wrapIvBase64 ?? null,
    encryptedManifestBase64: payload.encryptedManifestBase64 ?? null,
    manifestIvBase64: payload.manifestIvBase64 ?? null,
    maxDownloads: payload.maxDownloads,
    downloadCount: 0,
    createdAt: now,
    expiresAt,
    hostOnline: false,
  };

  const res = await fetch(`${base}/vela_shares/${encodeURIComponent(shareId)}.json`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(record),
  });
  if (!res.ok) {
    throw new Error(`Firebase RTDB signaling create failed (HTTP ${res.status}).`);
  }
  return { shareId, deleteToken, expiresAt };
}

export async function fetchFirebaseShareMeta(shareId: string): Promise<GlobalSharePublicMeta> {
  const base = firebaseBase();
  const res = await fetch(`${base}/vela_shares/${encodeURIComponent(shareId)}.json`, {
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(`Firebase RTDB lookup failed (HTTP ${res.status}).`);
  }
  const data = (await res.json()) as Record<string, unknown> | null;
  if (!data || typeof data !== 'object') {
    throw new Error('This direct P2P share link has expired, been revoked, or reached its download limit.');
  }
  const expiresAt = typeof data.expiresAt === 'number' ? data.expiresAt : null;
  const maxDownloads = typeof data.maxDownloads === 'number' ? data.maxDownloads : 0;
  const downloadCount = typeof data.downloadCount === 'number' ? data.downloadCount : 0;
  if ((expiresAt !== null && Date.now() > expiresAt) || (maxDownloads > 0 && downloadCount >= maxDownloads)) {
    throw new Error('This direct P2P share link has expired or reached its maximum downloads.');
  }
  const peersObj = (data.peers && typeof data.peers === 'object' ? data.peers : {}) as Record<string, unknown>;
  return {
    shareId: String(data.shareId || shareId),
    shareType: data.shareType === 'folder' ? 'folder' : 'file',
    name: String(data.name || 'shared-file'),
    size: Number(data.size || 0),
    fileCount: Number(data.fileCount || 1),
    mimeType: String(data.mimeType || 'application/octet-stream'),
    chunkSizeBytes: Number(data.chunkSizeBytes || P2P_CHUNK_SIZE_BYTES),
    totalChunks: Number(data.totalChunks || 1),
    sha256: String(data.sha256 || ''),
    cipher: String(data.cipher || 'AES-256-GCM + WebRTC DTLS'),
    transport: 'webrtc-p2p',
    senderOnline: Boolean(data.hostOnline),
    activePeers: Object.keys(peersObj).length,
    passphraseProtected: Boolean(data.passphraseProtected),
    passwordOnly: true,
    pbkdf2Iterations: typeof data.pbkdf2Iterations === 'number' ? data.pbkdf2Iterations : 600_000,
    pbkdf2SaltBase64: typeof data.pbkdf2SaltBase64 === 'string' ? data.pbkdf2SaltBase64 : null,
    wrappedKeyBase64: typeof data.wrappedKeyBase64 === 'string' ? data.wrappedKeyBase64 : null,
    wrapIvBase64: typeof data.wrapIvBase64 === 'string' ? data.wrapIvBase64 : null,
    encryptedManifestBase64:
      typeof data.encryptedManifestBase64 === 'string' ? data.encryptedManifestBase64 : null,
    manifestIvBase64: typeof data.manifestIvBase64 === 'string' ? data.manifestIvBase64 : null,
    maxDownloads,
    downloadCount,
    createdAt: Number(data.createdAt || Date.now()),
    expiresAt,
  };
}

export async function recordFirebaseShareDownload(
  shareId: string
): Promise<{ downloadCount: number; burned: boolean }> {
  const base = firebaseBase();
  const url = `${base}/vela_shares/${encodeURIComponent(shareId)}.json`;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) return { downloadCount: 0, burned: false };
  const data = (await res.json()) as { downloadCount?: number; maxDownloads?: number } | null;
  if (!data) return { downloadCount: 0, burned: true };
  const nextCount = (Number(data.downloadCount) || 0) + 1;
  const maxDownloads = Number(data.maxDownloads) || 0;
  const burned = maxDownloads > 0 && nextCount >= maxDownloads;
  if (burned) {
    await fetch(url, { method: 'DELETE' }).catch(() => {});
  } else {
    await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ downloadCount: nextCount }),
    }).catch(() => {});
  }
  return { downloadCount: nextCount, burned };
}

export async function deleteFirebaseShareRoom(shareId: string): Promise<void> {
  const base = firebaseBase();
  await fetch(`${base}/vela_shares/${encodeURIComponent(shareId)}.json`, {
    method: 'DELETE',
  }).catch(() => {});
}

class PollingSignalSocket implements SignalSocketLike {
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  private readonly shareId: string;
  private readonly role: 'host' | 'peer';
  private readonly hostToken: string;
  private peerId = '';
  private cursor = 0;
  private closed = false;
  private failures = 0;
  private lastError = '';
  private pollTimer: number | null = null;
  private sendQueue: Promise<void> = Promise.resolve();

  constructor(shareId: string, role: 'host' | 'peer', hostToken = '') {
    this.shareId = shareId;
    this.role = role;
    this.hostToken = hostToken;
    window.setTimeout(() => {
      if (this.closed) return;
      this.readyState = 1;
      this.onopen?.(new Event('open'));
      void this.poll();
    }, 0);
  }

  send(raw: string): void {
    if (this.closed || this.readyState !== 1) return;
    this.sendQueue = this.sendQueue
      .then(async () => {
        const payload = JSON.parse(raw) as Record<string, unknown>;
        const response = await fetch(this.endpoint(), {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify(payload),
          cache: 'no-store',
        });
        const result = (await response.json()) as {
          response?: Record<string, unknown>;
          peerId?: string;
          message?: string;
        };
        if (!response.ok) throw new Error(result.message || `Signaling failed (HTTP ${response.status}).`);
        if (typeof result.peerId === 'string') this.peerId = result.peerId;
        if (result.response) this.dispatch(result.response);
        this.failures = 0;
      })
      .catch((error: unknown) =>
        this.notifyFailure(error instanceof Error ? error.message : 'Signaling request failed.')
      );
  }

  close(code = 1000, reason = 'closed'): void {
    if (this.closed) return;
    if (this.role === 'peer' && this.peerId) this.sendSignalCleanup('peer:leave');
    if (this.role === 'host') this.sendSignalCleanup('host:unregister');
    this.closed = true;
    this.readyState = 3;
    if (this.pollTimer !== null) window.clearTimeout(this.pollTimer);
    this.onclose?.(new CloseEvent('close', { code, reason }));
  }

  private endpoint(): string {
    return apiUrl(`/api/signal/${encodeURIComponent(this.shareId)}`);
  }

  private headers(): HeadersInit {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.role === 'host') headers['X-Host-Token'] = this.hostToken;
    if (this.role === 'peer' && this.peerId) headers['X-Peer-Id'] = this.peerId;
    return headers;
  }

  private sendSignalCleanup(type: string): void {
    void fetch(this.endpoint(), {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ type }),
      keepalive: true,
    }).catch(() => {});
  }

  private async poll(): Promise<void> {
    if (this.closed) return;
    try {
      const url = `${this.endpoint()}?since=${this.cursor}`;
      const response = await fetch(url, { headers: this.headers(), cache: 'no-store' });
      const result = (await response.json()) as {
        events?: Array<{ id: number; payload: Record<string, unknown> }>;
        cursor?: number;
        message?: string;
      };
      if (!response.ok) throw new Error(result.message || `Signaling failed (HTTP ${response.status}).`);
      for (const event of result.events || []) {
        this.cursor = Math.max(this.cursor, Number(event.id) || 0);
        this.dispatch(event.payload);
      }
      this.cursor = Math.max(this.cursor, Number(result.cursor) || 0);
      this.failures = 0;
    } catch (error) {
      this.notifyFailure(error instanceof Error ? error.message : 'Signaling poll failed.');
    } finally {
      if (!this.closed) this.pollTimer = window.setTimeout(() => void this.poll(), 300);
    }
  }

  private notifyFailure(message: string): void {
    this.lastError = message;
    this.failures += 1;
    if (this.failures >= 4) {
      this.onerror?.(new Event('error'));
      this.dispatch({ type: 'signal:error', message: this.lastError });
      this.close(1011, this.lastError.slice(0, 120));
    }
  }

  private dispatch(payload: Record<string, unknown>): void {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(payload) }));
  }
}

class FirebaseRtdbSignalSocket implements SignalSocketLike {
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  private readonly shareId: string;
  private readonly role: 'host' | 'peer';
  private peerId = '';
  private closed = false;
  private pollTimer: number | null = null;
  private sendQueue: Promise<void> = Promise.resolve();
  private failures = 0;

  private readonly seenPeers = new Set<string>();
  private readonly seenAnswers = new Map<string, string>();
  private readonly seenPeerIce = new Set<string>();
  private readonly seenIceRestarts = new Map<string, number>();
  private seenOfferSdp = '';
  private readonly seenHostIce = new Set<string>();

  constructor(shareId: string, role: 'host' | 'peer') {
    this.shareId = shareId;
    this.role = role;
    window.setTimeout(() => {
      if (this.closed) return;
      this.readyState = 1;
      this.onopen?.(new Event('open'));
      void this.poll();
    }, 0);
  }

  send(raw: string): void {
    if (this.closed || this.readyState !== 1) return;
    this.sendQueue = this.sendQueue
      .then(async () => {
        const base = firebaseBase();
        const msg = JSON.parse(raw) as Record<string, unknown>;
        const type = String(msg.type || '');
        const sharePath = `${base}/vela_shares/${encodeURIComponent(this.shareId)}`;

        if (this.role === 'host' && type === 'host:register') {
          const res = await fetch(`${sharePath}.json`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ hostOnline: true, updatedAt: Date.now() }),
          });
          if (!res.ok) throw new Error(`Firebase host register failed (HTTP ${res.status}).`);
          this.dispatch({ type: 'host:registered', shareId: this.shareId });
          this.failures = 0;
          return;
        }

        if (this.role === 'peer' && type === 'peer:join') {
          this.peerId = crypto.randomUUID();
          const res = await fetch(
            `${sharePath}/peers/${encodeURIComponent(this.peerId)}.json`,
            {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ joinedAt: Date.now() }),
            }
          );
          if (!res.ok) throw new Error(`Firebase peer join failed (HTTP ${res.status}).`);
          this.dispatch({
            type: 'peer:welcome',
            shareId: this.shareId,
            peerId: this.peerId,
            senderOnline: true,
          });
          this.dispatch({ type: 'host:online', shareId: this.shareId });
          this.failures = 0;
          return;
        }

        if (this.role === 'host' && type === 'signal:offer') {
          const targetPeer = String(msg.peerId || '');
          if (!targetPeer) return;
          await fetch(
            `${sharePath}/peers/${encodeURIComponent(targetPeer)}/offer.json`,
            {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(msg.sdp),
            }
          );
          this.failures = 0;
          return;
        }

        if (this.role === 'peer' && type === 'signal:answer') {
          if (!this.peerId) return;
          await fetch(
            `${sharePath}/peers/${encodeURIComponent(this.peerId)}/answer.json`,
            {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(msg.sdp),
            }
          );
          this.failures = 0;
          return;
        }

        if (type === 'signal:ice') {
          const targetPeer = this.role === 'host' ? String(msg.peerId || '') : this.peerId;
          if (!targetPeer) return;
          const bucket = this.role === 'host' ? 'hostIce' : 'peerIce';
          await fetch(
            `${sharePath}/peers/${encodeURIComponent(targetPeer)}/${bucket}.json`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(msg.candidate),
            }
          );
          this.failures = 0;
          return;
        }

        if (this.role === 'peer' && type === 'signal:ice-restart' && this.peerId) {
          await fetch(
            `${sharePath}/peers/${encodeURIComponent(this.peerId)}/iceRestartAt.json`,
            {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(Date.now()),
            }
          );
          this.failures = 0;
        }
      })
      .catch((error: unknown) => {
        this.failures += 1;
        if (this.failures >= 4) {
          const message = error instanceof Error ? error.message : 'Firebase signaling failed.';
          this.onerror?.(new Event('error'));
          this.dispatch({ type: 'signal:error', message });
          this.close(1011, message.slice(0, 120));
        }
      });
  }

  close(code = 1000, reason = 'closed'): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    if (this.pollTimer !== null) window.clearTimeout(this.pollTimer);
    try {
      const base = firebaseBase();
      const sharePath = `${base}/vela_shares/${encodeURIComponent(this.shareId)}`;
      if (this.role === 'peer' && this.peerId) {
        void fetch(`${sharePath}/peers/${encodeURIComponent(this.peerId)}.json`, {
          method: 'DELETE',
          keepalive: true,
        }).catch(() => {});
      } else if (this.role === 'host') {
        void fetch(`${sharePath}.json`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hostOnline: false }),
          keepalive: true,
        }).catch(() => {});
      }
    } catch {
      // ignore cleanup error
    }
    this.onclose?.(new CloseEvent('close', { code, reason }));
  }

  private async poll(): Promise<void> {
    if (this.closed) return;
    try {
      const base = firebaseBase();
      const sharePath = `${base}/vela_shares/${encodeURIComponent(this.shareId)}`;
      if (this.role === 'host') {
        const res = await fetch(`${sharePath}/peers.json`, { cache: 'no-store' });
        if (res.ok) {
          const peers = (await res.json()) as Record<string, Record<string, unknown>> | null;
          if (peers && typeof peers === 'object') {
            for (const [pid, data] of Object.entries(peers)) {
              if (!data || typeof data !== 'object') continue;
              if (!this.seenPeers.has(pid)) {
                this.seenPeers.add(pid);
                this.dispatch({ type: 'peer:joined', shareId: this.shareId, peerId: pid });
              }
              if (data.answer && typeof data.answer === 'object') {
                const ansKey = JSON.stringify(data.answer);
                if (this.seenAnswers.get(pid) !== ansKey) {
                  this.seenAnswers.set(pid, ansKey);
                  this.dispatch({
                    type: 'signal:answer',
                    shareId: this.shareId,
                    peerId: pid,
                    sdp: data.answer,
                  });
                }
              }
              if (data.peerIce && typeof data.peerIce === 'object') {
                for (const [iceKey, cand] of Object.entries(data.peerIce as Record<string, unknown>)) {
                  const fullKey = `${pid}:${iceKey}`;
                  if (!this.seenPeerIce.has(fullKey) && cand && typeof cand === 'object') {
                    this.seenPeerIce.add(fullKey);
                    this.dispatch({
                      type: 'signal:ice',
                      shareId: this.shareId,
                      peerId: pid,
                      candidate: cand,
                    });
                  }
                }
              }
              if (typeof data.iceRestartAt === 'number') {
                const prev = this.seenIceRestarts.get(pid) ?? 0;
                if (data.iceRestartAt > prev) {
                  this.seenIceRestarts.set(pid, data.iceRestartAt);
                  this.dispatch({ type: 'signal:ice-restart', shareId: this.shareId, peerId: pid });
                }
              }
            }
          }
        }
      } else if (this.peerId) {
        const res = await fetch(
          `${sharePath}/peers/${encodeURIComponent(this.peerId)}.json`,
          { cache: 'no-store' }
        );
        if (res.ok) {
          const data = (await res.json()) as Record<string, unknown> | null;
          if (data && typeof data === 'object') {
            if (data.offer && typeof data.offer === 'object') {
              const offerKey = JSON.stringify(data.offer);
              if (offerKey !== this.seenOfferSdp) {
                this.seenOfferSdp = offerKey;
                this.dispatch({
                  type: 'signal:offer',
                  shareId: this.shareId,
                  peerId: this.peerId,
                  sdp: data.offer,
                });
              }
            }
            if (data.hostIce && typeof data.hostIce === 'object') {
              for (const [iceKey, cand] of Object.entries(data.hostIce as Record<string, unknown>)) {
                if (!this.seenHostIce.has(iceKey) && cand && typeof cand === 'object') {
                  this.seenHostIce.add(iceKey);
                  this.dispatch({
                    type: 'signal:ice',
                    shareId: this.shareId,
                    peerId: this.peerId,
                    candidate: cand,
                  });
                }
              }
            }
          }
        }
      }
      this.failures = 0;
    } catch (error) {
      this.failures += 1;
      if (this.failures >= 5) {
        const message = error instanceof Error ? error.message : 'Firebase signaling poll failed.';
        this.onerror?.(new Event('error'));
        this.dispatch({ type: 'signal:error', message });
        this.close(1011, message.slice(0, 120));
      }
    } finally {
      if (!this.closed) this.pollTimer = window.setTimeout(() => void this.poll(), 450);
    }
  }

  private dispatch(payload: Record<string, unknown>): void {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(payload) }));
  }
}

class HybridNodeSignalSocket implements SignalSocketLike {
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  private active: SignalSocketLike | null = null;
  private ws: WebSocket | null = null;
  private closed = false;
  private switchedToPolling = false;
  private readonly shareId: string;
  private readonly role: 'host' | 'peer';
  private readonly hostToken: string;

  constructor(shareId: string, role: 'host' | 'peer', hostToken = '') {
    this.shareId = shareId;
    this.role = role;
    this.hostToken = hostToken;
    this.connectWs();
  }

  private connectWs(): void {
    try {
      const ws = new WebSocket(wsUrl('/ws/signal'));
      this.ws = ws;
      let opened = false;
      const fallbackTimer = window.setTimeout(() => {
        if (!opened && !this.closed) {
          this.fallbackToPolling();
        }
      }, 2200);

      ws.onopen = (ev) => {
        opened = true;
        window.clearTimeout(fallbackTimer);
        if (this.closed || this.switchedToPolling) {
          ws.close();
          return;
        }
        this.readyState = 1;
        this.active = ws;
        this.onopen?.(ev);
      };

      ws.onmessage = (ev) => {
        if (!this.closed && !this.switchedToPolling) {
          this.onmessage?.(ev as MessageEvent<string>);
        }
      };

      ws.onerror = () => {
        window.clearTimeout(fallbackTimer);
        if (!opened && !this.closed) {
          this.fallbackToPolling();
        } else if (!this.switchedToPolling) {
          this.onerror?.(new Event('error'));
        }
      };

      ws.onclose = (ev) => {
        window.clearTimeout(fallbackTimer);
        if (!opened && !this.closed) {
          this.fallbackToPolling();
          return;
        }
        if (!this.switchedToPolling && !this.closed) {
          this.readyState = 3;
          this.onclose?.(ev);
        }
      };
    } catch {
      this.fallbackToPolling();
    }
  }

  private fallbackToPolling(): void {
    if (this.switchedToPolling || this.closed) return;
    this.switchedToPolling = true;
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
    const poller = new PollingSignalSocket(this.shareId, this.role, this.hostToken);
    this.active = poller;
    poller.onopen = (ev) => {
      if (this.closed) return;
      this.readyState = 1;
      this.onopen?.(ev);
    };
    poller.onmessage = (ev) => this.onmessage?.(ev);
    poller.onerror = (ev) => this.onerror?.(ev);
    poller.onclose = (ev) => {
      this.readyState = 3;
      this.onclose?.(ev);
    };
  }

  send(raw: string): void {
    if (this.closed || this.readyState !== 1 || !this.active) return;
    this.active.send(raw);
  }

  close(code = 1000, reason = 'closed'): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    try {
      this.active?.close(code, reason);
    } catch {
      // ignore
    }
    this.active = null;
  }
}

export async function createMqttShareRoom(
  payload: FirebaseShareCreatePayload
): Promise<{ shareId: string; deleteToken: string; expiresAt: number | null }> {
  const shareId = randomShareId(6);
  const deleteToken = randomHexToken(24);
  const now = Date.now();
  const expiresAt =
    typeof payload.expiresInMinutes === 'number' && payload.expiresInMinutes > 0
      ? now + payload.expiresInMinutes * 60_000
      : now + FIREBASE_ROOM_TTL_MS;

  const meta: GlobalSharePublicMeta = {
    shareId,
    shareType: payload.shareType,
    name: payload.name,
    size: payload.size,
    fileCount: payload.fileCount,
    mimeType: payload.mimeType,
    chunkSizeBytes: payload.chunkSizeBytes,
    totalChunks: payload.totalChunks,
    sha256: payload.sha256,
    cipher: 'AES-256-GCM + PBKDF2-600k + WebRTC DTLS',
    transport: 'webrtc-p2p',
    senderOnline: true,
    activePeers: 0,
    passphraseProtected: payload.passphraseProtected,
    passwordOnly: true,
    pbkdf2Iterations: payload.pbkdf2Iterations ?? 600_000,
    pbkdf2SaltBase64: payload.pbkdf2SaltBase64 ?? null,
    wrappedKeyBase64: payload.wrappedKeyBase64 ?? null,
    wrapIvBase64: payload.wrapIvBase64 ?? null,
    encryptedManifestBase64: payload.encryptedManifestBase64 ?? null,
    manifestIvBase64: payload.manifestIvBase64 ?? null,
    maxDownloads: payload.maxDownloads,
    downloadCount: 0,
    createdAt: now,
    expiresAt,
  };

  const handle = await publishMqttShareMeta(meta);
  handle.close();
  return { shareId, deleteToken, expiresAt };
}

class MqttSignalSocket implements SignalSocketLike {
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  private readonly shareId: string;
  private readonly role: 'host' | 'peer';
  private readonly aesKey?: CryptoKey;
  private peerId = '';
  private closed = false;
  private conn: MqttConnection | null = null;
  private sendChain: Promise<void> = Promise.resolve();

  constructor(shareId: string, role: 'host' | 'peer', aesKey?: CryptoKey) {
    this.shareId = shareId;
    this.role = role;
    this.aesKey = aesKey;
    const topic = mqttSignalTopic(shareId);

    this.conn = connectMqttBroker({
      onReady: (c) => {
        if (this.closed) {
          c.close();
          return;
        }
        c.subscribe(topic);
        this.readyState = 1;
        this.onopen?.(new Event('open'));
      },
      onMessage: (msgTopic, rawPayload) => {
        if (this.closed || msgTopic !== topic) return;
        void decryptMqttPayload(this.aesKey, rawPayload).then((msg) => {
          if (this.closed || !msg) return;
          if (msg.fromRole === this.role) return;
          if (this.role === 'peer' && msg.peerId && msg.peerId !== this.peerId) return;
          this.dispatch(msg);
        });
      },
      onError: (err) => {
        if (this.closed) return;
        this.onerror?.(new Event('error'));
        this.dispatch({ type: 'signal:error', message: err.message });
      },
      onClose: () => {
        if (!this.closed) {
          this.closed = true;
          this.readyState = 3;
          this.onclose?.(new CloseEvent('close', { code: 1000, reason: 'mqtt-closed' }));
        }
      },
    });
  }

  send(raw: string): void {
    if (this.closed || this.readyState !== 1 || !this.conn) return;
    this.sendChain = this.sendChain.then(async () => {
      if (this.closed || !this.conn) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = String(msg.type || '');
      if (this.role === 'host' && type === 'host:register') {
        this.dispatch({ type: 'host:registered', shareId: this.shareId });
        return;
      }
      if (this.role === 'peer' && type === 'peer:join') {
        this.peerId = crypto.randomUUID();
        this.dispatch({
          type: 'peer:welcome',
          shareId: this.shareId,
          peerId: this.peerId,
          senderOnline: true,
        });
        const encryptedJoin = await encryptMqttPayload(this.aesKey, {
          type: 'peer:joined',
          shareId: this.shareId,
          peerId: this.peerId,
          fromRole: this.role,
        });
        this.conn.publish(mqttSignalTopic(this.shareId), encryptedJoin, false);
        return;
      }
      const outbound = {
        ...msg,
        fromRole: this.role,
        peerId: msg.peerId || this.peerId,
      };
      const encrypted = await encryptMqttPayload(this.aesKey, outbound);
      this.conn.publish(mqttSignalTopic(this.shareId), encrypted, false);
    });
  }

  close(code = 1000, reason = 'closed'): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    try {
      this.conn?.close();
    } catch {
      // ignore
    }
    this.conn = null;
    this.onclose?.(new CloseEvent('close', { code, reason }));
  }

  private dispatch(payload: Record<string, unknown>): void {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(payload) }));
  }
}

function createSignalSocket(
  shareId: string,
  role: 'host' | 'peer',
  hostToken = '',
  aesKey?: CryptoKey
): SignalSocketLike {
  const mode = getActiveSignalingMode();
  if (mode === 'firebase') {
    return new FirebaseRtdbSignalSocket(shareId, role);
  }
  if (mode === 'mqtt') {
    return new MqttSignalSocket(shareId, role, aesKey);
  }
  return new HybridNodeSignalSocket(shareId, role, hostToken);
}

async function encryptP2PFrame(
  aesKey: CryptoKey,
  chunkIndex: number,
  plainBuffer: ArrayBuffer
): Promise<ArrayBuffer> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plainBuffer);
  const cipherBytes = new Uint8Array(ciphertext);

  const frame = new ArrayBuffer(4 + 12 + cipherBytes.byteLength);
  const view = new DataView(frame);
  view.setUint32(0, chunkIndex, false);
  const out = new Uint8Array(frame);
  out.set(iv, 4);
  out.set(cipherBytes, 16);
  return frame;
}

async function decryptP2PFrame(
  aesKey: CryptoKey,
  frame: ArrayBuffer
): Promise<{ chunkIndex: number; plaintext: ArrayBuffer }> {
  if (frame.byteLength <= 16) {
    throw new Error('Malformed encrypted P2P chunk frame.');
  }
  const view = new DataView(frame);
  const chunkIndex = view.getUint32(0, false);
  const iv = new Uint8Array(frame, 4, 12);
  const ciphertext = frame.slice(16);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ciphertext);
  return { chunkIndex, plaintext };
}

function waitForBufferDrain(channel: RTCDataChannel, nextFrameBytes = 0): Promise<void> {
  channel.bufferedAmountLowThreshold = BUFFER_LOW_THRESHOLD;
  if (channel.readyState !== 'open') {
    return Promise.reject(new Error('Peer data channel closed during transfer.'));
  }
  if (channel.bufferedAmount + nextFrameBytes <= BUFFER_HIGH_WATERMARK) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    let safetyTimer: number | null = null;
    const onLow = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error('Peer connection closed while streaming.'));
    };
    const cleanup = () => {
      if (safetyTimer !== null) {
        window.clearInterval(safetyTimer);
        safetyTimer = null;
      }
      channel.removeEventListener('bufferedamountlow', onLow);
      channel.removeEventListener('close', onClose);
      channel.removeEventListener('error', onClose);
    };
    channel.addEventListener('bufferedamountlow', onLow);
    channel.addEventListener('close', onClose);
    channel.addEventListener('error', onClose);
    if (channel.bufferedAmount <= BUFFER_LOW_THRESHOLD) {
      cleanup();
      resolve();
      return;
    }
    safetyTimer = window.setInterval(() => {
      if (channel.readyState !== 'open') {
        onClose();
      } else if (channel.bufferedAmount <= BUFFER_LOW_THRESHOLD) {
        onLow();
      }
    }, 100);
  });
}

function enableDataChannelHeartbeat(channel: RTCDataChannel): void {
  channel.bufferedAmountLowThreshold = BUFFER_LOW_THRESHOLD;
  let intervalId: number | null = null;
  const stop = () => {
    if (intervalId !== null) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
    channel.removeEventListener('open', start);
    channel.removeEventListener('close', stop);
  };
  const start = () => {
    if (intervalId !== null) return;
    intervalId = window.setInterval(() => {
      if (channel.readyState === 'open') {
        channel.send(JSON.stringify({ type: 'ping', sentAt: Date.now() }));
      }
    }, DATA_CHANNEL_HEARTBEAT_MS);
  };
  channel.addEventListener('message', (event: MessageEvent) => {
    if (typeof event.data !== 'string') return;
    try {
      const message = JSON.parse(event.data) as { type?: string };
      if (message.type === 'ping' && channel.readyState === 'open') {
        channel.send(JSON.stringify({ type: 'pong' }));
      }
    } catch {
      // Other data-channel messages are handled by the transfer protocol.
    }
  });
  channel.addEventListener('open', start);
  channel.addEventListener('close', stop);
  if (channel.readyState === 'open') start();
}

export interface HostFileEntry {
  id: string;
  file: File;
  relativePath: string;
  sha256: string;
}

export interface P2PHostCallbacks {
  onStatusChange: (update: {
    seedingState: P2PSeedingState;
    activePeers: number;
    liveProgress: number;
    liveSpeedMBps: number;
    liveFileName: string | null;
  }) => void;
  onDownloadRecorded?: (downloadCount: number, burned: boolean) => void;
  onClosedByServer?: (reason: string) => void;
}

interface HostPeerSlot {
  peerId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel;
  pendingIce: RTCIceCandidateInit[];
  remoteDescSet: boolean;
  cancelled: boolean;
  iceRestartAttempted: boolean;
  iceRestartTimer: number | null;
  completedAck: boolean;
  awaitingCompletionAck: boolean;
  ackTimer: number | null;
  sendQueue: Promise<void>;
}

/**
 * Direct WebRTC P2P Seeder running on the sender's device.
 * Supports single files and multi-file folders of any size (no size limit):
 * - For single files: streams immediately on DataChannel open using O(1) memory slices.
 * - For folders: serves any specific file(s) requested on demand by the receiver over one open WebRTC tunnel.
 * Zero file bytes ever touch the server.
 */
export class P2PShareHost {
  private readonly shareId: string;
  private readonly hostToken: string;
  private readonly shareType: GlobalShareType;
  private readonly filesById: Map<string, HostFileEntry>;
  private readonly singleFileEntry: HostFileEntry | null;
  private readonly aesKey: CryptoKey;
  private readonly callbacks: P2PHostCallbacks;

  private ws: SignalSocketLike | null = null;
  private peers = new Map<string, HostPeerSlot>();
  private destroyed = false;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private seedingState: P2PSeedingState = 'connecting';
  private liveProgress = 0;
  private liveSpeedMBps = 0;
  private liveFileName: string | null = null;

  constructor(params: {
    shareId: string;
    hostToken: string;
    shareType: GlobalShareType;
    file?: File;
    sha256?: string;
    folderEntries?: HostFileEntry[];
    aesKey: CryptoKey;
    callbacks: P2PHostCallbacks;
  }) {
    this.shareId = params.shareId;
    this.hostToken = params.hostToken;
    this.shareType = params.shareType;
    this.aesKey = params.aesKey;
    this.callbacks = params.callbacks;
    this.filesById = new Map();

    if (params.shareType === 'folder' && params.folderEntries) {
      for (const entry of params.folderEntries) {
        this.filesById.set(entry.id, entry);
      }
      this.singleFileEntry = null;
    } else if (params.file) {
      const single: HostFileEntry = {
        id: 'single',
        file: params.file,
        relativePath: params.file.name,
        sha256: params.sha256 || 'stream-gcm-verified',
      };
      this.singleFileEntry = single;
      this.filesById.set(single.id, single);
    } else {
      this.singleFileEntry = null;
    }

    this.onVisibilityChange = () => {
      if (this.destroyed || typeof document === 'undefined' || document.visibilityState !== 'visible') {
        return;
      }
      for (const slot of this.peers.values()) {
        if (
          slot.remoteDescSet &&
          !slot.cancelled &&
          (slot.pc.iceConnectionState === 'disconnected' ||
            slot.pc.iceConnectionState === 'failed' ||
            slot.pc.iceConnectionState === 'checking')
        ) {
          slot.iceRestartAttempted = false;
          void this.restartPeerIce(slot);
        }
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }

    this.connectSignaling();
  }

  private readonly onVisibilityChange: () => void;

  private emitStatus(): void {
    if (this.destroyed) return;
    this.callbacks.onStatusChange({
      seedingState: this.seedingState,
      activePeers: this.peers.size,
      liveProgress: this.liveProgress,
      liveSpeedMBps: this.liveSpeedMBps,
      liveFileName: this.liveFileName,
    });
  }

  private sendSignal(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private connectSignaling(): void {
    if (this.destroyed) return;
    if (!hasConfiguredSignaling()) {
      this.seedingState = 'offline';
      this.emitStatus();
      return;
    }

    this.seedingState = 'connecting';
    this.emitStatus();

    const ws = createSignalSocket(this.shareId, 'host', this.hostToken, this.aesKey);
    this.ws = ws;

    ws.onopen = () => {
      if (this.destroyed) {
        ws.close();
        return;
      }
      this.reconnectAttempts = 0;
      this.sendSignal({
        type: 'host:register',
        shareId: this.shareId,
        hostToken: this.hostToken,
      });
    };

    ws.onmessage = (event) => {
      if (this.destroyed || typeof event.data !== 'string') return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      const type = String(msg.type || '');

      if (type === 'host:registered') {
        this.seedingState = this.peers.size > 0 ? 'transferring' : 'seeding';
        this.emitStatus();
        return;
      }

      if (type === 'peer:joined') {
        const peerId = String(msg.peerId || '');
        if (peerId) {
          void this.handlePeerJoined(peerId);
        }
        return;
      }

      if (type === 'signal:answer') {
        const peerId = String(msg.peerId || '');
        const slot = this.peers.get(peerId);
        if (slot && msg.sdp) {
          void this.applyRemoteAnswer(slot, msg.sdp as RTCSessionDescriptionInit);
        }
        return;
      }

      if (type === 'signal:ice') {
        const peerId = String(msg.peerId || '');
        const slot = this.peers.get(peerId);
        if (slot && msg.candidate) {
          void this.addRemoteIce(slot, msg.candidate as RTCIceCandidateInit);
        }
        return;
      }

      if (type === 'signal:ice-restart') {
        const peerId = String(msg.peerId || '');
        const slot = this.peers.get(peerId);
        if (slot) void this.restartPeerIce(slot);
        return;
      }

      if (type === 'peer:left') {
        const peerId = String(msg.peerId || '');
        if (peerId) {
          this.cleanupPeer(peerId);
        }
        return;
      }

      if (type === 'share:download-recorded') {
        const count = Number(msg.downloadCount) || 0;
        const burned = Boolean(msg.burned);
        this.callbacks.onDownloadRecorded?.(count, burned);
        return;
      }

      if (type === 'share:closed') {
        const reason = String(msg.reason || 'revoked');
        this.seedingState = 'revoked';
        this.callbacks.onClosedByServer?.(reason);
        this.destroy();
      }
    };

    ws.onclose = () => {
      if (this.destroyed) return;
      this.seedingState = 'offline';
      this.emitStatus();

      if (this.reconnectAttempts < 10) {
        const delayMs = Math.min(8000, 1500 * Math.pow(1.4, this.reconnectAttempts));
        this.reconnectAttempts += 1;
        this.reconnectTimer = window.setTimeout(() => {
          ws.onclose = null;
          ws.onerror = null;
          ws.close(1000, 'reconnecting');
          this.connectSignaling();
        }, delayMs);
      }
    };
  }

  private async handlePeerJoined(peerId: string): Promise<void> {
    if (this.destroyed) return;
    if (this.peers.has(peerId)) {
      this.cleanupPeer(peerId);
    }

    const pc = new RTCPeerConnection({ iceServers: getConfiguredIceServers() });
    const dc = pc.createDataChannel('vela-p2p-file', { ordered: true });
    dc.binaryType = 'arraybuffer';
    enableDataChannelHeartbeat(dc);

    const slot: HostPeerSlot = {
      peerId,
      pc,
      dc,
      pendingIce: [],
      remoteDescSet: false,
      cancelled: false,
      iceRestartAttempted: false,
      iceRestartTimer: null,
      completedAck: false,
      awaitingCompletionAck: false,
      ackTimer: null,
      sendQueue: Promise.resolve(),
    };
    this.peers.set(peerId, slot);
    this.seedingState = 'transferring';
    this.emitStatus();

    pc.onicecandidate = (e) => {
      if (e.candidate && !this.destroyed) {
        this.sendSignal({
          type: 'signal:ice',
          shareId: this.shareId,
          peerId,
          candidate: e.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected' && slot.iceRestartTimer !== null) {
        window.clearTimeout(slot.iceRestartTimer);
        slot.iceRestartTimer = null;
      } else if (pc.connectionState === 'closed') {
        this.cleanupPeer(peerId);
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'disconnected') {
        void this.restartPeerIce(slot);
      }
    };

    dc.onopen = () => {
      if (this.shareType === 'file' && this.singleFileEntry) {
        const entry = this.singleFileEntry;
        slot.sendQueue = slot.sendQueue.then(() => this.streamSingleEntryToPeer(slot, entry, true));
      } else if (this.shareType === 'folder') {
        // Signal readiness to receiver so it can request any specific files it wants from the folder
        if (dc.readyState === 'open') {
          dc.send(JSON.stringify({ type: 'folder-ready', fileCount: this.filesById.size }));
        }
      }
    };

    dc.onmessage = (e) => {
      if (typeof e.data !== 'string') return;
      try {
        const parsed = JSON.parse(e.data) as Record<string, unknown>;
        if (parsed.type === 'ack-complete') {
          if (!slot.awaitingCompletionAck || slot.completedAck) return;
          slot.completedAck = true;
          if (getActiveSignalingMode() === 'firebase') {
            void recordFirebaseShareDownload(this.shareId)
              .then(({ downloadCount, burned }) => {
                this.callbacks.onDownloadRecorded?.(downloadCount, burned);
              })
              .catch(() => {});
          } else if (getActiveSignalingMode() !== 'mqtt') {
            void fetch(apiUrl(`/api/shares/${encodeURIComponent(this.shareId)}/complete`), {
              method: 'POST',
              headers: { 'X-Delete-Token': this.hostToken },
              cache: 'no-store',
            })
              .then(async (response) => {
                if (!response.ok) {
                  throw new Error(`HTTP ${response.status}`);
                }
                const data = (await response.json().catch(() => null)) as {
                  downloadCount?: number;
                  burned?: boolean;
                } | null;
                if (data && typeof data.downloadCount === 'number') {
                  this.callbacks.onDownloadRecorded?.(data.downloadCount, Boolean(data.burned));
                }
              })
              .catch((error: unknown) => {
                console.error(`Could not record completed share ${this.shareId}:`, error);
              });
          }
          this.cleanupPeer(peerId);
          return;
        }
        if (parsed.type === 'request-file' && this.shareType === 'folder') {
          slot.awaitingCompletionAck = false;
          const requestedId = String(parsed.fileId || '').trim();
          const entry = this.filesById.get(requestedId);
          if (!entry) {
            if (dc.readyState === 'open') {
              dc.send(
                JSON.stringify({
                  type: 'file-error',
                  fileId: requestedId,
                  message: 'Requested file is no longer available in this folder share.',
                })
              );
            }
            return;
          }
          slot.sendQueue = slot.sendQueue.then(() =>
            this.streamSingleEntryToPeer(slot, entry, false)
          );
        }
      } catch {
        // ignore malformed control message
      }
    };

    dc.onclose = () => {
      this.cleanupPeer(peerId);
    };

    try {
      await this.createAndSendOffer(slot, false);
    } catch {
      this.cleanupPeer(peerId);
    }
  }

  private async createAndSendOffer(slot: HostPeerSlot, iceRestart: boolean): Promise<void> {
    const offer = await slot.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
    await slot.pc.setLocalDescription(offer);
    this.sendSignal({
      type: 'signal:offer',
      shareId: this.shareId,
      peerId: slot.peerId,
      sdp: slot.pc.localDescription?.toJSON() ?? offer,
    });
  }

  private async restartPeerIce(slot: HostPeerSlot): Promise<void> {
    if (this.destroyed || slot.cancelled || slot.iceRestartAttempted) return;
    slot.iceRestartAttempted = true;
    slot.iceRestartTimer = window.setTimeout(() => {
      slot.iceRestartTimer = null;
      if (slot.pc.iceConnectionState !== 'connected' && slot.pc.iceConnectionState !== 'completed') {
        this.cleanupPeer(slot.peerId);
      }
    }, 10_000);
    try {
      slot.pc.restartIce();
      await this.createAndSendOffer(slot, true);
    } catch {
      this.cleanupPeer(slot.peerId);
    }
  }

  private async applyRemoteAnswer(slot: HostPeerSlot, sdp: RTCSessionDescriptionInit): Promise<void> {
    try {
      await slot.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      slot.remoteDescSet = true;
      for (const candidate of slot.pendingIce) {
        await slot.pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
      }
      slot.pendingIce = [];
    } catch {
      this.cleanupPeer(slot.peerId);
    }
  }

  private async addRemoteIce(slot: HostPeerSlot, candidate: RTCIceCandidateInit): Promise<void> {
    if (!slot.remoteDescSet) {
      slot.pendingIce.push(candidate);
      return;
    }
    await slot.pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
  }

  private async streamSingleEntryToPeer(
    slot: HostPeerSlot,
    entry: HostFileEntry,
    closeAfterAck: boolean
  ): Promise<void> {
    const { dc } = slot;
    const { file } = entry;
    const totalChunks = Math.max(1, Math.ceil(file.size / P2P_CHUNK_SIZE_BYTES));

    try {
      if (this.destroyed || slot.cancelled || dc.readyState !== 'open') return;

      this.seedingState = 'transferring';
      this.liveFileName = entry.relativePath || file.name;
      this.liveProgress = 0;
      this.emitStatus();

      dc.send(
        JSON.stringify({
          type: 'start',
          fileId: entry.id,
          name: file.name,
          relativePath: entry.relativePath,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          totalChunks,
          chunkSizeBytes: P2P_CHUNK_SIZE_BYTES,
          sha256: entry.sha256,
        })
      );

      let bytesSent = 0;
      const startTime = performance.now();
      let lastReportTime = startTime;

      for (let idx = 0; idx < totalChunks; idx++) {
        if (this.destroyed || slot.cancelled || dc.readyState !== 'open') {
          return;
        }

        const byteStart = idx * P2P_CHUNK_SIZE_BYTES;
        const byteEnd = Math.min(file.size, byteStart + P2P_CHUNK_SIZE_BYTES);
        const plainBuffer = await readBlobSlice(file, byteStart, byteEnd);
        const frame = await encryptP2PFrame(this.aesKey, idx, plainBuffer);

        await waitForBufferDrain(dc, frame.byteLength);

        if (this.destroyed || slot.cancelled || dc.readyState !== 'open') {
          return;
        }

        dc.send(frame);
        bytesSent = byteEnd;

        const now = performance.now();
        if (now - lastReportTime >= 110 || idx === totalChunks - 1) {
          const elapsedSec = Math.max(0.02, (now - startTime) / 1000);
          this.liveProgress = Math.min(100, Math.round((bytesSent / Math.max(1, file.size)) * 100));
          this.liveSpeedMBps = Number((bytesSent / (1024 * 1024) / elapsedSec).toFixed(1));
          this.emitStatus();
          lastReportTime = now;
        }
      }

      if (dc.readyState === 'open') {
        dc.send(JSON.stringify({ type: 'eof', fileId: entry.id, totalChunks }));
        slot.awaitingCompletionAck = true;
      }

      if (closeAfterAck) {
        slot.ackTimer = window.setTimeout(() => {
          if (!slot.completedAck) {
            this.cleanupPeer(slot.peerId);
          }
        }, 10_000);
      }
    } catch (err) {
      if (dc.readyState === 'open') {
        try {
          dc.send(
            JSON.stringify({
              type: 'file-error',
              fileId: entry.id,
              message: formatFileReadError(err, file.name),
            })
          );
        } catch {
          // ignore
        }
      }
      this.cleanupPeer(slot.peerId);
    }
  }

  private cleanupPeer(peerId: string): void {
    const slot = this.peers.get(peerId);
    if (!slot) return;
    slot.cancelled = true;
    if (slot.ackTimer !== null) {
      window.clearTimeout(slot.ackTimer);
      slot.ackTimer = null;
    }
    if (slot.iceRestartTimer !== null) {
      window.clearTimeout(slot.iceRestartTimer);
      slot.iceRestartTimer = null;
    }
    this.peers.delete(peerId);
    try {
      slot.dc.close();
    } catch {
      // ignore
    }
    try {
      slot.pc.close();
    } catch {
      // ignore
    }

    if (!this.destroyed) {
      if (this.peers.size === 0) {
        this.seedingState = this.ws?.readyState === WebSocket.OPEN ? 'seeding' : 'offline';
        this.liveProgress = 0;
        this.liveSpeedMBps = 0;
        this.liveFileName = null;
      }
      this.emitStatus();
    }
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const peerId of [...this.peers.keys()]) {
      this.cleanupPeer(peerId);
    }
    if (this.ws) {
      try {
        this.ws.close(1000, 'host-stopped');
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}

export interface P2PDownloadCallbacks {
  onStage: (stage: string) => void;
  onProgress: (info: {
    progress: number;
    receivedBytes: number;
    totalBytes: number;
    speedMBps: number;
    etaSeconds: number | null;
    receivedChunks: number;
    totalChunks: number;
  }) => void;
  onIceState?: (state: string) => void;
}

export interface P2PDownloadResult {
  blob: Blob | null;
  savedToDisk: boolean;
  sha256: string | null;
  averageSpeedMBps: number;
  elapsedMs: number;
}

/**
 * Direct WebRTC P2P Receiver for a single file (no size limit).
 * When writableStream is supplied, writes decrypted chunks directly to disk with O(1) memory.
 */
export function downloadFileViaP2P(params: {
  shareId: string;
  aesKey: CryptoKey;
  expectedName: string;
  expectedMimeType: string;
  expectedSize: number;
  expectedTotalChunks: number;
  expectedSha256: string;
  writableStream?: DiskWritableStream | null;
  signal?: AbortSignal;
  callbacks: P2PDownloadCallbacks;
}): Promise<P2PDownloadResult> {
  return new Promise((resolve, reject) => {
    const {
      shareId,
      aesKey,
      expectedMimeType,
      expectedSize,
      expectedTotalChunks,
      expectedSha256,
      writableStream = null,
      signal,
      callbacks,
    } = params;

    let settled = false;
    let ws: SignalSocketLike | null = null;
    let pc: RTCPeerConnection | null = null;
    let dc: RTCDataChannel | null = null;
    let peerId: string | null = null;
    let remoteDescSet = false;
    let iceRestartRequested = false;
    const pendingIce: RTCIceCandidateInit[] = [];
    let connectTimeout: number | null = null;

    const onVisibilityChange = () => {
      if (
        settled ||
        typeof document === 'undefined' ||
        document.visibilityState !== 'visible' ||
        !pc ||
        !remoteDescSet ||
        !peerId
      ) {
        return;
      }
      if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed') {
        iceRestartRequested = true;
        callbacks.onIceState?.('Resuming after background switch · Restarting ICE…');
        try {
          pc.restartIce();
        } catch {
          // ignore
        }
        sendSignal({ type: 'signal:ice-restart', shareId, peerId });
      }
    };

    const cleanup = () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (connectTimeout !== null) {
        window.clearTimeout(connectTimeout);
        connectTimeout = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      if (dc) {
        try {
          dc.close();
        } catch {
          // ignore
        }
        dc = null;
      }
      if (pc) {
        try {
          pc.close();
        } catch {
          // ignore
        }
        pc = null;
      }
      if (ws) {
        try {
          ws.close(1000, 'done');
        } catch {
          // ignore
        }
        ws = null;
      }
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      if (writableStream?.abort) {
        void writableStream.abort().catch(() => {});
      }
      cleanup();
      reject(new Error(message));
    };

    const succeed = (result: P2PDownloadResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = () => fail('Direct P2P download cancelled.');
    if (signal) {
      if (signal.aborted) {
        fail('Direct P2P download cancelled.');
        return;
      }
      signal.addEventListener('abort', onAbort);
    }

    callbacks.onStage('Connecting to WebRTC signaling broker…');
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    ws = createSignalSocket(shareId, 'peer', '', aesKey);

    const sendSignal = (payload: Record<string, unknown>) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    };

    ws.onopen = () => {
      if (settled) return;
      callbacks.onStage('Locating sender device for direct P2P handshake…');
      sendSignal({ type: 'peer:join', shareId });
    };

    ws.onerror = () => {
      fail('Could not reach WebRTC signaling server.');
    };

    ws.onclose = () => {
      if (!settled && (!dc || dc.readyState !== 'open')) {
        fail('Signaling connection closed before direct P2P link was established.');
      }
    };

    let totalChunks = expectedTotalChunks;
    let totalBytes = expectedSize;
    let receivedBytes = 0;
    let receivedChunks = 0;
    const decryptedChunks: ArrayBuffer[] = [];
    let transferStart = 0;
    let lastProgressReport = 0;
    let processingChain = Promise.resolve();

    const attachDataChannel = (channel: RTCDataChannel) => {
      dc = channel;
      channel.binaryType = 'arraybuffer';
      enableDataChannelHeartbeat(channel);

      channel.onopen = () => {
        if (connectTimeout !== null) {
          window.clearTimeout(connectTimeout);
          connectTimeout = null;
        }
        transferStart = performance.now();
        lastProgressReport = transferStart;
        callbacks.onStage('Direct WebRTC tunnel open · Streaming & decrypting AES-256-GCM…');
        callbacks.onIceState?.('Direct P2P Connected');
      };

      channel.onerror = () => {
        fail('Direct P2P WebRTC data channel error.');
      };

      channel.onclose = () => {
        if (!settled) {
          fail('Sender disconnected before direct P2P transfer finished.');
        }
      };

      channel.onmessage = (evt) => {
        const data = evt.data;
        processingChain = processingChain
          .then(async () => {
            if (settled) return;

            if (typeof data === 'string') {
              let ctrl: Record<string, unknown>;
              try {
                ctrl = JSON.parse(data);
              } catch {
                return;
              }

              if (ctrl.type === 'file-error') {
                fail(String(ctrl.message || 'Sender could not read the shared file.'));
                return;
              }

              if (ctrl.type === 'start') {
                if (typeof ctrl.totalChunks === 'number' && ctrl.totalChunks > 0) {
                  totalChunks = ctrl.totalChunks;
                }
                if (typeof ctrl.size === 'number' && ctrl.size > 0) {
                  totalBytes = ctrl.size;
                }
                return;
              }

              if (ctrl.type === 'eof') {
                if (receivedChunks < totalChunks) {
                  fail(`Incomplete P2P transfer (${receivedChunks}/${totalChunks} chunks received).`);
                  return;
                }

                const elapsedMs = Math.max(10, performance.now() - transferStart);
                const avgSpeedMBps = Number(
                  (receivedBytes / (1024 * 1024) / Math.max(0.02, elapsedMs / 1000)).toFixed(1)
                );

                callbacks.onProgress({
                  progress: 100,
                  receivedBytes: totalBytes,
                  totalBytes,
                  speedMBps: avgSpeedMBps,
                  etaSeconds: 0,
                  receivedChunks: totalChunks,
                  totalChunks,
                });

                if (writableStream) {
                  await writableStream.close();
                  if (channel.readyState === 'open') {
                    channel.send(JSON.stringify({ type: 'ack-complete' }));
                  }
                  succeed({
                    blob: null,
                    savedToDisk: true,
                    sha256: null,
                    averageSpeedMBps: avgSpeedMBps,
                    elapsedMs,
                  });
                  return;
                }

                const blob = new Blob(decryptedChunks, {
                  type: expectedMimeType || 'application/octet-stream',
                });

                let actualSha256: string | null = null;
                if (
                  expectedSha256 &&
                  expectedSha256 !== 'stream-gcm-verified' &&
                  blob.size <= MAX_EAGER_SHA256_BYTES
                ) {
                  callbacks.onStage('Verifying SHA-256 cryptographic digest locally…');
                  actualSha256 = await computeSha256(blob);
                  if (actualSha256 !== expectedSha256) {
                    fail('SHA-256 integrity verification failed after direct P2P decryption.');
                    return;
                  }
                }

                if (channel.readyState === 'open') {
                  channel.send(JSON.stringify({ type: 'ack-complete' }));
                }
                succeed({
                  blob,
                  savedToDisk: false,
                  sha256: actualSha256,
                  averageSpeedMBps: avgSpeedMBps,
                  elapsedMs,
                });
              }
              return;
            }

            if (data instanceof ArrayBuffer) {
              const { chunkIndex, plaintext } = await decryptP2PFrame(aesKey, data);
              if (writableStream) {
                await writableStream.write(plaintext);
              } else {
                decryptedChunks[chunkIndex] = plaintext;
              }
              receivedChunks += 1;
              receivedBytes += plaintext.byteLength;

              const now = performance.now();
              if (now - lastProgressReport >= 100 || receivedChunks === totalChunks) {
                const elapsedSec = Math.max(0.02, (now - transferStart) / 1000);
                const speedMBps = Number((receivedBytes / (1024 * 1024) / elapsedSec).toFixed(1));
                const remainingMB = Math.max(0, (totalBytes - receivedBytes) / (1024 * 1024));
                const etaSeconds = speedMBps > 0.05 ? remainingMB / speedMBps : null;
                const progress = Math.min(
                  99,
                  Math.round((receivedChunks / Math.max(1, totalChunks)) * 100)
                );

                callbacks.onProgress({
                  progress,
                  receivedBytes,
                  totalBytes,
                  speedMBps,
                  etaSeconds,
                  receivedChunks,
                  totalChunks,
                });
                lastProgressReport = now;
              }
            }
          })
          .catch((err) => {
            fail(
              err instanceof Error
                ? err.message
                : 'Decryption failed: key or passphrase does not match encrypted stream.'
            );
          });
      };
    };

    const ensurePeerConnection = (): RTCPeerConnection => {
      if (pc) return pc;
      pc = new RTCPeerConnection({ iceServers: getConfiguredIceServers() });

      pc.onicecandidate = (e) => {
        if (e.candidate && peerId && !settled) {
          sendSignal({
            type: 'signal:ice',
            shareId,
            peerId,
            candidate: e.candidate.toJSON(),
          });
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (!pc) return;
        const st = pc.iceConnectionState;
        if (st === 'checking') {
          callbacks.onIceState?.('Negotiating Direct ICE…');
        } else if (st === 'connected' || st === 'completed') {
          callbacks.onIceState?.('Direct P2P Connected');
        } else if ((st === 'failed' || st === 'disconnected') && !iceRestartRequested && peerId) {
          iceRestartRequested = true;
          callbacks.onIceState?.('Recovering the direct ICE connection…');
          sendSignal({ type: 'signal:ice-restart', shareId, peerId });
        }
      };

      pc.ondatachannel = (event) => {
        enableDataChannelHeartbeat(event.channel);
        attachDataChannel(event.channel);
      };

      return pc;
    };

    ws.onmessage = async (event) => {
      if (settled || typeof event.data !== 'string') return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      const type = String(msg.type || '');

      if (type === 'signal:error') {
        fail(String(msg.message || 'Direct P2P signaling error.'));
        return;
      }

      if (type === 'share:closed') {
        fail('The sender revoked or closed this direct P2P share link.');
        return;
      }

      if (type === 'peer:welcome') {
        peerId = String(msg.peerId || '');
        const senderOnline = Boolean(msg.senderOnline);
        if (!senderOnline) {
          fail('Sender device is currently offline. Ask the sender to keep their Vela SFTP tab open.');
          return;
        }
        callbacks.onStage('Sender online · Negotiating direct WebRTC ICE path…');
        callbacks.onIceState?.('Negotiating Direct ICE…');
        return;
      }

      if (type === 'host:offline') {
        if (!dc || dc.readyState !== 'open') {
          fail('Sender went offline before direct P2P connection finished.');
        }
        return;
      }

      if (type === 'signal:offer' && msg.sdp) {
        try {
          const peerConn = ensurePeerConnection();
          await peerConn.setRemoteDescription(
            new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit)
          );
          remoteDescSet = true;
          for (const cand of pendingIce) {
            await peerConn.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
          pendingIce.length = 0;

          const answer = await peerConn.createAnswer();
          await peerConn.setLocalDescription(answer);
          sendSignal({
            type: 'signal:answer',
            shareId,
            peerId,
            sdp: peerConn.localDescription?.toJSON() ?? answer,
          });
          if (connectTimeout !== null) {
            window.clearTimeout(connectTimeout);
          }
          connectTimeout = window.setTimeout(() => {
            fail('Direct peer-to-peer ICE negotiation timed out. Try enabling TURN Relay in Settings.');
          }, 25_000);
          callbacks.onStage('Answer delivered · Exchanging ICE candidates for direct stream…');
        } catch {
          fail('Failed to negotiate WebRTC session description with sender.');
        }
        return;
      }

      if (type === 'signal:ice' && msg.candidate) {
        const candidate = msg.candidate as RTCIceCandidateInit;
        if (!pc || !remoteDescSet) {
          pendingIce.push(candidate);
          return;
        }
        await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
      }
    };
  });
}

export interface FolderSelectionDownloadCallbacks {
  onStage: (stage: string) => void;
  onIceState?: (state: string) => void;
  onFileStart?: (entry: FolderManifestEntry, index: number, totalFiles: number) => void;
  onProgress: (info: {
    activeFileId: string;
    activeFileName: string;
    fileProgress: number;
    overallProgress: number;
    speedMBps: number;
    etaSeconds: number | null;
    completedCount: number;
    totalFiles: number;
  }) => void;
  onFileComplete: (entry: FolderManifestEntry, blob: Blob, averageSpeedMBps: number) => void;
}

/**
 * Direct WebRTC P2P Selective Folder Downloader.
 * Opens ONE direct WebRTC DataChannel to the sender and downloads ONLY the specific
 * files chosen by the receiver — saving each file immediately as it completes to keep memory low.
 */
export function downloadFolderSelectionViaP2P(params: {
  shareId: string;
  aesKey: CryptoKey;
  selectedEntries: FolderManifestEntry[];
  signal?: AbortSignal;
  callbacks: FolderSelectionDownloadCallbacks;
}): Promise<{ completedFiles: number; totalBytes: number; averageSpeedMBps: number }> {
  return new Promise((resolve, reject) => {
    const { shareId, aesKey, selectedEntries, signal, callbacks } = params;

    if (selectedEntries.length === 0) {
      reject(new Error('Select at least one file from the folder to download.'));
      return;
    }

    const totalBatchBytes = selectedEntries.reduce((sum, e) => sum + e.size, 0);
    let settled = false;
    let ws: SignalSocketLike | null = null;
    let pc: RTCPeerConnection | null = null;
    let dc: RTCDataChannel | null = null;
    let peerId: string | null = null;
    let remoteDescSet = false;
    let iceRestartRequested = false;
    const pendingIce: RTCIceCandidateInit[] = [];
    let connectTimeout: number | null = null;

    const onVisibilityChange = () => {
      if (
        settled ||
        typeof document === 'undefined' ||
        document.visibilityState !== 'visible' ||
        !pc ||
        !remoteDescSet ||
        !peerId
      ) {
        return;
      }
      if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed') {
        iceRestartRequested = true;
        callbacks.onIceState?.('Resuming after background switch · Restarting ICE…');
        try {
          pc.restartIce();
        } catch {
          // ignore
        }
        sendSignal({ type: 'signal:ice-restart', shareId, peerId });
      }
    };

    const cleanup = () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (connectTimeout !== null) {
        window.clearTimeout(connectTimeout);
        connectTimeout = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      if (dc) {
        try {
          dc.close();
        } catch {
          // ignore
        }
        dc = null;
      }
      if (pc) {
        try {
          pc.close();
        } catch {
          // ignore
        }
        pc = null;
      }
      if (ws) {
        try {
          ws.close(1000, 'done');
        } catch {
          // ignore
        }
        ws = null;
      }
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };

    const succeed = (result: {
      completedFiles: number;
      totalBytes: number;
      averageSpeedMBps: number;
    }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = () => fail('Selective folder P2P download cancelled.');
    if (signal) {
      if (signal.aborted) {
        fail('Selective folder P2P download cancelled.');
        return;
      }
      signal.addEventListener('abort', onAbort);
    }

    callbacks.onStage('Connecting to WebRTC signaling broker…');
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    ws = createSignalSocket(shareId, 'peer', '', aesKey);

    const sendSignal = (payload: Record<string, unknown>) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    };

    ws.onopen = () => {
      if (settled) return;
      callbacks.onStage('Locating sender device for selective folder stream…');
      sendSignal({ type: 'peer:join', shareId });
    };

    ws.onerror = () => fail('Could not reach WebRTC signaling server.');
    ws.onclose = () => {
      if (!settled && (!dc || dc.readyState !== 'open')) {
        fail('Signaling closed before direct P2P connection was established.');
      }
    };

    // State for sequential file-by-file streaming over the single open DataChannel
    let currentIdx = -1;
    let currentEntry: FolderManifestEntry | null = null;
    let currentChunks: ArrayBuffer[] = [];
    let currentReceivedChunks = 0;
    let currentTotalChunks = 1;
    let currentReceivedBytes = 0;
    let batchReceivedBytes = 0;
    let batchStartTime = 0;
    let fileStartTime = 0;
    let lastReportTime = 0;
    let processingChain = Promise.resolve();

    const requestNextFile = (channel: RTCDataChannel) => {
      currentIdx += 1;
      if (currentIdx >= selectedEntries.length) {
        try {
          if (channel.readyState === 'open') {
            channel.send(JSON.stringify({ type: 'ack-complete' }));
          }
        } catch {
          // ignore
        }
        const elapsedSec = Math.max(0.02, (performance.now() - batchStartTime) / 1000);
        const avgSpeedMBps = Number((batchReceivedBytes / (1024 * 1024) / elapsedSec).toFixed(1));
        succeed({
          completedFiles: selectedEntries.length,
          totalBytes: batchReceivedBytes,
          averageSpeedMBps: avgSpeedMBps,
        });
        return;
      }

      const entry = selectedEntries[currentIdx];
      currentEntry = entry;
      currentChunks = [];
      currentReceivedChunks = 0;
      currentTotalChunks = Math.max(1, entry.totalChunks);
      currentReceivedBytes = 0;
      fileStartTime = performance.now();
      lastReportTime = fileStartTime;

      callbacks.onFileStart?.(entry, currentIdx, selectedEntries.length);
      callbacks.onStage(
        `Streaming ${currentIdx + 1}/${selectedEntries.length}: ${entry.name} directly via WebRTC…`
      );

      if (channel.readyState === 'open') {
        channel.send(JSON.stringify({ type: 'request-file', fileId: entry.id }));
      } else {
        fail('Direct WebRTC tunnel closed unexpectedly.');
      }
    };

    const attachDataChannel = (channel: RTCDataChannel) => {
      dc = channel;
      channel.binaryType = 'arraybuffer';
      enableDataChannelHeartbeat(channel);

      channel.onopen = () => {
        if (connectTimeout !== null) {
          window.clearTimeout(connectTimeout);
          connectTimeout = null;
        }
        batchStartTime = performance.now();
        callbacks.onIceState?.('Direct P2P Connected');
      };

      channel.onerror = () => fail('Direct WebRTC DataChannel error.');
      channel.onclose = () => {
        if (!settled) {
          fail('Sender disconnected before all selected files finished downloading.');
        }
      };

      channel.onmessage = (evt) => {
        const data = evt.data;
        processingChain = processingChain
          .then(async () => {
            if (settled) return;

            if (typeof data === 'string') {
              let ctrl: Record<string, unknown>;
              try {
                ctrl = JSON.parse(data);
              } catch {
                return;
              }

              if (ctrl.type === 'folder-ready') {
                requestNextFile(channel);
                return;
              }

              if (ctrl.type === 'file-error') {
                fail(String(ctrl.message || 'Requested folder file unavailable on sender.'));
                return;
              }

              if (ctrl.type === 'start' && currentEntry) {
                if (typeof ctrl.totalChunks === 'number' && ctrl.totalChunks > 0) {
                  currentTotalChunks = ctrl.totalChunks;
                }
                return;
              }

              if (ctrl.type === 'eof' && currentEntry) {
                const finishedEntry = currentEntry;
                if (currentReceivedChunks < currentTotalChunks) {
                  fail(
                    `Incomplete transfer for ${finishedEntry.name} (${currentReceivedChunks}/${currentTotalChunks} chunks).`
                  );
                  return;
                }

                const blob = new Blob(currentChunks, {
                  type: finishedEntry.mimeType || 'application/octet-stream',
                });
                // Free chunk array immediately so multi-GB folders stay lean in RAM
                currentChunks = [];

                if (
                  finishedEntry.sha256 &&
                  finishedEntry.sha256 !== 'stream-gcm-verified' &&
                  blob.size <= MAX_EAGER_SHA256_BYTES
                ) {
                  callbacks.onStage(`Verifying SHA-256 digest for ${finishedEntry.name}…`);
                  const actual = await computeSha256(blob);
                  if (actual !== finishedEntry.sha256) {
                    fail(`SHA-256 integrity mismatch on ${finishedEntry.name}.`);
                    return;
                  }
                }

                const fileElapsedSec = Math.max(0.02, (performance.now() - fileStartTime) / 1000);
                const fileSpeedMBps = Number(
                  (currentReceivedBytes / (1024 * 1024) / fileElapsedSec).toFixed(1)
                );

                callbacks.onFileComplete(finishedEntry, blob, fileSpeedMBps);

                const overallProgress = Math.min(
                  100,
                  Math.round((batchReceivedBytes / Math.max(1, totalBatchBytes)) * 100)
                );
                callbacks.onProgress({
                  activeFileId: finishedEntry.id,
                  activeFileName: finishedEntry.name,
                  fileProgress: 100,
                  overallProgress,
                  speedMBps: fileSpeedMBps,
                  etaSeconds: currentIdx + 1 >= selectedEntries.length ? 0 : null,
                  completedCount: currentIdx + 1,
                  totalFiles: selectedEntries.length,
                });

                requestNextFile(channel);
              }
              return;
            }

            if (data instanceof ArrayBuffer && currentEntry) {
              const { chunkIndex, plaintext } = await decryptP2PFrame(aesKey, data);
              currentChunks[chunkIndex] = plaintext;
              currentReceivedChunks += 1;
              currentReceivedBytes += plaintext.byteLength;
              batchReceivedBytes += plaintext.byteLength;

              const now = performance.now();
              if (now - lastReportTime >= 100 || currentReceivedChunks === currentTotalChunks) {
                const elapsedSec = Math.max(0.02, (now - batchStartTime) / 1000);
                const speedMBps = Number(
                  (batchReceivedBytes / (1024 * 1024) / elapsedSec).toFixed(1)
                );
                const remainingMB = Math.max(
                  0,
                  (totalBatchBytes - batchReceivedBytes) / (1024 * 1024)
                );
                const etaSeconds = speedMBps > 0.05 ? remainingMB / speedMBps : null;
                const fileProgress = Math.min(
                  99,
                  Math.round((currentReceivedChunks / Math.max(1, currentTotalChunks)) * 100)
                );
                const overallProgress = Math.min(
                  99,
                  Math.round((batchReceivedBytes / Math.max(1, totalBatchBytes)) * 100)
                );

                callbacks.onProgress({
                  activeFileId: currentEntry.id,
                  activeFileName: currentEntry.name,
                  fileProgress,
                  overallProgress,
                  speedMBps,
                  etaSeconds,
                  completedCount: currentIdx,
                  totalFiles: selectedEntries.length,
                });
                lastReportTime = now;
              }
            }
          })
          .catch((err) => {
            fail(
              err instanceof Error
                ? err.message
                : 'Decryption failed on incoming WebRTC folder stream.'
            );
          });
      };
    };

    const ensurePeerConnection = (): RTCPeerConnection => {
      if (pc) return pc;
      pc = new RTCPeerConnection({ iceServers: getConfiguredIceServers() });

      pc.onicecandidate = (e) => {
        if (e.candidate && peerId && !settled) {
          sendSignal({
            type: 'signal:ice',
            shareId,
            peerId,
            candidate: e.candidate.toJSON(),
          });
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (!pc) return;
        const st = pc.iceConnectionState;
        if (st === 'checking') {
          callbacks.onIceState?.('Negotiating Direct ICE…');
        } else if (st === 'connected' || st === 'completed') {
          callbacks.onIceState?.('Direct P2P Connected');
        } else if ((st === 'failed' || st === 'disconnected') && !iceRestartRequested && peerId) {
          iceRestartRequested = true;
          callbacks.onIceState?.('Recovering the direct ICE connection…');
          sendSignal({ type: 'signal:ice-restart', shareId, peerId });
        }
      };

      pc.ondatachannel = (event) => {
        enableDataChannelHeartbeat(event.channel);
        attachDataChannel(event.channel);
      };

      return pc;
    };

    ws.onmessage = async (event) => {
      if (settled || typeof event.data !== 'string') return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      const type = String(msg.type || '');

      if (type === 'signal:error') {
        fail(String(msg.message || 'Direct P2P signaling error.'));
        return;
      }

      if (type === 'share:closed') {
        fail('The sender revoked or closed this direct P2P folder share link.');
        return;
      }

      if (type === 'peer:welcome') {
        peerId = String(msg.peerId || '');
        if (!msg.senderOnline) {
          fail('Sender device is offline. Ask the sender to keep their Vela SFTP tab open.');
          return;
        }
        callbacks.onStage('Sender online · Negotiating direct WebRTC ICE path…');
        callbacks.onIceState?.('Negotiating Direct ICE…');
        return;
      }

      if (type === 'host:offline') {
        if (!dc || dc.readyState !== 'open') {
          fail('Sender went offline before direct P2P tunnel connected.');
        }
        return;
      }

      if (type === 'signal:offer' && msg.sdp) {
        try {
          const peerConn = ensurePeerConnection();
          await peerConn.setRemoteDescription(
            new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit)
          );
          remoteDescSet = true;
          for (const cand of pendingIce) {
            await peerConn.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
          pendingIce.length = 0;

          const answer = await peerConn.createAnswer();
          await peerConn.setLocalDescription(answer);
          sendSignal({
            type: 'signal:answer',
            shareId,
            peerId,
            sdp: peerConn.localDescription?.toJSON() ?? answer,
          });
          if (connectTimeout !== null) {
            window.clearTimeout(connectTimeout);
          }
          connectTimeout = window.setTimeout(() => {
            fail('Direct peer-to-peer ICE negotiation timed out. Try enabling TURN Relay in Settings.');
          }, 25_000);
          callbacks.onStage('Answer delivered · Exchanging ICE candidates for folder stream…');
        } catch {
          fail('Failed to negotiate WebRTC connection with sender.');
        }
        return;
      }

      if (type === 'signal:ice' && msg.candidate) {
        const candidate = msg.candidate as RTCIceCandidateInit;
        if (!pc || !remoteDescSet) {
          pendingIce.push(candidate);
          return;
        }
        await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
      }
    };
  });
}

// ============================================================================
// Self-Contained Serverless WebRTC P2P Link Encoding & Host/Receiver Helpers
// Allows P2P link generation & direct WebRTC exchange via URL #fragment
// using public STUN servers even when no Node.js signaling server is running.
// ============================================================================

export interface ServerlessP2PSharePayload {
  v: 1;
  mode: 'serverless-p2p';
  shareId: string;
  shareType: GlobalShareType;
  name: string;
  mimeType: string;
  size: number;
  fileCount: number;
  chunkSizeBytes: number;
  totalChunks: number;
  sha256: string;
  createdAt: number;
  expiresAt: number | null;
  maxDownloads: number;
  passphraseProtected: boolean;
  pbkdf2Iterations: number;
  pbkdf2SaltBase64: string | null;
  wrappedKeyBase64: string | null;
  wrapIvBase64: string | null;
  encryptedManifestBase64: string | null;
  manifestIvBase64: string | null;
  sdpOffer: RTCSessionDescriptionInit | null;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64u: string): Uint8Array {
  const padded = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

interface CompactSdp {
  t: 'o' | 'a';
  u: string;
  p: string;
  f: string;
  s: string;
  m: string;
  pt: number;
  sp: number;
  ms?: number;
  c: string[];
}

interface ServerlessP2PSharePayloadV2 {
  v: 2;
  m: 's';
  id: string;
  t?: 'f' | 'd';
  n: string;
  mt?: string;
  sz: number;
  fc?: number;
  cs?: number;
  tc: number;
  h?: string;
  ca: number;
  ea?: number;
  md: number;
  pp?: 1;
  it?: number;
  sa?: string;
  wk?: string;
  wi?: string;
  em?: string;
  mi?: string;
  so?: CompactSdp | RTCSessionDescriptionInit;
}

interface CompressionStreamCtor {
  new (format: string): {
    writable: WritableStream<Uint8Array>;
    readable: ReadableStream<Uint8Array>;
  };
}

async function readStreamBytes(readable: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

async function compressBytesDeflateRaw(bytes: Uint8Array): Promise<Uint8Array | null> {
  const Ctor = (globalThis as unknown as { CompressionStream?: CompressionStreamCtor })
    .CompressionStream;
  if (typeof Ctor !== 'function') return null;
  try {
    const cs = new Ctor('deflate-raw');
    const writer = cs.writable.getWriter();
    const writePromise = writer.write(bytes).then(() => writer.close());
    const readPromise = readStreamBytes(cs.readable);
    const [, compressed] = await Promise.all([writePromise, readPromise]);
    return compressed;
  } catch {
    return null;
  }
}

async function decompressBytesDeflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const Ctor = (globalThis as unknown as { DecompressionStream?: CompressionStreamCtor })
    .DecompressionStream;
  if (typeof Ctor !== 'function') {
    throw new Error('DecompressionStream is unavailable in this browser.');
  }
  const ds = new Ctor('deflate-raw');
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(bytes).then(() => writer.close());
  const readPromise = readStreamBytes(ds.readable);
  const [, decompressed] = await Promise.all([writePromise, readPromise]);
  return decompressed;
}

function packCompactSdp(
  desc: RTCSessionDescriptionInit | null | undefined
): CompactSdp | RTCSessionDescriptionInit | null {
  if (!desc || !desc.sdp || (desc.type !== 'offer' && desc.type !== 'answer')) {
    return desc ?? null;
  }
  const lines = desc.sdp.split(/\r?\n/);
  const mLines = lines.filter((l) => l.startsWith('m='));
  if (mLines.length !== 1 || !mLines[0].startsWith('m=application ')) {
    return desc;
  }
  const portMatch = /^m=application\s+(\d+)/.exec(mLines[0]);
  const pt = portMatch ? Number(portMatch[1]) : 9;

  let u = '';
  let p = '';
  let f = '';
  let s = 'h';
  let m = '0';
  let sp = 5000;
  let ms: number | undefined;
  const c: string[] = [];

  for (const line of lines) {
    if (line.startsWith('a=ice-ufrag:')) {
      u = line.slice('a=ice-ufrag:'.length).trim();
    } else if (line.startsWith('a=ice-pwd:')) {
      p = line.slice('a=ice-pwd:'.length).trim();
    } else if (line.startsWith('a=fingerprint:')) {
      f = line.slice('a=fingerprint:'.length).trim();
    } else if (line.startsWith('a=setup:')) {
      const setupVal = line.slice('a=setup:'.length).trim();
      s =
        setupVal === 'actpass'
          ? 'h'
          : setupVal === 'active'
            ? 'a'
            : setupVal === 'passive'
              ? 'p'
              : setupVal;
    } else if (line.startsWith('a=mid:')) {
      m = line.slice('a=mid:'.length).trim();
    } else if (line.startsWith('a=sctp-port:')) {
      const parsedSp = Number(line.slice('a=sctp-port:'.length).trim());
      if (Number.isFinite(parsedSp) && parsedSp > 0) sp = parsedSp;
    } else if (line.startsWith('a=max-message-size:')) {
      const parsedMs = Number(line.slice('a=max-message-size:'.length).trim());
      if (Number.isFinite(parsedMs) && parsedMs > 0) ms = parsedMs;
    } else if (line.startsWith('a=candidate:')) {
      const rawCand = line
        .slice('a=candidate:'.length)
        .replace(/\s+network-id\s+\d+(?:\s+network-cost\s+\d+)?/g, '')
        .replace(/\s+network-cost\s+\d+/g, '')
        .trim();
      if (rawCand) c.push(rawCand);
    }
  }

  if (!u || !p || !f) {
    return desc;
  }

  return {
    t: desc.type === 'offer' ? 'o' : 'a',
    u,
    p,
    f,
    s,
    m,
    pt,
    sp,
    ...(typeof ms === 'number' ? { ms } : {}),
    c,
  };
}

function unpackCompactSdp(
  packed: CompactSdp | RTCSessionDescriptionInit | null | undefined
): RTCSessionDescriptionInit | null {
  if (!packed) return null;
  if ('sdp' in packed && typeof packed.sdp === 'string') {
    return packed;
  }
  const c = packed as CompactSdp;
  if (!c.u || !c.p || !c.f) return null;
  const setup =
    c.s === 'h'
      ? 'actpass'
      : c.s === 'a'
        ? 'active'
        : c.s === 'p'
          ? 'passive'
          : c.s || 'actpass';
  const mid = c.m || '0';
  const port = c.pt || 9;
  const sctpPort = c.sp || 5000;
  const lines = [
    'v=0',
    'o=- 0 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    `a=group:BUNDLE ${mid}`,
    'a=msid-semantic: WMS',
    `m=application ${port} UDP/DTLS/SCTP webrtc-datachannel`,
    'c=IN IP4 0.0.0.0',
    'a=ice-options:trickle',
    `a=ice-ufrag:${c.u}`,
    `a=ice-pwd:${c.p}`,
    `a=fingerprint:${c.f}`,
    `a=setup:${setup}`,
    `a=mid:${mid}`,
    `a=sctp-port:${sctpPort}`,
  ];
  if (typeof c.ms === 'number' && c.ms > 0) {
    lines.push(`a=max-message-size:${c.ms}`);
  }
  for (const cand of c.c || []) {
    lines.push(`a=candidate:${cand}`);
  }
  return {
    type: c.t === 'a' ? 'answer' : 'offer',
    sdp: `${lines.join('\r\n')}\r\n`,
  };
}

export async function encodeServerlessSharePayload(
  payload: ServerlessP2PSharePayload
): Promise<string> {
  const defaultIter = payload.shareType === 'folder' ? 310_000 : 200_000;
  const compactOffer = packCompactSdp(payload.sdpOffer);
  const v2: ServerlessP2PSharePayloadV2 = {
    v: 2,
    m: 's',
    id: payload.shareId,
    ...(payload.shareType === 'folder' ? { t: 'd' } : {}),
    n: payload.name,
    ...(payload.mimeType && payload.mimeType !== 'application/octet-stream'
      ? { mt: payload.mimeType }
      : {}),
    sz: payload.size,
    ...(payload.fileCount !== 1 ? { fc: payload.fileCount } : {}),
    ...(payload.chunkSizeBytes !== P2P_CHUNK_SIZE_BYTES ? { cs: payload.chunkSizeBytes } : {}),
    tc: payload.totalChunks,
    ...(payload.sha256 && payload.sha256 !== 'stream-gcm-verified' ? { h: payload.sha256 } : {}),
    ca: payload.createdAt,
    ...(payload.expiresAt !== null ? { ea: payload.expiresAt } : {}),
    md: payload.maxDownloads,
    ...(payload.passphraseProtected ? { pp: 1 } : {}),
    ...(payload.pbkdf2Iterations !== defaultIter ? { it: payload.pbkdf2Iterations } : {}),
    ...(payload.pbkdf2SaltBase64 ? { sa: payload.pbkdf2SaltBase64 } : {}),
    ...(payload.wrappedKeyBase64 ? { wk: payload.wrappedKeyBase64 } : {}),
    ...(payload.wrapIvBase64 ? { wi: payload.wrapIvBase64 } : {}),
    ...(payload.encryptedManifestBase64 ? { em: payload.encryptedManifestBase64 } : {}),
    ...(payload.manifestIvBase64 ? { mi: payload.manifestIvBase64 } : {}),
    ...(compactOffer ? { so: compactOffer } : {}),
  };

  const rawBytes = new TextEncoder().encode(JSON.stringify(v2));
  const compressed = await compressBytesDeflateRaw(rawBytes);
  if (compressed && compressed.byteLength + 2 < rawBytes.byteLength) {
    return `z.${bytesToBase64Url(compressed)}`;
  }
  return bytesToBase64Url(rawBytes);
}

export async function decodeServerlessSharePayload(
  encoded: string
): Promise<ServerlessP2PSharePayload | null> {
  const trimmed = (encoded || '').trim();
  if (!trimmed) return null;
  try {
    const bytes = trimmed.startsWith('z.')
      ? await decompressBytesDeflateRaw(base64UrlToBytes(trimmed.slice(2)))
      : base64UrlToBytes(trimmed);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;

    if (parsed.v === 2 && parsed.m === 's' && typeof parsed.id === 'string' && typeof parsed.n === 'string') {
      const v2 = parsed as unknown as ServerlessP2PSharePayloadV2;
      const shareType: GlobalShareType = v2.t === 'd' ? 'folder' : 'file';
      const defaultIter = shareType === 'folder' ? 310_000 : 200_000;
      return {
        v: 1,
        mode: 'serverless-p2p',
        shareId: v2.id,
        shareType,
        name: v2.n,
        mimeType: v2.mt || (shareType === 'folder' ? 'inode/directory' : 'application/octet-stream'),
        size: Number(v2.sz) || 0,
        fileCount: typeof v2.fc === 'number' ? v2.fc : 1,
        chunkSizeBytes: typeof v2.cs === 'number' ? v2.cs : P2P_CHUNK_SIZE_BYTES,
        totalChunks: Number(v2.tc) || 1,
        sha256: v2.h || 'stream-gcm-verified',
        createdAt: Number(v2.ca) || Date.now(),
        expiresAt: typeof v2.ea === 'number' ? v2.ea : null,
        maxDownloads: typeof v2.md === 'number' ? v2.md : 5,
        passphraseProtected: v2.pp === 1,
        pbkdf2Iterations: typeof v2.it === 'number' ? v2.it : defaultIter,
        pbkdf2SaltBase64: v2.sa ?? null,
        wrappedKeyBase64: v2.wk ?? null,
        wrapIvBase64: v2.wi ?? null,
        encryptedManifestBase64: v2.em ?? null,
        manifestIvBase64: v2.mi ?? null,
        sdpOffer: unpackCompactSdp(v2.so),
      };
    }

    if (
      parsed.v === 1 &&
      parsed.mode === 'serverless-p2p' &&
      typeof parsed.shareId === 'string' &&
      typeof parsed.name === 'string'
    ) {
      return parsed as unknown as ServerlessP2PSharePayload;
    }
    return null;
  } catch {
    return null;
  }
}

export async function encodeServerlessAnswerToken(
  desc: RTCSessionDescriptionInit
): Promise<string> {
  const packed = packCompactSdp(desc) ?? desc;
  const rawBytes = new TextEncoder().encode(JSON.stringify(packed));
  const compressed = await compressBytesDeflateRaw(rawBytes);
  if (compressed && compressed.byteLength + 2 < rawBytes.byteLength) {
    return `z.${bytesToBase64Url(compressed)}`;
  }
  return bytesToBase64Url(rawBytes);
}

export async function decodeServerlessAnswerToken(
  token: string
): Promise<RTCSessionDescriptionInit> {
  const trimmed = token.trim();
  const bytes = trimmed.startsWith('z.')
    ? await decompressBytesDeflateRaw(base64UrlToBytes(trimmed.slice(2)))
    : base64UrlToBytes(trimmed);
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as
    | CompactSdp
    | RTCSessionDescriptionInit;
  const unpacked = unpackCompactSdp(parsed);
  if (!unpacked) {
    throw new Error('Invalid serverless WebRTC Answer Code.');
  }
  return unpacked;
}

export function serverlessPayloadToPublicMeta(
  payload: ServerlessP2PSharePayload
): GlobalSharePublicMeta {
  return {
    shareId: payload.shareId,
    shareType: payload.shareType,
    name: payload.name,
    size: payload.size,
    fileCount: payload.fileCount,
    mimeType: payload.mimeType,
    chunkSizeBytes: payload.chunkSizeBytes,
    totalChunks: payload.totalChunks,
    sha256: payload.sha256,
    cipher: 'AES-256-GCM',
    transport: 'webrtc-serverless',
    senderOnline: Boolean(payload.sdpOffer),
    activePeers: 0,
    passphraseProtected: payload.passphraseProtected,
    pbkdf2Iterations: payload.pbkdf2Iterations,
    pbkdf2SaltBase64: payload.pbkdf2SaltBase64,
    wrappedKeyBase64: payload.wrappedKeyBase64,
    wrapIvBase64: payload.wrapIvBase64,
    encryptedManifestBase64: payload.encryptedManifestBase64,
    manifestIvBase64: payload.manifestIvBase64,
    maxDownloads: payload.maxDownloads,
    downloadCount: 0,
    createdAt: payload.createdAt,
    expiresAt: payload.expiresAt,
    serverlessSdpOffer: payload.sdpOffer ? JSON.stringify(payload.sdpOffer) : null,
  };
}

async function gatherIceDescription(
  pc: RTCPeerConnection,
  timeoutMs = 1200
): Promise<RTCSessionDescriptionInit | null> {
  if (pc.iceGatheringState === 'complete') {
    return pc.localDescription?.toJSON() ?? null;
  }
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      pc.removeEventListener('icegatheringstatechange', onChange);
      window.clearTimeout(timer);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onChange);
  });
  return pc.localDescription?.toJSON() ?? null;
}

export interface P2PHostHandle {
  destroy: () => void;
  acceptAnswerToken?: (token: string) => Promise<void>;
}

/**
 * Serverless WebRTC P2P Seeder that embeds the STUN-gathered SDP offer directly into
 * the share link `#p2p=...` fragment and streams over DataChannel once the receiver's
 * compact answer token is pasted.
 */
export class ServerlessP2PHost implements P2PHostHandle {
  private readonly shareType: GlobalShareType;
  private readonly filesById = new Map<string, HostFileEntry>();
  private readonly singleFileEntry: HostFileEntry | null;
  private readonly aesKey: CryptoKey;
  private readonly callbacks: P2PHostCallbacks;

  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private destroyed = false;
  private sendQueue: Promise<void> = Promise.resolve();

  constructor(params: {
    shareType: GlobalShareType;
    file?: File;
    sha256?: string;
    folderEntries?: HostFileEntry[];
    aesKey: CryptoKey;
    callbacks: P2PHostCallbacks;
  }) {
    this.shareType = params.shareType;
    this.aesKey = params.aesKey;
    this.callbacks = params.callbacks;

    if (params.shareType === 'folder' && params.folderEntries) {
      for (const entry of params.folderEntries) {
        this.filesById.set(entry.id, entry);
      }
      this.singleFileEntry = null;
    } else if (params.file) {
      const single: HostFileEntry = {
        id: 'single',
        file: params.file,
        relativePath: params.file.name,
        sha256: params.sha256 || 'stream-gcm-verified',
      };
      this.singleFileEntry = single;
      this.filesById.set(single.id, single);
    } else {
      this.singleFileEntry = null;
    }
  }

  public async prepareOffer(): Promise<RTCSessionDescriptionInit | null> {
    if (typeof RTCPeerConnection !== 'function') {
      return null;
    }
    try {
      const pc = new RTCPeerConnection({ iceServers: getConfiguredIceServers() });
      const dc = pc.createDataChannel('vela-p2p-file', { ordered: true });
      dc.binaryType = 'arraybuffer';
      enableDataChannelHeartbeat(dc);

      this.pc = pc;
      this.dc = dc;

      dc.onopen = () => {
        this.callbacks.onStatusChange({
          seedingState: 'transferring',
          activePeers: 1,
          liveProgress: 0,
          liveSpeedMBps: 0,
          liveFileName: this.singleFileEntry?.file.name ?? null,
        });
        if (this.shareType === 'file' && this.singleFileEntry) {
          const entry = this.singleFileEntry;
          this.sendQueue = this.sendQueue.then(() => this.streamEntry(entry));
        } else if (this.shareType === 'folder' && dc.readyState === 'open') {
          dc.send(JSON.stringify({ type: 'folder-ready', fileCount: this.filesById.size }));
        }
      };

      dc.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        try {
          const parsed = JSON.parse(e.data) as Record<string, unknown>;
          if (parsed.type === 'request-file' && this.shareType === 'folder') {
            const entry = this.filesById.get(String(parsed.fileId || '').trim());
            if (entry) {
              this.sendQueue = this.sendQueue.then(() => this.streamEntry(entry));
            }
          }
        } catch {
          // ignore
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          this.callbacks.onStatusChange({
            seedingState: 'serverless-ready',
            activePeers: 0,
            liveProgress: 0,
            liveSpeedMBps: 0,
            liveFileName: null,
          });
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const gathered = await gatherIceDescription(pc, 1200);
      this.callbacks.onStatusChange({
        seedingState: 'serverless-ready',
        activePeers: 0,
        liveProgress: 0,
        liveSpeedMBps: 0,
        liveFileName: null,
      });
      return gathered;
    } catch {
      return null;
    }
  }

  public async acceptAnswerToken(token: string): Promise<void> {
    if (!this.pc) {
      throw new Error('WebRTC peer connection is not initialized for this serverless link.');
    }
    const answer = await decodeServerlessAnswerToken(token);
    await this.pc.setRemoteDescription(new RTCSessionDescription(answer));
  }

  private async streamEntry(entry: HostFileEntry): Promise<void> {
    const dc = this.dc;
    if (!dc || this.destroyed || dc.readyState !== 'open') return;
    const { file } = entry;
    const totalChunks = Math.max(1, Math.ceil(file.size / P2P_CHUNK_SIZE_BYTES));

    try {
      dc.send(
        JSON.stringify({
          type: 'start',
          fileId: entry.id,
          name: file.name,
          relativePath: entry.relativePath,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          totalChunks,
          chunkSizeBytes: P2P_CHUNK_SIZE_BYTES,
          sha256: entry.sha256,
        })
      );

      let bytesSent = 0;
      const startTime = performance.now();
      let lastReportTime = startTime;

      for (let idx = 0; idx < totalChunks; idx++) {
        if (this.destroyed || dc.readyState !== 'open') return;
        const byteStart = idx * P2P_CHUNK_SIZE_BYTES;
        const byteEnd = Math.min(file.size, byteStart + P2P_CHUNK_SIZE_BYTES);
        const plainBuffer = await readBlobSlice(file, byteStart, byteEnd);
        const frame = await encryptP2PFrame(this.aesKey, idx, plainBuffer);
        await waitForBufferDrain(dc, frame.byteLength);
        if (this.destroyed || dc.readyState !== 'open') return;
        dc.send(frame);
        bytesSent = byteEnd;

        const now = performance.now();
        if (now - lastReportTime >= 110 || idx === totalChunks - 1) {
          const elapsedSec = Math.max(0.02, (now - startTime) / 1000);
          this.callbacks.onStatusChange({
            seedingState: 'transferring',
            activePeers: 1,
            liveProgress: Math.min(100, Math.round((bytesSent / Math.max(1, file.size)) * 100)),
            liveSpeedMBps: Number((bytesSent / (1024 * 1024) / elapsedSec).toFixed(1)),
            liveFileName: entry.relativePath || file.name,
          });
          lastReportTime = now;
        }
      }

      if (dc.readyState === 'open') {
        dc.send(JSON.stringify({ type: 'eof', fileId: entry.id, totalChunks }));
      }
    } catch (err) {
      if (dc.readyState === 'open') {
        dc.send(
          JSON.stringify({
            type: 'file-error',
            fileId: entry.id,
            message: formatFileReadError(err, file.name),
          })
        );
      }
    }
  }

  public destroy(): void {
    this.destroyed = true;
    try {
      this.dc?.close();
    } catch {
      // ignore
    }
    try {
      this.pc?.close();
    } catch {
      // ignore
    }
    this.dc = null;
    this.pc = null;
  }
}

export async function startServerlessReceiverSession(params: {
  sdpOfferJson: string;
  aesKey: CryptoKey;
  expectedMimeType: string;
  expectedSize: number;
  expectedTotalChunks: number;
  expectedSha256: string;
  writableStream?: DiskWritableStream | null;
  signal?: AbortSignal;
  callbacks: P2PDownloadCallbacks;
}): Promise<{ answerToken: string; completion: Promise<P2PDownloadResult> }> {
  const offerDesc = JSON.parse(params.sdpOfferJson) as RTCSessionDescriptionInit;
  const pc = new RTCPeerConnection({ iceServers: getConfiguredIceServers() });

  const completion = new Promise<P2PDownloadResult>((resolve, reject) => {
    let settled = false;
    let totalChunks = params.expectedTotalChunks;
    let totalBytes = params.expectedSize;
    let receivedBytes = 0;
    let receivedChunks = 0;
    const decryptedChunks: ArrayBuffer[] = [];
    let transferStart = 0;
    let lastProgressReport = 0;
    let chain = Promise.resolve();

    const fail = (msg: string) => {
      if (settled) return;
      settled = true;
      try {
        pc.close();
      } catch {
        // ignore
      }
      reject(new Error(msg));
    };

    params.signal?.addEventListener('abort', () => fail('Download cancelled.'), { once: true });

    pc.ondatachannel = (event) => {
      const channel = event.channel;
      channel.binaryType = 'arraybuffer';
      enableDataChannelHeartbeat(channel);
      channel.onopen = () => {
        transferStart = performance.now();
        lastProgressReport = transferStart;
        params.callbacks.onStage('Direct WebRTC tunnel open · Decrypting AES-256-GCM…');
        params.callbacks.onIceState?.('Direct P2P Connected');
      };
      channel.onmessage = (evt) => {
        const data = evt.data;
        chain = chain
          .then(async () => {
            if (settled) return;
            if (typeof data === 'string') {
              const ctrl = JSON.parse(data) as Record<string, unknown>;
              if (ctrl.type === 'start') {
                if (typeof ctrl.totalChunks === 'number') totalChunks = ctrl.totalChunks;
                if (typeof ctrl.size === 'number') totalBytes = ctrl.size;
                return;
              }
              if (ctrl.type === 'eof') {
                const elapsedMs = Math.max(10, performance.now() - transferStart);
                const avgSpeedMBps = Number(
                  (receivedBytes / (1024 * 1024) / Math.max(0.02, elapsedMs / 1000)).toFixed(1)
                );
                if (params.writableStream) {
                  await params.writableStream.close();
                  settled = true;
                  resolve({
                    blob: null,
                    savedToDisk: true,
                    sha256: null,
                    averageSpeedMBps: avgSpeedMBps,
                    elapsedMs,
                  });
                  return;
                }
                const blob = new Blob(decryptedChunks, {
                  type: params.expectedMimeType || 'application/octet-stream',
                });
                settled = true;
                resolve({
                  blob,
                  savedToDisk: false,
                  sha256:
                    params.expectedSha256 !== 'stream-gcm-verified' &&
                    blob.size <= MAX_EAGER_SHA256_BYTES
                      ? await computeSha256(blob)
                      : null,
                  averageSpeedMBps: avgSpeedMBps,
                  elapsedMs,
                });
              }
              return;
            }
            if (data instanceof ArrayBuffer) {
              const { chunkIndex, plaintext } = await decryptP2PFrame(params.aesKey, data);
              if (params.writableStream) {
                await params.writableStream.write(plaintext);
              } else {
                decryptedChunks[chunkIndex] = plaintext;
              }
              receivedChunks += 1;
              receivedBytes += plaintext.byteLength;
              const now = performance.now();
              if (now - lastProgressReport >= 100 || receivedChunks === totalChunks) {
                const elapsedSec = Math.max(0.02, (now - transferStart) / 1000);
                const speedMBps = Number((receivedBytes / (1024 * 1024) / elapsedSec).toFixed(1));
                params.callbacks.onProgress({
                  progress: Math.min(99, Math.round((receivedChunks / Math.max(1, totalChunks)) * 100)),
                  receivedBytes,
                  totalBytes,
                  speedMBps,
                  etaSeconds: speedMBps > 0.05 ? Math.max(0, (totalBytes - receivedBytes) / (1024 * 1024) / speedMBps) : null,
                  receivedChunks,
                  totalChunks,
                });
                lastProgressReport = now;
              }
            }
          })
          .catch((err) => fail(err instanceof Error ? err.message : 'Decryption failed.'));
      };
    };
  });

  await pc.setRemoteDescription(new RTCSessionDescription(offerDesc));
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  const gatheredAnswer = (await gatherIceDescription(pc, 1200)) ?? answer;
  const answerToken = await encodeServerlessAnswerToken(gatheredAnswer);
  return { answerToken, completion };
}

