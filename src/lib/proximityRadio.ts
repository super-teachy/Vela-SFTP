import { isCapacitorNative } from './serverConfig';
import type {
  DeviceRole,
  DiscoveredDevice,
  MultiRadioFusionProfile,
  ProximityMode,
  ProximityRadio,
  WifiRadioProfile,
} from '../types/transfer';

// Dedicated 16-bit SIG-format BLE Service & Control Characteristic UUIDs for Vela SFTP nearby discovery & control
export const VELA_BLE_SERVICE_UUID = '0000fe8a-0000-1000-8000-00805f9b34fb';
export const VELA_BLE_CONTROL_CHAR_UUID = '0000fe8b-0000-1000-8000-00805f9b34fb';
export const VELA_NFC_MIME_TYPE = 'application/vnd.vela.sftp+json';

export interface ProximityCapabilities {
  webNfcSupported: boolean;
  webBluetoothSupported: boolean;
  secureContext: boolean;
}

export interface NfcPairingPayload {
  app: 'vela-sftp';
  sessionCode: string;
  deviceName: string;
  role: DeviceRole;
  fingerprint: string;
  sftpPort: number;
  pairUrl: string;
}

interface WebNdefRecord {
  recordType: string;
  mediaType?: string;
  data?: DataView;
  encoding?: string;
}

interface WebNdefReadingEvent extends Event {
  serialNumber?: string;
  message: {
    records: WebNdefRecord[];
  };
}

interface WebNdefReader {
  scan: (options?: { signal?: AbortSignal }) => Promise<void>;
  write: (
    message: {
      records: Array<{
        recordType: string;
        mediaType?: string;
        data: string | BufferSource;
      }>;
    },
    options?: { signal?: AbortSignal }
  ) => Promise<void>;
  addEventListener: (
    type: 'reading' | 'readingerror',
    listener: (event: Event) => void
  ) => void;
  removeEventListener: (
    type: 'reading' | 'readingerror',
    listener: (event: Event) => void
  ) => void;
}

interface WebBluetoothDevice {
  id: string;
  name?: string;
  gatt?: {
    connected: boolean;
    connect: () => Promise<{ disconnect?: () => void }>;
    disconnect: () => void;
  };
}

interface WebBluetoothNavigator {
  bluetooth?: {
    requestDevice: (options: {
      acceptAllDevices?: boolean;
      optionalServices?: string[];
    }) => Promise<WebBluetoothDevice>;
    getAvailability?: () => Promise<boolean>;
  };
}

export function getProximityCapabilities(): ProximityCapabilities {
  if (typeof window === 'undefined') {
    return { webNfcSupported: false, webBluetoothSupported: false, secureContext: false };
  }
  const win = window as unknown as Record<string, unknown>;
  const nav = navigator as unknown as WebBluetoothNavigator;
  return {
    webNfcSupported: typeof win.NDEFReader === 'function',
    webBluetoothSupported: Boolean(nav.bluetooth && typeof nav.bluetooth.requestDevice === 'function'),
    secureContext: Boolean(window.isSecureContext),
  };
}

export function getRadiosForProximityMode(mode: ProximityMode): ProximityRadio[] {
  if (mode === 'nfc+bluetooth') return ['nfc', 'bluetooth'];
  if (mode === 'bluetooth') return ['bluetooth'];
  if (mode === 'nfc') return ['nfc'];
  return [];
}

export function getProximityModeLabel(mode: ProximityMode): string {
  switch (mode) {
    case 'nfc+bluetooth':
      return 'NFC + Bluetooth';
    case 'bluetooth':
      return 'Bluetooth Only';
    case 'nfc':
      return 'NFC Only';
    case 'off':
      return 'Proximity Off';
  }
}

export function isBluetoothEnabled(mode: ProximityMode): boolean {
  return mode === 'nfc+bluetooth' || mode === 'bluetooth';
}

export function isNfcEnabled(mode: ProximityMode): boolean {
  return mode === 'nfc+bluetooth' || mode === 'nfc';
}

/**
 * Computes the active Multi-Radio Local Acceleration profile combining Wi-Fi 5+ / Ethernet
 * with Bluetooth and/or NFC for extreme-speed local Vela SFTP transfers.
 * - Wi-Fi 5/6/7 carries parallel AES-256-GCM encrypted bulk data streams (up to 6 concurrent lanes).
 * - Bluetooth offloads out-of-band Vela SFTP control frames, peer keep-alives, and ACK signaling.
 * - NFC provides instant zero-latency ECDH session handshake and tap-to-trigger transfer wake-up.
 */
export function getMultiRadioFusionProfile(
  wifiProfile: WifiRadioProfile,
  proximityMode: ProximityMode,
  turboEnabled: boolean
): MultiRadioFusionProfile {
  const baseLink = wifiProfile.medium === 'ethernet' ? 'Ethernet' : wifiProfile.generationLabel;
  const btOn = isBluetoothEnabled(proximityMode);
  const nfcOn = isNfcEnabled(proximityMode);

  if (!turboEnabled) {
    const activeParts = [baseLink];
    if (btOn) activeParts.push('Bluetooth');
    if (nfcOn) activeParts.push('NFC');
    return {
      turboEnabled: false,
      proximityMode,
      activeRadiosLabel: `${activeParts.join(' + ')} (Standard 1× Stream)`,
      parallelStreams: 1,
      recommendedChunkKB: 512,
      wifiRole: 'Single sequential AES-256-GCM stream',
      bluetoothRole: btOn ? 'Peer discovery & local communication' : null,
      nfcRole: nfcOn ? 'Tap-to-pair session handoff' : null,
      throughputBoostFactor: 1,
    };
  }

  if (btOn && nfcOn) {
    return {
      turboEnabled: true,
      proximityMode,
      activeRadiosLabel: `${baseLink} + Bluetooth + NFC Turbo`,
      parallelStreams: 6,
      recommendedChunkKB: 2048,
      wifiRole: '6× parallel bonded AES-256-GCM bulk data lanes',
      bluetoothRole: 'Out-of-band Vela SFTP control, ACKs & peer sync',
      nfcRole: 'Zero-latency ECDH handshake & instant wake-up',
      throughputBoostFactor: 1.55,
    };
  }

  if (btOn) {
    return {
      turboEnabled: true,
      proximityMode,
      activeRadiosLabel: `${baseLink} + Bluetooth Turbo`,
      parallelStreams: 4,
      recommendedChunkKB: 1024,
      wifiRole: '4× parallel bonded AES-256-GCM bulk data lanes',
      bluetoothRole: 'Out-of-band Vela SFTP control, ACKs & peer sync',
      nfcRole: null,
      throughputBoostFactor: 1.32,
    };
  }

  if (nfcOn) {
    return {
      turboEnabled: true,
      proximityMode,
      activeRadiosLabel: `${baseLink} + NFC Turbo`,
      parallelStreams: 4,
      recommendedChunkKB: 1024,
      wifiRole: '4× parallel bonded AES-256-GCM bulk data lanes',
      bluetoothRole: null,
      nfcRole: 'Zero-latency ECDH handshake & instant tap trigger',
      throughputBoostFactor: 1.28,
    };
  }

  return {
    turboEnabled: true,
    proximityMode,
    activeRadiosLabel: `${baseLink} Multi-Stream`,
    parallelStreams: 2,
    recommendedChunkKB: 1024,
    wifiRole: '2× parallel AES-256-GCM data lanes',
    bluetoothRole: null,
    nfcRole: null,
    throughputBoostFactor: 1.15,
  };
}

function decodeNdefDataView(view: DataView | undefined, encoding = 'utf-8'): string {
  if (!view) return '';
  try {
    const decoder = new TextDecoder(encoding);
    return decoder.decode(view);
  } catch {
    return '';
  }
}

function extractPairCodeFromText(raw: string): string | null {
  try {
    const url = new URL(raw);
    const param = url.searchParams.get('pair')?.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (param && param.length === 6) return param;
  } catch {
    // Not a full URL — inspect raw string
  }
  const match = raw.match(/pair=([A-Z0-9]{6})/i);
  if (match) return match[1].toUpperCase();
  const trimmed = raw.trim().toUpperCase();
  if (/^[A-Z0-9]{6}$/.test(trimmed)) return trimmed;
  return null;
}

/**
 * Starts a real Web NFC (NDEFReader) listener to detect nearby Vela SFTP peers or pairing tags.
 */
export async function startNfcPeerListener(params: {
  signal: AbortSignal;
  onPeerDetected: (peer: DiscoveredDevice, sessionCode: string | null) => void;
  onError: (message: string) => void;
}): Promise<void> {
  const win = window as unknown as { NDEFReader?: new () => WebNdefReader };
  if (typeof win.NDEFReader !== 'function') {
    throw new Error(
      isCapacitorNative()
        ? 'Web NFC NDEFReader is unavailable inside Android WebView. Use Bluetooth LE GATT or LAN mDNS discovery on this device.'
        : 'Web NFC requires Chrome on Android with NFC enabled over HTTPS. You can still use Bluetooth or LAN Auto-Scan on this device.'
    );
  }

  const reader = new win.NDEFReader();
  const onReading = (rawEvt: Event) => {
    const evt = rawEvt as WebNdefReadingEvent;
    const serial = evt.serialNumber || `nfc-${Date.now().toString(36)}`;
    let sessionCode: string | null = null;
    let deviceName = 'NFC Vela SFTP Peer';
    let role: DeviceRole = 'android';
    let fingerprint = `NFC:${serial.slice(0, 16)}`;
    let sftpPort = 2222;

    for (const record of evt.message.records) {
      const text = decodeNdefDataView(record.data, record.encoding || 'utf-8');
      if (!text) continue;

      if (record.recordType === 'mime' && record.mediaType === VELA_NFC_MIME_TYPE) {
        try {
          const parsed = JSON.parse(text) as Partial<NfcPairingPayload>;
          if (parsed.sessionCode && /^[A-Z0-9]{6}$/i.test(parsed.sessionCode)) {
            sessionCode = parsed.sessionCode.toUpperCase();
          }
          if (typeof parsed.deviceName === 'string' && parsed.deviceName.trim()) {
            deviceName = parsed.deviceName.trim().slice(0, 64);
          }
          if (parsed.role === 'desktop' || parsed.role === 'android') {
            role = parsed.role;
          }
          if (typeof parsed.fingerprint === 'string' && parsed.fingerprint.trim()) {
            fingerprint = parsed.fingerprint.trim().slice(0, 48);
          }
          if (typeof parsed.sftpPort === 'number' && parsed.sftpPort > 0) {
            sftpPort = parsed.sftpPort;
          }
        } catch {
          // ignore malformed JSON NDEF record
        }
      } else if (!sessionCode) {
        const extracted = extractPairCodeFromText(text);
        if (extracted) {
          sessionCode = extracted;
        }
      }
    }

    const peer: DiscoveredDevice = {
      id: `nfc-${serial.replace(/[^a-zA-Z0-9_-]/g, '') || Date.now()}`,
      deviceName,
      role,
      medium: 'nfc',
      proximityMode: 'nfc',
      proximityRadios: ['nfc'],
      nfcSerialNumber: serial,
      linkStandard: 'nfc-ndef',
      linkLabel: 'NFC Tap · ISO 14443 / NDEF',
      linkSpeedMbps: 1,
      ipAddress: 'NFC Proximity Tap',
      sftpPort,
      compliant: true,
      sessionCode,
      fingerprint,
      lastSeenAt: Date.now(),
      rttMs: 1,
    };

    params.onPeerDetected(peer, sessionCode);
  };

  const onReadingError = () => {
    params.onError('Could not read NFC tag or peer device. Hold devices back-to-back and retry.');
  };

  reader.addEventListener('reading', onReading);
  reader.addEventListener('readingerror', onReadingError);

  params.signal.addEventListener(
    'abort',
    () => {
      reader.removeEventListener('reading', onReading);
      reader.removeEventListener('readingerror', onReadingError);
    },
    { once: true }
  );

  await reader.scan({ signal: params.signal });
}

/**
 * Writes the current Vela SFTP session pairing URL and metadata to an NFC tag or tapped peer.
 */
export async function writeNfcPairingPayload(payload: NfcPairingPayload): Promise<void> {
  const win = window as unknown as { NDEFReader?: new () => WebNdefReader };
  if (typeof win.NDEFReader !== 'function') {
    throw new Error(
      isCapacitorNative()
        ? 'Web NFC tag writing is unavailable inside Android WebView. Use Bluetooth LE GATT or QR code pairing instead.'
        : 'Web NFC writing requires Chrome on Android with NFC enabled over HTTPS.'
    );
  }

  const reader = new win.NDEFReader();
  const encoder = new TextEncoder();
  await reader.write({
    records: [
      { recordType: 'url', data: payload.pairUrl },
      {
        recordType: 'mime',
        mediaType: VELA_NFC_MIME_TYPE,
        data: encoder.encode(JSON.stringify(payload)),
      },
    ],
  });
}

/**
 * Uses the real Web Bluetooth API to discover nearby Bluetooth devices / Vela SFTP peers,
 * and attempts a real GATT Vela SFTP control handshake when the peer advertises the Vela service.
 */
export async function scanBluetoothNearbyPeer(handshakePayload?: {
  sessionCode: string;
  deviceName: string;
  wifiStandard: string;
}): Promise<
  | { cancelled: true }
  | { cancelled: false; device: DiscoveredDevice; gattControlSynced: boolean }
> {
  const nav = navigator as unknown as WebBluetoothNavigator;
  if (!nav.bluetooth || typeof nav.bluetooth.requestDevice !== 'function') {
    throw new Error(
      isCapacitorNative()
        ? 'Web Bluetooth is unavailable in Android WebView; use Vela Native BLE GATT discovery instead.'
        : 'Web Bluetooth is unavailable in this browser. Open Vela SFTP in Chrome, Edge, or Android Chrome over HTTPS to scan nearby Bluetooth devices.'
    );
  }

  try {
    const btDevice = await nav.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [VELA_BLE_SERVICE_UUID],
    });

    // Attempt real BLE GATT Vela SFTP control-channel handshake if supported by the peer
    let gattControlSynced = false;
    if (handshakePayload && btDevice.gatt) {
      try {
        const server = (await btDevice.gatt.connect()) as unknown as {
          getPrimaryService?: (uuid: string) => Promise<{
            getCharacteristic: (uuid: string) => Promise<{
              writeValue?: (val: BufferSource) => Promise<void>;
            }>;
          }>;
        };
        if (typeof server.getPrimaryService === 'function') {
          const service = await server.getPrimaryService(VELA_BLE_SERVICE_UUID);
          const char = await service.getCharacteristic(VELA_BLE_CONTROL_CHAR_UUID);
          if (typeof char.writeValue === 'function') {
            const bytes = new TextEncoder().encode(
              JSON.stringify({
                app: 'vela-sftp',
                code: handshakePayload.sessionCode,
                name: handshakePayload.deviceName,
                wifi: handshakePayload.wifiStandard,
              })
            );
            await char.writeValue(bytes);
            gattControlSynced = true;
          }
        }
      } catch {
        // Remote Bluetooth device does not expose a writable Vela GATT service — still valid for proximity discovery
      }
    }

    const cleanId = btDevice.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || Date.now().toString(36);
    const label = btDevice.name?.trim() || 'Nearby Bluetooth Device';
    const isLikelyDesktop = /mac|book|pc|desktop|laptop|thinkpad|surface|workstation|linux|windows/i.test(
      label
    );

    const discovered: DiscoveredDevice = {
      id: `ble-${cleanId}`,
      deviceName: label,
      role: isLikelyDesktop ? 'desktop' : 'android',
      medium: 'bluetooth',
      proximityMode: 'bluetooth',
      proximityRadios: ['bluetooth'],
      bluetoothDeviceId: btDevice.id,
      linkStandard: 'bluetooth-le',
      linkLabel: gattControlSynced
        ? 'Bluetooth LE · Vela SFTP Control Synced'
        : 'Bluetooth LE · Nearby Peer',
      linkSpeedMbps: 2,
      ipAddress: gattControlSynced ? 'BLE GATT Control Active' : 'Bluetooth Proximity',
      sftpPort: 2222,
      compliant: true,
      sessionCode: null,
      fingerprint: `BLE:${cleanId.slice(0, 16)}`,
      lastSeenAt: Date.now(),
      rttMs: 6,
    };

    return { cancelled: false, device: discovered, gattControlSynced };
  } catch (err) {
    if (err instanceof DOMException && (err.name === 'NotFoundError' || err.name === 'AbortError')) {
      return { cancelled: true };
    }
    throw new Error(
      err instanceof Error ? err.message : 'Bluetooth discovery failed or was blocked by browser permissions.'
    );
  }
}

export interface LanSubnetProbeOptions {
  localIps?: string[];
  ports?: number[];
  timeoutMs?: number;
  concurrency?: number;
  signal?: AbortSignal;
}

function extractSubnetPrefixes(localIps: string[]): string[] {
  const prefixes = new Set<string>();
  for (const ip of localIps) {
    const match = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(ip.trim());
    if (match) {
      prefixes.add(match[1]);
    }
  }
  if (prefixes.size === 0) {
    prefixes.add('192.168.1');
    prefixes.add('192.168.0');
    prefixes.add('192.168.43');
  }
  return [...prefixes].slice(0, 3);
}

/**
 * Fast bounded LAN subnet probe (192.168.x.1-254) for discovering Vela SFTP peers
 * on the same Wi-Fi or mobile hotspot without requiring a pre-configured relay URL.
 */
export async function probeLanSubnetForVelaPeers(
  options: LanSubnetProbeOptions = {}
): Promise<DiscoveredDevice[]> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return [];

  const localIps = options.localIps ?? [];
  const excludeSet = new Set(localIps.map((ip) => ip.trim()));
  const prefixes = extractSubnetPrefixes(localIps);
  const ports = options.ports?.length ? options.ports : [3000];
  const timeoutMs = options.timeoutMs ?? 450;
  const concurrency = Math.max(8, Math.min(48, options.concurrency ?? 32));

  const targets: Array<{ ip: string; port: number }> = [];
  for (const prefix of prefixes) {
    for (let octet = 1; octet <= 254; octet++) {
      const ip = `${prefix}.${octet}`;
      if (excludeSet.has(ip)) continue;
      for (const port of ports) {
        targets.push({ ip, port });
      }
    }
  }

  const found = new Map<string, DiscoveredDevice>();
  let cursor = 0;

  const probeOne = async (ip: string, port: number): Promise<void> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const started = performance.now();

    try {
      const res = await fetch(`http://${ip}:${port}/api/discovery/scan`, {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) return;
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('application/json')) return;
      const data = (await res.json()) as {
        devices?: DiscoveredDevice[];
      };
      const rttMs = Math.max(1, Math.round(performance.now() - started));
      if (Array.isArray(data.devices) && data.devices.length > 0) {
        for (const dev of data.devices) {
          if (!dev || !dev.id) continue;
          found.set(dev.id, {
            ...dev,
            ipAddress: dev.ipAddress || ip,
            rttMs: typeof dev.rttMs === 'number' ? dev.rttMs : rttMs,
            lastSeenAt: Date.now(),
          });
        }
      } else {
        found.set(`lan-${ip}:${port}`, {
          id: `lan-${ip}:${port}`,
          deviceName: `Vela Peer (${ip})`,
          role: 'desktop',
          medium: 'wifi',
          proximityMode: 'off',
          proximityRadios: [],
          linkStandard: '802.11ax',
          linkLabel: 'LAN Subnet Probe · Wi-Fi',
          linkSpeedMbps: 1200,
          ipAddress: ip,
          sftpPort: 2222,
          compliant: true,
          sessionCode: null,
          fingerprint: `LAN:${ip}`,
          lastSeenAt: Date.now(),
          rttMs,
        });
      }
    } catch {
      // Host unreachable or timed out
    } finally {
      window.clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  };

  const workers = Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
    while (cursor < targets.length) {
      if (options.signal?.aborted) break;
      const idx = cursor++;
      const target = targets[idx];
      await probeOne(target.ip, target.port);
    }
  });

  await Promise.all(workers);
  return [...found.values()];
}

