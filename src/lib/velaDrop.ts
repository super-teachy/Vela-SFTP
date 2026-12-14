import {
  hasConfiguredServerUrl,
  isCapacitorNative,
  isGitHubPagesStaticHostWithoutServer,
  wsUrl,
} from './serverConfig';
import type {
  DeviceRole,
  DropDiscoveryMode,
  DropRoleMode,
  FolderManifestEntry,
  GlobalShareType,
  IncomingVelaDropOffer,
  VelaDropPeer,
} from '../types/transfer';

export const VELA_DROP_PROTOCOL = 'vela-sftp-drop-v1';
export const VELA_NFC_DROP_MIME_TYPE = 'application/vnd.vela.drop+json';

export function deriveVelaTag(fingerprint: string, deviceId: string): string {
  const cleaned = fingerprint.replace(/^SHA256:/i, '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (cleaned.length >= 4) {
    return `VELA-${cleaned.slice(0, 4)}`;
  }
  const fallback = deviceId.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 4).padEnd(4, 'X');
  return `VELA-${fallback}`;
}

export function getDropDiscoveryLabel(mode: DropDiscoveryMode): string {
  switch (mode) {
    case 'nfc+bluetooth':
      return 'NFC + Bluetooth';
    case 'bluetooth':
      return 'Bluetooth Only';
    case 'wifi':
      return 'Wi-Fi Proprietary';
    case 'all':
      return 'All Radios (Wi-Fi + BT + NFC)';
  }
}

export function getDropDiscoveryShortLabel(mode: DropDiscoveryMode): string {
  switch (mode) {
    case 'nfc+bluetooth':
      return 'NFC + Bluetooth';
    case 'bluetooth':
      return 'Bluetooth';
    case 'wifi':
      return 'Wi-Fi';
    case 'all':
      return 'Wi-Fi + BT + NFC';
  }
}

export function isWifiRadarIncluded(mode: DropDiscoveryMode): boolean {
  return mode === 'wifi' || mode === 'all';
}

export function isBluetoothDropIncluded(mode: DropDiscoveryMode): boolean {
  return mode === 'nfc+bluetooth' || mode === 'bluetooth' || mode === 'all';
}

export function isNfcDropIncluded(mode: DropDiscoveryMode): boolean {
  return mode === 'nfc+bluetooth' || mode === 'all';
}

/**
 * Filters real discovered Vela SFTP peers according to the user's selected proprietary discovery radio.
 */
export function filterDropPeersByDiscovery(
  peers: VelaDropPeer[],
  selfDeviceId: string,
  mode: DropDiscoveryMode
): VelaDropPeer[] {
  return peers.filter((peer) => {
    if (peer.id === selfDeviceId) return false;
    if (mode === 'all') return true;
    if (mode === 'wifi') {
      return peer.source === 'wifi-radar';
    }
    if (mode === 'bluetooth') {
      return (
        peer.source === 'bluetooth-gatt' ||
        peer.discoveryMode === 'bluetooth' ||
        peer.discoveryMode === 'nfc+bluetooth' ||
        peer.discoveryMode === 'all'
      );
    }
    if (mode === 'nfc+bluetooth') {
      return (
        peer.source === 'bluetooth-gatt' ||
        peer.source === 'nfc-tap' ||
        peer.discoveryMode === 'nfc+bluetooth' ||
        peer.discoveryMode === 'bluetooth' ||
        peer.discoveryMode === 'all'
      );
    }
    return true;
  });
}

export interface DropPresenceState {
  deviceId: string;
  velaTag: string;
  deviceName: string;
  role: DeviceRole;
  dropMode: DropRoleMode;
  discoveryMode: DropDiscoveryMode;
  wifiStandard: string;
  linkLabel: string;
  fingerprint: string;
}

export type RadarStatus = 'live' | 'connecting' | 'local-wifi' | 'offline';

export interface VelaDropClientCallbacks {
  onConnectionChange: (connected: boolean) => void;
  onStatusChange?: (status: RadarStatus) => void;
  onPeersUpdate: (peers: VelaDropPeer[]) => void;
  onIncomingOffer: (offer: IncomingVelaDropOffer) => void;
  onOfferAccepted: (info: { offerId: string; fromPeerId: string; fromDeviceName: string; fromVelaTag: string }) => void;
  onOfferDeclined: (info: { offerId: string; fromPeerId: string; fromDeviceName: string; reason: string }) => void;
  onOfferCancelled: (info: { offerId: string; fromPeerId: string }) => void;
  onOfferCompleted: (info: {
    offerId: string;
    fromPeerId: string;
    fromDeviceName: string;
    receivedFiles: number;
    totalBytes: number;
    averageSpeedMBps: number;
  }) => void;
  onError: (message: string, offerId?: string) => void;
}

function getDropWsUrl(): string {
  return wsUrl('/ws/drop');
}

/**
 * Real-time WebSocket client for the proprietary Vela Drop radar (/ws/drop).
 * Maintains server-authoritative peer discovery and instant SHAREit/Xender-style Send/Receive handshakes.
 */
export class VelaDropClient {
  private ws: WebSocket | null = null;
  private presence: DropPresenceState;
  private readonly callbacks: VelaDropClientCallbacks;
  private destroyed = false;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private reconnectAttempts = 0;

  constructor(initialPresence: DropPresenceState, callbacks: VelaDropClientCallbacks) {
    this.presence = initialPresence;
    this.callbacks = callbacks;
    this.connect();
  }

  private send(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private connect(): void {
    if (this.destroyed) return;
    if (
      (isCapacitorNative() && !hasConfiguredServerUrl()) ||
      isGitHubPagesStaticHostWithoutServer()
    ) {
      this.callbacks.onConnectionChange(false);
      this.callbacks.onStatusChange?.(
        isGitHubPagesStaticHostWithoutServer() ? 'offline' : 'local-wifi'
      );
      return;
    }

    this.callbacks.onStatusChange?.('connecting');
    const ws = new WebSocket(getDropWsUrl());
    this.ws = ws;

    ws.onopen = () => {
      if (this.destroyed) {
        ws.close();
        return;
      }
      this.reconnectAttempts = 0;
      this.callbacks.onConnectionChange(true);
      this.callbacks.onStatusChange?.('live');
      this.send({
        type: 'drop:register',
        protocol: VELA_DROP_PROTOCOL,
        ...this.presence,
      });

      if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        this.send({ type: 'ping' });
      }, 20_000);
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
      if (type === 'drop:peers' && Array.isArray(msg.peers)) {
        this.callbacks.onPeersUpdate(msg.peers as VelaDropPeer[]);
        return;
      }
      if (type === 'drop:incoming' && msg.offerId && msg.shareId && msg.fromPeer) {
        this.callbacks.onIncomingOffer(msg as unknown as IncomingVelaDropOffer);
        return;
      }
      if (type === 'drop:accepted') {
        this.callbacks.onOfferAccepted({
          offerId: String(msg.offerId || ''),
          fromPeerId: String(msg.fromPeerId || ''),
          fromDeviceName: String(msg.fromDeviceName || 'Vela Peer'),
          fromVelaTag: String(msg.fromVelaTag || 'VELA'),
        });
        return;
      }
      if (type === 'drop:declined') {
        this.callbacks.onOfferDeclined({
          offerId: String(msg.offerId || ''),
          fromPeerId: String(msg.fromPeerId || ''),
          fromDeviceName: String(msg.fromDeviceName || 'Vela Peer'),
          reason: String(msg.reason || 'Declined by receiver'),
        });
        return;
      }
      if (type === 'drop:cancelled') {
        this.callbacks.onOfferCancelled({
          offerId: String(msg.offerId || ''),
          fromPeerId: String(msg.fromPeerId || ''),
        });
        return;
      }
      if (type === 'drop:completed') {
        this.callbacks.onOfferCompleted({
          offerId: String(msg.offerId || ''),
          fromPeerId: String(msg.fromPeerId || ''),
          fromDeviceName: String(msg.fromDeviceName || 'Vela Peer'),
          receivedFiles: Number(msg.receivedFiles) || 1,
          totalBytes: Number(msg.totalBytes) || 0,
          averageSpeedMBps: Number(msg.averageSpeedMBps) || 0,
        });
        return;
      }
      if (type === 'drop:error') {
        this.callbacks.onError(
          String(msg.message || 'Vela Drop radar error.'),
          typeof msg.offerId === 'string' ? msg.offerId : undefined
        );
      }
    };

    ws.onerror = () => {
      // handled cleanly in onclose reconnect
    };

    ws.onclose = () => {
      if (this.pingTimer !== null) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      this.callbacks.onConnectionChange(false);
      if (this.destroyed) return;

      this.reconnectAttempts += 1;
      if (isCapacitorNative()) {
        if (!hasConfiguredServerUrl()) {
          this.callbacks.onStatusChange?.('local-wifi');
          return;
        }
        if (this.reconnectAttempts > 2) {
          this.callbacks.onStatusChange?.('offline');
          return;
        }
      } else if (this.reconnectAttempts > 5) {
        this.callbacks.onStatusChange?.('offline');
        return;
      }

      this.callbacks.onStatusChange?.('connecting');
      const delay = Math.min(8000, 1000 * Math.pow(1.6, Math.min(this.reconnectAttempts, 5)));
      this.reconnectTimer = window.setTimeout(() => this.connect(), delay);
    };
  }

  public updatePresence(next: DropPresenceState): void {
    this.presence = next;
    this.send({
      type: 'drop:presence',
      protocol: VELA_DROP_PROTOCOL,
      ...next,
    });
  }

  public sendDropOffer(payload: {
    offerId: string;
    targetPeerId: string;
    shareId: string;
    shareType: GlobalShareType;
    keyBase64Url: string;
    discoveryChannel: string;
    totalSize: number;
    fileCount: number;
    files: FolderManifestEntry[];
  }): boolean {
    return this.send({
      type: 'drop:offer',
      ...payload,
    });
  }

  public acceptOffer(targetPeerId: string, offerId: string): boolean {
    return this.send({
      type: 'drop:accept',
      targetPeerId,
      offerId,
    });
  }

  public declineOffer(targetPeerId: string, offerId: string, reason?: string): boolean {
    return this.send({
      type: 'drop:decline',
      targetPeerId,
      offerId,
      reason: reason || 'Declined by receiver',
    });
  }

  public cancelOffer(targetPeerId: string, offerId: string): boolean {
    return this.send({
      type: 'drop:cancel',
      targetPeerId,
      offerId,
    });
  }

  public notifyComplete(payload: {
    targetPeerId: string;
    offerId: string;
    receivedFiles: number;
    totalBytes: number;
    averageSpeedMBps: number;
  }): boolean {
    return this.send({
      type: 'drop:complete',
      ...payload,
    });
  }

  public reconnect(): void {
    if (this.destroyed) return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.reconnectAttempts = 0;
    if (this.ws) {
      const oldWs = this.ws;
      this.ws = null;
      oldWs.onclose = null;
      try {
        oldWs.close(1000, 'server-url-changed');
      } catch {
        // ignore
      }
    }
    this.connect();
  }

  public destroy(): void {
    this.destroyed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000, 'client-destroy');
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}

/**
 * Writes a live encrypted Vela Drop link directly onto an NFC target or tap-to-receive Android phone
 * using the real Web NFC API (NDEFReader).
 */
export async function beamDropOfferOverNfc(params: {
  shareUrl: string;
  senderName: string;
  velaTag: string;
  fileCount: number;
  totalSize: number;
}): Promise<void> {
  const win = window as unknown as {
    NDEFReader?: new () => {
      write: (msg: {
        records: Array<{ recordType: string; mediaType?: string; data: string | BufferSource }>;
      }) => Promise<void>;
    };
  };
  if (typeof win.NDEFReader !== 'function') {
    throw new Error(
      'Web NFC beam requires Android Chrome (89+) over HTTPS. Use Wi-Fi Radar or Bluetooth on this device.'
    );
  }
  const reader = new win.NDEFReader();
  const encoder = new TextEncoder();
  await reader.write({
    records: [
      { recordType: 'url', data: params.shareUrl },
      {
        recordType: 'mime',
        mediaType: VELA_NFC_DROP_MIME_TYPE,
        data: encoder.encode(
          JSON.stringify({
            protocol: VELA_DROP_PROTOCOL,
            senderName: params.senderName,
            velaTag: params.velaTag,
            fileCount: params.fileCount,
            totalSize: params.totalSize,
            shareUrl: params.shareUrl,
          })
        ),
      },
    ],
  });
}
