import { computeSha256, formatFileReadError, readBlobSlice } from './sftpCrypto';
import type { FolderManifestEntry, GlobalShareType, P2PSeedingState } from '../types/transfer';

// 48 KB raw chunk -> 49,184 bytes encrypted frame (safely below universal 64 KB WebRTC SCTP limit)
export const P2P_CHUNK_SIZE_BYTES = 48 * 1024;

// Unlimited direct peer-to-peer file or folder sharing (no size limit, 0 bytes uploaded to server)
export const P2P_UNLIMITED_SIZE = true;
export const MAX_P2P_SHARE_BYTES = Number.MAX_SAFE_INTEGER;

// Full SHA-256 verification for files up to 200 MB; larger P2P files rely on per-chunk AES-256-GCM authentication tags
export const MAX_EAGER_SHA256_BYTES = 200 * 1024 * 1024;

// Threshold above which we offer direct-to-disk streaming via File System Access API when supported
export const DISK_STREAM_THRESHOLD_BYTES = 256 * 1024 * 1024;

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
export async function tryOpenDiskSaveStream(
  suggestedName: string
): Promise<{ stream: DiskWritableStream | null; cancelled: boolean }> {
  const win = window as unknown as {
    showSaveFilePicker?: (opts: { suggestedName: string }) => Promise<{
      createWritable: () => Promise<DiskWritableStream>;
    }>;
  };
  if (typeof win.showSaveFilePicker !== 'function') {
    return { stream: null, cancelled: false };
  }
  try {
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

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

const BUFFER_HIGH_WATERMARK = 1024 * 1024; // 1 MB
const BUFFER_LOW_THRESHOLD = 256 * 1024; // 256 KB

function getSignalWsUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws/signal`;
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

function waitForBufferDrain(channel: RTCDataChannel): Promise<void> {
  if (channel.readyState !== 'open') {
    return Promise.reject(new Error('Peer data channel closed during transfer.'));
  }
  if (channel.bufferedAmount <= BUFFER_HIGH_WATERMARK) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onLow = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error('Peer connection closed while streaming.'));
    };
    const cleanup = () => {
      channel.removeEventListener('bufferedamountlow', onLow);
      channel.removeEventListener('close', onClose);
      channel.removeEventListener('error', onClose);
    };
    channel.addEventListener('bufferedamountlow', onLow);
    channel.addEventListener('close', onClose);
    channel.addEventListener('error', onClose);
  });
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
  completedAck: boolean;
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

  private ws: WebSocket | null = null;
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

    this.connectSignaling();
  }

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
    this.seedingState = 'connecting';
    this.emitStatus();

    const ws = new WebSocket(getSignalWsUrl());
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
        this.reconnectTimer = window.setTimeout(() => this.connectSignaling(), delayMs);
      }
    };
  }

  private async handlePeerJoined(peerId: string): Promise<void> {
    if (this.destroyed) return;
    if (this.peers.has(peerId)) {
      this.cleanupPeer(peerId);
    }

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const dc = pc.createDataChannel('vela-p2p-file', { ordered: true });
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = BUFFER_LOW_THRESHOLD;

    const slot: HostPeerSlot = {
      peerId,
      pc,
      dc,
      pendingIce: [],
      remoteDescSet: false,
      cancelled: false,
      completedAck: false,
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
      if (
        pc.connectionState === 'failed' ||
        pc.connectionState === 'disconnected' ||
        pc.connectionState === 'closed'
      ) {
        this.cleanupPeer(peerId);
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
          slot.completedAck = true;
          this.cleanupPeer(peerId);
          return;
        }
        if (parsed.type === 'request-file' && this.shareType === 'folder') {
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
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.sendSignal({
        type: 'signal:offer',
        shareId: this.shareId,
        peerId,
        sdp: pc.localDescription?.toJSON() ?? offer,
      });
    } catch {
      this.cleanupPeer(peerId);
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

        if (dc.bufferedAmount > BUFFER_HIGH_WATERMARK) {
          await waitForBufferDrain(dc);
        }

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
    let ws: WebSocket | null = null;
    let pc: RTCPeerConnection | null = null;
    let dc: RTCDataChannel | null = null;
    let peerId: string | null = null;
    let remoteDescSet = false;
    const pendingIce: RTCIceCandidateInit[] = [];
    let connectTimeout: number | null = null;

    const cleanup = () => {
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
    ws = new WebSocket(getSignalWsUrl());

    connectTimeout = window.setTimeout(() => {
      fail('Direct peer-to-peer connection timed out. Ensure the sender tab is open and online.');
    }, 25_000);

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

                try {
                  if (channel.readyState === 'open') {
                    channel.send(JSON.stringify({ type: 'ack-complete' }));
                  }
                } catch {
                  // ignore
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
      pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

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
        } else if (st === 'failed') {
          fail('Direct peer-to-peer NAT traversal failed on this network.');
        }
      };

      pc.ondatachannel = (event) => {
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
          callbacks.onStage('Exchanging ICE candidates for direct device-to-device stream…');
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
    let ws: WebSocket | null = null;
    let pc: RTCPeerConnection | null = null;
    let dc: RTCDataChannel | null = null;
    let peerId: string | null = null;
    let remoteDescSet = false;
    const pendingIce: RTCIceCandidateInit[] = [];
    let connectTimeout: number | null = null;

    const cleanup = () => {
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
    ws = new WebSocket(getSignalWsUrl());

    connectTimeout = window.setTimeout(() => {
      fail('Direct peer-to-peer connection timed out. Ensure the sender tab is open and online.');
    }, 25_000);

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
      pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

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
        } else if (st === 'failed') {
          fail('Direct peer-to-peer NAT traversal failed on this network.');
        }
      };

      pc.ondatachannel = (event) => {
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
          callbacks.onStage('Exchanging ICE candidates for direct folder stream…');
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
