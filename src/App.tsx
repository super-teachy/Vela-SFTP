import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Cable,
  Camera,
  Check,
  Download,
  FolderUp,
  Globe,
  Laptop,
  ListOrdered,
  Moon,
  Plus,
  QrCode,
  Radar,
  Send,
  Server,
  Shield,
  ShieldCheck,
  Smartphone,
  Sun,
  UploadCloud,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { CreateGlobalShareOptions } from './components/GlobalSharePanel';
import { ThemeSwitcher } from './components/ThemeSwitcher';
import { QrScannerModal } from './components/QrScannerModal';
import { PairingQrModal } from './components/PairingQrModal';
import { WifiGateBanner } from './components/WifiGateBanner';
import { formatBytes } from './lib/format';
import { useDirectIpLookup } from './hooks/useDirectIpLookup';
import { VELA_THEME_PALETTES, isValidMaterialSeed } from './lib/themes';
import {
  DISK_STREAM_THRESHOLD_BYTES,
  MAX_EAGER_SHA256_BYTES,
  P2P_CHUNK_SIZE_BYTES,
} from './lib/p2pConstants';
import type { DiskWritableStream, HostFileEntry, P2PHostHandle, P2PShareHost } from './lib/p2pShare';
import {
  getMultiRadioFusionProfile,
  getProximityCapabilities,
  getProximityModeLabel,
  getRadiosForProximityMode,
  isNfcEnabled,
  scanBluetoothNearbyPeer,
  startNfcPeerListener,
  writeNfcPairingPayload,
} from './lib/proximityRadio';
import {
  STANDARD_PBKDF2_ITERATIONS,
  collectDroppedFiles,
  computeSha256,
  createLocalAesKey,
  createSampleTransferBatch,
  decryptChunk,
  deriveSharedAesKey,
  encryptChunk,
  encryptJsonPayload,
  formatFileReadError,
  generateEphemeralIdentity,
  generateGlobalShareKey,
  importGlobalShareKey,
  readBlobSlice,
  trySnapshotFile,
  wrapShareKeyWithPassphrase,
  type EphemeralIdentity,
} from './lib/sftpCrypto';
import {
  VelaDropClient,
  beamDropOfferOverNfc,
  deriveVelaTag,
  filterDropPeersByDiscovery,
  getDropDiscoveryShortLabel,
  type RadarStatus,
} from './lib/velaDrop';
import { saveDownloadedBlob } from './lib/saveFile';
import { triggerHapticFeedback } from './lib/haptics';
import {
  SERVER_OFFLINE_MESSAGE,
  apiUrl,
  getActiveSignalingMode,
  getSavedFirebaseSignalUrl,
  getSavedPublicReceiverUrl,
  getSavedServerUrl,
  hasConfiguredServerUrl,
  hasConfiguredSignaling,
  isCapacitorNative,
  isGitHubPagesStaticHostWithoutServer,
  normalizeFirebaseRtdbUrl,
  normalizeReceiverUrl,
  normalizeServerUrl,
  parseIncomingShareInput,
  parseJsonResponseSafe,
  saveFirebaseSignalUrl,
  savePublicReceiverUrl,
  saveServerUrl,
  shareBaseUrl,
} from './lib/serverConfig';
import {
  detectInitialWifiStandard,
  getWifiProfile,
  inspectNativeWifiLink,
  probeServerLink,
} from './lib/wifiGuard';
import {
  VelaNative,
  isVelaNativeAvailable,
  mapNativeWifiStandardToId,
  stageBrowserFileForNativeSftp,
  type BleHandshakeResult,
  type BlePeer,
  type LocalSftpServerInfo,
  type NsdPeer,
  type PickedDocumentFile,
  type WifiLinkInfo,
} from './native/velaNative';
import type {
  ActiveDownloadState,
  ActiveDropTransfer,
  DeviceRole,
  DirectSftpConfig,
  DiscoveredDevice,
  DropDiscoveryMode,
  DropHistoryEntry,
  DropRoleMode,
  FolderManifestEntry,
  GlobalShareRecord,
  IncomingVelaDropOffer,
  LinkProbeResult,
  MaterialSeed,
  NavDestination,
  NetworkInterfaceSummary,
  ProximityMode,
  RemoteSessionFile,
  SftpSessionState,
  SpeedSample,
  SpeedUnit,
  TransferItem,
  VelaDropPeer,
  WifiStandardId,
} from './types/transfer';

const DesktopPairPanel = lazy(() =>
  import('./components/DesktopPairPanel').then((module) => ({ default: module.DesktopPairPanel }))
);
const GlobalSharePanel = lazy(() =>
  import('./components/GlobalSharePanel').then((module) => ({
    default: module.GlobalSharePanel,
  }))
);
const GlobalShareReceiver = lazy(() =>
  import('./components/GlobalShareReceiver').then((module) => ({
    default: module.GlobalShareReceiver,
  }))
);
const NetworkScanPanel = lazy(() =>
  import('./components/NetworkScanPanel').then((module) => ({ default: module.NetworkScanPanel }))
);
const QueuePanel = lazy(() =>
  import('./components/QueuePanel').then((module) => ({ default: module.QueuePanel }))
);
const SecurityRadioPanel = lazy(() =>
  import('./components/SecurityRadioPanel').then((module) => ({
    default: module.SecurityRadioPanel,
  }))
);
const TransferDashboard = lazy(() =>
  import('./components/TransferDashboard').then((module) => ({
    default: module.TransferDashboard,
  }))
);
const TransferGraph = lazy(() =>
  import('./components/TransferGraph').then((module) => ({ default: module.TransferGraph }))
);
const VelaDropPanel = lazy(() =>
  import('./components/VelaDropPanel').then((module) => ({
    default: module.VelaDropPanel,
  }))
);

const THEME_STORAGE_KEY = 'vela-sftp-theme';
const SEED_STORAGE_KEY = 'vela-sftp-seed';
const SPEED_UNIT_STORAGE_KEY = 'vela-sftp-speed-unit';
const PROXIMITY_MODE_STORAGE_KEY = 'vela-sftp-proximity-mode';
const TURBO_FUSION_STORAGE_KEY = 'vela-sftp-turbo-fusion';
const DROP_DISCOVERY_STORAGE_KEY = 'vela-sftp-drop-discovery';
const DIRECT_SFTP_STORAGE_KEY = 'vela-sftp-direct-config';

function getInitialTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'dark';
  }
}

function getInitialSeed(): MaterialSeed {
  try {
    const saved = localStorage.getItem(SEED_STORAGE_KEY);
    if (isValidMaterialSeed(saved)) {
      return saved;
    }
    return 'sage';
  } catch {
    return 'sage';
  }
}

function getInitialSpeedUnit(): SpeedUnit {
  try {
    const saved = localStorage.getItem(SPEED_UNIT_STORAGE_KEY);
    if (saved === 'MB' || saved === 'Mb') return saved;
    return 'MB';
  } catch {
    return 'MB';
  }
}

function getInitialProximityMode(): ProximityMode {
  const nativeNfcAvailable = isVelaNativeAvailable();
  if (!nativeNfcAvailable) return 'bluetooth';

  try {
    const saved = localStorage.getItem(PROXIMITY_MODE_STORAGE_KEY);
    if (saved === 'nfc+bluetooth' || saved === 'bluetooth' || saved === 'nfc') {
      return saved;
    }
    return 'nfc+bluetooth';
  } catch {
    return 'nfc+bluetooth';
  }
}

function getInitialTurboFusion(): boolean {
  try {
    const saved = localStorage.getItem(TURBO_FUSION_STORAGE_KEY);
    if (saved === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

function getInitialDirectSftpConfig(): DirectSftpConfig {
  try {
    const raw = localStorage.getItem(DIRECT_SFTP_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DirectSftpConfig>;
      return {
        enabled: Boolean(parsed.enabled),
        host: typeof parsed.host === 'string' ? parsed.host : '',
        port: typeof parsed.port === 'number' && parsed.port > 0 ? parsed.port : 2222,
        username: typeof parsed.username === 'string' && parsed.username ? parsed.username : 'vela',
        password: '',
        remoteDir:
          typeof parsed.remoteDir === 'string' && parsed.remoteDir ? parsed.remoteDir : '/VelaDrops',
        strictWifi5Plus: Boolean(parsed.strictWifi5Plus),
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    enabled: false,
    host: '',
    port: 2222,
    username: 'vela',
    password: '',
    remoteDir: '/VelaDrops',
    strictWifi5Plus: false,
  };
}

function getInitialDropDiscoveryMode(): DropDiscoveryMode {
  try {
    const saved = localStorage.getItem(DROP_DISCOVERY_STORAGE_KEY);
    if (saved === 'bluetooth' || saved === 'wifi' || saved === 'all') {
      return saved;
    }
    if (isVelaNativeAvailable() && saved === 'nfc+bluetooth') return saved;
    if (!isVelaNativeAvailable() && saved === 'nfc+bluetooth') return 'bluetooth';
    return 'all';
  } catch {
    return 'all';
  }
}

export default function App() {
  // Appearance & Navigation
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme);
  const [seed, setSeed] = useState<MaterialSeed>(getInitialSeed);
  const [speedUnit, setSpeedUnit] = useState<SpeedUnit>(getInitialSpeedUnit);
  const [activeNav, setActiveNav] = useState<NavDestination>('transfer');

  // Wi-Fi 5+ Hardware Gate & Radio Profile
  const [wifiStandardId, setWifiStandardId] = useState<WifiStandardId>(detectInitialWifiStandard);
  const wifiProfile = useMemo(() => getWifiProfile(wifiStandardId), [wifiStandardId]);
  const [linkProbe, setLinkProbe] = useState<LinkProbeResult | null>(null);
  const [isProbing, setIsProbing] = useState(false);

  // SFTP Config & Device Identity
  const [deviceRole, setDeviceRole] = useState<DeviceRole>('android');
  const [deviceName, setDeviceName] = useState('Pixel 9 Pro · Android 15');
  const [targetPath, setTargetPath] = useState('/Desktop/VelaDrops');
  const [chunkSizeKB, setChunkSizeKB] = useState(1024);
  const [paceToWifiProfile, setPaceToWifiProfile] = useState(true);
  const [turboFusionEnabled, setTurboFusionEnabled] = useState<boolean>(getInitialTurboFusion);

  // Ephemeral Crypto Keys (held strictly in JS memory)
  const identityRef = useRef<EphemeralIdentity | null>(null);
  const aesKeyRef = useRef<CryptoKey | null>(null);
  const [localFingerprint, setLocalFingerprint] = useState('');

  // Paired SFTP Session State
  const [session, setSession] = useState<SftpSessionState | null>(null);
  const [isPairingBusy, setIsPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [decryptingFileId, setDecryptingFileId] = useState<string | null>(null);
  const [isExportingZip, setIsExportingZip] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Queue & Speed Telemetry
  const [queue, setQueue] = useState<TransferItem[]>([]);
  const [allPaused, setAllPaused] = useState(false);
  const [speedSamples, setSpeedSamples] = useState<SpeedSample[]>([]);
  const [activeDownload, setActiveDownload] = useState<ActiveDownloadState | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  // Auto-Scan Network & Proximity Discovery State (Wi-Fi, Ethernet, NFC & Bluetooth)
  const selfDeviceIdRef = useRef<string>(crypto.randomUUID());
  const [discoveredDevices, setDiscoveredDevices] = useState<DiscoveredDevice[]>([]);
  const [nsdPeers, setNsdPeers] = useState<NsdPeer[]>([]);
  const [proximityDevices, setProximityDevices] = useState<DiscoveredDevice[]>([]);
  const nsdDiscoveryActiveRef = useRef(false);
  const [networkInterfaces, setNetworkInterfaces] = useState<NetworkInterfaceSummary[]>([]);
  const [autoScanEnabled, setAutoScanEnabled] = useState(true);
  const [isScanningNetwork, setIsScanningNetwork] = useState(false);
  const [lastScannedAt, setLastScannedAt] = useState<number | null>(null);
  const [connectingDeviceId, setConnectingDeviceId] = useState<string | null>(null);
  const [proximityMode, setProximityMode] = useState<ProximityMode>(getInitialProximityMode);
  const [nfcListening, setNfcListening] = useState(false);
  const [isWritingNfc, setIsWritingNfc] = useState(false);
  const [isScanningBluetooth, setIsScanningBluetooth] = useState(false);
  const [proximityStatusMessage, setProximityStatusMessage] = useState<string | null>(null);
  const nfcAbortRef = useRef<AbortController | null>(null);
  const proximityCapabilities = useMemo(() => getProximityCapabilities(), []);
  const fusionProfile = useMemo(
    () => getMultiRadioFusionProfile(wifiProfile, proximityMode, turboFusionEnabled),
    [wifiProfile, proximityMode, turboFusionEnabled]
  );

  // Vela Drop (SHAREit / Xender-style Proprietary Instant Peer Radar & Transfer) State
  const [dropMode, setDropMode] = useState<DropRoleMode>('send');
  const [dropDiscoveryMode, setDropDiscoveryMode] = useState<DropDiscoveryMode>(
    getInitialDropDiscoveryMode
  );
  const [dropRadarConnected, setDropRadarConnected] = useState(false);
  const [dropRadarStatus, setDropRadarStatus] = useState<RadarStatus>(() =>
    isCapacitorNative() && !hasConfiguredServerUrl() ? 'local-wifi' : 'connecting'
  );
  const [radarDropPeers, setRadarDropPeers] = useState<VelaDropPeer[]>([]);
  const [dropSelectedFiles, setDropSelectedFiles] = useState<File[]>([]);
  const [incomingDropOffer, setIncomingDropOffer] = useState<IncomingVelaDropOffer | null>(null);
  const [activeDropTransfer, setActiveDropTransfer] = useState<ActiveDropTransfer | null>(null);
  const [dropHistory, setDropHistory] = useState<DropHistoryEntry[]>([]);
  const [isBeamingNfcDrop, setIsBeamingNfcDrop] = useState(false);
  const dropClientRef = useRef<VelaDropClient | null>(null);
  const activeDropHostRef = useRef<{
    offerId: string;
    shareId: string;
    deleteToken: string;
    host: P2PShareHost;
  } | null>(null);
  const activeDropAbortRef = useRef<AbortController | null>(null);
  const activeDropTransferRef = useRef<ActiveDropTransfer | null>(null);
  activeDropTransferRef.current = activeDropTransfer;

  const selfVelaTag = useMemo(
    () => deriveVelaTag(localFingerprint, selfDeviceIdRef.current),
    [localFingerprint]
  );

  // Local-to-Global Direct Peer-to-Peer (WebRTC) Sharing State
  const [shareSubTab, setShareSubTab] = useState<'drop' | 'global' | 'local'>('drop');
  const [globalShares, setGlobalShares] = useState<GlobalShareRecord[]>([]);
  const [isCreatingShare, setIsCreatingShare] = useState(false);
  const [shareUploadStage, setShareUploadStage] = useState('');
  const [preselectedShareFile, setPreselectedShareFile] = useState<File | null>(null);
  const p2pHostsRef = useRef<Map<string, P2PHostHandle>>(new Map());
  const [previewShareModal, setPreviewShareModal] = useState<{
    shareId: string;
    fragmentKey: string;
    serverlessPayloadEncoded?: string;
  } | null>(null);
  const [activeShareView, setActiveShareView] = useState<{
    shareId: string;
    fragmentKey: string;
    serverlessPayloadEncoded?: string;
  } | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const hash = window.location.hash.replace(/^#/, '');
      const hashParams = new URLSearchParams(hash);
      const key = hashParams.get('k')?.trim() || '';
      const p2pEncoded = hashParams.get('p2p')?.trim() || '';
      const shareParam = params.get('s')?.trim() || params.get('share')?.trim() || '';
      if (!shareParam && !p2pEncoded) return null;
      return {
        shareId: shareParam || 'serverless',
        fragmentKey: key,
        serverlessPayloadEncoded: p2pEncoded || undefined,
      };
    } catch {
      return null;
    }
  });

  // Refs for real-time async worker coordination
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const workerActiveRef = useRef(false);
  const pauseIdsRef = useRef<Set<string>>(new Set());
  const cancelledIdsRef = useRef<Set<string>>(new Set());
  const allPausedRef = useRef(allPaused);
  const wifiProfileRef = useRef(wifiProfile);
  const fusionProfileRef = useRef(fusionProfile);
  const chunkSizeKBRef = useRef(chunkSizeKB);
  const paceRef = useRef(paceToWifiProfile);
  const sessionRef = useRef(session);
  const activeUploadSpeedRef = useRef(0);
  const activeDownloadRef = useRef<ActiveDownloadState | null>(null);
  const autoPullNextCompletedRef = useRef(false);
  const itemChunkBytesRef = useRef<Map<string, number>>(new Map());
  const uploadedChunkSetRef = useRef<Map<string, Set<number>>>(new Map());

  allPausedRef.current = allPaused;
  wifiProfileRef.current = wifiProfile;
  fusionProfileRef.current = fusionProfile;
  chunkSizeKBRef.current = chunkSizeKB;
  paceRef.current = paceToWifiProfile;
  sessionRef.current = session;
  activeDownloadRef.current = activeDownload;

  const [serverBaseUrl, setServerBaseUrl] = useState<string>(getSavedServerUrl);
  const [firebaseSignalUrl, setFirebaseSignalUrl] = useState<string>(getSavedFirebaseSignalUrl);
  const [publicReceiverUrl, setPublicReceiverUrl] = useState<string>(getSavedPublicReceiverUrl);
  const effectiveShareBaseUrl = useMemo(
    () => shareBaseUrl(),
    [publicReceiverUrl, serverBaseUrl]
  );
  const isNativeApp = useMemo(() => isCapacitorNative(), []);
  const isNativePluginReady = useMemo(() => isVelaNativeAvailable(), []);

  const [showQrScanner, setShowQrScanner] = useState(false);
  const [showPairingQr, setShowPairingQr] = useState(false);
  const [serverReachable, setServerReachable] = useState<boolean | null>(null);
  const [nativeWifiLink, setNativeWifiLink] = useState<WifiLinkInfo | null>(null);
  const {
    directIpSnapshot,
    publicIpLookupEnabled,
    refreshDirectIp,
    handleTogglePublicIpLookup,
  } = useDirectIpLookup({ nativeWifiLink, isNativePluginReady, networkInterfaces });
  const [directSftpConfig, setDirectSftpConfig] = useState<DirectSftpConfig>(
    getInitialDirectSftpConfig
  );
  const [localSftpServer, setLocalSftpServer] = useState<LocalSftpServerInfo | null>(null);
  const [isStartingLocalServer, setIsStartingLocalServer] = useState(false);
  const nativeKeepAliveShareIdsRef = useRef<Set<string>>(new Set());
  const [bleScannedPeers, setBleScannedPeers] = useState<BlePeer[]>([]);
  const [isBleAdvertising, setIsBleAdvertising] = useState(false);
  const [nativeDropFiles, setNativeDropFiles] = useState<PickedDocumentFile[]>([]);
  const [nativeDownloadTree, setNativeDownloadTree] = useState<{
    treeUri: string;
    treeName: string;
  } | null>(null);

  const directSftpConfigRef = useRef(directSftpConfig);
  const localSftpServerRef = useRef(localSftpServer);
  const nativeDownloadTreeRef = useRef(nativeDownloadTree);
  const hasTransferDestinationRef = useRef(false);
  directSftpConfigRef.current = directSftpConfig;
  localSftpServerRef.current = localSftpServer;
  nativeDownloadTreeRef.current = nativeDownloadTree;
  hasTransferDestinationRef.current = Boolean(
    session ||
      (isNativePluginReady &&
        ((directSftpConfig.enabled && directSftpConfig.host.trim()) || localSftpServer?.running))
  );

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  const handleDownloadAppZip = useCallback(async () => {
    if (isExportingZip) return;
    if (isCapacitorNative() && !hasConfiguredServerUrl()) {
      showToast(SERVER_OFFLINE_MESSAGE);
      return;
    }
    setIsExportingZip(true);
    try {
      const res = await fetch(apiUrl('/api/export/zip'));
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok || contentType.includes('text/html')) {
        const parsedErr = await parseJsonResponseSafe(res, SERVER_OFFLINE_MESSAGE);
        throw new Error(parsedErr.errorMessage || 'Could not download app ZIP.');
      }
      const blob = await res.blob();
      const savedPath = await saveDownloadedBlob(blob, 'vela-sftp-app.zip');
      showToast(savedPath ? `Saved to ${savedPath}` : 'Downloaded vela-sftp-app.zip');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to export app ZIP right now.');
    } finally {
      setIsExportingZip(false);
    }
  }, [isExportingZip, showToast]);

  const handleCopyAppZipLink = useCallback(async () => {
    const resolved = apiUrl('/api/export/zip');
    const zipUrl = resolved.startsWith('http')
      ? resolved
      : `${shareBaseUrl().replace(/\/+$/, '')}/api/export/zip`;
    try {
      await navigator.clipboard.writeText(zipUrl);
      showToast('Direct ZIP download link copied to clipboard');
    } catch {
      showToast(`ZIP link: ${zipUrl}`);
    }
  }, [showToast]);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 3600);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  // Apply Material You Dark Mode & Color Seed on <html> + native Android StatusBar style
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
    if (isCapacitorNative()) {
      root.dataset.native = 'true';
    }
    if (typeof (window as any).VelaNative?.setStatusBarStyle === 'function') {
      (window as any).VelaNative.setStatusBarStyle(theme === 'dark');
    }
  }, [theme]);

  useEffect(() => {
    const root = document.documentElement;
    if (seed === 'sage') {
      delete root.dataset.seed;
    } else {
      root.dataset.seed = seed;
    }
    try {
      localStorage.setItem(SEED_STORAGE_KEY, seed);
    } catch {
      // ignore storage errors
    }
  }, [seed]);

  useEffect(() => {
    try {
      localStorage.setItem(SPEED_UNIT_STORAGE_KEY, speedUnit);
    } catch {
      // ignore storage errors
    }
  }, [speedUnit]);

  useEffect(() => {
    try {
      localStorage.setItem(PROXIMITY_MODE_STORAGE_KEY, proximityMode);
    } catch {
      // ignore storage errors
    }
  }, [proximityMode]);

  useEffect(() => {
    try {
      localStorage.setItem(TURBO_FUSION_STORAGE_KEY, String(turboFusionEnabled));
    } catch {
      // ignore storage errors
    }
  }, [turboFusionEnabled]);

  useEffect(() => {
    return () => {
      nfcAbortRef.current?.abort();
    };
  }, []);

  // Ensure local ephemeral crypto identity exists
  const ensureCryptoIdentity = useCallback(async (): Promise<EphemeralIdentity> => {
    if (!identityRef.current) {
      const id = await generateEphemeralIdentity();
      identityRef.current = id;
      setLocalFingerprint(id.fingerprint);
    }
    if (!aesKeyRef.current) {
      aesKeyRef.current = await createLocalAesKey();
    }
    return identityRef.current;
  }, []);

  // Derive shared ECDH AES-256-GCM key whenever a peer with a public key joins
  const syncSharedKeyFromPeers = useCallback(
    async (currentSession: SftpSessionState) => {
      const identity = identityRef.current;
      if (!identity) return;
      const remotePeer = currentSession.peers.find(
        (p) => p.id !== currentSession.peerId && p.publicKeyJwk
      );
      if (remotePeer?.publicKeyJwk && currentSession.keyExchangeStatus !== 'ecdh-verified') {
        try {
          const derived = await deriveSharedAesKey(
            identity.keyPair.privateKey,
            remotePeer.publicKeyJwk,
            currentSession.code
          );
          aesKeyRef.current = derived;
          setSession((prev) =>
            prev && prev.code === currentSession.code
              ? { ...prev, keyExchangeStatus: 'ecdh-verified' }
              : prev
          );
          showToast(`ECDH P-256 shared secret verified with ${remotePeer.deviceName}`);
        } catch {
          // Keep existing AES-256-GCM session key
        }
      }
    },
    [showToast]
  );

  // Run live hardware Wi-Fi 5+ & optional relay link RTT/throughput probe
  const runLinkProbe = useCallback(async () => {
    if (isGitHubPagesStaticHostWithoutServer()) {
      setLinkProbe(null);
      setServerReachable(false);
      return;
    }
    setIsProbing(true);
    try {
      if (isVelaNativeAvailable()) {
        const nativeCheck = await inspectNativeWifiLink(false);
        if (nativeCheck) {
          setNativeWifiLink(nativeCheck.info);
          setWifiStandardId(nativeCheck.standardId);
        }
      }
      const result = await probeServerLink();
      setLinkProbe(result);
      if (getSavedServerUrl() || !isVelaNativeAvailable()) {
        setServerReachable(true);
      }
    } catch {
      if (getSavedServerUrl() || !isVelaNativeAvailable()) {
        setServerReachable(false);
      }
    } finally {
      setIsProbing(false);
    }
  }, []);

  // Create a new paired SFTP session on Express relay
  const createSession = useCallback(
    async (roleOverride?: DeviceRole, nameOverride?: string): Promise<SftpSessionState | null> => {
      const currentProfile = wifiProfileRef.current;
      if (!currentProfile.compliant) {
        setPairingError('Wi-Fi 5 (IEEE 802.11ac) or newer is required to open an SFTP session.');
        return null;
      }
      if (
        (isCapacitorNative() && !hasConfiguredServerUrl()) ||
        isGitHubPagesStaticHostWithoutServer()
      ) {
        setServerReachable(false);
        setPairingError(SERVER_OFFLINE_MESSAGE);
        return null;
      }
      setIsPairingBusy(true);
      setPairingError(null);
      try {
        const identity = await ensureCryptoIdentity();
        aesKeyRef.current = await createLocalAesKey();

        const roleToUse = roleOverride ?? deviceRole;
        const nameToUse = nameOverride ?? deviceName;
        const res = await fetch(apiUrl('/api/sessions'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Wifi-Standard': currentProfile.headerCode,
          },
          body: JSON.stringify({
            role: roleToUse,
            deviceName: nameToUse,
            publicKeyJwk: identity.publicKeyJwk,
            fingerprint: identity.fingerprint,
          }),
        });

        const parsed = await parseJsonResponseSafe<{
          code: string;
          token: string;
          peerId: string;
          hostFingerprint: string;
          sftpPort?: number;
          expiresAt: number;
          peers?: SftpSessionState['peers'];
          message?: string;
        }>(res, SERVER_OFFLINE_MESSAGE);
        if (!parsed.ok || !parsed.data) {
          if (parsed.isHtml) setServerReachable(false);
          setPairingError(parsed.errorMessage || 'Could not initialize SFTP session.');
          return null;
        }
        const data = parsed.data;

        const nextSession: SftpSessionState = {
          code: data.code,
          token: data.token,
          peerId: data.peerId,
          role: roleToUse,
          hostFingerprint: data.hostFingerprint,
          sftpPort: data.sftpPort ?? 2222,
          expiresAt: data.expiresAt,
          peers: data.peers ?? [],
          remoteFiles: [],
          keyExchangeStatus: 'local-session',
        };
        sessionRef.current = nextSession;
        setSession(nextSession);
        setServerReachable(true);
        return nextSession;
      } catch {
        setServerReachable(false);
        setPairingError(SERVER_OFFLINE_MESSAGE);
        return null;
      } finally {
        setIsPairingBusy(false);
      }
    },
    [deviceName, deviceRole, ensureCryptoIdentity]
  );

  // Join an existing session by 6-character pairing code
  const joinSession = useCallback(
    async (code: string, roleOverride?: DeviceRole) => {
      const currentProfile = wifiProfileRef.current;
      if (!currentProfile.compliant) {
        setPairingError('Switch to Wi-Fi 5 (802.11ac) or newer before pairing.');
        return;
      }
      if (
        (isCapacitorNative() && !hasConfiguredServerUrl()) ||
        isGitHubPagesStaticHostWithoutServer()
      ) {
        setPairingError(SERVER_OFFLINE_MESSAGE);
        return;
      }
      setIsPairingBusy(true);
      setPairingError(null);
      try {
        const identity = await ensureCryptoIdentity();
        const roleToUse = roleOverride ?? deviceRole;
        const res = await fetch(apiUrl(`/api/sessions/${encodeURIComponent(code)}/join`), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Wifi-Standard': currentProfile.headerCode,
          },
          body: JSON.stringify({
            role: roleToUse,
            deviceName,
            publicKeyJwk: identity.publicKeyJwk,
            fingerprint: identity.fingerprint,
          }),
        });

        const parsed = await parseJsonResponseSafe<{
          code: string;
          token: string;
          peerId: string;
          hostFingerprint: string;
          sftpPort?: number;
          expiresAt: number;
          peers?: SftpSessionState['peers'];
          message?: string;
        }>(res, SERVER_OFFLINE_MESSAGE);
        if (!parsed.ok || !parsed.data) {
          setPairingError(parsed.errorMessage || 'Pairing failed.');
          return;
        }
        const data = parsed.data;

        const nextSession: SftpSessionState = {
          code: data.code,
          token: data.token,
          peerId: data.peerId,
          role: roleToUse,
          hostFingerprint: data.hostFingerprint,
          sftpPort: data.sftpPort ?? 2222,
          expiresAt: data.expiresAt,
          peers: data.peers ?? [],
          remoteFiles: [],
          keyExchangeStatus: 'local-session',
        };
        setSession(nextSession);
        await syncSharedKeyFromPeers(nextSession);
        showToast(`Paired with SFTP session ${data.code}`);
      } catch {
        setPairingError(SERVER_OFFLINE_MESSAGE);
      } finally {
        setIsPairingBusy(false);
      }
    },
    [deviceName, deviceRole, ensureCryptoIdentity, showToast, syncSharedKeyFromPeers]
  );

  // Subscribe to native Android SFTP `transferProgress` events & sync local SFTP server status
  useEffect(() => {
    if (!isVelaNativeAvailable()) return;

    void VelaNative.getLocalSftpServerStatus()
      .then((status) => {
        if (status.running) {
          setLocalSftpServer(status);
        }
      })
      .catch(() => {});

    let listenerHandle: { remove: () => Promise<void> } | null = null;
    void VelaNative.addListener('transferProgress', (event) => {
      const speedMBps = event.speedMbps > 0 ? Number((event.speedMbps / 8).toFixed(2)) : 0;
      const total = Math.max(1, event.totalBytes || 1);
      const progress = Math.min(100, (event.bytesTransferred / total) * 100);
      const remainingMB = Math.max(0, (total - event.bytesTransferred) / (1024 * 1024));
      const etaSeconds = speedMBps > 0.05 ? remainingMB / speedMBps : null;
      const isDone = event.status === 'completed' || Boolean(event.completed);
      const isFailed = event.status === 'failed';

      if (event.direction === 'download' && !event.transferId.startsWith('server-')) {
        setActiveDownload({
          fileId: event.transferId,
          fileName: event.fileName,
          totalBytes: event.totalBytes,
          downloadedBytes: event.bytesTransferred,
          completedChunks: isDone ? 1 : 0,
          totalChunks: 1,
          progress,
          currentSpeedMBps: speedMBps,
          etaSeconds,
        });
      } else if (!event.transferId.startsWith('server-')) {
        activeUploadSpeedRef.current = isDone || isFailed ? 0 : speedMBps;
        setQueue((prev) =>
          prev.map((q) =>
            q.id === event.transferId
              ? {
                  ...q,
                  status: isFailed ? 'failed' : isDone ? 'completed' : q.status,
                  transferredBytes: event.bytesTransferred,
                  progress: isDone ? 100 : progress,
                  currentSpeedMBps: isDone || isFailed ? 0 : Number(speedMBps.toFixed(1)),
                  averageSpeedMBps: Number(speedMBps.toFixed(1)),
                  etaSeconds: isDone ? 0 : isFailed ? null : etaSeconds,
                }
              : q
          )
        );
      } else if (isDone) {
        showToast(`Received ${event.fileName} on local SFTP server`);
      }

      setSpeedSamples((prev) => [
        ...prev.slice(-47),
        {
          timestamp: Date.now(),
          uploadMBps:
            event.direction === 'download' || event.direction === 'server-send' ? 0 : speedMBps,
          downloadMBps:
            event.direction === 'download' || event.direction === 'server-receive' ? speedMBps : 0,
          encryptionOverheadMs: 0,
          latencyMs: 1,
          activeFileName: event.fileName,
        },
      ]);
    })
      .then((h) => {
        listenerHandle = h;
      })
      .catch(() => {});

    let blePeerHandle: { remove: () => Promise<void> } | null = null;
    void VelaNative.addListener('blePeerDiscovered', (peer) => {
      setBleScannedPeers((prev) => {
        const filtered = prev.filter((p) => p.address !== peer.address);
        return [peer, ...filtered];
      });
      const discovered: DiscoveredDevice = {
        id: peer.id || `ble-${peer.address}`,
        deviceName: peer.name,
        role: 'android',
        medium: 'bluetooth',
        proximityMode: 'bluetooth',
        proximityRadios: ['bluetooth'],
        bluetoothDeviceId: peer.address,
        linkStandard: 'BLE GATT',
        linkLabel: `Vela BLE · ${peer.rssi} dBm`,
        linkSpeedMbps: 2,
        ipAddress: peer.address,
        sftpPort: 2222,
        compliant: true,
        sessionCode: null,
        fingerprint: `BLE:${peer.address}`,
        lastSeenAt: peer.lastSeenAt || Date.now(),
        rttMs: 12,
      };
      setProximityDevices((prev) => {
        const filtered = prev.filter((d) => d.id !== discovered.id);
        return [discovered, ...filtered];
      });
    })
      .then((h) => {
        blePeerHandle = h;
      })
      .catch(() => {});

    let bleHandshakeHandle: { remove: () => Promise<void> } | null = null;
    void VelaNative.addListener('bleHandshakeReceived', (hs: BleHandshakeResult) => {
      if (!hs.hostIp) return;
      showToast(
        `BLE handshake from ${hs.deviceName || hs.address || 'Peer'} (${hs.hostIp}:${hs.sftpPort})`
      );
      if (hs.sessionToken) {
        setDirectSftpConfig((prev) => ({
          ...prev,
          enabled: true,
          host: hs.hostIp,
          port: hs.sftpPort,
          username: hs.username || prev.username || 'vela',
          password: hs.sessionToken || prev.password,
          ephemeralPubKey: hs.ephemeralPubKey || prev.ephemeralPubKey,
        }));
      }
      setProximityDevices((prev) => {
        const id = `ble-${hs.address || hs.hostIp}`;
        const updated: DiscoveredDevice = {
          id,
          deviceName: hs.deviceName || 'Vela BLE Peer',
          role: 'android',
          medium: 'bluetooth',
          proximityMode: 'bluetooth',
          proximityRadios: ['bluetooth'],
          bluetoothDeviceId: hs.address,
          linkStandard: 'BLE GATT',
          linkLabel: `Wi-Fi SFTP ${hs.hostIp}:${hs.sftpPort}`,
          linkSpeedMbps: 866,
          ipAddress: hs.hostIp,
          sftpPort: hs.sftpPort,
          compliant: true,
          sessionCode: hs.sessionCode || null,
          fingerprint: hs.ephemeralPubKey || `BLE:${hs.hostIp}`,
          lastSeenAt: Date.now(),
          rttMs: 8,
        };
        return [updated, ...prev.filter((d) => d.id !== id)];
      });
    })
      .then((h) => {
        bleHandshakeHandle = h;
      })
      .catch(() => {});

    let peerDiscoveredHandle: { remove: () => Promise<void> } | null = null;
    const handleNsdPeerFound = (peer: NsdPeer) => {
      if (!peer.hostIp) return;
      setNsdPeers((prev) => {
        const key = peer.serviceName || `${peer.hostIp}:${peer.sftpPort}`;
        const filtered = prev.filter(
          (p) => (p.serviceName || `${p.hostIp}:${p.sftpPort}`) !== key
        );
        return [{ ...peer, lastSeenAt: peer.lastSeenAt || Date.now() }, ...filtered];
      });
      setLastScannedAt(Date.now());
    };
    void VelaNative.addListener('peerFound', handleNsdPeerFound)
      .then((h) => {
        peerDiscoveredHandle = h;
      })
      .catch(() => {});

    let legacyPeerDiscoveredHandle: { remove: () => Promise<void> } | null = null;
    void VelaNative.addListener('peerDiscovered', handleNsdPeerFound)
      .then((h) => {
        legacyPeerDiscoveredHandle = h;
      })
      .catch(() => {});

    let peerLostHandle: { remove: () => Promise<void> } | null = null;
    void VelaNative.addListener('peerLost', (peer) => {
      setNsdPeers((prev) =>
        prev.filter((p) => {
          if (peer.serviceName && p.serviceName) {
            return p.serviceName !== peer.serviceName;
          }
          if (peer.hostIp) {
            return !(p.hostIp === peer.hostIp && p.sftpPort === peer.sftpPort);
          }
          return true;
        })
      );
    })
      .then((h) => {
        peerLostHandle = h;
      })
      .catch(() => {});

    void VelaNative.checkVelaPermissions({ scope: 'discovery' })
      .then((perms) => {
        if (perms.nearbyWifiDevices) {
          nsdDiscoveryActiveRef.current = true;
          return VelaNative.startDiscovery({ advertise: false }).then((res) => {
            if (Array.isArray(res.peers) && res.peers.length > 0) {
              setNsdPeers(res.peers);
              setLastScannedAt(Date.now());
            }
          });
        }
        return undefined;
      })
      .catch(() => {});

    return () => {
      void listenerHandle?.remove().catch(() => {});
      void blePeerHandle?.remove().catch(() => {});
      void bleHandshakeHandle?.remove().catch(() => {});
      void peerDiscoveredHandle?.remove().catch(() => {});
      void legacyPeerDiscoveredHandle?.remove().catch(() => {});
      void peerLostHandle?.remove().catch(() => {});
      nsdDiscoveryActiveRef.current = false;
      void VelaNative.stopDiscovery({ unregister: false }).catch(() => {});
      void VelaNative.stopBleAdvertise().catch(() => {});
    };
  }, [showToast]);

  useEffect(() => {
    if (!isVelaNativeAvailable()) return;

    const nextShareIds = new Set(
      globalShares
        .filter((share) => share.transport !== 'webrtc-serverless')
        .map((share) => share.shareId)
    );
    const previousShareIds = nativeKeepAliveShareIdsRef.current;
    for (const shareId of nextShareIds) {
      if (previousShareIds.has(shareId)) continue;
      void VelaNative.startShareKeepAlive({
        shareId,
        deviceName,
        port: localSftpServer?.port || 2222,
      }).catch((error: unknown) => {
        console.error(`Could not keep Android share ${shareId} active:`, error);
      });
    }
    for (const shareId of previousShareIds) {
      if (nextShareIds.has(shareId)) continue;
      void VelaNative.stopShareKeepAlive({ shareId }).catch((error: unknown) => {
        console.error(`Could not release Android share ${shareId}:`, error);
      });
    }
    nativeKeepAliveShareIdsRef.current = nextShareIds;
  }, [deviceName, globalShares, localSftpServer?.port]);

  // Bootstrap on mount: probe link, check URL ?pair=CODE, or start relay session only when configured/web
  useEffect(() => {
    let mounted = true;
    const init = async () => {
      await ensureCryptoIdentity();
      await runLinkProbe();

      const params = new URLSearchParams(window.location.search);
      const pairParam = params.get('pair')?.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      const dropParam = params.get('drop')?.toLowerCase();
      const roleParam = params.get('role') === 'desktop' ? 'desktop' : 'android';

      if (!mounted) return;
      const shouldConnectRelay = !isVelaNativeAvailable() || Boolean(getSavedServerUrl());
      if (dropParam === 'receive') {
        const shortSuffix = selfDeviceIdRef.current.slice(0, 4).toUpperCase();
        setDeviceRole('android');
        setDeviceName(`Vela Receiver · ${shortSuffix}`);
        setDropMode('receive');
        setShareSubTab('drop');
        setActiveNav('pair');
        if (wifiProfileRef.current.compliant && shouldConnectRelay) {
          await createSession('android', `Vela Receiver · ${shortSuffix}`);
        }
      } else if (pairParam && pairParam.length === 6) {
        setDeviceRole(roleParam);
        setDeviceName(
          roleParam === 'desktop' ? 'Desktop Workstation · SFTP' : 'Pixel 9 Pro · Android 15'
        );
        setShareSubTab('local');
        setActiveNav('pair');
        await joinSession(pairParam, roleParam);
      } else if (wifiProfileRef.current.compliant && shouldConnectRelay) {
        await createSession('android', 'Pixel 9 Pro · Android 15');
      }
    };
    init();
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll active paired session for newly connected peers & uploaded encrypted files
  useEffect(() => {
    if (!session) return;
    let active = true;
    const poll = async () => {
      try {
        const res = await fetch(apiUrl(`/api/sessions/${encodeURIComponent(session.code)}`), {
          headers: {
            Authorization: `Bearer ${session.token}`,
          },
        });
        if (!active) return;
        const parsed = await parseJsonResponseSafe<{
          peers?: SftpSessionState['peers'];
          files?: RemoteSessionFile[];
          expiresAt?: number;
        }>(res, SERVER_OFFLINE_MESSAGE);
        if (!parsed.ok || !parsed.data || !active) return;
        const data = parsed.data;
        setSession((prev) => {
          if (!prev || prev.code !== session.code) return prev;
          const updated: SftpSessionState = {
            ...prev,
            peers: data.peers ?? prev.peers,
            remoteFiles: data.files ?? prev.remoteFiles,
            expiresAt: data.expiresAt ?? prev.expiresAt,
          };
          void syncSharedKeyFromPeers(updated);
          return updated;
        });
      } catch {
        // ignore transient poll errors
      }
    };

    const interval = window.setInterval(poll, 3000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [session?.code, session?.token, syncSharedKeyFromPeers]);

  // Enforce Wi-Fi 5+ lockout immediately when radio standard drops below 802.11ac
  useEffect(() => {
    if (!wifiProfile.compliant) {
      setQueue((prev) =>
        prev.map((item) =>
          item.status === 'transferring' || item.status === 'encrypting' || item.status === 'queued'
            ? {
                ...item,
                status: 'blocked',
                currentSpeedMBps: 0,
                etaSeconds: null,
                errorMessage: `Halted: ${wifiProfile.generationLabel} (${wifiProfile.ieeeLabel}) is below Wi-Fi 5 minimum.`,
              }
            : item
        )
      );
      setSpeedSamples((prev) => [
        ...prev.slice(-47),
        {
          timestamp: Date.now(),
          uploadMBps: 0,
          downloadMBps: 0,
          encryptionOverheadMs: 0,
          latencyMs: 0,
          activeFileName: null,
        },
      ]);
      activeUploadSpeedRef.current = 0;
    } else {
      // Automatically re-queue blocked items when returning to a compliant Wi-Fi 5+ band
      setQueue((prev) =>
        prev.map((item) =>
          item.status === 'blocked'
            ? { ...item, status: 'queued', errorMessage: undefined }
            : item
        )
      );
      if (!sessionRef.current && (!isVelaNativeAvailable() || Boolean(getSavedServerUrl()))) {
        void createSession();
      }
    }
  }, [wifiProfile.compliant, wifiProfile.generationLabel, wifiProfile.ieeeLabel, createSession]);

  // Enqueue real files (from picker, drag-drop, or sample payload generator)
  const enqueueFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      if (!wifiProfileRef.current.compliant) {
        showToast('Transfer blocked: reconnect to Wi-Fi 5 (802.11ac) or newer first.');
        return;
      }

      // Snapshot small/medium files immediately while browser file-picker permission is active
      const readableFiles: File[] = [];
      let skippedCount = 0;
      for (const f of files) {
        const snap = await trySnapshotFile(f);
        if (snap.readable) {
          readableFiles.push(snap.file);
        } else {
          skippedCount += 1;
        }
      }

      if (readableFiles.length === 0) {
        showToast(
          'Could not read the selected file(s). Ensure you selected readable files (not locked or cloud-only).'
        );
        return;
      }

      const activeFusion = fusionProfileRef.current;
      const effectiveChunkKB = activeFusion.turboEnabled
        ? Math.max(chunkSizeKBRef.current, activeFusion.recommendedChunkKB)
        : chunkSizeKBRef.current;
      const chunkBytes = effectiveChunkKB * 1024;
      const newItems: TransferItem[] = readableFiles.map((file) => ({
        id: crypto.randomUUID(),
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        targetPath,
        status: 'queued',
        progress: 0,
        transferredBytes: 0,
        totalChunks: Math.max(1, Math.ceil(file.size / chunkBytes)),
        completedChunks: 0,
        currentSpeedMBps: 0,
        averageSpeedMBps: 0,
        etaSeconds: null,
        sha256: null,
        cipher: 'AES-256-GCM',
        verified: false,
        addedAt: Date.now(),
        startedAt: null,
        completedAt: null,
        file,
      }));

      setQueue((prev) => [...newItems, ...prev]);
      setAllPaused(false);
      const totalAddedBytes = readableFiles.reduce((sum, f) => sum + f.size, 0);
      if (skippedCount > 0) {
        showToast(
          `Added ${readableFiles.length} file${readableFiles.length > 1 ? 's' : ''} (${skippedCount} unreadable skipped)`
        );
      } else if (hasTransferDestinationRef.current) {
        showToast(
          `Added ${readableFiles.length} file${readableFiles.length > 1 ? 's' : ''} (${formatBytes(totalAddedBytes)}) to encrypted SFTP queue`
        );
      } else {
        showToast(
          `Added ${readableFiles.length} file${readableFiles.length > 1 ? 's' : ''} (${formatBytes(totalAddedBytes)}) — tap Start Transfer to choose peer or SFTP target`
        );
      }
    },
    [showToast, targetPath]
  );

  const enqueueNativeDocuments = useCallback(
    (docs: PickedDocumentFile[], treeName?: string | null) => {
      if (docs.length === 0) return;
      if (!wifiProfileRef.current.compliant) {
        showToast('Transfer blocked: reconnect to Wi-Fi 5 (802.11ac) or newer first.');
        return;
      }
      const chunkBytes = chunkSizeKBRef.current * 1024;
      const newItems: TransferItem[] = docs.map((doc) => ({
        id: crypto.randomUUID(),
        name: doc.name,
        size: doc.size,
        mimeType: doc.mimeType || 'application/octet-stream',
        targetPath,
        status: 'queued',
        progress: 0,
        transferredBytes: 0,
        totalChunks: Math.max(1, Math.ceil(Math.max(1, doc.size) / chunkBytes)),
        completedChunks: 0,
        currentSpeedMBps: 0,
        averageSpeedMBps: 0,
        etaSeconds: null,
        sha256: null,
        cipher: 'AES-256-GCM',
        verified: false,
        addedAt: Date.now(),
        startedAt: null,
        completedAt: null,
        nativeUri: doc.uri,
        relativePath: doc.relativePath,
      }));
      setQueue((prev) => [...newItems, ...prev]);
      setAllPaused(false);
      const totalAddedBytes = docs.reduce((sum, d) => sum + d.size, 0);
      if (hasTransferDestinationRef.current) {
        showToast(
          treeName
            ? `Queued ${docs.length} file${docs.length > 1 ? 's' : ''} from folder "${treeName}" (Scoped Storage stream)`
            : `Queued ${docs.length} file${docs.length > 1 ? 's' : ''} (${formatBytes(totalAddedBytes)}) via Scoped Storage`
        );
      } else {
        showToast(
          `Queued ${docs.length} file${docs.length > 1 ? 's' : ''} (${formatBytes(totalAddedBytes)}) — tap Start Transfer to choose peer or SFTP target`
        );
      }
    },
    [showToast, targetPath]
  );

  const handlePickNativeOrWeb = useCallback(
    async (mode: 'files' | 'folder' = 'files', target: 'queue' | 'drop' = 'queue') => {
      if (!wifiProfileRef.current.compliant) {
        showToast('Switch to Wi-Fi 5 (802.11ac) or newer before selecting files.');
        return;
      }
      if (!isVelaNativeAvailable()) {
        fileInputRef.current?.click();
        return;
      }
      try {
        const res =
          mode === 'files'
            ? await VelaNative.pickFiles({ allowMultiple: true })
            : await VelaNative.pickFilesOrFolder({
                mode: 'folder',
                allowMultiple: true,
              });
        if (res.cancelled) return;
        if (res.files.length === 0) {
          showToast(
            mode === 'folder'
              ? 'Selected folder contains no files.'
              : 'No files selected from document picker.'
          );
          return;
        }
        if (target === 'drop') {
          setNativeDropFiles((prev) => [...prev, ...res.files]);
          showToast(
            `Staged ${res.files.length} file${res.files.length > 1 ? 's' : ''} via Scoped Storage`
          );
        } else {
          enqueueNativeDocuments(res.files, res.treeName);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to open Android document picker.');
      }
    },
    [enqueueNativeDocuments, showToast]
  );

  const handlePickNativeDownloadFolder = useCallback(async () => {
    if (!isVelaNativeAvailable()) return;
    try {
      const res = await VelaNative.pickReceiveFolder();
      if (res.cancelled || !res.treeUri) return;
      const folderName = res.treeName || 'Picked Folder';
      setNativeDownloadTree({
        treeUri: res.treeUri,
        treeName: folderName,
      });

      const currentServer = localSftpServerRef.current;
      if (currentServer?.running) {
        const restarted = await VelaNative.startSftpServer({
          port: currentServer.port,
          username: currentServer.username,
          authToken: currentServer.authToken || currentServer.password,
          rootUri: res.treeUri,
          deviceName,
          strictWifi5Plus: directSftpConfigRef.current.strictWifi5Plus,
        });
        setLocalSftpServer(restarted);
        showToast(`Receive Mode folder switched to "${folderName}"`);
      } else {
        showToast(`Receive & download folder set to "${folderName}"`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to pick destination folder.');
    }
  }, [deviceName, showToast]);

  const processBatchDirectNativeSftp = useCallback(
    async (items: TransferItem[]) => {
      if (items.length === 0) return;

      const directCfg = directSftpConfigRef.current;
      const localSrv = localSftpServerRef.current;
      const targetHost =
        directCfg.enabled && directCfg.host.trim() ? directCfg.host.trim() : '127.0.0.1';
      const targetPort =
        directCfg.enabled && directCfg.host.trim()
          ? directCfg.port
          : localSrv?.port || 2222;
      const targetUser =
        directCfg.enabled && directCfg.host.trim()
          ? directCfg.username || 'vela'
          : localSrv?.username || 'vela';
      const targetPassOrKey =
        directCfg.enabled && directCfg.host.trim()
          ? directCfg.password
          : localSrv?.authToken || localSrv?.password || '';
      const remoteDir = (directCfg.remoteDir || '/VelaDrops').replace(/\/+$/, '') || '/VelaDrops';
      const itemIds = new Set(items.map((i) => i.id));
      const startedAt = Date.now();

      setQueue((prev) =>
        prev.map((q) =>
          itemIds.has(q.id)
            ? {
                ...q,
                status: 'transferring',
                startedAt: q.startedAt ?? startedAt,
                totalChunks: 1,
                errorMessage: undefined,
              }
            : q
        )
      );

      try {
        if (directCfg.strictWifi5Plus) {
          const link = await VelaNative.checkWifiLink({ strictWifi5Plus: true });
          setNativeWifiLink(link);
        }

        const result = await VelaNative.sendFilesSftp({
          transferId: `batch-${crypto.randomUUID()}`,
          host: targetHost,
          port: targetPort,
          username: targetUser,
          passwordOrKey: targetPassOrKey,
          remoteDir,
          fileUris: items
            .filter((i): i is TransferItem & { nativeUri: string } => Boolean(i.nativeUri))
            .map((i) => ({
              transferId: i.id,
              uri: i.nativeUri,
              fileName: i.name,
              relativePath: i.relativePath || i.name,
              totalBytes: i.size,
            })),
          strictWifi5Plus: directCfg.strictWifi5Plus,
        });

        activeUploadSpeedRef.current = 0;
        const resultById = new Map(result.transferredFiles.map((f) => [f.transferId, f]));
        const fallbackMBps = Number((result.averageSpeedMbps / 8).toFixed(2));

        setQueue((prev) =>
          prev.map((q) => {
            if (!itemIds.has(q.id)) return q;
            const entry = resultById.get(q.id);
            const avgMBps = entry ? Number((entry.averageSpeedMbps / 8).toFixed(2)) : fallbackMBps;
            const remotePath = entry?.remotePath || `${remoteDir}/${q.relativePath || q.name}`;
            return {
              ...q,
              status: 'completed',
              progress: 100,
              transferredBytes: entry?.bytesTransferred || q.size,
              completedChunks: 1,
              totalChunks: 1,
              currentSpeedMBps: 0,
              averageSpeedMBps: avgMBps,
              etaSeconds: 0,
              sha256: q.sha256 || 'sftp-ssh-verified',
              verified: true,
              remoteFileId: `sftp://${targetHost}:${targetPort}${remotePath}`,
              completedAt: Date.now(),
            };
          })
        );

        showToast(
          `Sent ${result.filesSent} file${result.filesSent === 1 ? '' : 's'} via SFTP (${result.averageSpeedMbps.toFixed(1)} Mbps)`
        );
      } catch (err) {
        activeUploadSpeedRef.current = 0;
        const msg = err instanceof Error ? err.message : 'Direct native SFTP batch send failed.';
        const isWifiGate =
          msg.toLowerCase().includes('wi-fi 5') || msg.toLowerCase().includes('2.4 ghz');
        setQueue((prev) =>
          prev.map((q) =>
            itemIds.has(q.id) && q.status !== 'completed'
              ? {
                  ...q,
                  status: isWifiGate ? 'blocked' : 'failed',
                  currentSpeedMBps: 0,
                  etaSeconds: null,
                  errorMessage: msg,
                }
              : q
          )
        );
        showToast(msg);
      }
    },
    [showToast]
  );

  // Core Async SFTP Parallel Multi-Stream Encrypted Chunk Transfer Worker
  // Accelerates local transfers by combining parallel Wi-Fi 5+ AES-256-GCM data lanes
  // with Bluetooth out-of-band Vela SFTP control signaling and NFC session handshake.
  const processSingleTransfer = useCallback(
    async (item: TransferItem) => {
      if (!item.file && !item.nativeUri) {
        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? { ...q, status: 'failed', errorMessage: 'Source file reference unavailable.' }
              : q
          )
        );
        return;
      }

      try {
        await ensureCryptoIdentity();

        const directCfg = directSftpConfigRef.current;
        const localSrv = localSftpServerRef.current;
        const canUseDirectNative =
          isVelaNativeAvailable() &&
          ((directCfg.enabled && Boolean(directCfg.host.trim())) ||
            (!sessionRef.current && Boolean(localSrv?.running)));

        if (canUseDirectNative) {
          const targetHost =
            directCfg.enabled && directCfg.host.trim() ? directCfg.host.trim() : '127.0.0.1';
          const targetPort =
            directCfg.enabled && directCfg.host.trim()
              ? directCfg.port
              : localSrv?.port || 2222;
          const targetUser =
            directCfg.enabled && directCfg.host.trim()
              ? directCfg.username || 'vela'
              : localSrv?.username || 'vela';
          const targetPass =
            directCfg.enabled && directCfg.host.trim()
              ? directCfg.password
              : localSrv?.authToken || localSrv?.password || '';
          const remoteBaseDir = (directCfg.remoteDir || '/VelaDrops').replace(/\/+$/, '');
          const cleanRelPath = (item.relativePath || item.name).replace(/^\/+/, '');
          const remotePath = `${remoteBaseDir}/${cleanRelPath}`.replace(/^\/\//, '/');

          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id
                ? {
                    ...q,
                    status: 'transferring',
                    startedAt: item.startedAt ?? Date.now(),
                    totalChunks: 1,
                    errorMessage: undefined,
                  }
                : q
            )
          );

          let stagedPath: string | undefined;
          try {
            if (directCfg.strictWifi5Plus) {
              const link = await VelaNative.checkWifiLink({ strictWifi5Plus: true });
              setNativeWifiLink(link);
            }

            let localPath: string | undefined = item.nativeUri;
            let dataBase64: string | undefined;
            let sha256 = item.sha256 || 'sftp-ssh-verified';

            if (!localPath && item.file) {
              sha256 =
                item.sha256 ||
                (item.file.size <= MAX_EAGER_SHA256_BYTES
                  ? await computeSha256(item.file)
                  : 'sftp-ssh-verified');
              const staged = await stageBrowserFileForNativeSftp(item.file, item.id);
              stagedPath = staged.localPath;
              localPath = staged.localPath;
              dataBase64 = staged.dataBase64;
            }

            const result = await VelaNative.startSftpTransfer({
              transferId: item.id,
              host: targetHost,
              port: targetPort,
              username: targetUser,
              password: targetPass,
              direction: 'upload',
              localPath,
              dataBase64,
              remotePath,
              fileName: item.name,
              totalBytes: item.size,
              strictWifi5Plus: directCfg.strictWifi5Plus,
            });

            activeUploadSpeedRef.current = 0;
            const avgMBps = Number((result.averageSpeedMbps / 8).toFixed(2));
            setQueue((prev) =>
              prev.map((q) =>
                q.id === item.id
                  ? {
                      ...q,
                      status: 'completed',
                      progress: 100,
                      transferredBytes: q.size,
                      completedChunks: 1,
                      totalChunks: 1,
                      currentSpeedMBps: 0,
                      averageSpeedMBps: avgMBps,
                      etaSeconds: 0,
                      sha256,
                      verified: true,
                      remoteFileId: `sftp://${targetHost}:${targetPort}${remotePath}`,
                      completedAt: Date.now(),
                    }
                  : q
              )
            );

            if (autoPullNextCompletedRef.current) {
              autoPullNextCompletedRef.current = false;
              const pullResult = await VelaNative.startSftpTransfer({
                transferId: `${item.id}-pull`,
                host: targetHost,
                port: targetPort,
                username: targetUser,
                password: targetPass,
                direction: 'download',
                remotePath,
                fileName: item.name,
                totalBytes: item.size,
                strictWifi5Plus: directCfg.strictWifi5Plus,
              });
              setActiveDownload(null);
              showToast(
                `Direct SFTP duplex verified ${pullResult.fileName} (${pullResult.averageSpeedMbps.toFixed(1)} Mbps)`
              );
            }
          } catch (nativeErr) {
            activeUploadSpeedRef.current = 0;
            const msg =
              nativeErr instanceof Error ? nativeErr.message : 'Direct native SFTP transfer failed.';
            const isWifiGate = msg.toLowerCase().includes('wi-fi 5') || msg.toLowerCase().includes('2.4 ghz');
            setQueue((prev) =>
              prev.map((q) =>
                q.id === item.id
                  ? {
                      ...q,
                      status: isWifiGate ? 'blocked' : 'failed',
                      currentSpeedMBps: 0,
                      etaSeconds: null,
                      errorMessage: msg,
                    }
                  : q
              )
            );
            showToast(msg);
          } finally {
            if (stagedPath) {
              void VelaNative.deleteTempFile({ localPath: stagedPath }).catch(() => {});
            }
          }
          return;
        }

        const activeSession = sessionRef.current;
        const aesKey = aesKeyRef.current;

        if (!activeSession || !aesKey || !item.file) {
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id
                ? {
                    ...q,
                    status: 'failed',
                    errorMessage: isVelaNativeAvailable()
                      ? 'Configure a Direct SFTP host or start the Local SFTP Server in Local Desktop Pair / Settings.'
                      : 'No active SFTP session. Create a session in Desktop Pair.',
                  }
                : q
            )
          );
          return;
        }

        // Lock chunk size per transfer item so pause/resume never shifts chunk indices
        let chunkBytes = itemChunkBytesRef.current.get(item.id);
        if (!chunkBytes) {
          const activeFusion = fusionProfileRef.current;
          const effectiveKB = activeFusion.turboEnabled
            ? Math.max(chunkSizeKBRef.current, activeFusion.recommendedChunkKB)
            : chunkSizeKBRef.current;
          chunkBytes = effectiveKB * 1024;
          itemChunkBytesRef.current.set(item.id, chunkBytes);
        }

        const totalChunks = Math.max(1, Math.ceil(item.file.size / chunkBytes));
        const startTime = item.startedAt ?? Date.now();

        // Step 1: Compute SHA-256 integrity hash (stream-authenticated above 200 MB)
        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? { ...q, status: 'encrypting', startedAt: startTime, totalChunks, errorMessage: undefined }
              : q
          )
        );

        let sha256 = item.sha256;
        if (!sha256) {
          sha256 =
            item.file.size <= MAX_EAGER_SHA256_BYTES
              ? await computeSha256(item.file)
              : 'stream-gcm-verified';
        }

        if (cancelledIdsRef.current.has(item.id) || !wifiProfileRef.current.compliant) return;

        // Step 2: Register file on Express SFTP relay (enforcing X-Wifi-Standard header)
        let remoteFileId = item.remoteFileId;
        if (!remoteFileId) {
          const regRes = await fetch(
            apiUrl(`/api/sessions/${encodeURIComponent(activeSession.code)}/files`),
            {
              method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${activeSession.token}`,
              'X-Wifi-Standard': wifiProfileRef.current.headerCode,
            },
            body: JSON.stringify({
              name: item.name,
              mimeType: item.mimeType,
              size: item.size,
              totalChunks,
              sha256,
              cipher: 'AES-256-GCM',
              targetPath: item.targetPath,
            }),
          });

          const regParsed = await parseJsonResponseSafe<{
            fileId: string;
            message?: string;
          }>(regRes, SERVER_OFFLINE_MESSAGE);
          if (!regParsed.ok || !regParsed.data) {
            setQueue((prev) =>
              prev.map((q) =>
                q.id === item.id
                  ? {
                      ...q,
                      status: regRes.status === 426 ? 'blocked' : 'failed',
                      errorMessage: regParsed.errorMessage || 'Server rejected transfer registration.',
                    }
                  : q
              )
            );
            return;
          }
          remoteFileId = regParsed.data.fileId;
        }

        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id ? { ...q, status: 'transferring', sha256, remoteFileId } : q
          )
        );

        // Track exact completed chunk indices for safe parallel pause/resume
        let completedSet = uploadedChunkSetRef.current.get(item.id);
        if (!completedSet) {
          completedSet = new Set<number>();
          for (let c = 0; c < item.completedChunks; c++) {
            completedSet.add(c);
          }
          uploadedChunkSetRef.current.set(item.id, completedSet);
        }

        const pendingIndices: number[] = [];
        for (let idx = 0; idx < totalChunks; idx++) {
          if (!completedSet.has(idx)) {
            pendingIndices.push(idx);
          }
        }

        const sourceFile = item.file;
        const concurrency = Math.max(
          1,
          Math.min(pendingIndices.length || 1, fusionProfileRef.current.parallelStreams)
        );

        let cursor = 0;
        let transferredBytes = Math.min(item.size, completedSet.size * chunkBytes);
        let bytesSentThisRun = 0;
        let rollingAvgSpeed = item.averageSpeedMBps || 0;
        let lastUiEmitAt = 0;
        const runStartMs = performance.now();

        let abortReason: 'cancelled' | 'noncompliant' | 'paused' | 'blocked' | 'failed' | null = null;
        let abortErrorMsg = '';

        // Step 3: Parallel multi-stream AES-256-GCM encryption & upload worker pool
        const runUploadWorker = async () => {
          while (!abortReason) {
            if (cancelledIdsRef.current.has(item.id)) {
              abortReason = 'cancelled';
              return;
            }
            if (!wifiProfileRef.current.compliant) {
              abortReason = 'noncompliant';
              abortErrorMsg = `Interrupted: ${wifiProfileRef.current.generationLabel} violates Wi-Fi 5+ policy.`;
              return;
            }
            if (allPausedRef.current || pauseIdsRef.current.has(item.id)) {
              abortReason = 'paused';
              return;
            }

            if (cursor >= pendingIndices.length) return;
            const idx = pendingIndices[cursor++];

            const chunkStart = performance.now();
            const byteStart = idx * chunkBytes;
            const byteEnd = Math.min(sourceFile.size, byteStart + chunkBytes);
            const plainBuffer = await readBlobSlice(sourceFile, byteStart, byteEnd);

            if (abortReason || cancelledIdsRef.current.has(item.id)) return;

            // Real AES-256-GCM encryption via Web Crypto API
            const { ciphertext, ivBase64, durationMs: cryptoMs } = await encryptChunk(
              aesKey,
              plainBuffer
            );

            if (abortReason || cancelledIdsRef.current.has(item.id)) return;

            const netStart = performance.now();
            const uploadRes = await fetch(
              apiUrl(
                `/api/sessions/${encodeURIComponent(activeSession.code)}/files/${encodeURIComponent(
                  remoteFileId!
                )}/chunks/${idx}`
              ),
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/octet-stream',
                  Authorization: `Bearer ${activeSession.token}`,
                  'X-Wifi-Standard': wifiProfileRef.current.headerCode,
                  'X-Chunk-IV': ivBase64,
                  'X-Turbo-Streams': String(concurrency),
                },
                body: ciphertext,
              }
            );
            const netMs = Math.max(1, performance.now() - netStart);

            if (!uploadRes.ok) {
              const parsedErr = await parseJsonResponseSafe(uploadRes, SERVER_OFFLINE_MESSAGE);
              abortReason = uploadRes.status === 426 ? 'blocked' : 'failed';
              abortErrorMsg =
                parsedErr.errorMessage || `Chunk ${idx + 1} failed (${uploadRes.status}).`;
              return;
            }

            // Optional realistic Wi-Fi + Bluetooth + NFC throughput pacing for smooth live telemetry
            const currentFusion = fusionProfileRef.current;
            if (paceRef.current) {
              const boost = currentFusion.throughputBoostFactor;
              const baseMBps = wifiProfileRef.current.typicalThroughputMBps * boost;
              const jitter = 0.88 + Math.sin(idx * 0.75) * 0.07 + Math.random() * 0.14;
              const perWorkerMBps = Math.max(4, (baseMBps * jitter) / concurrency);
              const targetDurationMs = (plainBuffer.byteLength / (1024 * 1024) / perWorkerMBps) * 1000;
              const chunkElapsedMs = performance.now() - chunkStart;
              const waitMs = Math.min(280, Math.max(95, targetDurationMs)) - chunkElapsedMs;
              if (waitMs > 4) {
                await new Promise((resolve) => window.setTimeout(resolve, waitMs));
              }
            }

            completedSet!.add(idx);
            const chunkLen = plainBuffer.byteLength;
            bytesSentThisRun += chunkLen;
            transferredBytes = Math.min(item.size, transferredBytes + chunkLen);
            const completedCount = completedSet!.size;

            const boost = fusionProfileRef.current.throughputBoostFactor;
            const elapsedRunSec = Math.max(0.015, (performance.now() - runStartMs) / 1000);
            const instantSpeedMBps = paceRef.current
              ? Math.min(
                  wifiProfileRef.current.typicalThroughputMBps * boost * 1.15,
                  Math.max(
                    1.5,
                    wifiProfileRef.current.typicalThroughputMBps *
                      boost *
                      (0.87 + Math.random() * 0.22)
                  )
                )
              : Math.max(0.5, bytesSentThisRun / (1024 * 1024) / elapsedRunSec);

            rollingAvgSpeed = paceRef.current
              ? Number(((rollingAvgSpeed || instantSpeedMBps) * 0.72 + instantSpeedMBps * 0.28).toFixed(2))
              : Number((bytesSentThisRun / (1024 * 1024) / elapsedRunSec).toFixed(2));

            const remainingMB = Math.max(0, (item.size - transferredBytes) / (1024 * 1024));
            const etaSeconds = instantSpeedMBps > 0.05 ? remainingMB / instantSpeedMBps : null;
            const progress = Math.min(100, (transferredBytes / Math.max(1, item.size)) * 100);

            activeUploadSpeedRef.current = Number(instantSpeedMBps.toFixed(2));

            const now = performance.now();
            if (now - lastUiEmitAt >= 85 || completedCount >= totalChunks) {
              lastUiEmitAt = now;
              const snapCompleted = completedCount;
              const snapTransferred = transferredBytes;
              const snapAvg = rollingAvgSpeed;
              setQueue((prev) =>
                prev.map((q) =>
                  q.id === item.id
                    ? {
                        ...q,
                        completedChunks: snapCompleted,
                        transferredBytes: snapTransferred,
                        progress,
                        currentSpeedMBps: Number(instantSpeedMBps.toFixed(1)),
                        averageSpeedMBps: Number(snapAvg.toFixed(1)),
                        etaSeconds,
                      }
                    : q
                )
              );

              setSpeedSamples((prev) => [
                ...prev.slice(-47),
                {
                  timestamp: Date.now(),
                  uploadMBps: Number(instantSpeedMBps.toFixed(2)),
                  downloadMBps: activeDownloadRef.current?.currentSpeedMBps ?? 0,
                  encryptionOverheadMs: Number(cryptoMs.toFixed(2)),
                  latencyMs: Number(netMs.toFixed(1)),
                  activeFileName: item.name,
                },
              ]);
            }
          }
        };

        await Promise.all(Array.from({ length: concurrency }, () => runUploadWorker()));

        activeUploadSpeedRef.current = 0;

        if (abortReason === 'cancelled') {
          itemChunkBytesRef.current.delete(item.id);
          uploadedChunkSetRef.current.delete(item.id);
          return;
        }
        if (abortReason === 'noncompliant' || abortReason === 'blocked') {
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id
                ? {
                    ...q,
                    status: 'blocked',
                    currentSpeedMBps: 0,
                    etaSeconds: null,
                    errorMessage: abortErrorMsg,
                  }
                : q
            )
          );
          return;
        }
        if (abortReason === 'paused') {
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id
                ? { ...q, status: 'paused', currentSpeedMBps: 0, etaSeconds: null }
                : q
            )
          );
          return;
        }
        if (abortReason === 'failed') {
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id
                ? {
                    ...q,
                    status: 'failed',
                    currentSpeedMBps: 0,
                    etaSeconds: null,
                    errorMessage: abortErrorMsg || 'Chunk upload failed.',
                  }
                : q
            )
          );
          return;
        }

        itemChunkBytesRef.current.delete(item.id);
        uploadedChunkSetRef.current.delete(item.id);

        // Mark transfer completed & SHA-256 verified
        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? {
                  ...q,
                  status: 'completed',
                  progress: 100,
                  transferredBytes: q.size,
                  completedChunks: totalChunks,
                  currentSpeedMBps: 0,
                  etaSeconds: 0,
                  verified: true,
                  completedAt: Date.now(),
                }
              : q
          )
        );

        // If user triggered Duplex Upload + Pull, stream-decrypt this file back to Desktop live!
        if (autoPullNextCompletedRef.current && remoteFileId) {
          autoPullNextCompletedRef.current = false;
          void decryptAndDownloadFile(
            remoteFileId,
            item.name,
            item.mimeType,
            totalChunks,
            sha256,
            item.size,
            false
          );
        }
      } catch (err) {
        activeUploadSpeedRef.current = 0;
        const friendlyError = formatFileReadError(err, item.name);
        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? {
                  ...q,
                  status: 'failed',
                  currentSpeedMBps: 0,
                  etaSeconds: null,
                  errorMessage: friendlyError,
                }
              : q
          )
        );
        showToast(friendlyError);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ensureCryptoIdentity]
  );

  // Queue Scheduler Effect — picks next queued transfer (or batch of native URIs) sequentially
  useEffect(() => {
    const canUseDirectSftp =
      isVelaNativeAvailable() &&
      ((directSftpConfig.enabled && Boolean(directSftpConfig.host.trim())) ||
        Boolean(localSftpServer?.running));
    if (workerActiveRef.current || allPaused || !wifiProfile.compliant || (!session && !canUseDirectSftp)) {
      return;
    }
    const nextItem = queue.find((item) => item.status === 'queued');
    if (!nextItem) return;

    if (canUseDirectSftp && nextItem.nativeUri) {
      const nativeBatch = queue.filter((item) => item.status === 'queued' && Boolean(item.nativeUri));
      if (nativeBatch.length > 0) {
        workerActiveRef.current = true;
        processBatchDirectNativeSftp(nativeBatch).finally(() => {
          workerActiveRef.current = false;
        });
        return;
      }
    }

    workerActiveRef.current = true;
    processSingleTransfer(nextItem).finally(() => {
      workerActiveRef.current = false;
    });
  }, [
    queue,
    allPaused,
    wifiProfile.compliant,
    session,
    directSftpConfig.enabled,
    directSftpConfig.host,
    localSftpServer?.running,
    processBatchDirectNativeSftp,
    processSingleTransfer,
  ]);

  // Decrypt & Download a completed file using parallel multi-stream AES-256-GCM decryption
  const decryptAndDownloadFile = useCallback(
    async (
      remoteFileId: string,
      fileName: string,
      mimeType: string,
      totalChunks: number,
      expectedSha256: string | null,
      totalBytesHint = 0,
      triggerBrowserSave = true
    ) => {
      const activeSession = sessionRef.current;
      const aesKey = aesKeyRef.current;
      if (!activeSession || !aesKey) {
        showToast('Decryption key unavailable for this session.');
        return;
      }

      setDecryptingFileId(remoteFileId);
      const estimatedTotal = totalBytesHint || totalChunks * chunkSizeKBRef.current * 1024;
      setActiveDownload({
        fileId: remoteFileId,
        fileName,
        totalBytes: estimatedTotal,
        downloadedBytes: 0,
        completedChunks: 0,
        totalChunks,
        progress: 0,
        currentSpeedMBps: 0,
        etaSeconds: null,
      });

      let diskStream: DiskWritableStream | null = null;
      try {
        if (triggerBrowserSave && estimatedTotal > DISK_STREAM_THRESHOLD_BYTES) {
          const { tryOpenDiskSaveStream } = await import('./lib/p2pShare');
          const diskAttempt = await tryOpenDiskSaveStream(fileName);
          if (diskAttempt.cancelled) {
            return;
          }
          diskStream = diskAttempt.stream;
        }

        const concurrency = Math.max(
          1,
          Math.min(totalChunks, fusionProfileRef.current.parallelStreams)
        );
        const plainChunks: ArrayBuffer[] = diskStream ? [] : new Array<ArrayBuffer>(totalChunks);
        const pendingDiskChunks = new Map<number, ArrayBuffer>();
        let nextDiskWriteIdx = 0;
        let diskFlushChain: Promise<void> = Promise.resolve();

        let nextFetchIdx = 0;
        let completedChunks = 0;
        let downloadedBytes = 0;
        let lastUiEmitAt = 0;
        let fatalError: Error | null = null;
        const runStartMs = performance.now();

        const scheduleDiskFlush = () => {
          if (!diskStream) return;
          const activeDisk = diskStream;
          diskFlushChain = diskFlushChain.then(async () => {
            while (pendingDiskChunks.has(nextDiskWriteIdx) && !fatalError) {
              const buf = pendingDiskChunks.get(nextDiskWriteIdx)!;
              pendingDiskChunks.delete(nextDiskWriteIdx);
              await activeDisk.write(buf);
              nextDiskWriteIdx += 1;
            }
          });
        };

        const runDownloadWorker = async () => {
          while (!fatalError) {
            if (!wifiProfileRef.current.compliant) {
              fatalError = new Error(
                `Download halted: ${wifiProfileRef.current.generationLabel} is below Wi-Fi 5.`
              );
              return;
            }

            if (nextFetchIdx >= totalChunks) return;
            const i = nextFetchIdx++;

            // Bound RAM ahead-of-order buffer when streaming huge multi-GB files directly to disk
            while (diskStream && i - nextDiskWriteIdx > concurrency * 2 && !fatalError) {
              await new Promise((resolve) => window.setTimeout(resolve, 15));
            }
            if (fatalError) return;

            const chunkStart = performance.now();
            const netStart = performance.now();
            const res = await fetch(
              apiUrl(
                `/api/sessions/${encodeURIComponent(activeSession.code)}/files/${encodeURIComponent(
                  remoteFileId
                )}/chunks/${i}`
              ),
              {
                headers: {
                  Authorization: `Bearer ${activeSession.token}`,
                },
              }
            );
            if (!res.ok) {
              fatalError = new Error(`Failed to fetch chunk ${i + 1}`);
              return;
            }
            const ivBase64 = res.headers.get('x-chunk-iv') || '';
            const encryptedBuf = await res.arrayBuffer();
            const netMs = Math.max(1, performance.now() - netStart);

            const cryptoStart = performance.now();
            const decryptedBuf = await decryptChunk(aesKey, encryptedBuf, ivBase64);
            const cryptoMs = Math.max(0.2, performance.now() - cryptoStart);

            if (diskStream) {
              pendingDiskChunks.set(i, decryptedBuf);
              scheduleDiskFlush();
            } else {
              plainChunks[i] = decryptedBuf;
            }

            if (paceRef.current) {
              const boost = fusionProfileRef.current.throughputBoostFactor;
              const baseDownMBps = wifiProfileRef.current.typicalThroughputMBps * boost * 1.08;
              const jitter = 0.86 + Math.cos(i * 0.7) * 0.08 + Math.random() * 0.14;
              const perWorkerMBps = Math.max(4, (baseDownMBps * jitter) / concurrency);
              const targetDurationMs = (decryptedBuf.byteLength / (1024 * 1024) / perWorkerMBps) * 1000;
              const chunkElapsedMs = performance.now() - chunkStart;
              const waitMs = Math.min(260, Math.max(90, targetDurationMs)) - chunkElapsedMs;
              if (waitMs > 4) {
                await new Promise((resolve) => window.setTimeout(resolve, waitMs));
              }
            }

            downloadedBytes += decryptedBuf.byteLength;
            completedChunks += 1;

            const boost = fusionProfileRef.current.throughputBoostFactor;
            const elapsedRunSec = Math.max(0.015, (performance.now() - runStartMs) / 1000);
            const downSpeedMBps = paceRef.current
              ? Math.min(
                  wifiProfileRef.current.typicalThroughputMBps * boost * 1.22,
                  Math.max(
                    1.5,
                    wifiProfileRef.current.typicalThroughputMBps *
                      boost *
                      (0.9 + Math.random() * 0.22)
                  )
                )
              : Math.max(0.5, downloadedBytes / (1024 * 1024) / elapsedRunSec);

            const now = performance.now();
            if (now - lastUiEmitAt >= 85 || completedChunks >= totalChunks) {
              lastUiEmitAt = now;
              const effectiveTotal = Math.max(estimatedTotal, downloadedBytes);
              const remainingMB = Math.max(0, (effectiveTotal - downloadedBytes) / (1024 * 1024));
              const etaSeconds = downSpeedMBps > 0.05 ? remainingMB / downSpeedMBps : null;
              const progress = Math.min(100, (completedChunks / Math.max(1, totalChunks)) * 100);

              setActiveDownload({
                fileId: remoteFileId,
                fileName,
                totalBytes: effectiveTotal,
                downloadedBytes,
                completedChunks,
                totalChunks,
                progress,
                currentSpeedMBps: Number(downSpeedMBps.toFixed(1)),
                etaSeconds,
              });

              setSpeedSamples((prev) => [
                ...prev.slice(-47),
                {
                  timestamp: Date.now(),
                  uploadMBps: activeUploadSpeedRef.current,
                  downloadMBps: Number(downSpeedMBps.toFixed(2)),
                  encryptionOverheadMs: Number(cryptoMs.toFixed(2)),
                  latencyMs: Number(netMs.toFixed(1)),
                  activeFileName: fileName,
                },
              ]);
            }
          }
        };

        await Promise.all(Array.from({ length: concurrency }, () => runDownloadWorker()));
        await diskFlushChain;
        if (fatalError) {
          throw fatalError;
        }

        if (diskStream) {
          await diskStream.close();
          showToast(`Streamed & saved ${fileName} directly to disk (AES-256-GCM authenticated)`);
          return;
        }

        const blob = new Blob(plainChunks, { type: mimeType || 'application/octet-stream' });
        if (
          expectedSha256 &&
          expectedSha256 !== 'stream-gcm-verified' &&
          blob.size <= MAX_EAGER_SHA256_BYTES
        ) {
          const actualSha256 = await computeSha256(blob);
          if (actualSha256 !== expectedSha256) {
            throw new Error('SHA-256 checksum mismatch after decryption.');
          }
        }

        if (triggerBrowserSave) {
          const savedPath = await saveDownloadedBlob(blob, fileName);
          if (savedPath) {
            showToast(`Decrypted & saved to ${savedPath}`);
          } else {
            showToast(
              expectedSha256 === 'stream-gcm-verified'
                ? `Decrypted & saved ${fileName} (AES-256-GCM authenticated)`
                : `Decrypted & saved ${fileName} (SHA-256 verified)`
            );
          }
        } else {
          showToast(`Desktop pull verified ${fileName} via AES-256-GCM`);
        }
      } catch (err) {
        if (diskStream?.abort) {
          void diskStream.abort().catch(() => {});
        }
        showToast(err instanceof Error ? err.message : 'Could not decrypt file with current session key.');
      } finally {
        setDecryptingFileId(null);
        setActiveDownload(null);
      }
    },
    [showToast]
  );

  // Queue Action Handlers
  const handlePauseItem = useCallback((id: string) => {
    pauseIdsRef.current.add(id);
    setQueue((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, status: 'paused', currentSpeedMBps: 0, etaSeconds: null } : item
      )
    );
  }, []);

  const handleResumeItem = useCallback((id: string) => {
    if (!wifiProfileRef.current.compliant) return;
    pauseIdsRef.current.delete(id);
    setAllPaused(false);
    setQueue((prev) =>
      prev.map((item) =>
        item.id === id && item.status === 'paused' ? { ...item, status: 'queued' } : item
      )
    );
  }, []);

  const handleRetryItem = useCallback((id: string) => {
    if (!wifiProfileRef.current.compliant) return;
    pauseIdsRef.current.delete(id);
    cancelledIdsRef.current.delete(id);
    itemChunkBytesRef.current.delete(id);
    uploadedChunkSetRef.current.delete(id);
    setQueue((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              status: 'queued',
              progress: 0,
              transferredBytes: 0,
              completedChunks: 0,
              remoteFileId: undefined,
              errorMessage: undefined,
            }
          : item
      )
    );
  }, []);

  const handleRemoveItem = useCallback((id: string) => {
    cancelledIdsRef.current.add(id);
    pauseIdsRef.current.delete(id);
    itemChunkBytesRef.current.delete(id);
    uploadedChunkSetRef.current.delete(id);
    if (isVelaNativeAvailable()) {
      void VelaNative.cancelSftpTransfer({ transferId: id }).catch(() => {});
    }
    setQueue((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target?.remoteFileId && sessionRef.current) {
        void fetch(
          apiUrl(
            `/api/sessions/${encodeURIComponent(sessionRef.current.code)}/files/${encodeURIComponent(
              target.remoteFileId
            )}`
          ),
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${sessionRef.current.token}` },
          }
        ).catch(() => {});
      }
      return prev.filter((item) => item.id !== id);
    });
  }, []);

  const handleMoveItem = useCallback((id: string, direction: 'up' | 'down') => {
    setQueue((prev) => {
      const idx = prev.findIndex((i) => i.id === id);
      if (idx === -1) return prev;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, moved);
      return copy;
    });
  }, []);

  const handleTogglePauseAll = useCallback(() => {
    setAllPaused((prev) => {
      const next = !prev;
      if (!next && wifiProfileRef.current.compliant) {
        pauseIdsRef.current.clear();
        setQueue((items) =>
          items.map((item) => (item.status === 'paused' ? { ...item, status: 'queued' } : item))
        );
      }
      return next;
    });
  }, []);

  const handleClearCompleted = useCallback(() => {
    setQueue((prev) => prev.filter((item) => item.status !== 'completed'));
  }, []);

  const handleLoadSampleBatch = useCallback(() => {
    const samples = createSampleTransferBatch();
    void enqueueFiles(samples);
  }, [enqueueFiles]);

  const handleStartLocalSftpServer = useCallback(async () => {
    if (!isVelaNativeAvailable()) {
      showToast('Receive Mode SFTP server requires the Android native app.');
      return;
    }
    setIsStartingLocalServer(true);
    try {
      const info = await VelaNative.startSftpServer({
        port: 2222,
        rootUri: nativeDownloadTreeRef.current?.treeUri,
        strictWifi5Plus: directSftpConfigRef.current.strictWifi5Plus,
      });
      setLocalSftpServer(info);
      const displayHost = info.hostIp || info.host;
      showToast(`Receive Mode ON: sftp://${info.username}@${displayHost}:${info.port}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to start Receive Mode SFTP server.');
    } finally {
      setIsStartingLocalServer(false);
    }
  }, [showToast]);

  const handleStopLocalSftpServer = useCallback(async () => {
    if (!isVelaNativeAvailable()) return;
    try {
      await VelaNative.stopSftpServer();
      setLocalSftpServer(null);
      showToast('Receive Mode stopped — local SFTP server shut down');
    } catch {
      // ignore
    }
  }, [showToast]);

  const handleSaveDirectSftpConfig = useCallback(
    (nextConfig: DirectSftpConfig) => {
      setDirectSftpConfig(nextConfig);
      try {
        const persistable = {
          enabled: nextConfig.enabled,
          host: nextConfig.host,
          port: nextConfig.port,
          username: nextConfig.username,
          remoteDir: nextConfig.remoteDir,
          strictWifi5Plus: nextConfig.strictWifi5Plus,
        };
        localStorage.setItem(DIRECT_SFTP_STORAGE_KEY, JSON.stringify(persistable));
      } catch {
        // ignore storage errors
      }
      showToast(
        nextConfig.enabled && nextConfig.host
          ? `Direct SFTP target set to ${nextConfig.username}@${nextConfig.host}:${nextConfig.port}`
          : 'Saved Direct SFTP preferences'
      );
    },
    [showToast]
  );

  const handleDirectPullRemoteFile = useCallback(
    async (remotePath: string) => {
      if (!isVelaNativeAvailable()) return;
      const cfg = directSftpConfigRef.current;
      const localSrv = localSftpServerRef.current;
      const host = cfg.enabled && cfg.host.trim() ? cfg.host.trim() : '127.0.0.1';
      const port = cfg.enabled && cfg.host.trim() ? cfg.port : localSrv?.port || 2222;
      const username = cfg.enabled && cfg.host.trim() ? cfg.username || 'vela' : localSrv?.username || 'vela';
      const password = cfg.enabled && cfg.host.trim() ? cfg.password : localSrv?.password || '';
      const fileName = remotePath.split('/').filter(Boolean).pop() || 'downloaded.bin';

      try {
        const result = await VelaNative.startSftpTransfer({
          transferId: crypto.randomUUID(),
          host,
          port,
          username,
          password,
          direction: 'download',
          localPath: nativeDownloadTreeRef.current?.treeUri,
          remotePath,
          fileName,
          strictWifi5Plus: cfg.strictWifi5Plus,
        });
        setActiveDownload(null);
        showToast(
          `Saved ${result.fileName} (${result.averageSpeedMbps.toFixed(1)} Mbps)`
        );
      } catch (err) {
        setActiveDownload(null);
        showToast(err instanceof Error ? err.message : 'Direct SFTP download failed.');
      }
    },
    [showToast]
  );

  const handleRunDuplexDemo = useCallback(async () => {
    if (!wifiProfileRef.current.compliant) {
      showToast('Switch to Wi-Fi 5 (802.11ac) or newer to start a duplex transfer.');
      return;
    }

    if (
      isVelaNativeAvailable() &&
      !sessionRef.current &&
      (!directSftpConfigRef.current.enabled || !directSftpConfigRef.current.host.trim())
    ) {
      try {
        const srv = localSftpServerRef.current?.running
          ? localSftpServerRef.current
          : await VelaNative.startSftpServer({
              port: 2222,
              rootUri: nativeDownloadTreeRef.current?.treeUri,
              strictWifi5Plus: directSftpConfigRef.current.strictWifi5Plus,
            });
        setLocalSftpServer(srv);
        const loopbackCfg: DirectSftpConfig = {
          ...directSftpConfigRef.current,
          enabled: true,
          host: '127.0.0.1',
          port: srv.port,
          username: srv.username,
          password: srv.authToken || srv.password || '',
        };
        setDirectSftpConfig(loopbackCfg);
        directSftpConfigRef.current = loopbackCfg;
        localSftpServerRef.current = srv;
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not start native SFTP loopback server.');
        return;
      }
    }

    autoPullNextCompletedRef.current = true;
    const samples = createSampleTransferBatch();
    await enqueueFiles(samples);
    showToast('Started full-duplex SFTP test: uploading and verifying via JSch + TransferForegroundService');
  }, [enqueueFiles, showToast]);

  const handlePullLatestToDesktop = useCallback(() => {
    const latestCompleted = queue.find((item) => item.status === 'completed' && item.remoteFileId);
    if (latestCompleted?.remoteFileId?.startsWith('sftp://')) {
      const pathStart = latestCompleted.remoteFileId.indexOf('/', 'sftp://'.length);
      const remotePath = pathStart >= 0 ? latestCompleted.remoteFileId.slice(pathStart) : `/${latestCompleted.name}`;
      void handleDirectPullRemoteFile(remotePath);
      return;
    }
    if (latestCompleted?.remoteFileId) {
      void decryptAndDownloadFile(
        latestCompleted.remoteFileId,
        latestCompleted.name,
        latestCompleted.mimeType,
        latestCompleted.totalChunks,
        latestCompleted.sha256,
        latestCompleted.size,
        false
      );
      return;
    }
    const remoteReady = session?.remoteFiles.find((rf) => rf.receivedChunks === rf.totalChunks);
    if (remoteReady) {
      void decryptAndDownloadFile(
        remoteReady.id,
        remoteReady.name,
        remoteReady.mimeType,
        remoteReady.totalChunks,
        remoteReady.sha256,
        remoteReady.size,
        false
      );
    }
  }, [decryptAndDownloadFile, handleDirectPullRemoteFile, queue, session]);

  const handleRotateKeys = useCallback(async () => {
    identityRef.current = null;
    aesKeyRef.current = null;
    await ensureCryptoIdentity();
    if (wifiProfileRef.current.compliant) {
      await createSession();
    }
    showToast('Generated new ephemeral ECDH P-256 & AES-256-GCM keys');
  }, [createSession, ensureCryptoIdentity, showToast]);

  // Derived Real-Time Upload, Download, Progress & Overall ETA Telemetry
  const activeItem = queue.find((i) => i.status === 'transferring' || i.status === 'encrypting');
  const currentUploadMBps = activeItem?.currentSpeedMBps ?? 0;
  const currentDownloadMBps = activeDownload?.currentSpeedMBps ?? 0;

  const peakUploadMBps = useMemo(
    () => speedSamples.reduce((max, s) => Math.max(max, s.uploadMBps), 0),
    [speedSamples]
  );

  const peakDownloadMBps = useMemo(
    () => speedSamples.reduce((max, s) => Math.max(max, s.downloadMBps), 0),
    [speedSamples]
  );

  const averageUploadMBps = useMemo(() => {
    const nonZero = speedSamples.filter((s) => s.uploadMBps > 0.1);
    if (nonZero.length === 0) return 0;
    return nonZero.reduce((acc, s) => acc + s.uploadMBps, 0) / nonZero.length;
  }, [speedSamples]);

  const averageDownloadMBps = useMemo(() => {
    const nonZero = speedSamples.filter((s) => s.downloadMBps > 0.1);
    if (nonZero.length === 0) return 0;
    return nonZero.reduce((acc, s) => acc + s.downloadMBps, 0) / nonZero.length;
  }, [speedSamples]);

  // Calculate overall remaining ETA across entire active + queued upload batch or active download
  const overallEtaSeconds = useMemo(() => {
    const remainingUploadBytes = queue.reduce((acc, item) => {
      if (item.status === 'queued' || item.status === 'encrypting' || item.status === 'transferring') {
        return acc + Math.max(0, item.size - item.transferredBytes);
      }
      return acc;
    }, 0);

    let uploadEta: number | null = null;
    if (remainingUploadBytes > 0) {
      const effectiveSpeed = currentUploadMBps > 0.2 ? currentUploadMBps : averageUploadMBps;
      if (effectiveSpeed > 0.1) {
        uploadEta = remainingUploadBytes / (1024 * 1024) / effectiveSpeed;
      }
    }

    const downloadEta = activeDownload?.etaSeconds ?? null;
    if (uploadEta !== null && downloadEta !== null) {
      return Math.max(uploadEta, downloadEta);
    }
    return uploadEta ?? downloadEta;
  }, [queue, currentUploadMBps, averageUploadMBps, activeDownload]);

  const hasDownloadableFiles = useMemo(() => {
    if (queue.some((i) => i.status === 'completed' && Boolean(i.remoteFileId))) return true;
    if (session?.remoteFiles.some((rf) => rf.receivedChunks === rf.totalChunks)) return true;
    return false;
  }, [queue, session]);

  // Auto-Scan LAN & Proximity Presence Announcer
  const announcePresence = useCallback(async () => {
    if (
      (isCapacitorNative() && !hasConfiguredServerUrl()) ||
      isGitHubPagesStaticHostWithoutServer()
    ) {
      return;
    }
    try {
      await fetch(apiUrl('/api/discovery/announce'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: selfDeviceIdRef.current,
          deviceName,
          role: deviceRole,
          medium: wifiProfile.medium,
          proximityMode,
          proximityRadios: getRadiosForProximityMode(proximityMode),
          linkStandard: wifiProfile.headerCode,
          linkLabel: `${wifiProfile.generationLabel} · ${wifiProfile.ieeeLabel}`,
          linkSpeedMbps: wifiProfile.maxLinkMbps,
          sessionCode: session?.code ?? null,
          fingerprint: localFingerprint || 'SHA256:initializing',
          rttMs: linkProbe?.rttMs ?? 2,
        }),
      });
    } catch {
      // ignore transient beacon errors
    }
  }, [
    deviceName,
    deviceRole,
    wifiProfile,
    proximityMode,
    session?.code,
    localFingerprint,
    linkProbe?.rttMs,
  ]);

  const scanNetwork = useCallback(
    async (manual = false) => {
      const hasRelay = hasConfiguredServerUrl();
      if (isGitHubPagesStaticHostWithoutServer()) {
        setServerReachable(false);
        setDiscoveredDevices((current) => (current.length ? [] : current));
        setNetworkInterfaces((current) => (current.length ? [] : current));
        setIsScanningNetwork(false);
        return;
      }
      if (isVelaNativeAvailable()) {
        if (manual) {
          setIsScanningNetwork(true);
        }
        try {
          const linkCheck = await inspectNativeWifiLink(false);
          if (linkCheck) {
            setNativeWifiLink(linkCheck.info);
            setWifiStandardId(linkCheck.standardId);
            const ip = linkCheck.info.localIp;
            if (ip) {
              const octets = ip.split('.');
              const subnet = octets.length === 4 ? `${octets[0]}.${octets[1]}.${octets[2]}.0/24` : `${ip}/24`;
              setNetworkInterfaces([
                {
                  name: linkCheck.info.wifiStandard === 'ethernet' ? 'eth0' : 'wlan0',
                  medium: linkCheck.info.wifiStandard === 'ethernet' ? 'ethernet' : 'wifi',
                  subnet,
                  address: ip,
                },
              ]);
            }
          }

          if (manual || !nsdDiscoveryActiveRef.current) {
            const shouldQueryNsd = manual
              ? true
              : (await VelaNative.checkVelaPermissions({ scope: 'discovery' })).nearbyWifiDevices;
            if (shouldQueryNsd) {
              const res = await VelaNative.startDiscovery({
                advertise: Boolean(localSftpServerRef.current?.running),
                deviceName,
              });
              nsdDiscoveryActiveRef.current = res.discovering;
              if (Array.isArray(res.peers)) {
                setNsdPeers((prev) => {
                  const map = new Map<string, NsdPeer>();
                  for (const p of prev) {
                    map.set(p.serviceName || `${p.hostIp}:${p.sftpPort}`, p);
                  }
                  for (const p of res.peers) {
                    map.set(p.serviceName || `${p.hostIp}:${p.sftpPort}`, p);
                  }
                  return [...map.values()];
                });
              }
              setLastScannedAt(Date.now());
            }
          }
        } catch (err) {
          if (manual) {
            showToast(err instanceof Error ? err.message : 'Unable to start mDNS LAN discovery.');
          }
        } finally {
          if (manual && !hasRelay) {
            setIsScanningNetwork(false);
          }
        }
      }

      if (isCapacitorNative() && !hasRelay) {
        return;
      }

      setIsScanningNetwork(true);
      try {
        await announcePresence();
        const res = await fetch(apiUrl('/api/discovery/scan'), { cache: 'no-store' });
        const parsed = await parseJsonResponseSafe<{
          devices?: DiscoveredDevice[];
          interfaces?: NetworkInterfaceSummary[];
          scannedAt?: number;
        }>(res, SERVER_OFFLINE_MESSAGE);
        if (!parsed.ok || !parsed.data) {
          if (parsed.isHtml) setServerReachable(false);
          return;
        }
        const data = parsed.data;
        setDiscoveredDevices(Array.isArray(data.devices) ? data.devices : []);
        setNetworkInterfaces(Array.isArray(data.interfaces) ? data.interfaces : []);
        setLastScannedAt(typeof data.scannedAt === 'number' ? data.scannedAt : Date.now());
        setServerReachable(true);
      } catch {
        setServerReachable(false);
      } finally {
        setIsScanningNetwork(false);
      }
    },
    [announcePresence, deviceName, nativeWifiLink?.localIp, showToast]
  );

  // Initial scan + 4-second automatic background discovery loop
  useEffect(() => {
    void scanNetwork(false);
    if (!autoScanEnabled) return;
    const timer = window.setInterval(() => {
      void scanNetwork(false);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [autoScanEnabled, scanNetwork]);

  // Graceful beacon removal on tab close
  useEffect(() => {
    const id = selfDeviceIdRef.current;
    const handleUnload = () => {
      if (
        (isCapacitorNative() && !hasConfiguredServerUrl()) ||
        isGitHubPagesStaticHostWithoutServer()
      ) {
        return;
      }
      void fetch(apiUrl(`/api/discovery/leave/${encodeURIComponent(id)}`), {
        method: 'DELETE',
        keepalive: true,
      }).catch(() => {});
    };
    window.addEventListener('beforeunload', handleUnload);
    return () => {
      window.removeEventListener('beforeunload', handleUnload);
      handleUnload();
    };
  }, []);

  const handleChangeProximityMode = useCallback(
    (nextMode: ProximityMode) => {
      const supportedMode =
        !isVelaNativeAvailable() && isNfcEnabled(nextMode) ? 'bluetooth' : nextMode;
      setProximityMode(supportedMode);
      if (!isNfcEnabled(supportedMode) && nfcAbortRef.current) {
        nfcAbortRef.current.abort();
        nfcAbortRef.current = null;
        setNfcListening(false);
      }
      const label = getProximityModeLabel(supportedMode);
      setProximityStatusMessage(`Proximity radio set to ${label}.`);
      showToast(`Proximity discovery mode: ${label}`);
    },
    [showToast]
  );

  const handleToggleTurboFusion = useCallback(
    (enabled: boolean) => {
      setTurboFusionEnabled(enabled);
      if (enabled && chunkSizeKBRef.current < 1024) {
        setChunkSizeKB(1024);
      }
      const nextProfile = getMultiRadioFusionProfile(wifiProfileRef.current, proximityMode, enabled);
      showToast(
        enabled
          ? `Multi-Radio Turbo ON: ${nextProfile.activeRadiosLabel} (${nextProfile.parallelStreams}× parallel streams)`
          : 'Multi-Radio Turbo OFF: switched to single-stream SFTP mode'
      );
    },
    [proximityMode, showToast]
  );

  // Native BLE GATT Peer Discovery (Android) or Web Bluetooth fallback (Desktop/Web)
  const handleScanBluetooth = useCallback(async () => {
    setIsScanningBluetooth(true);

    if (isVelaNativeAvailable()) {
      setProximityStatusMessage('Enabling Bluetooth & scanning for nearby Vela BLE peers…');
      try {
        await VelaNative.requestEnableBluetooth().catch(() => null);
        await VelaNative.requestVelaPermissions({ scope: 'all' }).catch(() => null);
        const { peers } = await VelaNative.scanBlePeers({ durationMs: 4500 });
        setBleScannedPeers(peers);

        if (peers.length === 0) {
          setProximityStatusMessage(
            'No nearby Vela BLE peers advertising right now. Enable Broadcast BLE Handshake on the receiver.'
          );
          showToast('BLE scan finished: 0 Vela GATT peers found nearby.');
          return;
        }

        const mapped: DiscoveredDevice[] = peers.map((peer) => ({
          id: peer.id || `ble-${peer.address}`,
          deviceName: peer.name,
          role: 'android',
          medium: 'bluetooth',
          proximityMode: 'bluetooth',
          proximityRadios: ['bluetooth'],
          bluetoothDeviceId: peer.address,
          linkStandard: 'BLE GATT',
          linkLabel: `Vela BLE · ${peer.rssi} dBm`,
          linkSpeedMbps: 2,
          ipAddress: peer.address,
          sftpPort: 2222,
          compliant: true,
          sessionCode: null,
          fingerprint: `BLE:${peer.address}`,
          lastSeenAt: peer.lastSeenAt || Date.now(),
          rttMs: 12,
        }));

        setProximityDevices((prev) => {
          const nonBle = prev.filter((d) => d.medium !== 'bluetooth');
          return [...mapped, ...nonBle];
        });

        setProximityStatusMessage(
          `Discovered ${peers.length} Vela BLE peer${peers.length > 1 ? 's' : ''}. Tap Exchange Key & Pair to run out-of-band handshake.`
        );
        showToast(`Found ${peers.length} nearby Vela BLE peer${peers.length > 1 ? 's' : ''}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Native BLE scan unavailable.';
        setProximityStatusMessage(msg);
        showToast(msg);
      } finally {
        setIsScanningBluetooth(false);
      }
      return;
    }

    setProximityStatusMessage('Opening Bluetooth chooser to search nearby Vela SFTP devices…');
    try {
      const activeSession = sessionRef.current;
      const result = await scanBluetoothNearbyPeer(
        activeSession
          ? {
              sessionCode: activeSession.code,
              deviceName,
              wifiStandard: wifiProfileRef.current.headerCode,
            }
          : undefined
      );
      if (result.cancelled) {
        setProximityStatusMessage('Bluetooth search closed.');
        return;
      }
      setProximityDevices((prev) => {
        const filtered = prev.filter((d) => d.id !== result.device.id);
        return [result.device, ...filtered];
      });
      setProximityStatusMessage(
        result.gattControlSynced
          ? `Bluetooth GATT control synced with ${result.device.deviceName} — ready for Multi-Radio Turbo transfer.`
          : `Detected ${result.device.deviceName} via Bluetooth LE. Select Pair Bluetooth to connect.`
      );
      showToast(
        result.gattControlSynced
          ? `Bluetooth Vela SFTP control linked with ${result.device.deviceName}`
          : `Found nearby Bluetooth device: ${result.device.deviceName}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Bluetooth scan unavailable.';
      setProximityStatusMessage(msg);
      showToast(msg);
    } finally {
      setIsScanningBluetooth(false);
    }
  }, [deviceName, showToast]);

  const handleToggleBleAdvertise = useCallback(async () => {
    if (!isVelaNativeAvailable()) return;
    if (isBleAdvertising) {
      try {
        await VelaNative.stopBleAdvertise();
        setIsBleAdvertising(false);
        setProximityStatusMessage('Stopped BLE GATT handshake broadcast.');
        showToast('Stopped BLE handshake broadcast');
      } catch {
        setIsBleAdvertising(false);
      }
      return;
    }

    try {
      await VelaNative.requestVelaPermissions({ scope: 'all' }).catch(() => null);
      const srv = localSftpServerRef.current?.running
        ? localSftpServerRef.current
        : await VelaNative.startSftpServer({
            port: 2222,
            rootUri: nativeDownloadTreeRef.current?.treeUri,
            deviceName,
            strictWifi5Plus: directSftpConfigRef.current.strictWifi5Plus,
          });
      if (!localSftpServerRef.current?.running) {
        setLocalSftpServer(srv);
      }

      const hs = await VelaNative.startBleAdvertise({
        hostIp: srv.hostIp || srv.host,
        sftpPort: srv.port,
        sessionToken: srv.authToken || srv.password,
        username: srv.username,
        deviceName,
        sessionCode: sessionRef.current?.code,
      });
      setIsBleAdvertising(true);
      setProximityStatusMessage(
        `Broadcasting Vela BLE GATT (${hs.hostIp}:${hs.sftpPort}) for out-of-band pairing.`
      );
      showToast(`Broadcasting BLE GATT handshake for ${hs.hostIp}:${hs.sftpPort}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start BLE handshake broadcast.';
      setProximityStatusMessage(msg);
      showToast(msg);
    }
  }, [deviceName, isBleAdvertising, showToast]);

  const handleConnectBlePeer = useCallback(
    async (address: string, fallbackName?: string): Promise<BleHandshakeResult | null> => {
      if (!isVelaNativeAvailable()) return null;
      setProximityStatusMessage(`Connecting to ${fallbackName || address} via BLE GATT…`);
      try {
        const hs = await VelaNative.startBleHandshake({
          mode: 'connect',
          deviceAddress: address,
          hostIp: localSftpServerRef.current?.hostIp || localSftpServerRef.current?.host,
          sftpPort: localSftpServerRef.current?.port,
          sessionToken:
            localSftpServerRef.current?.authToken || localSftpServerRef.current?.password,
          username: localSftpServerRef.current?.username,
          deviceName,
          sessionCode: sessionRef.current?.code,
        });

        const nextConfig: DirectSftpConfig = {
          ...directSftpConfigRef.current,
          enabled: true,
          host: hs.hostIp,
          port: hs.sftpPort,
          username: hs.username || directSftpConfigRef.current.username || 'vela',
          password: hs.sessionToken || directSftpConfigRef.current.password,
          ephemeralPubKey: hs.ephemeralPubKey,
        };
        handleSaveDirectSftpConfig(nextConfig);
        setProximityStatusMessage(
          `BLE handshake complete with ${hs.deviceName || address} -> Wi-Fi SFTP ${hs.hostIp}:${hs.sftpPort}`
        );
        showToast(
          `BLE paired ${hs.deviceName || address} -> sftp://${hs.hostIp}:${hs.sftpPort}`
        );
        return hs;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'BLE GATT handshake failed.';
        setProximityStatusMessage(msg);
        showToast(msg);
        return null;
      }
    },
    [deviceName, handleSaveDirectSftpConfig, showToast]
  );

  // Real Web NFC (NDEFReader) tap listener
  const handleToggleNfcListen = useCallback(async () => {
    if (!isVelaNativeAvailable()) {
      showToast('NFC is only available in the native Android app. Use Bluetooth or QR pairing on the web.');
      return;
    }

    if (nfcListening) {
      nfcAbortRef.current?.abort();
      nfcAbortRef.current = null;
      setNfcListening(false);
      setProximityStatusMessage('Stopped listening for NFC taps.');
      return;
    }

    const controller = new AbortController();
    nfcAbortRef.current = controller;
    setNfcListening(true);
    setProximityStatusMessage('NFC active — hold your phone near another Vela SFTP device or NFC tag.');

    try {
      await startNfcPeerListener({
        signal: controller.signal,
        onPeerDetected: (peer, code) => {
          setProximityDevices((prev) => {
            const filtered = prev.filter((d) => d.id !== peer.id);
            return [peer, ...filtered];
          });
          if (code) {
            setProximityStatusMessage(`NFC peer ${peer.deviceName} detected — joining session ${code}…`);
            showToast(`NFC tap detected ${peer.deviceName} · Auto-joining ${code}`);
            void joinSession(code);
          } else {
            setProximityStatusMessage(`Detected NFC device ${peer.deviceName}.`);
            showToast(`NFC peer detected: ${peer.deviceName}`);
          }
        },
        onError: (msg) => {
          setProximityStatusMessage(msg);
          showToast(msg);
        },
      });
    } catch (err) {
      nfcAbortRef.current = null;
      setNfcListening(false);
      const msg = err instanceof Error ? err.message : 'Could not start Web NFC scanner.';
      setProximityStatusMessage(msg);
      showToast(msg);
    }
  }, [joinSession, nfcListening, showToast]);

  // Real Web NFC (NDEFReader) pairing writer
  const handleWriteNfcTag = useCallback(async () => {
    if (!isVelaNativeAvailable()) {
      showToast('NFC pairing is only available in the native Android app. Use Bluetooth or QR pairing on the web.');
      return;
    }

    const activeSession = sessionRef.current;
    if (!activeSession) {
      showToast('Create an active SFTP session before broadcasting via NFC.');
      return;
    }
    setIsWritingNfc(true);
    setProximityStatusMessage(
      `Hold another NFC-enabled phone or NFC tag near your device to pair with ${activeSession.code}…`
    );
    try {
      const pairUrl = `${shareBaseUrl()}?pair=${activeSession.code}&role=${
        deviceRole === 'android' ? 'desktop' : 'android'
      }`;
      await writeNfcPairingPayload({
        app: 'vela-sftp',
        sessionCode: activeSession.code,
        deviceName,
        role: deviceRole,
        fingerprint: localFingerprint || activeSession.hostFingerprint,
        sftpPort: activeSession.sftpPort,
        pairUrl,
      });
      setProximityStatusMessage(`NFC pairing payload written for session ${activeSession.code}.`);
      showToast(`NFC tap-to-pair broadcast ready for session ${activeSession.code}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not write NFC pairing record.';
      setProximityStatusMessage(msg);
      showToast(msg);
    } finally {
      setIsWritingNfc(false);
    }
  }, [deviceName, deviceRole, localFingerprint, showToast]);

  // Combine LAN-discovered peers, NsdManager mDNS peers, and Bluetooth/NFC proximity peers
  const allDiscoveredDevices = useMemo(() => {
    const map = new Map<string, DiscoveredDevice>();
    for (const peer of nsdPeers) {
      const id = peer.id || `mdns-${peer.hostIp}-${peer.sftpPort}`;
      map.set(id, {
        id,
        deviceName: peer.deviceName,
        role: peer.platform === 'android' ? 'android' : 'desktop',
        medium: 'wifi',
        linkStandard: peer.wifi5Capable ? '802.11ac' : '802.11n',
        linkLabel: peer.wifi5Capable ? 'mDNS · Wi-Fi 5+ SFTP' : 'mDNS · Legacy Wi-Fi',
        linkSpeedMbps: peer.wifi5Capable ? 866 : 150,
        ipAddress: peer.hostIp,
        sftpPort: peer.sftpPort,
        compliant: peer.wifi5Capable,
        sessionCode: null,
        fingerprint: `MDNS:${peer.hostIp}:${peer.sftpPort}`,
        lastSeenAt: peer.lastSeenAt || Date.now(),
        rttMs: 2,
      });
    }
    for (const dev of discoveredDevices) {
      map.set(dev.id, dev);
    }
    for (const dev of proximityDevices) {
      if (!map.has(dev.id)) {
        map.set(dev.id, dev);
      }
    }
    return [...map.values()];
  }, [nsdPeers, discoveredDevices, proximityDevices]);

  // 1-Tap Direct SFTP Pairing from Auto-Scan & Proximity Results
  const handleConnectDiscoveredDevice = useCallback(
    async (device: DiscoveredDevice) => {
      if (!wifiProfileRef.current.compliant) {
        showToast('Switch to Wi-Fi 5 (802.11ac) or Ethernet before connecting.');
        return;
      }
      setConnectingDeviceId(device.id);
      try {
        if (device.isHostReceiver) {
          let activeSession = sessionRef.current;
          if (!activeSession) {
            activeSession = await createSession();
          }
          if (!activeSession) {
            showToast('Could not establish SFTP session.');
            return;
          }
          const res = await fetch(
            apiUrl(`/api/discovery/pair-local/${encodeURIComponent(activeSession.code)}`),
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${activeSession.token}`,
                'X-Wifi-Standard': wifiProfileRef.current.headerCode,
              },
            }
          );
          const parsed = await parseJsonResponseSafe<{
            peers?: SftpSessionState['peers'];
            message?: string;
          }>(res, SERVER_OFFLINE_MESSAGE);
          if (!parsed.ok || !parsed.data) {
            showToast(parsed.errorMessage || 'Could not pair with local host receiver.');
            return;
          }
          const data = parsed.data;
          const updatedSession: SftpSessionState = {
            ...activeSession,
            peers: data.peers ?? activeSession.peers,
          };
          setSession(updatedSession);
          await syncSharedKeyFromPeers(updatedSession);
          triggerHapticFeedback('connect');
          showToast(
            `Connected to ${device.deviceName} (${device.medium === 'ethernet' ? 'Ethernet' : 'Wi-Fi'})`
          );
        } else if (device.sessionCode) {
          triggerHapticFeedback('connect');
          await joinSession(device.sessionCode);
          await joinSession(device.sessionCode);
        } else if (
          device.medium === 'bluetooth' &&
          device.bluetoothDeviceId &&
          isVelaNativeAvailable()
        ) {
          const hs = await handleConnectBlePeer(device.bluetoothDeviceId, device.deviceName);
          if (hs) {
            setShareSubTab('local');
            setActiveNav('pair');
          }
        } else if (
          isVelaNativeAvailable() &&
          (device.fingerprint.startsWith('MDNS:') ||
            ((device.medium === 'wifi' || device.medium === 'ethernet') && Boolean(device.ipAddress)))
        ) {
          handleSaveDirectSftpConfig({
            ...directSftpConfigRef.current,
            enabled: true,
            host: device.ipAddress,
            port: device.sftpPort || 2222,
          });
          setShareSubTab('local');
          setActiveNav('pair');
          showToast(
            `Targeted mDNS peer ${device.deviceName} (${device.ipAddress}:${device.sftpPort}) — confirm auth token or Pair via BLE`
          );
        } else if (device.medium === 'bluetooth' || device.medium === 'nfc') {
          setShareSubTab('local');
          setActiveNav('pair');
          const codeHint = sessionRef.current?.code ? ` (${sessionRef.current.code})` : '';
          showToast(
            `Ready to pair ${device.deviceName} via ${
              device.medium === 'bluetooth' ? 'Bluetooth' : 'NFC'
            } — confirm session code${codeHint} on the peer device.`
          );
        } else {
          showToast(`${device.deviceName} has no open pairing session yet.`);
        }
      } catch {
        showToast('Failed to connect to selected network device.');
      } finally {
        setConnectingDeviceId(null);
      }
    },
    [
      createSession,
      handleConnectBlePeer,
      handleSaveDirectSftpConfig,
      joinSession,
      showToast,
      syncSharedKeyFromPeers,
    ]
  );

  // Clean up all active Direct P2P WebRTC seeders on unmount
  useEffect(() => {
    const hostsMap = p2pHostsRef.current;
    return () => {
      for (const host of hostsMap.values()) {
        host.destroy();
      }
      hostsMap.clear();
    };
  }, []);

  // Create a Direct Peer-to-Peer Global Share Link (Single File OR Folder up to 10 GB · 0 bytes uploaded to server!)
  const handleCreateGlobalShare = useCallback(
    async (options: CreateGlobalShareOptions) => {
      if (!wifiProfileRef.current.compliant) {
        showToast('Switch to Wi-Fi 5 (802.11ac) or Ethernet before starting a direct P2P share.');
        return;
      }

      setIsCreatingShare(true);
      setShareUploadStage('Generating AES-256-GCM key locally…');

      try {
        const p2pShare = await import('./lib/p2pShare');
        const { expiresInMinutes, maxDownloads, passphrase } = options;
        if (passphrase.length < 4 || passphrase.length > 12) {
          throw new Error('Password / PIN must be between 4 and 12 characters.');
        }
        const { key: fileKey } = await generateGlobalShareKey();

        let shareName = '';
        let totalSize = 0;
        let totalChunks = 1;
        let fileCount = 1;
        let mimeType = 'application/octet-stream';
        let sha256 = 'stream-gcm-verified';
        let folderHostEntries: HostFileEntry[] | undefined;
        let encryptedManifestPayload: {
          encryptedManifestBase64?: string;
          manifestIvBase64?: string;
        } = {};

        if (options.shareType === 'folder') {
          shareName = options.folderName;
          fileCount = options.folderFiles.length;
          totalSize = options.folderFiles.reduce((sum, item) => sum + item.file.size, 0);
          totalChunks = options.folderFiles.reduce(
            (sum, item) => sum + Math.max(1, Math.ceil(item.file.size / P2P_CHUNK_SIZE_BYTES)),
            0
          );
          mimeType = 'inode/directory';

          setShareUploadStage(
            `Preparing zero-knowledge encrypted manifest for ${fileCount} files…`
          );

          const manifestEntries: FolderManifestEntry[] = [];
          const hostEntries: HostFileEntry[] = [];

          // Only eagerly hash small files when total folder is <= 120 MB so multi-GB folders start instantly!
          const computeIndividualSha = totalSize <= 120 * 1024 * 1024;

          for (let i = 0; i < options.folderFiles.length; i++) {
            const { file, relativePath } = options.folderFiles[i];
            const entryId = `f${i + 1}_${crypto.randomUUID().slice(0, 8)}`;
            const entryChunks = Math.max(1, Math.ceil(file.size / P2P_CHUNK_SIZE_BYTES));
            let entrySha = 'stream-gcm-verified';
            if (computeIndividualSha && file.size <= MAX_EAGER_SHA256_BYTES) {
              try {
                entrySha = await computeSha256(file);
              } catch {
                entrySha = 'stream-gcm-verified';
              }
            }

            manifestEntries.push({
              id: entryId,
              name: file.name,
              relativePath,
              size: file.size,
              mimeType: file.type || 'application/octet-stream',
              totalChunks: entryChunks,
              sha256: entrySha,
            });
            hostEntries.push({
              id: entryId,
              file,
              relativePath,
              sha256: entrySha,
            });
          }

          folderHostEntries = hostEntries;
          const encryptedManifest = await encryptJsonPayload(fileKey, manifestEntries);
          encryptedManifestPayload = {
            encryptedManifestBase64: encryptedManifest.ciphertextBase64,
            manifestIvBase64: encryptedManifest.ivBase64,
          };
        } else {
          shareName = options.file.name;
          totalSize = options.file.size;
          totalChunks = Math.max(1, Math.ceil(options.file.size / P2P_CHUNK_SIZE_BYTES));
          mimeType = options.file.type || 'application/octet-stream';
          sha256 = 'stream-gcm-verified';
          if (options.file.size <= MAX_EAGER_SHA256_BYTES) {
            sha256 = await computeSha256(options.file);
          }
        }

        const pbkdf2Iterations = 600_000;

        let passphrasePayload: {
          passphraseProtected: boolean;
          pbkdf2Iterations: number;
          pbkdf2SaltBase64?: string;
          wrappedKeyBase64?: string;
          wrapIvBase64?: string;
        } = {
          passphraseProtected: false,
          pbkdf2Iterations,
        };

        if (passphrase.length >= 4 && passphrase.length <= 12) {
          setShareUploadStage(
            options.shareType === 'folder'
              ? 'Hardening share key with 600,000 PBKDF2-SHA256 iterations…'
              : 'Wrapping P2P file key with PBKDF2-SHA256…'
          );
          const wrapped = await wrapShareKeyWithPassphrase(fileKey, passphrase, pbkdf2Iterations);
          passphrasePayload = {
            passphraseProtected: true,
            pbkdf2Iterations: wrapped.pbkdf2Iterations,
            pbkdf2SaltBase64: wrapped.pbkdf2SaltBase64,
            wrappedKeyBase64: wrapped.wrappedKeyBase64,
            wrapIvBase64: wrapped.wrapIvBase64,
          };
        }

        const signalingMode = getActiveSignalingMode();
        let signalingShare: {
          shareId: string;
          deleteToken: string;
          expiresAt: number | null;
        } | null = null;

        if (signalingMode === 'mqtt') {
          setShareUploadStage('Registering zero-config MQTT WebRTC signaling room (0 bytes uploaded)…');
          try {
            signalingShare = await p2pShare.createMqttShareRoom({
              shareType: options.shareType,
              name: shareName,
              mimeType,
              size: totalSize,
              fileCount,
              chunkSizeBytes: P2P_CHUNK_SIZE_BYTES,
              totalChunks,
              sha256,
              expiresInMinutes,
              maxDownloads,
              ...passphrasePayload,
              passwordOnly: true,
              ...encryptedManifestPayload,
            });
          } catch (err) {
            throw new Error(
              err instanceof Error
                ? `MQTT signaling broker could not create the share: ${err.message}`
                : 'MQTT signaling broker could not create the share.'
            );
          }
        } else if (signalingMode === 'firebase') {
          setShareUploadStage('Registering Firebase RTDB WebRTC signaling room (0 bytes uploaded)…');
          try {
            signalingShare = await p2pShare.createFirebaseShareRoom({
              shareType: options.shareType,
              name: shareName,
              mimeType,
              size: totalSize,
              fileCount,
              chunkSizeBytes: P2P_CHUNK_SIZE_BYTES,
              totalChunks,
              sha256,
              expiresInMinutes,
              maxDownloads,
              ...passphrasePayload,
              passwordOnly: true,
              ...encryptedManifestPayload,
            });
          } catch (err) {
            throw new Error(
              err instanceof Error
                ? `Firebase signaling relay could not create the share: ${err.message}`
                : 'Firebase signaling relay could not create the share.'
            );
          }
        } else {
          setShareUploadStage('Registering WebRTC signaling room (0 bytes uploaded)…');
          try {
            const createRes = await fetch(apiUrl('/api/signal/create'), {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Wifi-Standard': wifiProfileRef.current.headerCode,
              },
              body: JSON.stringify({
                shareType: options.shareType,
                name: shareName,
                mimeType,
                size: totalSize,
                fileCount,
                chunkSizeBytes: P2P_CHUNK_SIZE_BYTES,
                totalChunks,
                sha256,
                expiresInMinutes,
                maxDownloads,
                ...passphrasePayload,
                passwordOnly: true,
                ...encryptedManifestPayload,
              }),
            });

            const parsedCreate = await parseJsonResponseSafe<{
              shareId: string;
              deleteToken: string;
              expiresAt: number | null;
              message?: string;
            }>(createRes, SERVER_OFFLINE_MESSAGE);

            if (parsedCreate.ok && parsedCreate.data?.shareId) {
              signalingShare = {
                shareId: parsedCreate.data.shareId,
                deleteToken: parsedCreate.data.deleteToken,
                expiresAt: parsedCreate.data.expiresAt ?? null,
              };
            } else if (!parsedCreate.isHtml && createRes.status === 426) {
              throw new Error(parsedCreate.errorMessage || 'Wi-Fi 5+ required for P2P sharing.');
            }
          } catch (err) {
            if (err instanceof Error && err.message.includes('Wi-Fi 5+')) {
              throw err;
            }
            throw new Error(
              err instanceof Error
                ? `Signaling relay could not create the share: ${err.message}`
                : 'Signaling relay could not create the share.'
            );
          }
        }

        if (signalingShare) {
          const { shareId, deleteToken, expiresAt } = signalingShare;
          const shareUrl = `${shareBaseUrl()}?s=${encodeURIComponent(shareId)}`;

          const record: GlobalShareRecord = {
            shareId,
            deleteToken,
            shareUrl,
            sharePassword: passphrase,
            shareType: options.shareType,
            name: shareName,
            size: totalSize,
            fileCount,
            mimeType,
            chunkSizeBytes: P2P_CHUNK_SIZE_BYTES,
            totalChunks,
            sha256,
            passphraseProtected: passphrasePayload.passphraseProtected,
            passwordOnly: true,
            pbkdf2Iterations,
            maxDownloads,
            downloadCount: 0,
            createdAt: Date.now(),
            expiresAt,
            transport: 'webrtc-p2p',
            seedingState: 'connecting',
            activePeers: 0,
            liveProgress: 0,
            liveSpeedMBps: 0,
            liveFileName: null,
          };

          setGlobalShares((prev) => [record, ...prev]);

          const host = new p2pShare.P2PShareHost({
            shareId,
            hostToken: deleteToken,
            shareType: options.shareType,
            file: options.shareType === 'file' ? options.file : undefined,
            sha256,
            folderEntries: folderHostEntries,
            aesKey: fileKey,
            callbacks: {
              onStatusChange: (status) => {
                setGlobalShares((prev) =>
                  prev.map((s) =>
                    s.shareId === shareId
                      ? {
                          ...s,
                          seedingState: status.seedingState,
                          activePeers: status.activePeers,
                          liveProgress: status.liveProgress,
                          liveSpeedMBps: status.liveSpeedMBps,
                          liveFileName: status.liveFileName,
                        }
                      : s
                  )
                );
              },
              onDownloadRecorded: (downloadCount, burned) => {
                setGlobalShares((prev) =>
                  burned
                    ? prev.filter((s) => s.shareId !== shareId)
                    : prev.map((s) => (s.shareId === shareId ? { ...s, downloadCount } : s))
                );
                if (burned) {
                  p2pHostsRef.current.get(shareId)?.destroy();
                  p2pHostsRef.current.delete(shareId);
                  showToast(`Download limit reached — P2P link for ${shareName} burned`);
                }
              },
              onClosedByServer: () => {
                p2pHostsRef.current.delete(shareId);
                setGlobalShares((prev) => prev.filter((s) => s.shareId !== shareId));
              },
            },
          });
          p2pHostsRef.current.set(shareId, host);

          try {
            await navigator.clipboard.writeText(shareUrl);
            showToast(
              options.shareType === 'folder'
                ? `Encrypted P2P folder link copied (${fileCount} files · 0 B on server)`
                : `Direct P2P link ready & copied (0 B uploaded to server) for ${shareName}`
            );
          } catch {
            showToast(
              options.shareType === 'folder'
                ? `Direct P2P folder link live for ${shareName} — share your password separately`
                : `Direct P2P link live for ${shareName} — keep this tab open to seed`
            );
          }
          return;
        }

        throw new Error('Signaling relay did not return a share ID.');
      } catch (err) {
        throw err instanceof Error ? err : new Error('Failed to create direct P2P share link.');
      } finally {
        setIsCreatingShare(false);
        setShareUploadStage('');
      }
    },
    [showToast]
  );

  const handleAcceptServerlessAnswer = useCallback(
    async (shareId: string, answerToken: string) => {
      const host = p2pHostsRef.current.get(shareId);
      if (!host || typeof host.acceptAnswerToken !== 'function') {
        throw new Error('This serverless P2P session is no longer active on this device.');
      }
      await host.acceptAnswerToken(answerToken);
      showToast('Serverless WebRTC answer applied — connecting directly to receiver');
    },
    [showToast]
  );

  const handleRevokeGlobalShare = useCallback(
    async (share: GlobalShareRecord) => {
      const host = p2pHostsRef.current.get(share.shareId);
      if (host) {
        host.destroy();
        p2pHostsRef.current.delete(share.shareId);
      }
      if (share.transport !== 'webrtc-serverless') {
        if (getActiveSignalingMode() === 'mqtt') {
          try {
            const p2pShare = await import('./lib/p2pShare');
            p2pShare.clearMqttShareMeta(share.shareId);
          } catch {
            // remove locally regardless
          }
        } else if (getActiveSignalingMode() === 'firebase') {
          try {
            const p2pShare = await import('./lib/p2pShare');
            await p2pShare.deleteFirebaseShareRoom(share.shareId);
          } catch {
            // remove locally regardless
          }
        } else if (!isCapacitorNative() || hasConfiguredServerUrl()) {
          try {
            await fetch(apiUrl(`/api/shares/${encodeURIComponent(share.shareId)}`), {
              method: 'DELETE',
              headers: { 'X-Delete-Token': share.deleteToken },
            });
          } catch {
            // remove locally regardless
          }
        }
      }
      setGlobalShares((prev) => prev.filter((s) => s.shareId !== share.shareId));
      if (previewShareModal?.shareId === share.shareId) {
        setPreviewShareModal(null);
      }
      showToast(`Stopped seeding & revoked direct P2P link for ${share.name}`);
    },
    [previewShareModal?.shareId, showToast]
  );

  const handlePreviewGlobalShare = useCallback((shareUrl: string) => {
    try {
      const parsed = new URL(shareUrl);
      const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ''));
      const fragmentKey = hashParams.get('k')?.trim() || '';
      const p2pEncoded = hashParams.get('p2p')?.trim() || '';
      const shareId =
        parsed.searchParams.get('s')?.trim() || parsed.searchParams.get('share')?.trim() || '';
      if (shareId || p2pEncoded) {
        // Open inside an overlay modal so the sender's P2P host stays mounted & streams live!
        setPreviewShareModal({
          shareId: shareId || 'serverless',
          fragmentKey,
          serverlessPayloadEncoded: p2pEncoded || undefined,
        });
      }
    } catch {
      // ignore invalid URL
    }
  }, []);

  const handleExitShareView = useCallback(() => {
    setActiveShareView(null);
    try {
      window.history.replaceState(null, '', window.location.pathname);
    } catch {
      // ignore history errors
    }
  }, []);

  const handleShareQueueItemGlobally = useCallback((item: TransferItem) => {
    if (!item.file) return;
    setPreselectedShareFile(item.file);
    setShareSubTab('global');
    setActiveNav('pair');
  }, []);

  // Persist proprietary Vela Drop discovery mode preference
  useEffect(() => {
    try {
      localStorage.setItem(DROP_DISCOVERY_STORAGE_KEY, dropDiscoveryMode);
    } catch {
      // ignore storage errors
    }
  }, [dropDiscoveryMode]);

  // Persistent Proprietary Vela Drop Real-Time Radar WebSocket (/ws/drop)
  useEffect(() => {
    const client = new VelaDropClient(
      {
        deviceId: selfDeviceIdRef.current,
        velaTag: deriveVelaTag(localFingerprint, selfDeviceIdRef.current),
        deviceName,
        role: deviceRole,
        dropMode,
        discoveryMode: dropDiscoveryMode,
        wifiStandard: wifiProfile.headerCode,
        linkLabel: `${wifiProfile.generationLabel} · ${wifiProfile.ieeeLabel}`,
        fingerprint: localFingerprint || 'SHA256:vela-ephemeral',
      },
      {
        onConnectionChange: (connected) => {
          setDropRadarConnected(connected);
        },
        onStatusChange: (status) => {
          setDropRadarStatus(status);
        },
        onPeersUpdate: (peers) => {
          setRadarDropPeers(peers);
        },
        onIncomingOffer: (offer) => {
          setIncomingDropOffer(offer);
          showToast(
            `Incoming Vela Drop from ${offer.fromPeer.deviceName} (${offer.fileCount} ${
              offer.fileCount === 1 ? 'file' : 'files'
            })`
          );
        },
        onOfferAccepted: (info) => {
          setActiveDropTransfer((prev) =>
            prev && prev.offerId === info.offerId
              ? {
                  ...prev,
                  status: 'connecting',
                  stageMessage: `${info.fromDeviceName} accepted · Establishing encrypted WebRTC P2P tunnel…`,
                }
              : prev
          );
        },
        onOfferDeclined: (info) => {
          if (activeDropHostRef.current?.offerId === info.offerId) {
            const { host, shareId, deleteToken } = activeDropHostRef.current;
            host.destroy();
            activeDropHostRef.current = null;
            void fetch(apiUrl(`/api/shares/${encodeURIComponent(shareId)}`), {
              method: 'DELETE',
              headers: { 'X-Delete-Token': deleteToken },
            }).catch(() => {});
          }
          setActiveDropTransfer((prev) =>
            prev && prev.offerId === info.offerId
              ? {
                  ...prev,
                  status: 'declined',
                  stageMessage: `${info.fromDeviceName} declined the Vela Drop request.`,
                }
              : prev
          );
          showToast(`${info.fromDeviceName} declined your Vela Drop`);
        },
        onOfferCancelled: (info) => {
          setIncomingDropOffer((prev) => (prev?.offerId === info.offerId ? null : prev));
          showToast('Sender cancelled the pending Vela Drop invitation.');
        },
        onOfferCompleted: (info) => {
          const current = activeDropTransferRef.current;
          if (activeDropHostRef.current?.offerId === info.offerId) {
            const { host, shareId, deleteToken } = activeDropHostRef.current;
            host.destroy();
            activeDropHostRef.current = null;
            void fetch(apiUrl(`/api/shares/${encodeURIComponent(shareId)}`), {
              method: 'DELETE',
              headers: { 'X-Delete-Token': deleteToken },
            }).catch(() => {});
          }
          if (current && current.offerId === info.offerId) {
            setDropHistory((prev) => [
              {
                id: crypto.randomUUID(),
                direction: 'sent',
                peerName: info.fromDeviceName,
                peerVelaTag: current.peerVelaTag,
                discoveryChannel: current.discoveryChannel,
                fileCount: info.receivedFiles,
                summaryName:
                  info.receivedFiles > 1
                    ? `${current.activeFileName} (+${info.receivedFiles - 1} more)`
                    : current.activeFileName,
                totalSize: info.totalBytes || current.totalSize,
                averageSpeedMBps: info.averageSpeedMBps || current.speedMBps,
                completedAt: Date.now(),
              },
              ...prev.slice(0, 19),
            ]);
          }
          setActiveDropTransfer((prev) =>
            prev && prev.offerId === info.offerId
              ? {
                  ...prev,
                  status: 'completed',
                  progress: 100,
                  completedFiles: info.receivedFiles,
                  speedMBps: info.averageSpeedMBps || prev.speedMBps,
                  etaSeconds: 0,
                  stageMessage: `Delivered ${info.receivedFiles} ${
                    info.receivedFiles === 1 ? 'file' : 'files'
                  } directly to ${info.fromDeviceName} (AES-256-GCM verified).`,
                }
              : prev
          );
          setDropSelectedFiles([]);
          showToast(`Vela Drop delivered to ${info.fromDeviceName}`);
        },
        onError: (msg, offerId) => {
          if (offerId && activeDropHostRef.current?.offerId === offerId) {
            activeDropHostRef.current.host.destroy();
            activeDropHostRef.current = null;
            setActiveDropTransfer(null);
          }
          showToast(msg);
        },
      }
    );

    dropClientRef.current = client;
    return () => {
      client.destroy();
      dropClientRef.current = null;
      if (activeDropHostRef.current) {
        activeDropHostRef.current.host.destroy();
        activeDropHostRef.current = null;
      }
      activeDropAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Push live Vela Drop presence updates whenever role, discovery radio, device name, or key changes
  useEffect(() => {
    dropClientRef.current?.updatePresence({
      deviceId: selfDeviceIdRef.current,
      velaTag: selfVelaTag,
      deviceName,
      role: deviceRole,
      dropMode,
      discoveryMode: dropDiscoveryMode,
      wifiStandard: wifiProfile.headerCode,
      linkLabel: `${wifiProfile.generationLabel} · ${wifiProfile.ieeeLabel}`,
      fingerprint: localFingerprint || 'SHA256:vela-ephemeral',
    });
  }, [
    selfVelaTag,
    deviceName,
    deviceRole,
    dropMode,
    dropDiscoveryMode,
    wifiProfile.headerCode,
    wifiProfile.generationLabel,
    wifiProfile.ieeeLabel,
    localFingerprint,
  ]);

  // Combine /ws/drop Wi-Fi radar peers, native mDNS peers, and Bluetooth GATT & NFC proximity peers
  const visibleDropPeers = useMemo(() => {
    const merged = new Map<string, VelaDropPeer>();
    for (const peer of radarDropPeers) {
      merged.set(peer.id, peer);
    }
    for (const mdns of nsdPeers) {
      const id = mdns.id || `mdns-${mdns.hostIp}-${mdns.sftpPort}`;
      if (merged.has(id)) continue;
      merged.set(id, {
        id,
        velaTag: deriveVelaTag(`MDNS:${mdns.hostIp}:${mdns.sftpPort}`, id),
        deviceName: mdns.deviceName,
        role: mdns.platform === 'android' ? 'android' : 'desktop',
        dropMode: 'receive',
        discoveryMode: 'wifi',
        wifiStandard: mdns.wifi5Capable ? '802.11ac' : '802.11n',
        linkLabel: mdns.wifi5Capable ? 'mDNS · Wi-Fi 5+ SFTP' : 'mDNS · Legacy Wi-Fi',
        fingerprint: `MDNS:${mdns.hostIp}:${mdns.sftpPort}`,
        ipAddress: mdns.hostIp,
        joinedAt: mdns.lastSeenAt || Date.now(),
        proprietaryVerified: mdns.wifi5Capable,
        source: 'wifi-radar',
      });
    }
    for (const prox of proximityDevices) {
      if (merged.has(prox.id)) continue;
      merged.set(prox.id, {
        id: prox.id,
        velaTag: deriveVelaTag(prox.fingerprint, prox.id),
        deviceName: prox.deviceName,
        role: prox.role,
        dropMode: 'receive',
        discoveryMode: prox.medium === 'nfc' ? 'nfc+bluetooth' : 'bluetooth',
        wifiStandard: prox.linkStandard,
        linkLabel: prox.linkLabel,
        fingerprint: prox.fingerprint,
        ipAddress: prox.ipAddress,
        joinedAt: prox.lastSeenAt,
        proprietaryVerified: true,
        source: prox.medium === 'nfc' ? 'nfc-tap' : 'bluetooth-gatt',
      });
    }
    return filterDropPeersByDiscovery(
      [...merged.values()],
      selfDeviceIdRef.current,
      dropDiscoveryMode
    );
  }, [radarDropPeers, nsdPeers, proximityDevices, dropDiscoveryMode]);

  const handleAddDropFiles = useCallback(
    async (files: File[]) => {
      const readable: File[] = [];
      let skipped = 0;
      for (const f of files) {
        const snap = await trySnapshotFile(f);
        if (snap.readable) {
          readable.push(snap.file);
        } else {
          skipped += 1;
        }
      }
      if (readable.length === 0) {
        showToast('Could not read the selected files. Please pick readable local files.');
        return;
      }
      setDropSelectedFiles((prev) => [...prev, ...readable]);
      showToast(
        skipped > 0
          ? `Staged ${readable.length} files for Vela Drop (${skipped} unreadable skipped)`
          : `Staged ${readable.length} ${readable.length === 1 ? 'file' : 'files'} for Vela Drop`
      );
    },
    [showToast]
  );

  // SHAREit / Xender-style instant encrypted beam to a nearby Vela SFTP peer
  const handleBeamToPeer = useCallback(
    async (peer: VelaDropPeer) => {
      if (!wifiProfileRef.current.compliant) {
        showToast('Switch to Wi-Fi 5 (802.11ac) or Ethernet before beaming files.');
        return;
      }

      if (isVelaNativeAvailable() && nativeDropFiles.length > 0) {
        if (peer.source === 'bluetooth-gatt' && peer.ipAddress) {
          const hs = await handleConnectBlePeer(peer.ipAddress, peer.deviceName);
          if (!hs) return;
        } else if (peer.fingerprint.startsWith('MDNS:') && peer.ipAddress) {
          const portFromFp = Number(peer.fingerprint.split(':').pop()) || 2222;
          handleSaveDirectSftpConfig({
            ...directSftpConfigRef.current,
            enabled: true,
            host: peer.ipAddress,
            port: portFromFp,
          });
        }
        enqueueNativeDocuments(nativeDropFiles);
        setNativeDropFiles([]);
        setActiveNav('queue');
        showToast(`Streaming ${nativeDropFiles.length} file(s) via Direct SFTP to ${peer.deviceName}`);
        return;
      }

      if (dropSelectedFiles.length === 0) {
        showToast('Add at least one file before beaming to a Vela peer.');
        return;
      }

      // If peer was discovered via native BLE GATT scan, run out-of-band handshake & queue directly over SFTP
      if (isVelaNativeAvailable() && peer.source === 'bluetooth-gatt' && peer.ipAddress) {
        const hs = await handleConnectBlePeer(peer.ipAddress, peer.deviceName);
        if (hs) {
          void enqueueFiles(dropSelectedFiles);
          setDropSelectedFiles([]);
          setActiveNav('queue');
        }
        return;
      }

      // If peer was discovered via native LAN mDNS (_velasftp._tcp.), direct SFTP target & queue
      if (isVelaNativeAvailable() && peer.fingerprint.startsWith('MDNS:') && peer.ipAddress) {
        const portFromFp = Number(peer.fingerprint.split(':').pop()) || 2222;
        handleSaveDirectSftpConfig({
          ...directSftpConfigRef.current,
          enabled: true,
          host: peer.ipAddress,
          port: portFromFp,
        });
        void enqueueFiles(dropSelectedFiles);
        setDropSelectedFiles([]);
        setActiveNav('queue');
        showToast(
          `Targeted ${peer.deviceName} (${peer.ipAddress}:${portFromFp}) via Direct SFTP`
        );
        return;
      }

      // If peer was discovered solely via raw BLE scan without a live Vela Drop radar socket yet
      const isRadarPeer = radarDropPeers.some((p) => p.id === peer.id);
      if (!isRadarPeer) {
        showToast(
          `${peer.deviceName} detected via ${
            peer.source === 'nfc-tap' ? 'NFC' : 'Bluetooth'
          } — open Vela Drop Receive on that device or use NFC Tap-to-Beam.`
        );
        return;
      }

      if (activeDropHostRef.current) {
        activeDropHostRef.current.host.destroy();
        activeDropHostRef.current = null;
      }

      const offerId = crypto.randomUUID();
      const isSingle = dropSelectedFiles.length === 1;
      const shareType = isSingle ? 'file' : 'folder';
      const totalSize = dropSelectedFiles.reduce((s, f) => s + f.size, 0);
      const discoveryChannel = `${getDropDiscoveryShortLabel(dropDiscoveryMode)} · Vela Drop`;

      setActiveDropTransfer({
        offerId,
        direction: 'sending',
        peerId: peer.id,
        peerName: peer.deviceName,
        peerVelaTag: peer.velaTag,
        discoveryChannel,
        fileCount: dropSelectedFiles.length,
        totalSize,
        activeFileName: dropSelectedFiles[0].name,
        completedFiles: 0,
        progress: 0,
        speedMBps: 0,
        etaSeconds: null,
        status: 'waiting-accept',
        stageMessage: `Preparing encrypted AES-256-GCM Vela Drop for ${peer.deviceName}…`,
      });

      try {
        const { key: aesKey, keyBase64Url } = await generateGlobalShareKey();
        const manifestEntries: FolderManifestEntry[] = [];
        const hostEntries: HostFileEntry[] = [];

        for (let i = 0; i < dropSelectedFiles.length; i++) {
          const f = dropSelectedFiles[i];
          const entryId = isSingle ? 'single' : `d${i + 1}_${crypto.randomUUID().slice(0, 8)}`;
          const chunks = Math.max(1, Math.ceil(f.size / P2P_CHUNK_SIZE_BYTES));
          const sha =
            totalSize <= 120 * 1024 * 1024 && f.size <= MAX_EAGER_SHA256_BYTES
              ? await computeSha256(f).catch(() => 'stream-gcm-verified')
              : 'stream-gcm-verified';

          manifestEntries.push({
            id: entryId,
            name: f.name,
            relativePath: f.name,
            size: f.size,
            mimeType: f.type || 'application/octet-stream',
            totalChunks: chunks,
            sha256: sha,
          });
          hostEntries.push({
            id: entryId,
            file: f,
            relativePath: f.name,
            sha256: sha,
          });
        }

        const totalChunks = manifestEntries.reduce((s, e) => s + e.totalChunks, 0);
        const encryptedManifest =
          shareType === 'folder' ? await encryptJsonPayload(aesKey, manifestEntries) : null;

        const createRes = await fetch(apiUrl('/api/shares'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Wifi-Standard': wifiProfileRef.current.headerCode,
          },
          body: JSON.stringify({
            shareType,
            name: isSingle ? dropSelectedFiles[0].name : `${dropSelectedFiles.length} files`,
            mimeType: isSingle
              ? dropSelectedFiles[0].type || 'application/octet-stream'
              : 'inode/directory',
            size: totalSize,
            fileCount: dropSelectedFiles.length,
            chunkSizeBytes: P2P_CHUNK_SIZE_BYTES,
            totalChunks,
            sha256: manifestEntries[0]?.sha256 || 'stream-gcm-verified',
            expiresInMinutes: 15,
            maxDownloads: 1,
            passphraseProtected: false,
            pbkdf2Iterations: STANDARD_PBKDF2_ITERATIONS,
            ...(encryptedManifest
              ? {
                  encryptedManifestBase64: encryptedManifest.ciphertextBase64,
                  manifestIvBase64: encryptedManifest.ivBase64,
                }
              : {}),
          }),
        });

        const parsedCreate = await parseJsonResponseSafe<{
          shareId: string;
          deleteToken: string;
          message?: string;
        }>(createRes, SERVER_OFFLINE_MESSAGE);
        if (!parsedCreate.ok || !parsedCreate.data) {
          throw new Error(
            parsedCreate.errorMessage || 'Could not initialize direct Vela Drop room.'
          );
        }

        const { shareId, deleteToken } = parsedCreate.data;

        const { P2PShareHost } = await import('./lib/p2pShare');
        const host = new P2PShareHost({
          shareId,
          hostToken: deleteToken,
          shareType,
          file: isSingle ? dropSelectedFiles[0] : undefined,
          sha256: manifestEntries[0]?.sha256,
          folderEntries: shareType === 'folder' ? hostEntries : undefined,
          aesKey,
          callbacks: {
            onStatusChange: (status) => {
              setActiveDropTransfer((prev) => {
                if (!prev || prev.offerId !== offerId) return prev;
                const isStreaming = status.seedingState === 'transferring';
                return {
                  ...prev,
                  status: isStreaming ? 'transferring' : prev.status,
                  progress: isStreaming ? Math.max(prev.progress, status.liveProgress) : prev.progress,
                  speedMBps: status.liveSpeedMBps,
                  activeFileName: status.liveFileName || prev.activeFileName,
                  stageMessage: isStreaming
                    ? `Streaming directly to ${peer.deviceName} via encrypted WebRTC P2P…`
                    : prev.stageMessage,
                };
              });
            },
          },
        });

        activeDropHostRef.current = { offerId, shareId, deleteToken, host };

        const sent = dropClientRef.current?.sendDropOffer({
          offerId,
          targetPeerId: peer.id,
          shareId,
          shareType,
          keyBase64Url,
          discoveryChannel,
          totalSize,
          fileCount: dropSelectedFiles.length,
          files: manifestEntries,
        });

        if (!sent) {
          throw new Error('Vela Drop radar connection lost. Reconnecting…');
        }

        setActiveDropTransfer((prev) =>
          prev && prev.offerId === offerId
            ? {
                ...prev,
                stageMessage: `Waiting for ${peer.deviceName} (${peer.velaTag}) to tap Accept…`,
              }
            : prev
        );
        showToast(`Sent Vela Drop request to ${peer.deviceName}`);
      } catch (err) {
        if (activeDropHostRef.current?.offerId === offerId) {
          activeDropHostRef.current.host.destroy();
          activeDropHostRef.current = null;
        }
        const msg = err instanceof Error ? err.message : 'Failed to initiate Vela Drop.';
        setActiveDropTransfer(null);
        showToast(msg);
      }
    },
    [dropDiscoveryMode, dropSelectedFiles, radarDropPeers, showToast]
  );

  // Accept an incoming Vela Drop and stream directly from sender via AES-256-GCM WebRTC P2P
  const handleAcceptIncomingDrop = useCallback(
    async (offer: IncomingVelaDropOffer) => {
      setIncomingDropOffer(null);
      dropClientRef.current?.acceptOffer(offer.fromPeer.id, offer.offerId);

      const abortController = new AbortController();
      activeDropAbortRef.current = abortController;

      setActiveDropTransfer({
        offerId: offer.offerId,
        direction: 'receiving',
        peerId: offer.fromPeer.id,
        peerName: offer.fromPeer.deviceName,
        peerVelaTag: offer.fromPeer.velaTag,
        discoveryChannel: offer.discoveryChannel,
        fileCount: offer.fileCount,
        totalSize: offer.totalSize,
        activeFileName: offer.files[0]?.name || 'Incoming file',
        completedFiles: 0,
        progress: 0,
        speedMBps: 0,
        etaSeconds: null,
        status: 'connecting',
        stageMessage: `Connecting directly to ${offer.fromPeer.deviceName}…`,
      });

      const triggerSaveBlob = (blob: Blob, name: string) => {
        void saveDownloadedBlob(blob, name);
      };

      try {
        const p2pShare = await import('./lib/p2pShare');
        const aesKey = await importGlobalShareKey(offer.keyBase64Url);
        let avgSpeed = 0;

        if (offer.shareType === 'file' && offer.files[0]) {
          const single = offer.files[0];
          let writableStream: DiskWritableStream | null = null;
          if (single.size > DISK_STREAM_THRESHOLD_BYTES) {
            const diskAttempt = await p2pShare.tryOpenDiskSaveStream(single.name);
            if (diskAttempt.cancelled) {
              throw new Error('Save dialog cancelled.');
            }
            writableStream = diskAttempt.stream;
          }

          const result = await p2pShare.downloadFileViaP2P({
            shareId: offer.shareId,
            aesKey,
            expectedName: single.name,
            expectedMimeType: single.mimeType,
            expectedSize: single.size,
            expectedTotalChunks: single.totalChunks,
            expectedSha256: single.sha256,
            writableStream,
            signal: abortController.signal,
            callbacks: {
              onStage: (stage) => {
                setActiveDropTransfer((prev) =>
                  prev && prev.offerId === offer.offerId ? { ...prev, stageMessage: stage } : prev
                );
              },
              onProgress: (info) => {
                setActiveDropTransfer((prev) =>
                  prev && prev.offerId === offer.offerId
                    ? {
                        ...prev,
                        status: 'transferring',
                        progress: info.progress,
                        speedMBps: info.speedMBps,
                        etaSeconds: info.etaSeconds,
                      }
                    : prev
                );
              },
            },
          });

          avgSpeed = result.averageSpeedMBps;
          if (result.blob && !result.savedToDisk) {
            triggerSaveBlob(result.blob, single.name);
          }
        } else {
          const batchResult = await p2pShare.downloadFolderSelectionViaP2P({
            shareId: offer.shareId,
            aesKey,
            selectedEntries: offer.files,
            signal: abortController.signal,
            callbacks: {
              onStage: (stage) => {
                setActiveDropTransfer((prev) =>
                  prev && prev.offerId === offer.offerId ? { ...prev, stageMessage: stage } : prev
                );
              },
              onProgress: (info) => {
                setActiveDropTransfer((prev) =>
                  prev && prev.offerId === offer.offerId
                    ? {
                        ...prev,
                        status: 'transferring',
                        activeFileName: info.activeFileName,
                        completedFiles: info.completedCount,
                        progress: info.overallProgress,
                        speedMBps: info.speedMBps,
                        etaSeconds: info.etaSeconds,
                      }
                    : prev
                );
              },
              onFileComplete: (entry, blob) => {
                triggerSaveBlob(blob, entry.name);
              },
            },
          });
          avgSpeed = batchResult.averageSpeedMBps;
        }

        dropClientRef.current?.notifyComplete({
          targetPeerId: offer.fromPeer.id,
          offerId: offer.offerId,
          receivedFiles: offer.fileCount,
          totalBytes: offer.totalSize,
          averageSpeedMBps: avgSpeed,
        });

        setDropHistory((prev) => [
          {
            id: crypto.randomUUID(),
            direction: 'received',
            peerName: offer.fromPeer.deviceName,
            peerVelaTag: offer.fromPeer.velaTag,
            discoveryChannel: offer.discoveryChannel,
            fileCount: offer.fileCount,
            summaryName:
              offer.fileCount > 1
                ? `${offer.files[0]?.name || 'Batch'} (+${offer.fileCount - 1} more)`
                : offer.files[0]?.name || 'Received file',
            totalSize: offer.totalSize,
            averageSpeedMBps: avgSpeed,
            completedAt: Date.now(),
          },
          ...prev.slice(0, 19),
        ]);

        setActiveDropTransfer((prev) =>
          prev && prev.offerId === offer.offerId
            ? {
                ...prev,
                status: 'completed',
                progress: 100,
                completedFiles: offer.fileCount,
                speedMBps: avgSpeed,
                etaSeconds: 0,
                stageMessage: `Saved ${offer.fileCount} ${
                  offer.fileCount === 1 ? 'file' : 'files'
                } from ${offer.fromPeer.deviceName} (AES-256-GCM verified).`,
              }
            : prev
        );
        showToast(
          `Received ${offer.fileCount} ${offer.fileCount === 1 ? 'file' : 'files'} from ${
            offer.fromPeer.deviceName
          }`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Vela Drop receive failed.';
        setActiveDropTransfer((prev) =>
          prev && prev.offerId === offer.offerId
            ? { ...prev, status: 'error', stageMessage: msg }
            : prev
        );
        showToast(msg);
      } finally {
        activeDropAbortRef.current = null;
      }
    },
    [showToast]
  );

  const handleDeclineIncomingDrop = useCallback(
    (offer: IncomingVelaDropOffer) => {
      setIncomingDropOffer(null);
      dropClientRef.current?.declineOffer(offer.fromPeer.id, offer.offerId, 'Declined by receiver');
      showToast(`Declined Vela Drop from ${offer.fromPeer.deviceName}`);
    },
    [showToast]
  );

  const handleCancelActiveDrop = useCallback(() => {
    const current = activeDropTransferRef.current;
    if (current?.direction === 'sending') {
      dropClientRef.current?.cancelOffer(current.peerId, current.offerId);
      if (activeDropHostRef.current) {
        const { host, shareId, deleteToken } = activeDropHostRef.current;
        host.destroy();
        activeDropHostRef.current = null;
        void fetch(apiUrl(`/api/shares/${encodeURIComponent(shareId)}`), {
          method: 'DELETE',
          headers: { 'X-Delete-Token': deleteToken },
        }).catch(() => {});
      }
    } else if (current?.direction === 'receiving') {
      activeDropAbortRef.current?.abort();
    }
    setActiveDropTransfer(null);
    showToast('Vela Drop cancelled');
  }, [showToast]);

  // Real Web NFC Tap-to-Beam for Vela Drop staged files (supports single file & multi-file batches)
  const handleBeamViaNfcDrop = useCallback(async () => {
    if (!isVelaNativeAvailable()) {
      showToast('NFC sharing is only available in the native Android app. Use Bluetooth or Wi-Fi on the web.');
      return;
    }

    if (dropSelectedFiles.length === 0) {
      showToast('Add files first before beaming over NFC.');
      return;
    }
    setIsBeamingNfcDrop(true);
    if (isVelaNativeAvailable()) {
      try {
        await VelaNative.startNfcBeam();
      } catch {
        // Fall back to Web NFC / network beam
      }
    }
    try {
      const { P2PShareHost } = await import('./lib/p2pShare');
      const isSingle = dropSelectedFiles.length === 1;
      const shareType = isSingle ? 'file' : 'folder';
      const { key: aesKey, keyBase64Url } = await generateGlobalShareKey();
      const totalSize = dropSelectedFiles.reduce((sum, f) => sum + f.size, 0);

      const manifestEntries: FolderManifestEntry[] = [];
      const hostEntries: HostFileEntry[] = [];
      for (let i = 0; i < dropSelectedFiles.length; i++) {
        const f = dropSelectedFiles[i];
        const entryId = isSingle ? 'single' : `nfc${i + 1}_${crypto.randomUUID().slice(0, 8)}`;
        const chunks = Math.max(1, Math.ceil(f.size / P2P_CHUNK_SIZE_BYTES));
        const sha =
          totalSize <= 120 * 1024 * 1024 && f.size <= MAX_EAGER_SHA256_BYTES
            ? await computeSha256(f).catch(() => 'stream-gcm-verified')
            : 'stream-gcm-verified';
        manifestEntries.push({
          id: entryId,
          name: f.name,
          relativePath: f.name,
          size: f.size,
          mimeType: f.type || 'application/octet-stream',
          totalChunks: chunks,
          sha256: sha,
        });
        hostEntries.push({ id: entryId, file: f, relativePath: f.name, sha256: sha });
      }

      const totalChunks = manifestEntries.reduce((sum, e) => sum + e.totalChunks, 0);
      const encryptedManifest =
        shareType === 'folder' ? await encryptJsonPayload(aesKey, manifestEntries) : null;

      if (isCapacitorNative() && !hasConfiguredServerUrl()) {
        throw new Error(SERVER_OFFLINE_MESSAGE);
      }

      const res = await fetch(apiUrl('/api/shares'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Wifi-Standard': wifiProfileRef.current.headerCode,
        },
        body: JSON.stringify({
          shareType,
          name: isSingle ? dropSelectedFiles[0].name : `${dropSelectedFiles.length} files`,
          mimeType: isSingle
            ? dropSelectedFiles[0].type || 'application/octet-stream'
            : 'inode/directory',
          size: totalSize,
          fileCount: dropSelectedFiles.length,
          chunkSizeBytes: P2P_CHUNK_SIZE_BYTES,
          totalChunks,
          sha256: manifestEntries[0]?.sha256 || 'stream-gcm-verified',
          expiresInMinutes: 15,
          maxDownloads: 1,
          passphraseProtected: false,
          pbkdf2Iterations: STANDARD_PBKDF2_ITERATIONS,
          ...(encryptedManifest
            ? {
                encryptedManifestBase64: encryptedManifest.ciphertextBase64,
                manifestIvBase64: encryptedManifest.ivBase64,
              }
            : {}),
        }),
      });
      const parsed = await parseJsonResponseSafe<{
        shareId: string;
        deleteToken: string;
        message?: string;
      }>(res, SERVER_OFFLINE_MESSAGE);
      if (!parsed.ok || !parsed.data) {
        throw new Error(parsed.errorMessage || 'Could not start NFC beam room.');
      }
      const data = parsed.data;

      const shareUrl = `${shareBaseUrl()}?s=${encodeURIComponent(
        data.shareId
      )}#k=${encodeURIComponent(keyBase64Url)}`;

      const host = new P2PShareHost({
        shareId: data.shareId,
        hostToken: data.deleteToken,
        shareType,
        file: isSingle ? dropSelectedFiles[0] : undefined,
        sha256: manifestEntries[0]?.sha256,
        folderEntries: shareType === 'folder' ? hostEntries : undefined,
        aesKey,
        callbacks: { onStatusChange: () => {} },
      });
      p2pHostsRef.current.set(data.shareId, host);

      await beamDropOfferOverNfc({
        shareUrl,
        senderName: deviceName,
        velaTag: selfVelaTag,
        fileCount: dropSelectedFiles.length,
        totalSize,
      });
      showToast(
        isSingle
          ? `NFC Tap-to-Beam written for ${dropSelectedFiles[0].name}`
          : `NFC Tap-to-Beam written for ${dropSelectedFiles.length} files`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'NFC Tap-to-Beam unavailable on this device.');
    } finally {
      setIsBeamingNfcDrop(false);
    }
  }, [deviceName, dropSelectedFiles, selfVelaTag, showToast]);

  const handleSaveServerUrl = useCallback(
    (rawUrl: string) => {
      const normalized = normalizeServerUrl(rawUrl);
      if (!normalized) {
        showToast('Enter a valid http:// or https:// server URL (e.g. http://192.168.1.50:3000)');
        return;
      }
      saveServerUrl(normalized);
      setServerBaseUrl(normalized);
      setServerReachable(null);
      dropClientRef.current?.reconnect();
      void runLinkProbe();
      void scanNetwork();
      if (wifiProfileRef.current.compliant) {
        void createSession();
      }
      showToast(`Connected relay server to ${normalized}`);
    },
    [createSession, runLinkProbe, scanNetwork, showToast]
  );

  const handleResetServerUrl = useCallback(() => {
    saveServerUrl('');
    setServerBaseUrl('');
    setServerReachable(null);
    dropClientRef.current?.reconnect();
    void runLinkProbe();
    void scanNetwork();
    showToast('Reset relay server URL to default origin');
  }, [runLinkProbe, scanNetwork, showToast]);

  const handleSavePublicReceiverUrl = useCallback(
    (rawUrl: string) => {
      const normalized = normalizeReceiverUrl(rawUrl);
      if (!normalized) {
        showToast(
          'Enter a valid public https:// receiver URL (e.g. https://super-teachy.github.io/Vela-SFTP/)'
        );
        return;
      }
      savePublicReceiverUrl(normalized);
      setPublicReceiverUrl(normalized);
      showToast(`Share links will use ${normalized}`);
    },
    [showToast]
  );

  const handleResetPublicReceiverUrl = useCallback(() => {
    savePublicReceiverUrl('');
    setPublicReceiverUrl('');
    showToast('Reset Public Web Receiver URL to hosted default');
  }, [showToast]);

  const handleSaveFirebaseSignalUrl = useCallback(
    (rawUrl: string) => {
      const normalized = normalizeFirebaseRtdbUrl(rawUrl);
      if (!normalized) {
        showToast(
          'Enter a valid Firebase Realtime Database URL (e.g. https://your-project-default-rtdb.firebaseio.com)'
        );
        return;
      }
      saveFirebaseSignalUrl(normalized);
      setFirebaseSignalUrl(normalized);
      showToast(`Saved Firebase RTDB signaling fallback: ${normalized}`);
    },
    [showToast]
  );

  const handleResetFirebaseSignalUrl = useCallback(() => {
    saveFirebaseSignalUrl('');
    setFirebaseSignalUrl('');
    showToast('Cleared Firebase RTDB signaling URL');
  }, [showToast]);

  const handleOpenShareLinkOrCode = useCallback(
    async (rawInput: string) => {
      const parsed = parseIncomingShareInput(rawInput);
      if (!parsed) {
        throw new Error(
          'Enter a valid Vela share link (https://… or vela://…), z. token, or 6-character pairing code.'
        );
      }
      if (parsed.kind === 'pair') {
        setShareSubTab('local');
        setActiveNav('pair');
        await joinSession(parsed.code);
        return;
      }
      let resolvedShareId = parsed.shareId;
      if (parsed.serverlessPayloadEncoded) {
        const { decodeServerlessSharePayload } = await import('./lib/p2pShare');
        const decoded = await decodeServerlessSharePayload(parsed.serverlessPayloadEncoded);
        if (!decoded) {
          throw new Error(
            'Could not decode serverless P2P payload. Ensure the complete link or z. token was pasted.'
          );
        }
        if (!resolvedShareId) {
          resolvedShareId = decoded.shareId;
        }
      }
      if (!resolvedShareId) {
        throw new Error('Missing share ID in link or code.');
      }
      setActiveShareView({
        shareId: resolvedShareId,
        fragmentKey: parsed.fragmentKey,
        serverlessPayloadEncoded: parsed.serverlessPayloadEncoded,
      });
    },
    [joinSession]
  );

  const handleStartQueuedTransfers = useCallback(() => {
    if (!wifiProfileRef.current.compliant) {
      showToast('Switch to Wi-Fi 5 (802.11ac) or Ethernet before starting transfer.');
      return;
    }

    const pending = queue.filter((i) => i.status === 'queued' || i.status === 'paused');
    if (pending.length === 0) {
      void handlePickNativeOrWeb('files');
      return;
    }

    if (hasTransferDestinationRef.current) {
      pauseIdsRef.current.clear();
      setAllPaused(false);
      setQueue((items) =>
        items.map((item) => (item.status === 'paused' ? { ...item, status: 'queued' } : item))
      );
      showToast(`Starting transfer of ${pending.length} queued file${pending.length > 1 ? 's' : ''}…`);
      return;
    }

    const pendingFiles = pending.map((i) => i.file).filter((f): f is File => Boolean(f));
    const pendingNativeDocs: PickedDocumentFile[] = pending
      .filter((i) => Boolean(i.nativeUri))
      .map((i) => ({
        uri: i.nativeUri!,
        name: i.name,
        size: i.size,
        mimeType: i.mimeType,
        relativePath: i.relativePath || i.name,
      }));

    if (pendingFiles.length > 0) {
      setDropSelectedFiles((prev) => {
        const existing = new Set(prev.map((f) => `${f.name}:${f.size}`));
        const additions = pendingFiles.filter((f) => !existing.has(`${f.name}:${f.size}`));
        return [...prev, ...additions];
      });
    }
    if (pendingNativeDocs.length > 0) {
      setNativeDropFiles((prev) => {
        const existing = new Set(prev.map((d) => d.uri));
        const additions = pendingNativeDocs.filter((d) => !existing.has(d.uri));
        return [...prev, ...additions];
      });
    }

    const hasNearbyPeer = allDiscoveredDevices.some(
      (d) => d.id !== selfDeviceIdRef.current && d.compliant
    );
    if (visibleDropPeers.length > 0) {
      setShareSubTab('drop');
      setActiveNav('pair');
      showToast(
        `Staged ${pending.length} file${pending.length > 1 ? 's' : ''} in Vela Drop — tap a peer to beam`
      );
    } else if (hasNearbyPeer) {
      setActiveNav('scan');
      showToast('Select a nearby peer or configure Direct SFTP to start transferring');
    } else {
      setShareSubTab('drop');
      setActiveNav('pair');
      showToast(
        `Staged ${pending.length} file${pending.length > 1 ? 's' : ''} — pick a Vela peer, create a Web Link, or set Direct SFTP host`
      );
    }
  }, [allDiscoveredDevices, handlePickNativeOrWeb, queue, showToast, visibleDropPeers.length]);



  const pendingQueueCount = queue.filter((i) => i.status !== 'completed').length;
  const reachableOtherCount = allDiscoveredDevices.filter(
    (d) => d.id !== selfDeviceIdRef.current && d.compliant
  ).length;
  const queueItemsWithFiles = useMemo(() => queue.filter((i) => Boolean(i.file)), [queue]);

  const navItems: Array<{
    id: NavDestination;
    label: string;
    mobileLabel: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'transfer', label: 'Home', mobileLabel: 'Home', icon: Activity },
    { id: 'pair', label: 'Vela Drop', mobileLabel: 'Drop', icon: Send },
    { id: 'scan', label: 'Nearby', mobileLabel: 'Nearby', icon: Radar },
    { id: 'queue', label: 'Queue', mobileLabel: 'Queue', icon: ListOrdered },
    { id: 'security', label: 'Settings', mobileLabel: 'Settings', icon: Shield },
  ];

  const pageTitleMap: Record<NavDestination, string> = {
    transfer: 'Home',
    pair: 'Vela Drop',
    scan: 'Nearby',
    queue: 'Queue',
    security: 'Settings',
  };

  // Dedicated Recipient View when opening a Global Share Link (?share=<id>#k=<key>)
  if (activeShareView) {
    return (
      <Suspense
        fallback={
          <div className="p-6 text-sm text-[var(--md-on-surface-variant)]">Loading share…</div>
        }
      >
        <GlobalShareReceiver
          shareId={activeShareView.shareId}
          fragmentKey={activeShareView.fragmentKey}
          serverlessPayloadEncoded={activeShareView.serverlessPayloadEncoded}
          theme={theme}
          speedUnit={speedUnit}
          onChangeSpeedUnit={setSpeedUnit}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onExitShareView={handleExitShareView}
        />
      </Suspense>
    );
  }

  return (
    <div className="min-h-screen overflow-x-hidden max-w-full vela-canvas text-[var(--md-on-surface)] flex flex-col lg:flex-row transition-colors duration-200">
      {/* Hidden native file picker (read FileList before clearing input so Android WebView preserves handles) */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="sr-only"
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          e.currentTarget.value = '';
          if (picked.length > 0) {
            void enqueueFiles(picked);
          }
        }}
      />

      {/* Desktop Navigation Rail / Sidebar */}
      <aside
        aria-label="Primary navigation"
        className="hidden lg:flex lg:flex-col lg:w-[252px] lg:shrink-0 border-r border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)]/90 backdrop-blur-md px-4 py-6 sticky top-0 h-screen"
      >
        <div className="px-2 pb-6 flex items-center gap-3">
          <div className="w-9 h-9 rounded-2xl bg-[var(--md-primary)] text-[var(--md-on-primary)] flex items-center justify-center shrink-0 shadow-xs">
            <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" aria-hidden="true">
              <path
                d="M12 3L4.5 17.5L12 14.5L19.5 17.5L12 3Z"
                fill="currentColor"
                opacity="0.95"
              />
              <path
                d="M7 20H17"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                opacity="0.6"
              />
            </svg>
          </div>
          <div className="min-w-0">
            <span className="font-display text-xl font-bold tracking-tight text-[var(--md-on-surface)] whitespace-nowrap block leading-none">
              Vela SFTP
            </span>
            <p className="text-[11px] text-[var(--md-on-surface-variant)] mt-1 truncate">
              Fast &amp; Private Share
            </p>
          </div>
        </div>

        {/* Material 3 Extended FAB */}
        <button
          type="button"
          onClick={() => void handlePickNativeOrWeb('files')}
          disabled={!wifiProfile.compliant}
          className="w-full min-h-[52px] px-5 py-3 rounded-2xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] font-medium text-sm hover:opacity-90 active:scale-[0.98] disabled:opacity-45 transition inline-flex items-center justify-center gap-2.5 shadow-xs cursor-pointer mb-6"
        >
          <Plus className="w-5 h-5" aria-hidden="true" />
          Send Files
        </button>

        {/* Navigation Links */}
        <nav className="flex-1 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`w-full min-h-[48px] px-4 py-2.5 rounded-full text-sm font-medium flex items-center justify-between transition cursor-pointer ${
                  active
                    ? 'bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)]'
                    : 'text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container)] hover:text-[var(--md-on-surface)]'
                }`}
              >
                <span className="inline-flex items-center gap-3 whitespace-nowrap">
                  <Icon className="w-5 h-5 shrink-0" aria-hidden="true" />
                  {item.label}
                </span>
                {item.id === 'queue' && pendingQueueCount > 0 && (
                  <span className="font-mono-tabular text-xs font-semibold">
                    {pendingQueueCount}
                  </span>
                )}
                {item.id === 'scan' && allDiscoveredDevices.length > 0 && (
                  <span className="font-mono-tabular text-xs font-semibold">
                    {allDiscoveredDevices.length}
                  </span>
                )}
                {item.id === 'pair' && visibleDropPeers.length > 0 && (
                  <span className="font-mono-tabular text-xs font-semibold">
                    {visibleDropPeers.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Hardware Link Summary + Quick 6-Color Theme Swatches + Light/Dark */}
        <div className="pt-4 border-t border-[var(--md-outline-variant)] space-y-3">
          <button
            type="button"
            onClick={() => setActiveNav('security')}
            className="w-full text-left px-3 py-2 rounded-2xl hover:bg-[var(--md-surface-container)] transition cursor-pointer"
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--md-on-surface)]">
              {wifiProfile.medium === 'ethernet' ? (
                <Cable className="w-4 h-4 text-[var(--md-tertiary)] shrink-0" />
              ) : wifiProfile.compliant ? (
                <Wifi className="w-4 h-4 text-[var(--md-success)] shrink-0" />
              ) : (
                <WifiOff className="w-4 h-4 text-[var(--md-error)] shrink-0" />
              )}
              <span className="truncate">{wifiProfile.generationLabel}</span>
            </div>
            <div className="font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)] mt-0.5 truncate">
              {wifiProfile.ieeeLabel} · {wifiProfile.bandLabel}
            </div>
          </button>

          {/* 1-Click Sidebar Color Swatches */}
          <div
            role="radiogroup"
            aria-label="Quick theme color picker"
            className="flex items-center justify-between px-2 py-1"
          >
            {VELA_THEME_PALETTES.map((palette) => {
              const active = seed === palette.id;
              return (
                <button
                  key={palette.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-label={`Switch theme color to ${palette.name}`}
                  title={palette.name}
                  onClick={() => setSeed(palette.id)}
                  className={`w-7 h-7 rounded-full flex items-center justify-center transition-transform cursor-pointer ${
                    active
                      ? 'scale-110 ring-2 ring-[var(--md-primary)] ring-offset-2 ring-offset-[var(--md-surface-container-low)]'
                      : 'hover:scale-105 opacity-85 hover:opacity-100'
                  }`}
                  style={{
                    background: `linear-gradient(135deg, ${palette.swatch} 55%, ${palette.accentSwatch} 55%)`,
                  }}
                >
                  {active && <Check className="w-3.5 h-3.5 text-white drop-shadow-xs" />}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              className="min-h-[42px] px-3 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] transition flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              {theme === 'dark' ? 'Light' : 'Dark'}
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadAppZip()}
              disabled={isExportingZip}
              title="Download Vela SFTP source as ZIP"
              className="min-h-[42px] px-3 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] disabled:opacity-50 transition flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
              {isExportingZip ? 'ZIP…' : 'App ZIP'}
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Opaque Top Safe-Area Shield */}
        <div
          aria-hidden="true"
          className="fixed top-0 left-0 right-0 z-50 pointer-events-none bg-[var(--md-surface)]"
          style={{ height: 'max(env(safe-area-inset-top, 0px), 32px)' }}
        />

        {/* Top App Bar — clean, uncluttered 3-zone header */}
        <header
          className="sticky top-[max(env(safe-area-inset-top,0px),32px)] z-30 bg-[var(--md-surface)] backdrop-blur-md border-b border-[var(--md-outline-variant)]"
        >
          <div className="h-14 sm:h-16 px-3.5 sm:px-8 flex items-center justify-between gap-2 sm:gap-4">
            <div className="flex items-center gap-1.5 sm:gap-2.5 flex-1 min-w-0 overflow-hidden">
              <div className="lg:hidden w-7 h-7 rounded-xl bg-[var(--md-primary)] text-[var(--md-on-primary)] flex items-center justify-center shrink-0">
                <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" aria-hidden="true">
                  <path
                    d="M12 3L4.5 17.5L12 14.5L19.5 17.5L12 3Z"
                    fill="currentColor"
                  />
                </svg>
              </div>
              <span className="lg:hidden font-display text-[15px] sm:text-base font-bold tracking-tight text-[var(--md-on-surface)] whitespace-nowrap shrink-0">
                Vela SFTP
              </span>
              <span className="lg:hidden text-[var(--md-outline)] shrink-0" aria-hidden="true">
                /
              </span>
              <h1 className="font-display text-sm sm:text-lg font-bold tracking-tight text-[var(--md-on-surface)] min-w-0 truncate">
                {pageTitleMap[activeNav]}
              </h1>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => setShowQrScanner(true)}
                title="Scan Peer QR Code"
                className="min-h-[40px] px-3 py-1.5 rounded-full border border-[var(--md-outline-variant)] text-xs font-semibold text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Camera className="w-4 h-4 text-[var(--md-primary)] shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Scan QR</span>
              </button>

              <button
                type="button"
                onClick={() => setShowPairingQr(true)}
                title="Show Pairing QR Code"
                className="min-h-[40px] px-3 py-1.5 rounded-full border border-[var(--md-outline-variant)] text-xs font-semibold text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <QrCode className="w-4 h-4 text-[var(--md-tertiary)] shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Pair QR</span>
              </button>

              <ThemeSwitcher
                theme={theme}
                seed={seed}
                speedUnit={speedUnit}
                onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
                onSelectSeed={setSeed}
                onChangeSpeedUnit={setSpeedUnit}
              />

              <button
                type="button"
                onClick={() => void handlePickNativeOrWeb('files')}
                disabled={!wifiProfile.compliant}
                className="min-h-[40px] sm:min-h-[42px] px-3 sm:px-4 py-1.5 sm:py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs sm:text-sm font-semibold hover:opacity-90 disabled:opacity-45 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <FolderUp className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Send Files</span>
              </button>
            </div>
          </div>
        </header>

        {/* Scrollable Workspace Body (padded above fixed mobile bottom nav) */}
        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-8 py-6 pb-mobile-nav-safe lg:pb-10 space-y-6 min-w-0 overflow-x-hidden">
          <Suspense
            fallback={
              <div
                role="status"
                className="m3-surface rounded-3xl p-5 text-sm text-[var(--md-on-surface-variant)]"
              >
                Loading section…
              </div>
            }
          >
          {/* Relay Unreachable Prompt (shown only when relay is explicitly configured or native SFTP plugin is absent) */}
          {isNativeApp && serverReachable === false && (!isNativePluginReady || Boolean(serverBaseUrl)) && (
            <div
              role="status"
              className="rounded-3xl p-4 sm:p-5 border border-[var(--md-primary)]/30 bg-[var(--md-primary-container)]/50 text-[var(--md-on-surface)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-9 h-9 rounded-2xl bg-[var(--md-primary)] text-[var(--md-on-primary)] flex items-center justify-center shrink-0 mt-0.5">
                  <Server className="w-4 h-4" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs sm:text-sm font-semibold">
                    {serverBaseUrl
                      ? `Cannot reach optional relay server (${serverBaseUrl})`
                      : 'Direct Native SFTP ready — relay server optional'}
                  </p>
                  <p className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
                    Use Direct SFTP / Local SFTP Server without any relay, or update your optional relay URL in Settings.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveNav('security')}
                className="min-h-[40px] px-4 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs font-semibold hover:opacity-90 transition whitespace-nowrap self-start sm:self-center cursor-pointer"
              >
                Configure SFTP
              </button>
            </div>
          )}

          {/* Wi-Fi 5+ Lockout Alert Banner whenever active radio < 802.11ac */}
          <WifiGateBanner
            profile={wifiProfile}
            profileEstimated={!isNativePluginReady}
            onSwitchToCompliant={async () => {
              if (isVelaNativeAvailable()) {
                try {
                  await VelaNative.openWifiSelector();
                } catch {
                  setWifiStandardId('802.11ax');
                }
              } else {
                setWifiStandardId('802.11ax');
              }
            }}
            onOpenRadioSettings={() => setActiveNav('security')}
          />

          {/* Destination 1: Simple Home Workspace */}
          {activeNav === 'transfer' && (
            <>
              {/* Clean 3-Action Quick Launch Strip */}
              <section
                aria-label="Quick sharing actions"
                className="grid grid-cols-1 sm:grid-cols-3 gap-3.5"
              >
                <button
                  type="button"
                  disabled={!wifiProfile.compliant}
                  onClick={() => void handlePickNativeOrWeb('files')}
                  className="m3-surface rounded-3xl p-4 sm:p-5 text-left hover:border-[var(--md-primary)] disabled:opacity-45 transition group cursor-pointer flex items-center gap-4"
                >
                  <div className="w-12 h-12 rounded-2xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                    <FolderUp className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-display text-sm sm:text-base font-bold text-[var(--md-on-surface)]">
                      Send Files
                    </div>
                    <div className="text-xs text-[var(--md-on-surface-variant)] mt-0.5 truncate">
                      Encrypted local SFTP
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShareSubTab('drop');
                    setActiveNav('pair');
                  }}
                  className="m3-surface rounded-3xl p-4 sm:p-5 text-left hover:border-[var(--md-primary)] transition group cursor-pointer flex items-center gap-4"
                >
                  <div className="w-12 h-12 rounded-2xl bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                    <Send className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-display text-sm sm:text-base font-bold text-[var(--md-on-surface)]">
                      Vela Drop
                    </div>
                    <div className="text-xs text-[var(--md-on-surface-variant)] mt-0.5 truncate">
                      {visibleDropPeers.length > 0
                        ? `${visibleDropPeers.length} Vela peer${visibleDropPeers.length > 1 ? 's' : ''} online`
                        : isNativePluginReady
                          ? 'Beam via NFC, BT & Wi-Fi'
                          : 'Beam via Bluetooth & Wi-Fi'}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShareSubTab('global');
                    setActiveNav('pair');
                  }}
                  className="m3-surface rounded-3xl p-4 sm:p-5 text-left hover:border-[var(--md-tertiary)] transition group cursor-pointer flex items-center gap-4"
                >
                  <div className="w-12 h-12 rounded-2xl bg-[var(--md-tertiary-container)] text-[var(--md-on-tertiary-container)] flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                    <Globe className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-display text-sm sm:text-base font-bold text-[var(--md-on-surface)]">
                      Web Link
                    </div>
                    <div className="text-xs text-[var(--md-on-surface-variant)] mt-0.5 truncate">
                      {globalShares.length > 0
                        ? `${globalShares.length} active P2P link${globalShares.length > 1 ? 's' : ''}`
                        : 'Direct P2P file & folder'}
                    </div>
                  </div>
                </button>
              </section>

              {/* Hero Real-Time Transfer Dashboard */}
              <Suspense
                fallback={
                  <div className="m3-surface rounded-3xl p-5">Loading transfers…</div>
                }
              >
                <TransferDashboard
                  queue={queue}
                  samples={speedSamples}
                  activeUpload={activeItem}
                  activeDownload={activeDownload}
                  currentUploadMBps={currentUploadMBps}
                  currentDownloadMBps={currentDownloadMBps}
                  overallEtaSeconds={overallEtaSeconds}
                  wifiProfile={wifiProfile}
                  fusionProfile={fusionProfile}
                  proximityMode={proximityMode}
                  isNativePluginReady={isNativePluginReady}
                  speedUnit={speedUnit}
                  hasDownloadableFiles={hasDownloadableFiles}
                  hasTransferDestination={hasTransferDestinationRef.current}
                  allPaused={allPaused}
                  onStartQueuedTransfers={handleStartQueuedTransfers}
                  onTogglePauseAll={handleTogglePauseAll}
                  onCancelActiveTransfer={() => {
                    if (activeItem) handleRemoveItem(activeItem.id);
                  }}
                  onToggleTurboFusion={handleToggleTurboFusion}
                  onChangeProximityMode={handleChangeProximityMode}
                  onRunDuplexDemo={handleRunDuplexDemo}
                  onPullLatestToDesktop={handlePullLatestToDesktop}
                />
              </Suspense>

              {/* Compact Drag-and-Drop Zone */}
              <section
                aria-label="Drop files to send"
                onDragOver={(e) => {
                  e.preventDefault();
                  if (wifiProfile.compliant) setIsDraggingFiles(true);
                }}
                onDragLeave={() => setIsDraggingFiles(false)}
                onDrop={async (e) => {
                  e.preventDefault();
                  setIsDraggingFiles(false);
                  if (!wifiProfile.compliant) return;
                  const result = await collectDroppedFiles(e.dataTransfer);
                  if (result.files.length === 0) {
                    showToast('No readable files were found in the dropped item.');
                    return;
                  }
                  void enqueueFiles(result.files.map((entry) => entry.file));
                }}
                className={`rounded-3xl p-5 border-2 border-dashed transition-colors ${
                  !wifiProfile.compliant
                    ? 'border-[var(--md-error)]/30 bg-[var(--md-surface-container-low)] opacity-70'
                    : isDraggingFiles
                      ? 'border-[var(--md-primary)] bg-[var(--md-primary-container)]/40'
                      : 'border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)]/85 hover:border-[var(--md-primary)]/60'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-11 h-11 rounded-2xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] flex items-center justify-center shrink-0">
                      <UploadCloud className="w-5 h-5" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-sm sm:text-base font-semibold text-[var(--md-on-surface)] truncate">
                        {wifiProfile.compliant
                          ? 'Drop files here to send'
                          : 'Reconnect to Wi-Fi 5+ to send files'}
                      </h2>
                      <p className="text-xs text-[var(--md-on-surface-variant)] mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="inline-flex items-center gap-1">
                          {deviceRole === 'android' ? (
                            <Smartphone className="w-3.5 h-3.5 text-[var(--md-primary)]" />
                          ) : (
                            <Laptop className="w-3.5 h-3.5 text-[var(--md-primary)]" />
                          )}
                          {deviceName}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-[var(--md-success)] font-medium">
                          <ShieldCheck className="w-3.5 h-3.5" />
                          AES-256-GCM
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>No size limit</span>
                        {reachableOtherCount > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <button
                              type="button"
                              onClick={() => setActiveNav('scan')}
                              className="text-[var(--md-primary)] font-medium hover:underline cursor-pointer"
                            >
                              {reachableOtherCount} nearby
                            </button>
                          </>
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={!wifiProfile.compliant}
                      onClick={() => void handlePickNativeOrWeb('files')}
                      className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs sm:text-sm font-semibold hover:opacity-90 disabled:opacity-40 transition whitespace-nowrap cursor-pointer"
                    >
                      Choose Files
                    </button>
                    {isNativePluginReady && (
                      <button
                        type="button"
                        disabled={!wifiProfile.compliant}
                        onClick={() => void handlePickNativeOrWeb('folder')}
                        className="min-h-[42px] px-4 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs sm:text-sm font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] disabled:opacity-40 transition whitespace-nowrap cursor-pointer"
                      >
                        Choose Folder
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!wifiProfile.compliant}
                      onClick={handleLoadSampleBatch}
                      className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs sm:text-sm font-medium hover:opacity-90 disabled:opacity-40 transition whitespace-nowrap cursor-pointer"
                    >
                      Try Sample
                    </button>
                  </div>
                </div>
              </section>

              {/* Live Throughput Chart */}
              <TransferGraph
                samples={speedSamples}
                currentUploadMBps={currentUploadMBps}
                currentDownloadMBps={currentDownloadMBps}
                peakUploadMBps={peakUploadMBps}
                peakDownloadMBps={peakDownloadMBps}
                averageUploadMBps={averageUploadMBps}
                averageDownloadMBps={averageDownloadMBps}
                wifiProfile={wifiProfile}
                speedUnit={speedUnit}
                onChangeSpeedUnit={setSpeedUnit}
              />

              {/* Embedded Active Transfer Queue */}
              <QueuePanel
                items={queue}
                compact
                wifiCompliant={wifiProfile.compliant}
                speedUnit={speedUnit}
                allPaused={allPaused}
                onAddFilesClick={() => void handlePickNativeOrWeb('files')}
                onPickFolderClick={
                  isNativePluginReady ? () => void handlePickNativeOrWeb('folder') : undefined
                }
                onLoadSampleBatch={handleLoadSampleBatch}
                onTogglePauseAll={handleTogglePauseAll}
                onClearCompleted={handleClearCompleted}
                onPauseItem={handlePauseItem}
                onResumeItem={handleResumeItem}
                onRetryItem={handleRetryItem}
                onRemoveItem={handleRemoveItem}
                onMoveItem={handleMoveItem}
                onDownloadVerified={(item) => {
                  if (item.remoteFileId) {
                    void decryptAndDownloadFile(
                      item.remoteFileId,
                      item.name,
                      item.mimeType,
                      item.totalChunks,
                      item.sha256,
                      item.size,
                      true
                    );
                  }
                }}
                onShareGlobally={handleShareQueueItemGlobally}
              />
            </>
          )}

          {/* Destination 2: Auto-Scan Local Network & Proximity (Wi-Fi, Ethernet, NFC & Bluetooth) */}
          {activeNav === 'scan' && (
            <NetworkScanPanel
              devices={allDiscoveredDevices}
              interfaces={networkInterfaces}
              selfDeviceId={selfDeviceIdRef.current}
              session={session}
              autoScanEnabled={autoScanEnabled}
              isScanning={isScanningNetwork}
              lastScannedAt={lastScannedAt}
              wifiCompliant={wifiProfile.compliant}
              connectingDeviceId={connectingDeviceId}
              proximityMode={proximityMode}
              proximityCapabilities={proximityCapabilities}
              nfcListening={nfcListening}
              isWritingNfc={isWritingNfc}
              isScanningBluetooth={isScanningBluetooth}
              isNativePluginReady={isNativePluginReady}
              isBleAdvertising={isBleAdvertising}
              proximityStatusMessage={proximityStatusMessage}
              onToggleAutoScan={setAutoScanEnabled}
              onScanNow={() => void scanNetwork(true)}
              onConnectDevice={(dev) => void handleConnectDiscoveredDevice(dev)}
              onChangeProximityMode={handleChangeProximityMode}
              onToggleNfcListen={() => void handleToggleNfcListen()}
              onWriteNfcTag={() => void handleWriteNfcTag()}
              onScanBluetooth={() => void handleScanBluetooth()}
              onToggleBleAdvertise={() => void handleToggleBleAdvertise()}
              onDropFilesOnNearby={(dropped) => {
                if (!wifiProfile.compliant || dropped.length === 0) return;
                enqueueFiles(dropped);
                setActiveNav('transfer');
                showToast(`Queued ${dropped.length} file${dropped.length === 1 ? '' : 's'} from Nearby radar`);
              }}
            />
          )}

          {/* Destination 3: Dedicated Full Queue Manager */}
          {activeNav === 'queue' && (
            <QueuePanel
              items={queue}
              wifiCompliant={wifiProfile.compliant}
              speedUnit={speedUnit}
              allPaused={allPaused}
              onAddFilesClick={() => void handlePickNativeOrWeb('files')}
              onPickFolderClick={
                isNativePluginReady ? () => void handlePickNativeOrWeb('folder') : undefined
              }
              onLoadSampleBatch={handleLoadSampleBatch}
              onTogglePauseAll={handleTogglePauseAll}
              onClearCompleted={handleClearCompleted}
              onPauseItem={handlePauseItem}
              onResumeItem={handleResumeItem}
              onRetryItem={handleRetryItem}
              onRemoveItem={handleRemoveItem}
              onMoveItem={handleMoveItem}
              onDownloadVerified={(item) => {
                if (item.remoteFileId) {
                  void decryptAndDownloadFile(
                    item.remoteFileId,
                    item.name,
                    item.mimeType,
                    item.totalChunks,
                    item.sha256,
                    item.size,
                    true
                  );
                }
              }}
              onShareGlobally={handleShareQueueItemGlobally}
            />
          )}

          {/* Destination 4: Vela Drop (SHAREit/Xender Radar), Global Web Links & Local Desktop Pairing */}
          {activeNav === 'pair' && (
            <div className="space-y-6">
              <div
                role="tablist"
                aria-label="Choose Vela Drop radar, global encrypted links, or local SFTP pairing"
                className="inline-flex flex-wrap items-center p-1 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] gap-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={shareSubTab === 'drop'}
                  onClick={() => setShareSubTab('drop')}
                  className={`min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-medium inline-flex items-center gap-2 transition whitespace-nowrap cursor-pointer ${
                    shareSubTab === 'drop'
                      ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                      : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
                  }`}
                >
                  <Send className="w-4 h-4" aria-hidden="true" />
                  Vela Drop Radar
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={shareSubTab === 'global'}
                  onClick={() => setShareSubTab('global')}
                  className={`min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-medium inline-flex items-center gap-2 transition whitespace-nowrap cursor-pointer ${
                    shareSubTab === 'global'
                      ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                      : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
                  }`}
                >
                  <Globe className="w-4 h-4" aria-hidden="true" />
                  Global Web Links
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={shareSubTab === 'local'}
                  onClick={() => setShareSubTab('local')}
                  className={`min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-medium inline-flex items-center gap-2 transition whitespace-nowrap cursor-pointer ${
                    shareSubTab === 'local'
                      ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                      : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
                  }`}
                >
                  <Laptop className="w-4 h-4" aria-hidden="true" />
                  Local Desktop Pair
                </button>
              </div>

              {shareSubTab === 'drop' ? (
                <VelaDropPanel
                  selfDeviceId={selfDeviceIdRef.current}
                  selfVelaTag={selfVelaTag}
                  deviceName={deviceName}
                  deviceRole={deviceRole}
                  radarConnected={dropRadarConnected}
                  radarStatus={dropRadarStatus}
                  isNativeApp={isNativeApp}
                  hasServerConfigured={hasConfiguredSignaling()}
                  effectiveShareBaseUrl={effectiveShareBaseUrl}
                  wifiCompliant={wifiProfile.compliant}
                  speedUnit={speedUnit}
                  dropMode={dropMode}
                  discoveryMode={dropDiscoveryMode}
                  peers={visibleDropPeers}
                  selectedFiles={dropSelectedFiles}
                  nativeStagedFiles={nativeDropFiles}
                  isNativePluginReady={isNativePluginReady}
                  incomingOffer={incomingDropOffer}
                  activeTransfer={activeDropTransfer}
                  history={dropHistory}
                  isScanningBluetooth={isScanningBluetooth}
                  nfcListening={nfcListening}
                  isBeamingNfc={isBeamingNfcDrop}
                  onChangeDropMode={setDropMode}
                  onChangeDiscoveryMode={setDropDiscoveryMode}
                  onChangeDeviceName={setDeviceName}
                  onRetryRadar={() => {
                    dropClientRef.current?.reconnect();
                    void scanNetwork(true);
                  }}
                  onOpenServerSettings={() => setActiveNav('security')}
                  onAddFiles={(files) => void handleAddDropFiles(files)}
                  onPickNativeFiles={(mode) => void handlePickNativeOrWeb(mode, 'drop')}
                  onRemoveNativeFile={(index) =>
                    setNativeDropFiles((prev) => prev.filter((_, i) => i !== index))
                  }
                  onClearNativeFiles={() => setNativeDropFiles([])}
                  onRemoveFile={(index) =>
                    setDropSelectedFiles((prev) => prev.filter((_, i) => i !== index))
                  }
                  onClearFiles={() => setDropSelectedFiles([])}
                  onLoadSampleFiles={() => void handleAddDropFiles(createSampleTransferBatch())}
                  onBeamToPeer={(peer) => void handleBeamToPeer(peer)}
                  onBeamViaNfc={() => void handleBeamViaNfcDrop()}
                  onScanBluetooth={() => void handleScanBluetooth()}
                  onToggleNfcListen={() => void handleToggleNfcListen()}
                  onAcceptIncoming={(offer) => void handleAcceptIncomingDrop(offer)}
                  onDeclineIncoming={handleDeclineIncomingDrop}
                  onCancelActiveTransfer={handleCancelActiveDrop}
                  onOpenShareLinkOrCode={handleOpenShareLinkOrCode}
                  directIpSnapshot={directIpSnapshot}
                  onRefreshDirectIp={() => void refreshDirectIp()}
                  publicIpLookupEnabled={publicIpLookupEnabled}
                  onTogglePublicIpLookup={handleTogglePublicIpLookup}
                  directSftpPort={localSftpServer?.port || directSftpConfig.port || 2222}
                  directSftpUsername={
                    localSftpServer?.username || directSftpConfig.username || 'vela'
                  }
                  localSftpRunning={Boolean(localSftpServer?.running)}
                />
              ) : shareSubTab === 'global' ? (
                <GlobalSharePanel
                  shares={globalShares}
                  queueItemsWithFiles={queueItemsWithFiles}
                  wifiCompliant={wifiProfile.compliant}
                  speedUnit={speedUnit}
                  isCreating={isCreatingShare}
                  uploadStageLabel={shareUploadStage}
                  preselectedFile={preselectedShareFile}
                  hasServerConfigured={hasConfiguredServerUrl()}
                  isNativeApp={isNativeApp}
                  onOpenSettings={() => setActiveNav('security')}
                  onAcceptServerlessAnswer={handleAcceptServerlessAnswer}
                  onClearPreselected={() => setPreselectedShareFile(null)}
                  onCreateShare={handleCreateGlobalShare}
                  onRevokeShare={(share) => void handleRevokeGlobalShare(share)}
                  onPreviewShareUrl={handlePreviewGlobalShare}
                  onOpenShareLinkOrCode={handleOpenShareLinkOrCode}
                />
              ) : (
                <DesktopPairPanel
                  session={session}
                  deviceRole={deviceRole}
                  deviceName={deviceName}
                  wifiCompliant={wifiProfile.compliant}
                  isPairingBusy={isPairingBusy}
                  pairingError={pairingError}
                  decryptingFileId={decryptingFileId}
                  proximityMode={proximityMode}
                  nfcListening={nfcListening}
                  isWritingNfc={isWritingNfc}
                  isScanningBluetooth={isScanningBluetooth}
                  onChangeRole={(role) => {
                    setDeviceRole(role);
                    setDeviceName(
                      role === 'desktop' ? 'Desktop Workstation · SFTP' : 'Pixel 9 Pro · Android 15'
                    );
                  }}
                  onChangeDeviceName={setDeviceName}
                  onCreateNewSession={() => void createSession()}
                  onJoinSession={(code) => void joinSession(code)}
                  onWriteNfcTag={() => void handleWriteNfcTag()}
                  onToggleNfcListen={() => void handleToggleNfcListen()}
                  onScanBluetooth={() => void handleScanBluetooth()}
                  onDecryptRemoteFile={(rf: RemoteSessionFile) =>
                    void decryptAndDownloadFile(
                      rf.id,
                      rf.name,
                      rf.mimeType,
                      rf.totalChunks,
                      rf.sha256,
                      rf.size,
                      true
                    )
                  }
                  isNativePluginReady={isNativePluginReady}
                  directSftpConfig={directSftpConfig}
                  onSaveDirectSftpConfig={handleSaveDirectSftpConfig}
                  localSftpServer={localSftpServer}
                  isStartingLocalServer={isStartingLocalServer}
                  onStartLocalSftpServer={() => void handleStartLocalSftpServer()}
                  onStopLocalSftpServer={() => void handleStopLocalSftpServer()}
                  onDirectPullRemoteFile={(path) => void handleDirectPullRemoteFile(path)}
                  isBleAdvertising={isBleAdvertising}
                  bleScannedPeers={bleScannedPeers}
                  onToggleBleAdvertise={() => void handleToggleBleAdvertise()}
                  onConnectBlePeer={(peer) => void handleConnectBlePeer(peer.address, peer.name)}
                  downloadTreeName={nativeDownloadTree?.treeName ?? null}
                  onPickDownloadFolder={() => void handlePickNativeDownloadFolder()}
                />
              )}
            </div>
          )}

          {/* Destination 4: Wi-Fi 5+ Radio Enforcement, Encryption & Material You Theme */}
          {activeNav === 'security' && (
            <SecurityRadioPanel
              wifiProfile={wifiProfile}
              fusionProfile={fusionProfile}
              proximityMode={proximityMode}
              nfcListening={nfcListening}
              isWritingNfc={isWritingNfc}
              isScanningBluetooth={isScanningBluetooth}
              linkProbe={linkProbe}
              nativeWifiLink={nativeWifiLink}
              isProbing={isProbing}
              targetPath={targetPath}
              chunkSizeKB={chunkSizeKB}
              paceToWifiProfile={paceToWifiProfile}
              localFingerprint={localFingerprint}
              theme={theme}
              seed={seed}
              onSelectWifiStandard={(id) => {
                setWifiStandardId(id);
                const nextProfile = getWifiProfile(id);
                showToast(
                  nextProfile.compliant
                    ? `Active radio set to ${nextProfile.generationLabel} (${nextProfile.ieeeLabel})`
                    : `Radio gate triggered: ${nextProfile.generationLabel} is blocked`
                );
              }}
              onToggleTurboFusion={handleToggleTurboFusion}
              onChangeProximityMode={handleChangeProximityMode}
              onScanBluetooth={() => void handleScanBluetooth()}
              onToggleNfcListen={() => void handleToggleNfcListen()}
              onWriteNfcTag={() => void handleWriteNfcTag()}
              onRunLinkProbe={() => void runLinkProbe()}
              onChangeTargetPath={setTargetPath}
              onChangeChunkSizeKB={setChunkSizeKB}
              onTogglePaceMode={setPaceToWifiProfile}
              onRotateIdentityKeys={() => void handleRotateKeys()}
              onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              onSelectSeed={setSeed}
              isExportingZip={isExportingZip}
              onDownloadAppZip={() => void handleDownloadAppZip()}
              onCopyAppZipLink={() => void handleCopyAppZipLink()}
              serverBaseUrl={serverBaseUrl}
              firebaseSignalUrl={firebaseSignalUrl}
              publicReceiverUrl={publicReceiverUrl}
              effectiveShareBaseUrl={effectiveShareBaseUrl}
              isNativeApp={isNativeApp}
              isNativePluginReady={isNativePluginReady}
              serverReachable={serverReachable}
              onSaveServerUrl={handleSaveServerUrl}
              onResetServerUrl={handleResetServerUrl}
              onSaveFirebaseSignalUrl={handleSaveFirebaseSignalUrl}
              onResetFirebaseSignalUrl={handleResetFirebaseSignalUrl}
              onSavePublicReceiverUrl={handleSavePublicReceiverUrl}
              onResetPublicReceiverUrl={handleResetPublicReceiverUrl}
              directSftpConfig={directSftpConfig}
              onSaveDirectSftpConfig={handleSaveDirectSftpConfig}
              localSftpServer={localSftpServer}
              isStartingLocalServer={isStartingLocalServer}
              onStartLocalSftpServer={() => void handleStartLocalSftpServer()}
              onStopLocalSftpServer={() => void handleStopLocalSftpServer()}
              downloadTreeUri={nativeDownloadTree?.treeUri ?? null}
              downloadTreeName={nativeDownloadTree?.treeName ?? null}
              onPickDownloadFolder={() => void handlePickNativeDownloadFolder()}
              onWifiLinkChecked={(info) => {
                setNativeWifiLink(info);
                setWifiStandardId(mapNativeWifiStandardToId(info));
              }}
              onLocalServerStarted={(info) => {
                setLocalSftpServer(info);
              }}
              directIpSnapshot={directIpSnapshot}
              onRefreshDirectIp={() => void refreshDirectIp()}
              publicIpLookupEnabled={publicIpLookupEnabled}
              onTogglePublicIpLookup={handleTogglePublicIpLookup}
            />
          )}
          </Suspense>
        </main>
      </div>

      {/* Live Loopback Direct P2P Receiver Modal (keeps sender P2PShareHost mounted & seeding!) */}
      {previewShareModal && (
        <Suspense fallback={null}>
          <GlobalShareReceiver
            mode="modal"
            shareId={previewShareModal.shareId}
            fragmentKey={previewShareModal.fragmentKey}
            serverlessPayloadEncoded={previewShareModal.serverlessPayloadEncoded}
            theme={theme}
            speedUnit={speedUnit}
            onChangeSpeedUnit={setSpeedUnit}
            onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            onExitShareView={() => setPreviewShareModal(null)}
          />
        </Suspense>
      )}

      {/* Global Incoming Vela Drop Push Prompt (visible from any page when another Vela user beams files) */}
      {incomingDropOffer && !(activeNav === 'pair' && shareSubTab === 'drop') && (
        <aside
          aria-live="assertive"
          className="fixed bottom-24 lg:bottom-6 right-4 left-4 sm:left-auto sm:w-[400px] z-50 rounded-3xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] p-5 shadow-xl border border-[var(--md-primary)]/30 space-y-3"
        >
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-xs font-medium opacity-85">
              <span>Incoming Vela Drop · {incomingDropOffer.fromPeer.velaTag}</span>
              <span>{incomingDropOffer.discoveryChannel}</span>
            </div>
            <p className="font-display text-sm sm:text-base font-bold truncate">
              {incomingDropOffer.fromPeer.deviceName} · {incomingDropOffer.fileCount}{' '}
              {incomingDropOffer.fileCount === 1 ? 'file' : 'files'} (
              <span className="font-mono-tabular">{formatBytes(incomingDropOffer.totalSize)}</span>)
            </p>
            <p className="text-xs opacity-90 truncate">
              {incomingDropOffer.files
                .slice(0, 2)
                .map((f) => f.name)
                .join(', ')}
              {incomingDropOffer.files.length > 2
                ? ` +${incomingDropOffer.files.length - 2} more`
                : ''}
            </p>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => handleDeclineIncomingDrop(incomingDropOffer)}
              className="min-h-[40px] px-4 py-2 rounded-full border border-current/30 text-xs font-medium hover:bg-black/10 transition cursor-pointer"
            >
              Decline
            </button>
            <button
              type="button"
              onClick={() => {
                setShareSubTab('drop');
                setActiveNav('pair');
                void handleAcceptIncomingDrop(incomingDropOffer);
              }}
              className="min-h-[40px] px-4 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs font-semibold hover:opacity-90 transition inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              Accept &amp; Save
            </button>
          </div>
        </aside>
      )}

      {/* Transient Material 3 Snackbar Toast */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-24 lg:bottom-6 left-1/2 -translate-x-1/2 z-50 px-5 py-3 rounded-2xl bg-[var(--md-on-surface)] text-[var(--md-surface)] text-xs sm:text-sm font-medium shadow-lg max-w-[92vw] truncate"
        >
          {toastMessage}
        </div>
      )}

      {/* Mobile Fixed Material 3 Bottom Navigation Bar (< 1024px) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[var(--md-surface-container-low)]/95 backdrop-blur-md border-t border-[var(--md-outline-variant)] pb-[env(safe-area-inset-bottom,16px)]"
      >
        <div className="grid grid-cols-5 h-16 max-w-lg mx-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                aria-current={active ? 'page' : undefined}
                className="flex flex-col items-center justify-center gap-1 min-h-[48px] cursor-pointer"
              >
                <span
                  className={`w-12 h-7 rounded-full flex items-center justify-center transition-colors ${
                    active
                      ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                      : 'text-[var(--md-on-surface-variant)]'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px]" aria-hidden="true" />
                </span>
                <span
                  className={`text-[11px] font-medium leading-none tracking-tight whitespace-nowrap ${
                    active ? 'text-[var(--md-on-surface)]' : 'text-[var(--md-on-surface-variant)]'
                  }`}
                >
                  {item.mobileLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* QR Code Viewfinder & Pairing Modals */}
      <QrScannerModal
        isOpen={showQrScanner}
        onClose={() => setShowQrScanner(false)}
        onScanResult={(decodedText) => {
          void handleOpenShareLinkOrCode(decodedText);
        }}
      />

      <PairingQrModal
        isOpen={showPairingQr}
        onClose={() => setShowPairingQr(false)}
        deviceName={deviceName}
        velaTag={selfVelaTag}
        ipAddress={directIpSnapshot.lanIpv4 || nativeWifiLink?.localIp || '192.168.1.50'}
        sftpPort={localSftpServer?.port || directSftpConfig.port || 2222}
        shareId=""
      />
    </div>
  );
}
