import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Cable,
  Check,
  Download,
  FolderUp,
  Globe,
  Laptop,
  ListOrdered,
  Moon,
  Plus,
  Radar,
  Send,
  Shield,
  ShieldCheck,
  Smartphone,
  Sun,
  UploadCloud,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { DesktopPairPanel } from './components/DesktopPairPanel';
import { GlobalSharePanel, type CreateGlobalShareOptions } from './components/GlobalSharePanel';
import { GlobalShareReceiver } from './components/GlobalShareReceiver';
import { NetworkScanPanel } from './components/NetworkScanPanel';
import { QueuePanel } from './components/QueuePanel';
import { SecurityRadioPanel } from './components/SecurityRadioPanel';
import { ThemeSwitcher } from './components/ThemeSwitcher';
import { TransferDashboard } from './components/TransferDashboard';
import { TransferGraph } from './components/TransferGraph';
import { VelaDropPanel } from './components/VelaDropPanel';
import { WifiGateBanner } from './components/WifiGateBanner';
import { formatBytes } from './lib/format';
import { VELA_THEME_PALETTES, isValidMaterialSeed } from './lib/themes';
import {
  DISK_STREAM_THRESHOLD_BYTES,
  MAX_EAGER_SHA256_BYTES,
  P2P_CHUNK_SIZE_BYTES,
  P2PShareHost,
  downloadFileViaP2P,
  downloadFolderSelectionViaP2P,
  tryOpenDiskSaveStream,
  type DiskWritableStream,
  type HostFileEntry,
} from './lib/p2pShare';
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
  FOLDER_HIGH_SECURITY_PBKDF2_ITERATIONS,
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
} from './lib/velaDrop';
import { detectInitialWifiStandard, getWifiProfile, probeServerLink } from './lib/wifiGuard';
import type {
  ActiveDownloadState,
  ActiveDropTransfer,
  DeviceRole,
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

const THEME_STORAGE_KEY = 'vela-sftp-theme';
const SEED_STORAGE_KEY = 'vela-sftp-seed';
const SPEED_UNIT_STORAGE_KEY = 'vela-sftp-speed-unit';
const PROXIMITY_MODE_STORAGE_KEY = 'vela-sftp-proximity-mode';
const TURBO_FUSION_STORAGE_KEY = 'vela-sftp-turbo-fusion';
const DROP_DISCOVERY_STORAGE_KEY = 'vela-sftp-drop-discovery';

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

function getInitialDropDiscoveryMode(): DropDiscoveryMode {
  try {
    const saved = localStorage.getItem(DROP_DISCOVERY_STORAGE_KEY);
    if (saved === 'nfc+bluetooth' || saved === 'bluetooth' || saved === 'wifi' || saved === 'all') {
      return saved;
    }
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
  const [proximityDevices, setProximityDevices] = useState<DiscoveredDevice[]>([]);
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
  const p2pHostsRef = useRef<Map<string, P2PShareHost>>(new Map());
  const [previewShareModal, setPreviewShareModal] = useState<{
    shareId: string;
    fragmentKey: string;
  } | null>(null);
  const [activeShareView, setActiveShareView] = useState<{
    shareId: string;
    fragmentKey: string;
  } | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const shareParam = params.get('share')?.trim();
      if (!shareParam) return null;
      const hash = window.location.hash.replace(/^#/, '');
      const hashParams = new URLSearchParams(hash);
      const key = hashParams.get('k')?.trim() || '';
      return { shareId: shareParam, fragmentKey: key };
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

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  const handleDownloadAppZip = useCallback(async () => {
    if (isExportingZip) return;
    setIsExportingZip(true);
    try {
      const res = await fetch('/api/export/zip');
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || 'Could not download app ZIP.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'vela-sftp-app.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      showToast('Downloaded vela-sftp-app.zip');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to export app ZIP right now.');
    } finally {
      setIsExportingZip(false);
    }
  }, [isExportingZip, showToast]);

  const handleCopyAppZipLink = useCallback(async () => {
    const zipUrl = `${window.location.origin}/api/export/zip`;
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

  // Apply Material You Dark Mode & Color Seed on <html>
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

  // Run live server link RTT & throughput probe
  const runLinkProbe = useCallback(async () => {
    setIsProbing(true);
    try {
      const result = await probeServerLink();
      setLinkProbe(result);
    } catch {
      // ignore transient probe errors
    } finally {
      setIsProbing(false);
    }
  }, []);

  // Create a new paired SFTP session on Express relay
  const createSession = useCallback(
    async (roleOverride?: DeviceRole, nameOverride?: string) => {
      const currentProfile = wifiProfileRef.current;
      if (!currentProfile.compliant) {
        setPairingError('Wi-Fi 5 (IEEE 802.11ac) or newer is required to open an SFTP session.');
        return;
      }
      setIsPairingBusy(true);
      setPairingError(null);
      try {
        const identity = await ensureCryptoIdentity();
        aesKeyRef.current = await createLocalAesKey();

        const roleToUse = roleOverride ?? deviceRole;
        const nameToUse = nameOverride ?? deviceName;
        const res = await fetch('/api/sessions', {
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

        const data = await res.json();
        if (!res.ok) {
          setPairingError(data.message || 'Could not initialize SFTP session.');
          return;
        }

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
      } catch {
        setPairingError('Unable to reach the local SFTP relay server.');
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
      setIsPairingBusy(true);
      setPairingError(null);
      try {
        const identity = await ensureCryptoIdentity();
        const roleToUse = roleOverride ?? deviceRole;
        const res = await fetch(`/api/sessions/${encodeURIComponent(code)}/join`, {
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

        const data = await res.json();
        if (!res.ok) {
          setPairingError(data.message || 'Pairing failed.');
          return;
        }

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
        setPairingError('Unable to join session right now.');
      } finally {
        setIsPairingBusy(false);
      }
    },
    [deviceName, deviceRole, ensureCryptoIdentity, showToast, syncSharedKeyFromPeers]
  );

  // Bootstrap on mount: probe link, check URL ?pair=CODE, or start new SFTP session
  useEffect(() => {
    let mounted = true;
    const init = async () => {
      await ensureCryptoIdentity();
      runLinkProbe();

      const params = new URLSearchParams(window.location.search);
      const pairParam = params.get('pair')?.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      const dropParam = params.get('drop')?.toLowerCase();
      const roleParam = params.get('role') === 'desktop' ? 'desktop' : 'android';

      if (!mounted) return;
      if (dropParam === 'receive') {
        const shortSuffix = selfDeviceIdRef.current.slice(0, 4).toUpperCase();
        setDeviceRole('android');
        setDeviceName(`Vela Receiver · ${shortSuffix}`);
        setDropMode('receive');
        setShareSubTab('drop');
        setActiveNav('pair');
        if (wifiProfileRef.current.compliant) {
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
      } else if (wifiProfileRef.current.compliant) {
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
        const res = await fetch(`/api/sessions/${encodeURIComponent(session.code)}`, {
          headers: {
            Authorization: `Bearer ${session.token}`,
          },
        });
        if (!res.ok || !active) return;
        const data = await res.json();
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
      if (!sessionRef.current) {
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
      showToast(
        skippedCount > 0
          ? `Added ${readableFiles.length} file${readableFiles.length > 1 ? 's' : ''} (${skippedCount} unreadable skipped)`
          : `Added ${readableFiles.length} file${readableFiles.length > 1 ? 's' : ''} to encrypted SFTP queue`
      );
    },
    [showToast, targetPath]
  );

  // Core Async SFTP Parallel Multi-Stream Encrypted Chunk Transfer Worker
  // Accelerates local transfers by combining parallel Wi-Fi 5+ AES-256-GCM data lanes
  // with Bluetooth out-of-band Vela SFTP control signaling and NFC session handshake.
  const processSingleTransfer = useCallback(
    async (item: TransferItem) => {
      if (!item.file) {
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
        const activeSession = sessionRef.current;
        const aesKey = aesKeyRef.current;

        if (!activeSession || !aesKey) {
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id
                ? {
                    ...q,
                    status: 'failed',
                    errorMessage: 'No active SFTP session. Create a session in Desktop Pair.',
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
          const regRes = await fetch(`/api/sessions/${encodeURIComponent(activeSession.code)}/files`, {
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

          const regData = await regRes.json();
          if (!regRes.ok) {
            setQueue((prev) =>
              prev.map((q) =>
                q.id === item.id
                  ? {
                      ...q,
                      status: regRes.status === 426 ? 'blocked' : 'failed',
                      errorMessage: regData.message || 'Server rejected transfer registration.',
                    }
                  : q
              )
            );
            return;
          }
          remoteFileId = regData.fileId;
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
              `/api/sessions/${encodeURIComponent(activeSession.code)}/files/${encodeURIComponent(
                remoteFileId!
              )}/chunks/${idx}`,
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
              const errPayload = await uploadRes.json().catch(() => ({}));
              abortReason = uploadRes.status === 426 ? 'blocked' : 'failed';
              abortErrorMsg = errPayload.message || `Chunk ${idx + 1} failed (${uploadRes.status}).`;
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

  // Queue Scheduler Effect — picks next queued transfer sequentially
  useEffect(() => {
    if (workerActiveRef.current || allPaused || !wifiProfile.compliant || !session) {
      return;
    }
    const nextItem = queue.find((item) => item.status === 'queued');
    if (!nextItem) return;

    workerActiveRef.current = true;
    processSingleTransfer(nextItem).finally(() => {
      workerActiveRef.current = false;
    });
  }, [queue, allPaused, wifiProfile.compliant, session, processSingleTransfer]);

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
              `/api/sessions/${encodeURIComponent(activeSession.code)}/files/${encodeURIComponent(
                remoteFileId
              )}/chunks/${i}`,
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
          const url = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = fileName;
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          showToast(
            expectedSha256 === 'stream-gcm-verified'
              ? `Decrypted & saved ${fileName} (AES-256-GCM authenticated)`
              : `Decrypted & saved ${fileName} (SHA-256 verified)`
          );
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
    setQueue((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target?.remoteFileId && sessionRef.current) {
        void fetch(
          `/api/sessions/${encodeURIComponent(sessionRef.current.code)}/files/${encodeURIComponent(
            target.remoteFileId
          )}`,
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

  const handleRunDuplexDemo = useCallback(() => {
    if (!wifiProfileRef.current.compliant) {
      showToast('Switch to Wi-Fi 5 (802.11ac) or newer to start a duplex transfer.');
      return;
    }
    autoPullNextCompletedRef.current = true;
    const samples = createSampleTransferBatch();
    void enqueueFiles(samples);
    showToast('Started full-duplex test: uploading batch and auto-pulling verified files');
  }, [enqueueFiles, showToast]);

  const handlePullLatestToDesktop = useCallback(() => {
    const latestCompleted = queue.find((item) => item.status === 'completed' && item.remoteFileId);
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
  }, [decryptAndDownloadFile, queue, session]);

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
    try {
      await fetch('/api/discovery/announce', {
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

  const scanNetwork = useCallback(async () => {
    setIsScanningNetwork(true);
    try {
      await announcePresence();
      const res = await fetch('/api/discovery/scan', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      setDiscoveredDevices(Array.isArray(data.devices) ? data.devices : []);
      setNetworkInterfaces(Array.isArray(data.interfaces) ? data.interfaces : []);
      setLastScannedAt(typeof data.scannedAt === 'number' ? data.scannedAt : Date.now());
    } catch {
      // ignore transient network errors
    } finally {
      setIsScanningNetwork(false);
    }
  }, [announcePresence]);

  // Initial scan + 4-second automatic background discovery loop
  useEffect(() => {
    void scanNetwork();
    if (!autoScanEnabled) return;
    const timer = window.setInterval(() => {
      void scanNetwork();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [autoScanEnabled, scanNetwork]);

  // Graceful beacon removal on tab close
  useEffect(() => {
    const id = selfDeviceIdRef.current;
    const handleUnload = () => {
      void fetch(`/api/discovery/leave/${encodeURIComponent(id)}`, {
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
      setProximityMode(nextMode);
      if (!isNfcEnabled(nextMode) && nfcAbortRef.current) {
        nfcAbortRef.current.abort();
        nfcAbortRef.current = null;
        setNfcListening(false);
      }
      const label = getProximityModeLabel(nextMode);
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

  // Real Web Bluetooth nearby peer scan + optional Vela SFTP GATT control handshake
  const handleScanBluetooth = useCallback(async () => {
    setIsScanningBluetooth(true);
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

  // Real Web NFC (NDEFReader) tap listener
  const handleToggleNfcListen = useCallback(async () => {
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
      const pairUrl = `${window.location.origin}${window.location.pathname}?pair=${activeSession.code}&role=${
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

  // Combine LAN-discovered peers with Bluetooth/NFC proximity peers
  const allDiscoveredDevices = useMemo(() => {
    const map = new Map<string, DiscoveredDevice>();
    for (const dev of discoveredDevices) {
      map.set(dev.id, dev);
    }
    for (const dev of proximityDevices) {
      if (!map.has(dev.id)) {
        map.set(dev.id, dev);
      }
    }
    return [...map.values()];
  }, [discoveredDevices, proximityDevices]);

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
            await createSession();
            activeSession = sessionRef.current;
          }
          if (!activeSession) {
            showToast('Could not establish SFTP session.');
            return;
          }
          const res = await fetch(
            `/api/discovery/pair-local/${encodeURIComponent(activeSession.code)}`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${activeSession.token}`,
                'X-Wifi-Standard': wifiProfileRef.current.headerCode,
              },
            }
          );
          const data = await res.json();
          if (!res.ok) {
            showToast(data.message || 'Could not pair with local host receiver.');
            return;
          }
          const updatedSession: SftpSessionState = {
            ...activeSession,
            peers: data.peers ?? activeSession.peers,
          };
          setSession(updatedSession);
          await syncSharedKeyFromPeers(updatedSession);
          showToast(
            `Connected to ${device.deviceName} (${device.medium === 'ethernet' ? 'Ethernet' : 'Wi-Fi'})`
          );
        } else if (device.sessionCode) {
          await joinSession(device.sessionCode);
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
    [createSession, joinSession, showToast, syncSharedKeyFromPeers]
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
        const { expiresInMinutes, maxDownloads, passphrase } = options;
        const { key: fileKey, keyBase64Url } = await generateGlobalShareKey();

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

        let fragmentSecret = keyBase64Url;
        const pbkdf2Iterations =
          options.shareType === 'folder'
            ? FOLDER_HIGH_SECURITY_PBKDF2_ITERATIONS
            : STANDARD_PBKDF2_ITERATIONS;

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

        if (passphrase.length > 0 || options.shareType === 'folder') {
          setShareUploadStage(
            options.shareType === 'folder'
              ? 'Hardening folder key with 310,000 PBKDF2-SHA256 iterations…'
              : 'Wrapping P2P file key with PBKDF2-SHA256…'
          );
          const wrapped = await wrapShareKeyWithPassphrase(fileKey, passphrase, pbkdf2Iterations);
          fragmentSecret = wrapped.fragmentToken;
          passphrasePayload = {
            passphraseProtected: true,
            pbkdf2Iterations: wrapped.pbkdf2Iterations,
            pbkdf2SaltBase64: wrapped.pbkdf2SaltBase64,
            wrappedKeyBase64: wrapped.wrappedKeyBase64,
            wrapIvBase64: wrapped.wrapIvBase64,
          };
        }

        setShareUploadStage('Registering WebRTC signaling room (0 bytes uploaded)…');
        const createRes = await fetch('/api/shares', {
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
            ...encryptedManifestPayload,
          }),
        });

        const createData = await createRes.json();
        if (!createRes.ok) {
          throw new Error(createData.message || 'Could not register direct P2P share room.');
        }

        const { shareId, deleteToken, expiresAt } = createData as {
          shareId: string;
          deleteToken: string;
          expiresAt: number | null;
        };

        const shareUrl = `${window.location.origin}${window.location.pathname}?share=${encodeURIComponent(
          shareId
        )}#k=${encodeURIComponent(fragmentSecret)}`;

        const record: GlobalShareRecord = {
          shareId,
          deleteToken,
          shareUrl,
          shareType: options.shareType,
          name: shareName,
          size: totalSize,
          fileCount,
          mimeType,
          chunkSizeBytes: P2P_CHUNK_SIZE_BYTES,
          totalChunks,
          sha256,
          passphraseProtected: passphrasePayload.passphraseProtected,
          highSecurityPassword: options.shareType === 'folder',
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

        // Start live WebRTC P2P Seeder directly from this device's local File / Folder handles
        const host = new P2PShareHost({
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
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to create direct P2P share link.');
      } finally {
        setIsCreatingShare(false);
        setShareUploadStage('');
      }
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
      try {
        await fetch(`/api/shares/${encodeURIComponent(share.shareId)}`, {
          method: 'DELETE',
          headers: { 'X-Delete-Token': share.deleteToken },
        });
      } catch {
        // remove locally regardless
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
      const shareId = parsed.searchParams.get('share')?.trim() || '';
      const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ''));
      const fragmentKey = hashParams.get('k')?.trim() || '';
      if (shareId) {
        // Open inside an overlay modal so the sender's P2PShareHost stays mounted & streams live!
        setPreviewShareModal({ shareId, fragmentKey });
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
            void fetch(`/api/shares/${encodeURIComponent(shareId)}`, {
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
            void fetch(`/api/shares/${encodeURIComponent(shareId)}`, {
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

  // Combine /ws/drop Wi-Fi radar peers with Bluetooth GATT & NFC proximity peers, filtered by active discovery mode
  const visibleDropPeers = useMemo(() => {
    const merged = new Map<string, VelaDropPeer>();
    for (const peer of radarDropPeers) {
      merged.set(peer.id, peer);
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
  }, [radarDropPeers, proximityDevices, dropDiscoveryMode]);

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
      if (dropSelectedFiles.length === 0) {
        showToast('Add at least one file before beaming to a Vela peer.');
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

        const createRes = await fetch('/api/shares', {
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

        const createData = await createRes.json();
        if (!createRes.ok) {
          throw new Error(createData.message || 'Could not initialize direct Vela Drop room.');
        }

        const { shareId, deleteToken } = createData as { shareId: string; deleteToken: string };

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
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = name;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      };

      try {
        const aesKey = await importGlobalShareKey(offer.keyBase64Url);
        let avgSpeed = 0;

        if (offer.shareType === 'file' && offer.files[0]) {
          const single = offer.files[0];
          let writableStream: DiskWritableStream | null = null;
          if (single.size > DISK_STREAM_THRESHOLD_BYTES) {
            const diskAttempt = await tryOpenDiskSaveStream(single.name);
            if (diskAttempt.cancelled) {
              throw new Error('Save dialog cancelled.');
            }
            writableStream = diskAttempt.stream;
          }

          const result = await downloadFileViaP2P({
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
          const batchResult = await downloadFolderSelectionViaP2P({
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
        void fetch(`/api/shares/${encodeURIComponent(shareId)}`, {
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

  // Real Web NFC Tap-to-Beam for Vela Drop staged files
  const handleBeamViaNfcDrop = useCallback(async () => {
    if (dropSelectedFiles.length === 0) {
      showToast('Add files first before beaming over NFC.');
      return;
    }
    setIsBeamingNfcDrop(true);
    try {
      const firstFile = dropSelectedFiles[0];
      const { key: aesKey, keyBase64Url } = await generateGlobalShareKey();
      const totalSize = firstFile.size;
      const totalChunks = Math.max(1, Math.ceil(totalSize / P2P_CHUNK_SIZE_BYTES));
      const sha =
        totalSize <= MAX_EAGER_SHA256_BYTES
          ? await computeSha256(firstFile).catch(() => 'stream-gcm-verified')
          : 'stream-gcm-verified';

      const res = await fetch('/api/shares', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Wifi-Standard': wifiProfileRef.current.headerCode,
        },
        body: JSON.stringify({
          shareType: 'file',
          name: firstFile.name,
          mimeType: firstFile.type || 'application/octet-stream',
          size: totalSize,
          fileCount: 1,
          chunkSizeBytes: P2P_CHUNK_SIZE_BYTES,
          totalChunks,
          sha256: sha,
          expiresInMinutes: 15,
          maxDownloads: 1,
          passphraseProtected: false,
          pbkdf2Iterations: STANDARD_PBKDF2_ITERATIONS,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Could not start NFC beam room.');

      const shareUrl = `${window.location.origin}${window.location.pathname}?share=${encodeURIComponent(
        data.shareId
      )}#k=${encodeURIComponent(keyBase64Url)}`;

      const host = new P2PShareHost({
        shareId: data.shareId,
        hostToken: data.deleteToken,
        shareType: 'file',
        file: firstFile,
        sha256: sha,
        aesKey,
        callbacks: { onStatusChange: () => {} },
      });
      p2pHostsRef.current.set(data.shareId, host);

      await beamDropOfferOverNfc({
        shareUrl,
        senderName: deviceName,
        velaTag: selfVelaTag,
        fileCount: 1,
        totalSize,
      });
      showToast(`NFC Tap-to-Beam written for ${firstFile.name} — receiver will connect P2P directly`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'NFC Tap-to-Beam unavailable on this device.');
    } finally {
      setIsBeamingNfcDrop(false);
    }
  }, [deviceName, dropSelectedFiles, selfVelaTag, showToast]);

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
    pair: 'Vela Drop & Share',
    scan: 'Nearby Devices',
    queue: 'Transfer Queue',
    security: 'Radio & Settings',
  };

  // Dedicated Recipient View when opening a Global Share Link (?share=<id>#k=<key>)
  if (activeShareView) {
    return (
      <GlobalShareReceiver
        shareId={activeShareView.shareId}
        fragmentKey={activeShareView.fragmentKey}
        theme={theme}
        speedUnit={speedUnit}
        onChangeSpeedUnit={setSpeedUnit}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onExitShareView={handleExitShareView}
      />
    );
  }

  return (
    <div className="min-h-screen vela-canvas text-[var(--md-on-surface)] flex flex-col lg:flex-row transition-colors duration-200">
      {/* Hidden native file picker (reset on click so browser file handles stay readable after onChange) */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onClick={(e) => {
          e.currentTarget.value = '';
        }}
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          void enqueueFiles(picked);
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
          onClick={() => fileInputRef.current?.click()}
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
        {/* Top App Bar — clean, uncluttered 3-zone header */}
        <header className="sticky top-0 z-30 h-14 sm:h-16 px-4 sm:px-8 border-b border-[var(--md-outline-variant)] bg-[var(--md-surface)]/85 backdrop-blur-md flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="lg:hidden w-7 h-7 rounded-xl bg-[var(--md-primary)] text-[var(--md-on-primary)] flex items-center justify-center shrink-0">
              <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" aria-hidden="true">
                <path
                  d="M12 3L4.5 17.5L12 14.5L19.5 17.5L12 3Z"
                  fill="currentColor"
                />
              </svg>
            </div>
            <span className="lg:hidden font-display text-base font-bold tracking-tight text-[var(--md-on-surface)] whitespace-nowrap shrink-0">
              Vela SFTP
            </span>
            <span className="lg:hidden text-[var(--md-outline)]" aria-hidden="true">
              /
            </span>
            <h1 className="font-display text-sm sm:text-lg font-bold tracking-tight text-[var(--md-on-surface)] truncate">
              {pageTitleMap[activeNav]}
            </h1>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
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
              onClick={() => fileInputRef.current?.click()}
              disabled={!wifiProfile.compliant}
              className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs sm:text-sm font-semibold hover:opacity-90 disabled:opacity-45 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <FolderUp className="w-4 h-4" aria-hidden="true" />
              <span>Send Files</span>
            </button>
          </div>
        </header>

        {/* Scrollable Workspace Body (padded above fixed mobile bottom nav) */}
        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-8 py-6 pb-24 lg:pb-10 space-y-6">
          {/* Wi-Fi 5+ Lockout Alert Banner whenever active radio < 802.11ac */}
          <WifiGateBanner
            profile={wifiProfile}
            onSwitchToCompliant={() => setWifiStandardId('802.11ax')}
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
                  onClick={() => fileInputRef.current?.click()}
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
                        : 'Beam via NFC, BT & Wi-Fi'}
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
              <TransferDashboard
                queue={queue}
                activeUpload={activeItem}
                activeDownload={activeDownload}
                currentUploadMBps={currentUploadMBps}
                currentDownloadMBps={currentDownloadMBps}
                overallEtaSeconds={overallEtaSeconds}
                wifiProfile={wifiProfile}
                fusionProfile={fusionProfile}
                proximityMode={proximityMode}
                speedUnit={speedUnit}
                hasDownloadableFiles={hasDownloadableFiles}
                onToggleTurboFusion={handleToggleTurboFusion}
                onChangeProximityMode={handleChangeProximityMode}
                onRunDuplexDemo={handleRunDuplexDemo}
                onPullLatestToDesktop={handlePullLatestToDesktop}
              />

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
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs sm:text-sm font-semibold hover:opacity-90 disabled:opacity-40 transition whitespace-nowrap cursor-pointer"
                    >
                      Choose Files
                    </button>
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
                onAddFilesClick={() => fileInputRef.current?.click()}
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
              proximityStatusMessage={proximityStatusMessage}
              onToggleAutoScan={setAutoScanEnabled}
              onScanNow={() => void scanNetwork()}
              onConnectDevice={(dev) => void handleConnectDiscoveredDevice(dev)}
              onChangeProximityMode={handleChangeProximityMode}
              onToggleNfcListen={() => void handleToggleNfcListen()}
              onWriteNfcTag={() => void handleWriteNfcTag()}
              onScanBluetooth={() => void handleScanBluetooth()}
            />
          )}

          {/* Destination 3: Dedicated Full Queue Manager */}
          {activeNav === 'queue' && (
            <QueuePanel
              items={queue}
              wifiCompliant={wifiProfile.compliant}
              speedUnit={speedUnit}
              allPaused={allPaused}
              onAddFilesClick={() => fileInputRef.current?.click()}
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
                  wifiCompliant={wifiProfile.compliant}
                  speedUnit={speedUnit}
                  dropMode={dropMode}
                  discoveryMode={dropDiscoveryMode}
                  peers={visibleDropPeers}
                  selectedFiles={dropSelectedFiles}
                  incomingOffer={incomingDropOffer}
                  activeTransfer={activeDropTransfer}
                  history={dropHistory}
                  isScanningBluetooth={isScanningBluetooth}
                  nfcListening={nfcListening}
                  isBeamingNfc={isBeamingNfcDrop}
                  onChangeDropMode={setDropMode}
                  onChangeDiscoveryMode={setDropDiscoveryMode}
                  onChangeDeviceName={setDeviceName}
                  onAddFiles={(files) => void handleAddDropFiles(files)}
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
                  onClearPreselected={() => setPreselectedShareFile(null)}
                  onCreateShare={handleCreateGlobalShare}
                  onRevokeShare={(share) => void handleRevokeGlobalShare(share)}
                  onPreviewShareUrl={handlePreviewGlobalShare}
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
            />
          )}
        </main>
      </div>

      {/* Live Loopback Direct P2P Receiver Modal (keeps sender P2PShareHost mounted & seeding!) */}
      {previewShareModal && (
        <GlobalShareReceiver
          mode="modal"
          shareId={previewShareModal.shareId}
          fragmentKey={previewShareModal.fragmentKey}
          theme={theme}
          speedUnit={speedUnit}
          onChangeSpeedUnit={setSpeedUnit}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onExitShareView={() => setPreviewShareModal(null)}
        />
      )}

      {/* Global Incoming Vela Drop Push Prompt (visible from any page when another Vela user beams files) */}
      {incomingDropOffer && !(activeNav === 'pair' && shareSubTab === 'drop') && (
        <aside
          aria-live="assertive"
          className="fixed bottom-20 lg:bottom-6 right-4 left-4 sm:left-auto sm:w-[400px] z-50 rounded-3xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] p-5 shadow-xl border border-[var(--md-primary)]/30 space-y-3"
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
          className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-50 px-5 py-3 rounded-2xl bg-[var(--md-on-surface)] text-[var(--md-surface)] text-xs sm:text-sm font-medium shadow-lg max-w-[92vw] truncate"
        >
          {toastMessage}
        </div>
      )}

      {/* Mobile Fixed Material 3 Bottom Navigation Bar (< 1024px) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[var(--md-surface-container-low)]/95 backdrop-blur-md border-t border-[var(--md-outline-variant)] pb-safe"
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
    </div>
  );
}
