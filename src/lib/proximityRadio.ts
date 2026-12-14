import { isVelaNativeAvailable } from '../native/velaNative';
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
      filters?: Array<{ services?: string[] }>;
      optionalServices?: string[];
    }) => Promise<WebBluetoothDevice>;
    getAvailability?: () => Promise<boolean>;
  };
}

export function getProximityCapabilities(): ProximityCapabilities {
  if (typeof window === 'undefined') {
    return { webNfcSupported: false, webBluetoothSupported: false, secureContext: false };
  }
  const win = window as any;
  if (typeof win.VelaNative !== 'undefined') {
    return {
      webNfcSupported: true,
      webBluetoothSupported: true,
      secureContext: true,
    };
  }
  const nav = navigator as unknown as WebBluetoothNavigator;
  return {
    webNfcSupported: false,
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

/** Starts the native Android NFC listener when the native bridge is available. */
export async function startNfcPeerListener(params: {
  signal: AbortSignal;
  onPeerDetected: (peer: DiscoveredDevice, sessionCode: string | null) => void;
  onError: (message: string) => void;
}): Promise<void> {
  const win = window as any;
  if (typeof win.VelaNative !== 'undefined' && typeof win.VelaNative.startNfcBeam === 'function') {
    win.VelaNative.startNfcBeam();
    const handleNativeNfc = (evt: Event) => {
      const detail = (evt as CustomEvent).detail;
      const serial = detail?.serial || `nfc-${Date.now().toString(36)}`;
      const peer: DiscoveredDevice = {
        id: `nfc-${serial}`,
        deviceName: 'NFC Vela SFTP Peer',
        role: 'android',
        medium: 'nfc',
        proximityMode: 'nfc',
        proximityRadios: ['nfc'],
        nfcSerialNumber: serial,
        linkStandard: 'nfc-ndef',
        linkLabel: 'NFC Tap · Native Android Beam',
        linkSpeedMbps: 1,
        ipAddress: 'NFC Proximity Tap',
        sftpPort: 2222,
        compliant: true,
        sessionCode: detail?.text ? extractPairCodeFromText(detail.text) : null,
        fingerprint: `NFC:${serial.slice(0, 16)}`,
        lastSeenAt: Date.now(),
        rttMs: 1,
      };
      params.onPeerDetected(peer, peer.sessionCode);
    };
    window.addEventListener('vela:nfcPeer', handleNativeNfc);
    params.signal.addEventListener(
      'abort',
      () => {
        window.removeEventListener('vela:nfcPeer', handleNativeNfc);
      },
      { once: true }
    );
    return;
  }
  void params;
  throw new Error('NFC is only available in the native Android app. Use Bluetooth or QR pairing on the web.');
}

/**
 * Starts native Android NFC pairing.
 */
export async function writeNfcPairingPayload(payload: NfcPairingPayload): Promise<void> {
  const win = window as any;
  if (typeof win.VelaNative !== 'undefined' && typeof win.VelaNative.startNfcBeam === 'function') {
    win.VelaNative.startNfcBeam();
    return;
  }
  void payload;
  throw new Error('NFC pairing is only available in the native Android app. Use Bluetooth or QR pairing on the web.');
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
  const win = window as any;
  if (typeof win.VelaNative !== 'undefined' && typeof win.VelaNative.requestEnableBluetooth === 'function') {
    win.VelaNative.requestEnableBluetooth();
    return { cancelled: true };
  }
  const nav = navigator as unknown as WebBluetoothNavigator;
  if (!nav.bluetooth || typeof nav.bluetooth.requestDevice !== 'function') {
    throw new Error(
      isVelaNativeAvailable()
        ? 'Web Bluetooth is unavailable in Android WebView; use Vela Native BLE GATT discovery instead.'
        : 'Web Bluetooth is unavailable in this browser. Open Vela SFTP in Chrome, Edge, or Android Chrome over HTTPS to scan nearby Bluetooth devices.'
    );
  }

  try {
    const btDevice = await nav.bluetooth.requestDevice({
      filters: [{ services: [VELA_BLE_SERVICE_UUID] }],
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
