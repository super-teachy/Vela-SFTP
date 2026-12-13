export type ConnectionMedium = 'wifi' | 'ethernet';

export type DiscoveryMedium = 'wifi' | 'ethernet' | 'bluetooth' | 'nfc' | 'nfc+bluetooth';

export type ProximityMode = 'nfc+bluetooth' | 'bluetooth' | 'nfc' | 'off';

export type ProximityRadio = 'nfc' | 'bluetooth';

export interface MultiRadioFusionProfile {
  turboEnabled: boolean;
  proximityMode: ProximityMode;
  activeRadiosLabel: string;
  parallelStreams: number;
  recommendedChunkKB: number;
  wifiRole: string;
  bluetoothRole: string | null;
  nfcRole: string | null;
  throughputBoostFactor: number;
}

export type WifiStandardId =
  | 'ethernet-10g'
  | 'ethernet-1g'
  | '802.11be'
  | '802.11ax-6e'
  | '802.11ax'
  | '802.11ac'
  | '802.11n'
  | '802.11g'
  | 'cellular'
  | 'wifi-off';

export type WifiHeaderCode =
  | 'ethernet'
  | '802.11be'
  | '802.11ax'
  | '802.11ac'
  | '802.11n'
  | '802.11g'
  | 'cellular'
  | 'wifi-off';

export interface WifiRadioProfile {
  id: WifiStandardId;
  headerCode: WifiHeaderCode;
  medium: ConnectionMedium;
  generationLabel: string;
  ieeeLabel: string;
  bandLabel: string;
  channelWidth: string;
  maxLinkMbps: number;
  typicalThroughputMBps: number;
  compliant: boolean;
  blockReason?: string;
}

export type DeviceRole = 'android' | 'desktop';

export type NavDestination = 'transfer' | 'scan' | 'queue' | 'pair' | 'security';

export interface DiscoveredDevice {
  id: string;
  deviceName: string;
  role: DeviceRole;
  medium: DiscoveryMedium;
  proximityMode?: ProximityMode;
  proximityRadios?: ProximityRadio[];
  bluetoothDeviceId?: string;
  nfcSerialNumber?: string;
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

export interface NetworkInterfaceSummary {
  name: string;
  medium: ConnectionMedium;
  subnet: string;
  address: string;
}

export type MaterialSeed = 'sage' | 'cobalt' | 'amber' | 'coral' | 'iris' | 'slate';

export type SpeedUnit = 'MB' | 'Mb';

export type TransferStatus =
  | 'queued'
  | 'encrypting'
  | 'transferring'
  | 'paused'
  | 'completed'
  | 'blocked'
  | 'failed';

export interface TransferItem {
  id: string;
  remoteFileId?: string;
  name: string;
  size: number;
  mimeType: string;
  targetPath: string;
  status: TransferStatus;
  progress: number; // 0 to 100
  transferredBytes: number;
  totalChunks: number;
  completedChunks: number;
  currentSpeedMBps: number;
  averageSpeedMBps: number;
  etaSeconds: number | null;
  sha256: string | null;
  cipher: 'AES-256-GCM';
  verified: boolean;
  addedAt: number;
  startedAt: number | null;
  completedAt: number | null;
  errorMessage?: string;
  file?: File;
  nativeUri?: string;
  relativePath?: string;
}

export interface SpeedSample {
  timestamp: number;
  uploadMBps: number;
  downloadMBps: number;
  encryptionOverheadMs: number;
  latencyMs: number;
  activeFileName: string | null;
}

export interface ActiveDownloadState {
  fileId: string;
  fileName: string;
  totalBytes: number;
  downloadedBytes: number;
  completedChunks: number;
  totalChunks: number;
  progress: number;
  currentSpeedMBps: number;
  etaSeconds: number | null;
}

export interface PeerDevice {
  id: string;
  role: DeviceRole;
  deviceName: string;
  wifiStandard: string;
  publicKeyJwk: JsonWebKey | null;
  fingerprint: string;
  joinedAt: number;
}

export interface RemoteSessionFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  totalChunks: number;
  receivedChunks: number;
  sha256: string;
  cipher: string;
  targetPath: string;
  senderRole: DeviceRole;
  createdAt: number;
  completedAt: number | null;
}

export interface SftpSessionState {
  code: string;
  token: string;
  peerId: string;
  role: DeviceRole;
  hostFingerprint: string;
  sftpPort: number;
  expiresAt: number;
  peers: PeerDevice[];
  remoteFiles: RemoteSessionFile[];
  keyExchangeStatus: 'local-session' | 'ecdh-verified';
}

export interface LinkProbeResult {
  rttMs: number;
  measuredMBps: number;
  browserEffectiveType: string;
  browserDownlinkMbps: number | null;
  checkedAt: number;
}

export type P2PSeedingState =
  | 'connecting'
  | 'seeding'
  | 'transferring'
  | 'offline'
  | 'revoked'
  | 'serverless-ready';

export type GlobalShareType = 'file' | 'folder';

export type GlobalShareTransport = 'webrtc-p2p' | 'webrtc-serverless';

export interface FolderManifestEntry {
  id: string;
  name: string;
  relativePath: string;
  size: number;
  mimeType: string;
  totalChunks: number;
  sha256: string;
}

export interface GlobalShareRecord {
  shareId: string;
  deleteToken: string;
  shareUrl: string;
  sharePassword?: string;
  shareType: GlobalShareType;
  name: string;
  size: number;
  fileCount: number;
  mimeType: string;
  chunkSizeBytes: number;
  totalChunks: number;
  sha256: string;
  passphraseProtected: boolean;
  passwordOnly?: boolean;
  highSecurityPassword?: boolean;
  pbkdf2Iterations: number;
  maxDownloads: number; // 0 = unlimited
  downloadCount: number;
  createdAt: number;
  expiresAt: number | null; // null = No Expire
  transport: GlobalShareTransport;
  seedingState: P2PSeedingState;
  activePeers: number;
  liveProgress: number; // 0 to 100 while streaming to a connected receiver
  liveSpeedMBps: number;
  liveFileName?: string | null;
  revoked?: boolean;
  serverlessOfferReady?: boolean;
}

export interface GlobalSharePublicMeta {
  shareId: string;
  shareType: GlobalShareType;
  name: string;
  size: number;
  fileCount: number;
  mimeType: string;
  chunkSizeBytes: number;
  totalChunks: number;
  sha256: string;
  cipher: string;
  transport: GlobalShareTransport;
  senderOnline: boolean;
  activePeers: number;
  passphraseProtected: boolean;
  passwordOnly?: boolean;
  pbkdf2Iterations: number;
  pbkdf2SaltBase64: string | null;
  wrappedKeyBase64: string | null;
  wrapIvBase64: string | null;
  encryptedManifestBase64: string | null;
  manifestIvBase64: string | null;
  maxDownloads: number;
  downloadCount: number;
  createdAt: number;
  expiresAt: number | null; // null = No Expire
  serverlessSdpOffer?: string | null;
}

export type DropDiscoveryMode = 'nfc+bluetooth' | 'bluetooth' | 'wifi' | 'all';

export type DropRoleMode = 'send' | 'receive';

export interface VelaDropPeer {
  id: string;
  velaTag: string;
  deviceName: string;
  role: DeviceRole;
  dropMode: DropRoleMode;
  discoveryMode: DropDiscoveryMode;
  wifiStandard: string;
  linkLabel: string;
  fingerprint: string;
  ipAddress: string;
  joinedAt: number;
  proprietaryVerified: boolean;
  source: 'wifi-radar' | 'bluetooth-gatt' | 'nfc-tap';
}

export interface IncomingVelaDropOffer {
  offerId: string;
  shareId: string;
  shareType: GlobalShareType;
  keyBase64Url: string;
  discoveryChannel: string;
  totalSize: number;
  fileCount: number;
  files: FolderManifestEntry[];
  sentAt: number;
  fromPeer: {
    id: string;
    velaTag: string;
    deviceName: string;
    role: DeviceRole;
    linkLabel: string;
    fingerprint: string;
  };
}

export interface ActiveDropTransfer {
  offerId: string;
  direction: 'sending' | 'receiving';
  peerId: string;
  peerName: string;
  peerVelaTag: string;
  discoveryChannel: string;
  fileCount: number;
  totalSize: number;
  activeFileName: string;
  completedFiles: number;
  progress: number; // 0 to 100
  speedMBps: number;
  etaSeconds: number | null;
  status: 'waiting-accept' | 'connecting' | 'transferring' | 'completed' | 'declined' | 'error';
  stageMessage: string;
}

export interface DropHistoryEntry {
  id: string;
  direction: 'sent' | 'received';
  peerName: string;
  peerVelaTag: string;
  discoveryChannel: string;
  fileCount: number;
  summaryName: string;
  totalSize: number;
  averageSpeedMBps: number;
  completedAt: number;
}

export interface DirectSftpConfig {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  password: string;
  remoteDir: string;
  strictWifi5Plus: boolean;
  ephemeralPubKey?: string;
}


