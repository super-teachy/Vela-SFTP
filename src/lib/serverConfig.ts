const SERVER_URL_STORAGE_KEY = 'vela-sftp-relay-url';
const FIREBASE_SIGNAL_URL_STORAGE_KEY = 'vela-sftp-firebase-rtdb-url';
const PUBLIC_RECEIVER_URL_STORAGE_KEY = 'vela-sftp-public-receiver-url';
const TURN_CONFIG_STORAGE_KEY = 'vela-sftp-turn-config';
export const DEFAULT_PUBLIC_RECEIVER_URL = 'https://super-teachy.github.io/Vela-SFTP/';

export type ActiveSignalingMode = 'node' | 'firebase' | 'same-origin' | 'mqtt';

export interface TurnServerConfig {
  urls: string;
  username: string;
  credential: string;
}

export const SERVER_OFFLINE_MESSAGE =
  'Signaling server offline — configure Server URL in Settings';

export class ServerOfflineError extends Error {
  public readonly isHtmlResponse: boolean;

  constructor(message = SERVER_OFFLINE_MESSAGE, isHtmlResponse = false) {
    super(message);
    this.name = 'ServerOfflineError';
    this.isHtmlResponse = isHtmlResponse;
  }
}

export function isCapacitorNative(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof (window as any).VelaNative !== 'undefined') return true;
  const proto = window.location.protocol;
  const host = window.location.hostname;
  return proto === 'capacitor:' || (proto === 'https:' && host === 'localhost');
}

export function isLocalhostUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    const h = parsed.hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]' || h === '0.0.0.0';
  } catch {
    return false;
  }
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.origin;
  } catch {
    return '';
  }
}

export function normalizeReceiverUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^localhost(?::|\/|$)|^127\.0\.0\.1(?::|\/|$)/i.test(trimmed)
      ? `http://${trimmed}`
      : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return cleanPath && cleanPath !== '/' ? `${parsed.origin}${cleanPath}` : parsed.origin;
  } catch {
    return '';
  }
}

export function getEnvDefaultServerUrl(): string {
  try {
    const envUrl = import.meta.env?.VITE_API_BASE_URL;
    return typeof envUrl === 'string' ? normalizeServerUrl(envUrl) : '';
  } catch {
    return '';
  }
}

export function getDefaultPublicReceiverUrl(): string {
  try {
    const envUrl = import.meta.env?.VITE_PUBLIC_RECEIVER_URL;
    const normalized = typeof envUrl === 'string' ? normalizeReceiverUrl(envUrl) : '';
    if (normalized && !isLocalhostUrl(normalized)) return normalized;
  } catch {
    // ignore env lookup errors
  }
  return DEFAULT_PUBLIC_RECEIVER_URL;
}

export function getSavedPublicReceiverUrl(): string {
  try {
    const saved = localStorage.getItem(PUBLIC_RECEIVER_URL_STORAGE_KEY) || '';
    const normalized = normalizeReceiverUrl(saved);
    if (normalized) return normalized;
  } catch {
    // ignore storage errors
  }
  return '';
}

export function hasExplicitPublicReceiverUrl(): boolean {
  return Boolean(getSavedPublicReceiverUrl());
}

export function savePublicReceiverUrl(raw: string): string {
  const normalized = normalizeReceiverUrl(raw);
  try {
    if (normalized) {
      localStorage.setItem(PUBLIC_RECEIVER_URL_STORAGE_KEY, normalized);
    } else {
      localStorage.removeItem(PUBLIC_RECEIVER_URL_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return normalized;
}

export function getSavedServerUrl(): string {
  try {
    const saved = localStorage.getItem(SERVER_URL_STORAGE_KEY) || '';
    const normalized = normalizeServerUrl(saved);
    if (normalized) return normalized;
  } catch {
    // ignore storage errors
  }
  return getEnvDefaultServerUrl();
}

export function hasExplicitSavedServerUrl(): boolean {
  try {
    const saved = localStorage.getItem(SERVER_URL_STORAGE_KEY) || '';
    return Boolean(normalizeServerUrl(saved));
  } catch {
    return false;
  }
}

export function hasConfiguredServerUrl(): boolean {
  const saved = getSavedServerUrl();
  return Boolean(saved && !isFirebaseRtdbUrl(saved));
}

export function isGitHubPagesStaticHostWithoutServer(): boolean {
  if (typeof window === 'undefined' || hasConfiguredServerUrl()) return false;
  return window.location.hostname.toLowerCase().endsWith('.github.io');
}

export function shouldUseServerlessFallback(): boolean {
  return isCapacitorNative() && !hasConfiguredSignaling();
}

export function saveServerUrl(raw: string): string {
  const normalized = normalizeServerUrl(raw);
  try {
    if (normalized) {
      localStorage.setItem(SERVER_URL_STORAGE_KEY, normalized);
    } else {
      localStorage.removeItem(SERVER_URL_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return normalized;
}

export function isFirebaseRtdbUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      host.endsWith('.firebaseio.com') ||
      host.endsWith('.firebasedatabase.app')
    );
  } catch {
    return false;
  }
}

export function normalizeFirebaseRtdbUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    if (!isFirebaseRtdbUrl(parsed.origin)) return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

export function getSavedFirebaseSignalUrl(): string {
  try {
    const saved = localStorage.getItem(FIREBASE_SIGNAL_URL_STORAGE_KEY) || '';
    const normalized = normalizeFirebaseRtdbUrl(saved);
    if (normalized) return normalized;
  } catch {
    // ignore storage errors
  }
  try {
    const envUrl = import.meta.env?.VITE_FIREBASE_SIGNAL_URL;
    if (typeof envUrl === 'string') {
      return normalizeFirebaseRtdbUrl(envUrl);
    }
  } catch {
    // ignore env lookup errors
  }
  return '';
}

export function saveFirebaseSignalUrl(raw: string): string {
  const normalized = normalizeFirebaseRtdbUrl(raw);
  try {
    if (normalized) {
      localStorage.setItem(FIREBASE_SIGNAL_URL_STORAGE_KEY, normalized);
    } else {
      localStorage.removeItem(FIREBASE_SIGNAL_URL_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return normalized;
}

export function getActiveFirebaseSignalBaseUrl(): string {
  const savedServer = getSavedServerUrl();
  if (savedServer && isFirebaseRtdbUrl(savedServer)) {
    return savedServer;
  }
  return getSavedFirebaseSignalUrl();
}

export function getActiveSignalingMode(): ActiveSignalingMode {
  const savedServer = getSavedServerUrl();
  if (savedServer) {
    return isFirebaseRtdbUrl(savedServer) ? 'firebase' : 'node';
  }
  if (getSavedFirebaseSignalUrl()) {
    return 'firebase';
  }
  if (typeof window !== 'undefined' && !isCapacitorNative()) {
    const host = window.location.hostname.toLowerCase();
    if (!host.endsWith('github.io')) {
      return 'same-origin';
    }
  }
  return 'mqtt';
}

export function hasConfiguredSignaling(): boolean {
  return true;
}

export function getSavedTurnServerConfig(): TurnServerConfig {
  try {
    const raw = localStorage.getItem(TURN_CONFIG_STORAGE_KEY);
    if (!raw) return { urls: '', username: '', credential: '' };
    const parsed = JSON.parse(raw) as Partial<TurnServerConfig>;
    const urls = typeof parsed.urls === 'string' ? parsed.urls.trim() : '';
    const username = typeof parsed.username === 'string' ? parsed.username : '';
    const credential = typeof parsed.credential === 'string' ? parsed.credential : '';
    if (!/^(turns?):[^\s]+$/i.test(urls)) return { urls: '', username: '', credential: '' };
    return { urls, username, credential };
  } catch {
    return { urls: '', username: '', credential: '' };
  }
}

export function saveTurnServerConfig(config: TurnServerConfig): TurnServerConfig {
  const normalized: TurnServerConfig = {
    urls: config.urls.trim(),
    username: config.username.trim(),
    credential: config.credential,
  };
  if (
    (normalized.urls && !/^(turns?):[^\s]+$/i.test(normalized.urls)) ||
    (normalized.urls && (!normalized.username || !normalized.credential))
  ) {
    return { urls: '', username: '', credential: '' };
  }
  try {
    if (normalized.urls) localStorage.setItem(TURN_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
    else localStorage.removeItem(TURN_CONFIG_STORAGE_KEY);
  } catch {
    // Settings remain optional when browser storage is unavailable.
  }
  return normalized;
}

export function getConfiguredIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:global.stun.twilio.com:3478' },
  ];
  const turn = getSavedTurnServerConfig();
  if (turn.urls) {
    servers.push({ urls: turn.urls, username: turn.username, credential: turn.credential });
  }
  return servers;
}

export function getEffectiveServerOrigin(): string {
  const saved = getSavedServerUrl();
  if (saved) return saved;
  if (typeof window === 'undefined') return '';
  return window.location.origin;
}

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = getSavedServerUrl();
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function wsUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = getSavedServerUrl();
  if (base) {
    const parsed = new URL(base);
    const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${parsed.host}${normalizedPath}`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${normalizedPath}`;
}

export function shareBaseUrl(): string {
  // 1. User-configured Public Web Receiver URL (explicit override wins, even if localhost)
  const explicitReceiver = getSavedPublicReceiverUrl();
  if (explicitReceiver) {
    return explicitReceiver.endsWith('/') ? explicitReceiver : `${explicitReceiver}/`;
  }

  // 2. When signaling uses a separate relay, keep receiver links on the hosted web app.
  const savedRelay = getSavedServerUrl();
  if (savedRelay && !isLocalhostUrl(savedRelay)) {
    const hostedDefault = getDefaultPublicReceiverUrl();
    return hostedDefault.endsWith('/') ? hostedDefault : `${hostedDefault}/`;
  }

  // 3. On Capacitor native (or localhost/capacitor origin), NEVER emit https://localhost
  if (typeof window === 'undefined' || isCapacitorNative()) {
    const hostedDefault = getDefaultPublicReceiverUrl();
    return hostedDefault.endsWith('/') ? hostedDefault : `${hostedDefault}/`;
  }

  const origin = window.location.origin;
  if (isLocalhostUrl(origin) && window.location.protocol === 'https:') {
    const hostedDefault = getDefaultPublicReceiverUrl();
    return hostedDefault.endsWith('/') ? hostedDefault : `${hostedDefault}/`;
  }

  return `${origin}${window.location.pathname}`;
}

export type ParsedIncomingShareInput =
  | {
      kind: 'share';
      shareId: string;
      fragmentKey: string;
      serverlessPayloadEncoded?: string;
    }
  | {
      kind: 'pair';
      code: string;
    };

/**
 * Parses any pasted share URL (`https://.../?s=...#k=...`, `https://.../?share=...#k=...&p2p=...`),
 * custom scheme (`vela://share/...#k=...`, `vela://pair/ABC123`), fragment string (`#k=...&p2p=...`),
 * compressed serverless payload (`z....`), or short share/pairing code.
 */
export function parseIncomingShareInput(rawInput: string): ParsedIncomingShareInput | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Handle raw fragment-style strings: "#k=...&p2p=..." or "k=...&p2p=..."
  if (trimmed.startsWith('#') || (/^(?:k|p2p|s|share)=/i.test(trimmed) && !trimmed.includes('://'))) {
    const clean = trimmed.replace(/^[#?]+/, '');
    const params = new URLSearchParams(clean);
    const fragmentKey = params.get('k')?.trim() || '';
    const p2pEncoded = params.get('p2p')?.trim() || '';
    const shareId = params.get('s')?.trim() || params.get('share')?.trim() || '';
    const pairCode = params.get('pair')?.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (pairCode && pairCode.length === 6) {
      return { kind: 'pair', code: pairCode };
    }
    if (shareId || p2pEncoded) {
      return {
        kind: 'share',
        shareId,
        fragmentKey,
        serverlessPayloadEncoded: p2pEncoded || undefined,
      };
    }
  }

  // Handle full URLs or custom vela:// links
  if (/^(?:https?|vela):\/\//i.test(trimmed)) {
    try {
      const normalized = trimmed.replace(/^vela:\/\//i, 'https://vela.app/');
      const parsed = new URL(normalized);
      const searchParams = parsed.searchParams;
      const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ''));

      const pairParam = searchParams.get('pair') || hashParams.get('pair');
      if (pairParam) {
        const cleanCode = pairParam.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
        if (cleanCode.length === 6) {
          return { kind: 'pair', code: cleanCode };
        }
      }

      // Check vela://pair/ABC123 or vela://share/<id> or vela://s/<id>
      const segments = parsed.pathname.split('/').filter(Boolean);
      if (parsed.hostname === 'vela.app' && segments.length >= 2) {
        const action = segments[0].toLowerCase();
        const arg = decodeURIComponent(segments[1]).trim();
        if (action === 'pair') {
          const cleanCode = arg.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
          if (cleanCode.length === 6) return { kind: 'pair', code: cleanCode };
        }
        if (action === 'share' || action === 's') {
          const fragmentKey = hashParams.get('k')?.trim() || searchParams.get('k')?.trim() || '';
          const p2pEncoded =
            hashParams.get('p2p')?.trim() || searchParams.get('p2p')?.trim() || '';
          return {
            kind: 'share',
            shareId: arg,
            fragmentKey,
            serverlessPayloadEncoded: p2pEncoded || undefined,
          };
        }
      }

      const fragmentKey = hashParams.get('k')?.trim() || searchParams.get('k')?.trim() || '';
      const p2pEncoded = hashParams.get('p2p')?.trim() || searchParams.get('p2p')?.trim() || '';
      const shareId =
        searchParams.get('s')?.trim() ||
        searchParams.get('share')?.trim() ||
        hashParams.get('s')?.trim() ||
        hashParams.get('share')?.trim() ||
        '';

      if (shareId || p2pEncoded) {
        return {
          kind: 'share',
          shareId,
          fragmentKey,
          serverlessPayloadEncoded: p2pEncoded || undefined,
        };
      }
    } catch {
      return null;
    }
  }

  // Handle compressed serverless token directly ("z.<base64url>")
  if (trimmed.startsWith('z.') && trimmed.length > 16) {
    return {
      kind: 'share',
      shareId: '',
      fragmentKey: '',
      serverlessPayloadEncoded: trimmed,
    };
  }

  // Handle short share ID ("Ab3x9K", "p2p_...")
  if (/^[A-Za-z0-9_-]{6,40}$/.test(trimmed)) {
    return {
      kind: 'share',
      shareId: trimmed,
      fragmentKey: '',
    };
  }

  return null;
}

export interface SafeJsonResult<T = Record<string, unknown>> {
  ok: boolean;
  status: number;
  isJson: boolean;
  isHtml: boolean;
  data: T | null;
  errorMessage: string | null;
}

/**
 * Safely parses a fetch Response as JSON only after verifying Content-Type.
 * Prevents `Unexpected token '<', "<!doctype "... is not valid JSON` when
 * Capacitor's asset server or a static fallback serves index.html for /api/* routes.
 */
export async function parseJsonResponseSafe<T = Record<string, unknown>>(
  res: Response,
  offlineFallbackMessage = SERVER_OFFLINE_MESSAGE
): Promise<SafeJsonResult<T>> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const isJsonType = contentType.includes('application/json') || contentType.includes('+json');

  if (!isJsonType) {
    const rawText = await res.text().catch(() => '');
    const trimmed = rawText.trim().toLowerCase();
    const isHtml =
      contentType.includes('text/html') ||
      trimmed.startsWith('<!doctype') ||
      trimmed.startsWith('<html') ||
      trimmed.startsWith('<');
    return {
      ok: false,
      status: res.status,
      isJson: false,
      isHtml,
      data: null,
      errorMessage: isHtml
        ? offlineFallbackMessage
        : `Unexpected response from server (HTTP ${res.status || 0}). ${offlineFallbackMessage}`,
    };
  }

  let parsed: T | null = null;
  try {
    parsed = (await res.json()) as T;
  } catch {
    return {
      ok: false,
      status: res.status,
      isJson: false,
      isHtml: false,
      data: null,
      errorMessage: offlineFallbackMessage,
    };
  }

  if (!res.ok) {
    const obj =
      parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    const msg =
      (typeof obj?.message === 'string' && obj.message) ||
      (typeof obj?.error === 'string' && obj.error) ||
      `Request failed (HTTP ${res.status}).`;
    return {
      ok: false,
      status: res.status,
      isJson: true,
      isHtml: false,
      data: parsed,
      errorMessage: msg,
    };
  }

  return {
    ok: true,
    status: res.status,
    isJson: true,
    isHtml: false,
    data: parsed,
    errorMessage: null,
  };
}

export async function safeFetchJson<T = Record<string, unknown>>(
  input: string,
  init?: RequestInit,
  offlineFallbackMessage = SERVER_OFFLINE_MESSAGE
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(input, init);
  } catch {
    throw new ServerOfflineError(offlineFallbackMessage, false);
  }

  const parsed = await parseJsonResponseSafe<T>(res, offlineFallbackMessage);
  if (!parsed.ok || !parsed.data) {
    throw new ServerOfflineError(parsed.errorMessage || offlineFallbackMessage, parsed.isHtml);
  }
  return parsed.data;
}
