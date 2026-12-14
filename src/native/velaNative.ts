import type { WifiStandardId } from '../types/transfer';

export interface PluginListenerHandle {
  remove(): Promise<void>;
}

export interface CheckWifiLinkOptions {
  strictWifi5Plus?: boolean;
}

export interface WifiLinkInfo {
  connected: boolean;
  localIp?: string;
  frequencyMhz: number;
  linkSpeedMbps: number;
  wifiStandard: string;
  isWifi5OrHigher: boolean;
}

export interface StartSftpTransferOptions {
  transferId?: string;
  host: string;
  port?: number;
  username?: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  direction?: 'upload' | 'download';
  localPath?: string;
  remotePath: string;
  fileName?: string;
  dataBase64?: string;
  totalBytes?: number;
  strictWifi5Plus?: boolean;
}

export interface StartSftpTransferResult {
  success: boolean;
  transferId: string;
  fileName: string;
  remotePath: string;
  localPath: string;
  bytesTransferred: number;
  totalBytes: number;
  averageSpeedMbps: number;
  durationMs: number;
}

export interface SendFilesSftpFileItem {
  uri: string;
  fileName?: string;
  relativePath?: string;
  totalBytes?: number;
  transferId?: string;
}

export interface SendFilesSftpOptions {
  transferId?: string;
  host: string;
  port?: number;
  username?: string;
  passwordOrKey?: string;
  password?: string;
  privateKey?: string;
  remoteDir?: string;
  fileUris: Array<string | SendFilesSftpFileItem>;
  strictWifi5Plus?: boolean;
}

export interface SendFilesSftpResult {
  success: boolean;
  filesSent: number;
  totalBytesTransferred: number;
  averageSpeedMbps: number;
  durationMs: number;
  screenLockedDuringTransfer?: boolean;
  wakeLockHeldDuringTransfer?: boolean;
  wifiLockHeldDuringTransfer?: boolean;
  foregroundServiceActive?: boolean;
  transferredFiles: StartSftpTransferResult[];
}

export interface TransferProgressEvent {
  transferId: string;
  fileName: string;
  bytesTransferred: number;
  totalBytes: number;
  speedMbps: number;
  direction?: string;
  completed?: boolean;
  status?: 'transferring' | 'completed' | 'failed';
}

export interface StartSftpServerOptions {
  port?: number;
  username?: string;
  password?: string;
  authToken?: string;
  authorizedPublicKey?: string;
  rootDirectory?: string;
  rootUri?: string;
  deviceName?: string;
  strictWifi5Plus?: boolean;
}

export type StartLocalSftpServerOptions = StartSftpServerOptions;

export interface SftpServerInfo {
  running: boolean;
  hostIp?: string;
  host: string;
  port: number;
  username: string;
  authToken?: string;
  password?: string;
  rootDirectory: string;
  fingerprint: string;
  safTreeUri?: string | null;
}

export type LocalSftpServerInfo = SftpServerInfo;

export interface VelaPermissionsStatus {
  bluetoothScan: boolean;
  bluetoothConnect: boolean;
  bluetoothAdvertise: boolean;
  nearbyWifiDevices: boolean;
  postNotifications: boolean;
  allGranted: boolean;
}

export interface NsdPeer {
  id?: string;
  serviceName?: string;
  deviceName: string;
  platform: string;
  hostIp: string;
  sftpPort: number;
  wifi5Capable: boolean;
  lastSeenAt?: number;
  shareId?: string;
}

export interface BlePeer {
  id: string;
  address: string;
  name: string;
  rssi: number;
  serviceUuids: string[];
  lastSeenAt: number;
}

export interface StartBleHandshakeOptions {
  mode?: 'advertise' | 'connect';
  deviceAddress?: string;
  hostIp?: string;
  sftpPort?: number;
  sessionToken?: string;
  ephemeralPubKey?: string;
  deviceName?: string;
  sessionCode?: string;
  username?: string;
}

export interface BleHandshakeResult {
  mode?: 'advertise' | 'connect';
  advertising?: boolean;
  address?: string;
  deviceName?: string;
  hostIp: string;
  sftpPort: number;
  sessionToken?: string;
  ephemeralPubKey: string;
  username?: string;
  sessionCode?: string;
  serviceUuid: string;
}

export interface PickedDocumentFile {
  uri: string;
  name: string;
  relativePath: string;
  size: number;
  mimeType: string;
}

export interface PickFilesOrFolderOptions {
  mode?: 'files' | 'folder';
  allowMultiple?: boolean;
  mimeTypes?: string[];
}

export interface PickFilesOrFolderResult {
  cancelled: boolean;
  mode: 'files' | 'folder';
  treeUri: string | null;
  treeName: string | null;
  files: PickedDocumentFile[];
}

export interface SftpEndpointProbeResult {
  host: string;
  port: number;
  reachable: boolean;
  authenticated: boolean;
  sftpSubsystemOk: boolean;
  rttMs: number;
  fingerprint: string;
  error?: string | null;
}

export interface DiagnosticFileInfo {
  fileName: string;
  filePath: string;
  uri: string;
  sizeBytes: number;
  sha256: string;
}

export interface DiagnosticsRuntimeState {
  screenInteractive: boolean;
  keyguardLocked: boolean;
  ignoringBatteryOptimizations: boolean;
  foregroundServiceRunning: boolean;
  foregroundActive: boolean;
  wakeLockHeld: boolean;
  wifiLockHeld: boolean;
  activeTransfers: number;
  sftpServerRunning: boolean;
  sftpServerPort: number;
  startedAtMs: number;
}

export interface VelaNativePlugin {
  requestEnableBluetooth(): Promise<{ enabled: boolean }>;
  openWifiSelector(): Promise<{ success: boolean }>;
  startNfcBeam(): Promise<{ beaming: boolean }>;
  checkVelaPermissions(options?: {
    scope?: 'ble' | 'wifi' | 'discovery' | 'notifications' | 'all';
  }): Promise<VelaPermissionsStatus>;
  requestVelaPermissions(options?: {
    scope?: 'ble' | 'wifi' | 'discovery' | 'notifications' | 'all';
  }): Promise<VelaPermissionsStatus>;
  startDiscovery(options?: {
    advertise?: boolean;
    port?: number;
    deviceName?: string;
  }): Promise<{ discovering: boolean; serviceType: string; peers: NsdPeer[] }>;
  stopDiscovery(options?: { unregister?: boolean }): Promise<{ discovering: boolean }>;
  startShareKeepAlive(options: {
    shareId: string;
    deviceName?: string;
    port?: number;
  }): Promise<{ active: boolean }>;
  stopShareKeepAlive(options: { shareId: string }): Promise<{ active: boolean }>;
  scanBlePeers(options?: {
    durationMs?: number;
    includeAllDevices?: boolean;
  }): Promise<{ peers: BlePeer[] }>;
  startBleAdvertise(options?: StartBleHandshakeOptions): Promise<BleHandshakeResult>;
  stopBleAdvertise(): Promise<{ advertising: boolean }>;
  startBleHandshake(options?: StartBleHandshakeOptions): Promise<BleHandshakeResult>;
  stopBleHandshake(): Promise<{ advertising: boolean }>;
  pickFiles(options?: {
    allowMultiple?: boolean;
    mimeTypes?: string[];
  }): Promise<PickFilesOrFolderResult>;
  pickReceiveFolder(): Promise<PickFilesOrFolderResult>;
  pickFilesOrFolder(options?: PickFilesOrFolderOptions): Promise<PickFilesOrFolderResult>;
  checkWifiLink(options?: CheckWifiLinkOptions): Promise<WifiLinkInfo>;
  startSftpTransfer(options: StartSftpTransferOptions): Promise<StartSftpTransferResult>;
  sendFilesSftp(options: SendFilesSftpOptions): Promise<SendFilesSftpResult>;
  cancelSftpTransfer(options: { transferId: string }): Promise<{ cancelled: boolean }>;
  startSftpServer(options?: StartSftpServerOptions): Promise<SftpServerInfo>;
  stopSftpServer(): Promise<{ running: boolean }>;
  startLocalSftpServer(options?: StartLocalSftpServerOptions): Promise<LocalSftpServerInfo>;
  stopLocalSftpServer(): Promise<{ running: boolean }>;
  getLocalSftpServerStatus(): Promise<LocalSftpServerInfo>;
  stageTempFileChunk(options: {
    fileId: string;
    dataBase64: string;
    append?: boolean;
  }): Promise<{ localPath: string }>;
  deleteTempFile(options: { localPath: string }): Promise<{ deleted: boolean }>;
  probeSftpEndpoint(options: {
    host: string;
    port?: number;
    username?: string;
    passwordOrKey?: string;
    password?: string;
    timeoutMs?: number;
  }): Promise<SftpEndpointProbeResult>;
  createDiagnosticFile(options?: {
    sizeMb?: number;
    fileName?: string;
  }): Promise<DiagnosticFileInfo>;
  deleteDiagnosticFile(options: {
    filePath?: string;
    localPath?: string;
  }): Promise<{ deleted: boolean }>;
  getDiagnosticsRuntimeState(): Promise<DiagnosticsRuntimeState>;
  addListener(
    eventName: 'transferProgress',
    listenerFunc: (event: TransferProgressEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'peerFound',
    listenerFunc: (peer: NsdPeer) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'peerDiscovered',
    listenerFunc: (peer: NsdPeer) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'peerLost',
    listenerFunc: (peer: NsdPeer) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'blePeerDiscovered',
    listenerFunc: (peer: BlePeer) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'bleHandshakeReceived',
    listenerFunc: (handshake: BleHandshakeResult) => void
  ): Promise<PluginListenerHandle>;
  removeAllListeners(): Promise<void>;
}

export const VelaNative: VelaNativePlugin = new Proxy({} as VelaNativePlugin, {
  get(_target, prop: string) {
    if (prop === 'addListener') {
      return async (_eventName: string, _listenerFunc: any): Promise<PluginListenerHandle> => {
        return { async remove() {} };
      };
    }
    if (prop === 'removeAllListeners') {
      return async () => {};
    }
    return async (...args: any[]) => {
      const vn = (window as any).VelaNative;
      if (vn && typeof vn[prop] === 'function') {
        const rawRes = vn[prop](...args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : a)));
        if (typeof rawRes === 'string') {
          try {
            return JSON.parse(rawRes);
          } catch {
            return rawRes;
          }
        }
        return rawRes;
      }
      throw new Error(`Native bridge method window.VelaNative.${prop} is not available.`);
    };
  },
});

export function getVelaNative(): any | null {
  if (typeof window !== 'undefined' && typeof (window as any).VelaNative !== 'undefined') {
    return (window as any).VelaNative;
  }
  return null;
}

export function isVelaNativeAvailable(): boolean {
  return typeof (window as any).VelaNative !== 'undefined';
}

export function mapNativeWifiStandardToId(info: WifiLinkInfo): WifiStandardId {
  if (!info.connected || info.wifiStandard === 'off' || info.wifiStandard === 'wifi-off') {
    return info.wifiStandard === 'cellular' ? 'cellular' : 'wifi-off';
  }
  switch (info.wifiStandard) {
    case 'ethernet':
      return info.linkSpeedMbps >= 2000 ? 'ethernet-10g' : 'ethernet-1g';
    case '802.11be':
      return '802.11be';
    case '802.11ax':
      return info.frequencyMhz >= 5925 ? '802.11ax-6e' : '802.11ax';
    case '802.11ac':
      return '802.11ac';
    case '802.11n':
      return '802.11n';
    case '802.11g':
    case 'legacy':
      return '802.11g';
    case 'cellular':
      return 'cellular';
    default:
      return info.isWifi5OrHigher ? '802.11ac' : '802.11n';
  }
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Stages a browser `File` into native app cache so JSch can stream arbitrarily large files
 * on `Dispatchers.IO` without buffering the whole payload in a single bridge call.
 */
export async function stageBrowserFileForNativeSftp(
  file: File,
  transferId: string
): Promise<{ localPath?: string; dataBase64?: string }> {
  const inlineLimitBytes = 2 * 1024 * 1024; // 2 MB inline fast-path
  if (file.size <= inlineLimitBytes) {
    const buf = new Uint8Array(await file.arrayBuffer());
    return { dataBase64: uint8ArrayToBase64(buf) };
  }

  const stageChunkBytes = 1024 * 1024; // 1 MB slices
  const safeId = `${transferId}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  let localPath = '';
  for (let offset = 0; offset < file.size; offset += stageChunkBytes) {
    const slice = file.slice(offset, Math.min(file.size, offset + stageChunkBytes));
    const buf = new Uint8Array(await slice.arrayBuffer());
    const res = await VelaNative.stageTempFileChunk({
      fileId: safeId,
      dataBase64: uint8ArrayToBase64(buf),
      append: offset > 0,
    });
    localPath = res.localPath;
  }
  return { localPath };
}
