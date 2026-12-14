import React from 'react';
import {
  Activity,
  Bluetooth,
  Cable,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FolderOpen,
  KeyRound,
  Moon,
  Nfc,
  Package,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import { formatClock } from '../lib/format';
import { isBluetoothEnabled, isNfcEnabled } from '../lib/proximityRadio';
import {
  getActiveSignalingMode,
  getDefaultPublicReceiverUrl,
  getEnvDefaultServerUrl,
  isLocalhostUrl,
  getSavedTurnServerConfig,
  saveTurnServerConfig,
  type TurnServerConfig,
} from '../lib/serverConfig';
import { VELA_THEME_PALETTES } from '../lib/themes';
import { WIFI_RADIO_PROFILES } from '../lib/wifiGuard';
import type { LocalSftpServerInfo, WifiLinkInfo } from '../native/velaNative';
import type {
  DirectSftpConfig,
  LinkProbeResult,
  MaterialSeed,
  MultiRadioFusionProfile,
  ProximityMode,
  WifiRadioProfile,
  WifiStandardId,
} from '../types/transfer';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { DirectIpModeCard } from './DirectIpModeCard';
import { INITIAL_DIRECT_IP_SNAPSHOT, type DirectIpSnapshot } from '../lib/directIp';

interface SecurityRadioPanelProps {
  wifiProfile: WifiRadioProfile;
  fusionProfile: MultiRadioFusionProfile;
  proximityMode: ProximityMode;
  nfcListening: boolean;
  isWritingNfc: boolean;
  isScanningBluetooth: boolean;
  linkProbe: LinkProbeResult | null;
  nativeWifiLink: WifiLinkInfo | null;
  isProbing: boolean;
  targetPath: string;
  chunkSizeKB: number;
  paceToWifiProfile: boolean;
  localFingerprint: string;
  theme: 'light' | 'dark';
  seed: MaterialSeed;
  onSelectWifiStandard: (id: WifiStandardId) => void;
  onToggleTurboFusion: (enabled: boolean) => void;
  onChangeProximityMode: (mode: ProximityMode) => void;
  onScanBluetooth: () => void;
  onToggleNfcListen: () => void;
  onWriteNfcTag: () => void;
  onRunLinkProbe: () => void;
  onChangeTargetPath: (path: string) => void;
  onChangeChunkSizeKB: (kb: number) => void;
  onTogglePaceMode: (paced: boolean) => void;
  onRotateIdentityKeys: () => void;
  onToggleTheme: () => void;
  onSelectSeed: (seed: MaterialSeed) => void;
  isExportingZip: boolean;
  onDownloadAppZip: () => void;
  onCopyAppZipLink: () => void;
  serverBaseUrl: string;
  firebaseSignalUrl?: string;
  publicReceiverUrl: string;
  effectiveShareBaseUrl: string;
  isNativeApp: boolean;
  isNativePluginReady: boolean;
  serverReachable: boolean | null;
  onSaveServerUrl: (url: string) => void;
  onResetServerUrl: () => void;
  onSaveFirebaseSignalUrl?: (url: string) => void;
  onResetFirebaseSignalUrl?: () => void;
  onSavePublicReceiverUrl: (url: string) => void;
  onResetPublicReceiverUrl: () => void;
  directSftpConfig: DirectSftpConfig;
  onSaveDirectSftpConfig: (config: DirectSftpConfig) => void;
  localSftpServer: LocalSftpServerInfo | null;
  isStartingLocalServer: boolean;
  onStartLocalSftpServer: () => void;
  onStopLocalSftpServer: () => void;
  downloadTreeUri?: string | null;
  downloadTreeName?: string | null;
  onPickDownloadFolder?: () => void;
  onWifiLinkChecked?: (info: WifiLinkInfo) => void;
  onLocalServerStarted?: (info: LocalSftpServerInfo) => void;
  directIpSnapshot?: DirectIpSnapshot;
  onRefreshDirectIp?: () => void;
  publicIpLookupEnabled: boolean;
  onTogglePublicIpLookup: (enabled: boolean) => void;
}


export const SecurityRadioPanel: React.FC<SecurityRadioPanelProps> = ({
  wifiProfile,
  fusionProfile,
  proximityMode,
  nfcListening,
  isWritingNfc,
  isScanningBluetooth,
  linkProbe,
  nativeWifiLink,
  isProbing,
  targetPath,
  chunkSizeKB,
  paceToWifiProfile,
  localFingerprint,
  theme,
  seed,
  onSelectWifiStandard,
  onToggleTurboFusion,
  onChangeProximityMode,
  onScanBluetooth,
  onToggleNfcListen,
  onWriteNfcTag,
  onRunLinkProbe,
  onChangeTargetPath,
  onChangeChunkSizeKB,
  onTogglePaceMode,
  onRotateIdentityKeys,
  onToggleTheme,
  onSelectSeed,
  isExportingZip,
  onDownloadAppZip,
  onCopyAppZipLink,
  serverBaseUrl,
  firebaseSignalUrl = '',
  publicReceiverUrl,
  effectiveShareBaseUrl,
  isNativeApp,
  isNativePluginReady,
  serverReachable,
  onSaveServerUrl,
  onResetServerUrl,
  onSaveFirebaseSignalUrl,
  onResetFirebaseSignalUrl,
  onSavePublicReceiverUrl,
  onResetPublicReceiverUrl,
  directSftpConfig,
  onSaveDirectSftpConfig,
  localSftpServer,
  isStartingLocalServer,
  onStartLocalSftpServer,
  onStopLocalSftpServer,
  downloadTreeUri = null,
  downloadTreeName = null,
  onPickDownloadFolder,
  onWifiLinkChecked,
  onLocalServerStarted,
  directIpSnapshot,
  onRefreshDirectIp,
  publicIpLookupEnabled,
  onTogglePublicIpLookup,
}) => {
  const [serverDraft, setServerDraft] = React.useState(serverBaseUrl);
  const [firebaseDraft, setFirebaseDraft] = React.useState(firebaseSignalUrl);
  const [receiverDraft, setReceiverDraft] = React.useState(publicReceiverUrl);
  const [sftpDraft, setSftpDraft] = React.useState<DirectSftpConfig>(directSftpConfig);
  const [turnDraft, setTurnDraft] = React.useState<TurnServerConfig>(getSavedTurnServerConfig);
  const [turnMessage, setTurnMessage] = React.useState('');
  const [copiedServerDetails, setCopiedServerDetails] = React.useState(false);

  React.useEffect(() => {
    setServerDraft(serverBaseUrl);
  }, [serverBaseUrl]);

  React.useEffect(() => {
    setFirebaseDraft(firebaseSignalUrl);
  }, [firebaseSignalUrl]);

  React.useEffect(() => {
    setReceiverDraft(publicReceiverUrl);
  }, [publicReceiverUrl]);

  React.useEffect(() => {
    setSftpDraft(directSftpConfig);
  }, [directSftpConfig]);

  const btEnabled = isBluetoothEnabled(proximityMode);
  const nfcEnabled = isNativePluginReady && isNfcEnabled(proximityMode);
  const proximityModeOptions = isNativePluginReady
    ? [
        { id: 'nfc+bluetooth', label: 'NFC + Bluetooth (6×)' },
        { id: 'bluetooth', label: 'Bluetooth Only (4×)' },
        { id: 'nfc', label: 'NFC Only (4×)' },
      ] as const
    : [{ id: 'bluetooth', label: 'Bluetooth Only (4×)' }] as const;
  const envDefaultServerUrl = getEnvDefaultServerUrl();
  const defaultPublicReceiverUrl = getDefaultPublicReceiverUrl();
  const resolvedHttpPort = React.useMemo(() => {
    try {
      if (serverBaseUrl) {
        const p = Number(new URL(serverBaseUrl).port);
        if (Number.isFinite(p) && p > 0) return p;
      }
    } catch {
      // ignore URL parse
    }
    return 8080;
  }, [serverBaseUrl]);

  const handleCopyServerDetails = async (info: LocalSftpServerInfo) => {
    const ip = info.hostIp || info.host;
    const token = info.authToken || info.password || '';
    const uri = `sftp://${info.username}@${ip}:${info.port} (Token: ${token})`;
    try {
      await navigator.clipboard.writeText(uri);
      setCopiedServerDetails(true);
      setTimeout(() => setCopiedServerDetails(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="space-y-6">
      {/* Direct Native SFTP & Local Android SSHD Server (No Relay Required) */}
      {isNativePluginReady && (
        <section className="m3-surface rounded-3xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[var(--md-outline-variant)] min-w-0">
            <div className="flex items-start gap-3.5 min-w-0 flex-1">
              <div className="w-11 h-11 rounded-2xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] flex items-center justify-center shrink-0">
                <ShieldCheck className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-base sm:text-lg font-semibold text-[var(--md-on-surface)] tracking-tight">
                  Direct Native SFTP &amp; Receive Mode (Zero-Relay)
                </h2>
                <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-0.5 leading-relaxed">
                  Send directly via Apache MINA SSHD (`SshClient`) to Desktop SFTP clients or Android Vela peers, or toggle Receive Mode (`SshServer`) inside the foreground service — no Node.js relay required.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0 self-start max-w-full min-w-0">
              {onPickDownloadFolder && (
                <button
                  type="button"
                  onClick={onPickDownloadFolder}
                  title={downloadTreeName ? `SAF: ${downloadTreeName}` : 'Choose Receive Folder'}
                  className="max-w-full min-w-0 overflow-hidden min-h-[42px] px-3.5 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-[var(--md-primary)] shrink-0" aria-hidden="true" />
                  <span className="min-w-0 truncate break-all">
                    {downloadTreeName ? `SAF: ${downloadTreeName}` : 'Choose Receive Folder'}
                  </span>
                </button>
              )}

              <button
                type="button"
                role="switch"
                aria-checked={Boolean(localSftpServer?.running)}
                disabled={isStartingLocalServer}
                onClick={localSftpServer?.running ? onStopLocalSftpServer : onStartLocalSftpServer}
                className={`min-h-[42px] px-4 py-2 rounded-full text-xs font-semibold hover:opacity-90 disabled:opacity-50 transition whitespace-nowrap inline-flex items-center gap-2 cursor-pointer ${
                  localSftpServer?.running
                    ? 'bg-[var(--md-error-container)] text-[var(--md-on-error-container)]'
                    : 'bg-[var(--md-primary)] text-[var(--md-on-primary)]'
                }`}
              >
                <Server className="w-3.5 h-3.5" aria-hidden="true" />
                {isStartingLocalServer
                  ? 'Starting Receive Mode…'
                  : localSftpServer?.running
                    ? 'Receive Mode: ON (Stop)'
                    : 'Receive Mode (Start SFTP Server)'}
              </button>
            </div>
          </div>

          {localSftpServer?.running && (
            <div className="rounded-2xl p-4 bg-[var(--md-primary-container)]/40 border border-[var(--md-primary)]/25 space-y-1.5 text-xs min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                <div className="font-semibold text-[var(--md-on-surface)] min-w-0 break-all">
                  Receive Mode Active:{' '}
                  <span className="font-mono-tabular">
                    sftp://{localSftpServer.username}@{localSftpServer.hostIp || localSftpServer.host}:{localSftpServer.port}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyServerDetails(localSftpServer)}
                  className="min-h-[30px] px-3 py-1 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-[11px] font-medium text-[var(--md-on-surface)] inline-flex items-center gap-1 hover:bg-[var(--md-surface-container-low)] transition shrink-0 cursor-pointer"
                >
                  {copiedServerDetails ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  {copiedServerDetails ? 'Copied' : 'Copy SFTP URI'}
                </button>
              </div>
              <div className="font-mono-tabular text-[var(--md-on-surface-variant)] break-all">
                Auth Token:{' '}
                <span className="text-[var(--md-on-surface)] font-semibold">
                  {localSftpServer.authToken || localSftpServer.password || '(ephemeral)'}
                </span>{' '}
                · Root: {downloadTreeName ? `SAF (${downloadTreeName})` : localSftpServer.rootDirectory}
              </div>
              {localSftpServer.fingerprint && (
                <div className="font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)] truncate">
                  Host Key: {localSftpServer.fingerprint}
                </div>
              )}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSaveDirectSftpConfig({ ...sftpDraft, enabled: true });
            }}
            className="space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
              <input
                type="text"
                value={sftpDraft.host}
                onChange={(e) => setSftpDraft((d) => ({ ...d, host: e.target.value }))}
                placeholder="Desktop / Peer SFTP Host IP"
                aria-label="Target SFTP Host"
                className="lg:col-span-2 min-h-[44px] px-3.5 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] font-mono-tabular text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
              />
              <input
                type="number"
                min={1}
                max={65535}
                value={sftpDraft.port}
                onChange={(e) =>
                  setSftpDraft((d) => ({ ...d, port: Number(e.target.value) || 2222 }))
                }
                placeholder="Port (2222)"
                aria-label="Target SFTP Port"
                className="min-h-[44px] px-3.5 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] font-mono-tabular text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
              />
              <input
                type="text"
                value={sftpDraft.username}
                onChange={(e) => setSftpDraft((d) => ({ ...d, username: e.target.value }))}
                placeholder="Username"
                aria-label="SFTP Username"
                className="min-h-[44px] px-3.5 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] font-mono-tabular text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
              />
              <input
                type="password"
                value={sftpDraft.password}
                onChange={(e) => setSftpDraft((d) => ({ ...d, password: e.target.value }))}
                placeholder="Auth Token / Password / Key"
                aria-label="SFTP Password or Key"
                className="min-h-[44px] px-3.5 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] font-mono-tabular text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
              />
              <input
                type="text"
                value={sftpDraft.remoteDir}
                onChange={(e) => setSftpDraft((d) => ({ ...d, remoteDir: e.target.value }))}
                placeholder="/VelaDrops"
                aria-label="Remote Target Directory"
                className="min-h-[44px] px-3.5 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] font-mono-tabular text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--md-on-surface)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={sftpDraft.strictWifi5Plus}
                  onChange={(e) =>
                    setSftpDraft((d) => ({ ...d, strictWifi5Plus: e.target.checked }))
                  }
                  className="rounded accent-[var(--md-primary)]"
                />
                Enforce Strict Wi-Fi 5+ (reject 2.4 GHz &amp; legacy links)
              </label>

              <div className="flex flex-wrap items-center gap-2">
                {localSftpServer?.running && (
                  <button
                    type="button"
                    onClick={() => {
                      const loopback: DirectSftpConfig = {
                        enabled: true,
                        host: '127.0.0.1',
                        port: localSftpServer.port,
                        username: localSftpServer.username,
                        password: localSftpServer.authToken || localSftpServer.password || '',
                        remoteDir: '/VelaDrops',
                        strictWifi5Plus: sftpDraft.strictWifi5Plus,
                      };
                      setSftpDraft(loopback);
                      onSaveDirectSftpConfig(loopback);
                    }}
                    className="min-h-[40px] px-3.5 py-1.5 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition cursor-pointer"
                  >
                    Use Local Server Loopback
                  </button>
                )}
                <button
                  type="submit"
                  className="min-h-[40px] px-4 py-1.5 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs font-semibold hover:opacity-90 transition cursor-pointer"
                >
                  Save &amp; Enable Direct SFTP
                </button>
              </div>
            </div>
          </form>
        </section>
      )}

      {/* Built-in Self-Test & SFTP Diagnostics Panel */}
      <DiagnosticsPanel
        isNativePluginReady={isNativePluginReady}
        directSftpConfig={directSftpConfig}
        localSftpServer={localSftpServer}
        downloadTreeUri={downloadTreeUri}
        onWifiLinkChecked={onWifiLinkChecked}
        onLocalServerStarted={onLocalServerStarted}
      />

      {/* Optional Vela Relay & Signaling Server Configuration */}
      <section className="m3-surface rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[var(--md-outline-variant)]">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-2xl bg-[var(--md-tertiary-container)] text-[var(--md-on-tertiary-container)] flex items-center justify-center shrink-0">
              <Server className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-semibold text-[var(--md-on-surface)] tracking-tight">
                Signaling Relay URL
              </h2>
              <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-0.5 leading-relaxed">
                {isNativeApp
                  ? 'Stored locally on-device (or defaulted from VITE_API_BASE_URL). Required for short password-protected share links and internet signaling.'
                  : 'Defaults to this page’s origin (or VITE_API_BASE_URL). Set a Vela server URL to enable automatic WebRTC signaling for short share links.'}
              </p>
              {envDefaultServerUrl && (
                <p className="text-[11px] font-mono-tabular text-[var(--md-on-surface-variant)] mt-1">
                  Build default (VITE_API_BASE_URL): {envDefaultServerUrl}
                </p>
              )}
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold self-start shrink-0 ${
              serverReachable === true
                ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                : isNativePluginReady && !serverBaseUrl
                  ? 'bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)]'
                  : serverReachable === false
                    ? 'bg-[var(--md-error-container)] text-[var(--md-on-error-container)]'
                    : 'bg-[var(--md-surface-container)] text-[var(--md-on-surface-variant)]'
            }`}
          >
            {serverReachable === true
              ? 'Relay Reachable'
              : isNativePluginReady && !serverBaseUrl
                ? 'Direct Native Mode'
                : serverReachable === false
                  ? 'Relay Offline'
                  : 'Checking…'}
          </span>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSaveServerUrl(serverDraft);
          }}
          className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
        >
          <input
            type="url"
            inputMode="url"
            value={serverDraft}
            onChange={(e) => setServerDraft(e.target.value)}
            placeholder="Optional: http://192.168.1.50:3000"
            aria-label="Signaling Relay URL"
            className="flex-1 min-w-0 min-h-[44px] px-4 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] font-mono-tabular text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
          />
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="submit"
              className="min-h-[44px] px-4 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs sm:text-sm font-semibold hover:opacity-90 transition whitespace-nowrap cursor-pointer"
            >
              Save Relay URL
            </button>
            {serverBaseUrl && (
              <button
                type="button"
                onClick={onResetServerUrl}
                className="min-h-[44px] px-4 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs sm:text-sm font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition whitespace-nowrap cursor-pointer"
              >
                Use Direct Mode
              </button>
            )}
          </div>
        </form>

        {onSaveFirebaseSignalUrl && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSaveFirebaseSignalUrl(firebaseDraft);
            }}
            className="pt-3 border-t border-[var(--md-outline-variant)] space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[var(--md-on-surface)]">
                  Firebase Realtime Database Signaling Fallback
                </h3>
                <p className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
                  Free serverless internet signaling channel when no Node relay server is running. Used automatically by Android and GitHub Pages.
                </p>
              </div>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--md-surface-container)] text-[11px] font-semibold text-[var(--md-on-surface-variant)]">
                Mode: {getActiveSignalingMode()}
              </span>
            </div>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              <input
                type="url"
                inputMode="url"
                value={firebaseDraft}
                onChange={(e) => setFirebaseDraft(e.target.value)}
                placeholder="https://your-project-default-rtdb.firebaseio.com"
                aria-label="Firebase Realtime Database Signaling URL"
                className="flex-1 min-w-0 min-h-[44px] px-4 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] font-mono-tabular text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
              />
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="submit"
                  className="min-h-[44px] px-4 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs sm:text-sm font-semibold hover:opacity-90 transition whitespace-nowrap cursor-pointer"
                >
                  Save Firebase URL
                </button>
                {firebaseSignalUrl && onResetFirebaseSignalUrl && (
                  <button
                    type="button"
                    onClick={onResetFirebaseSignalUrl}
                    className="min-h-[44px] px-4 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs sm:text-sm font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition whitespace-nowrap cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          </form>
        )}

        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (
              turnDraft.urls &&
              (!/^(turns?):[^\s]+$/i.test(turnDraft.urls.trim()) ||
                !turnDraft.username.trim() ||
                !turnDraft.credential)
            ) {
              setTurnMessage('Enter a valid turn: / turns: URL, username, and credential.');
              return;
            }
            const saved = saveTurnServerConfig(turnDraft);
            setTurnDraft(saved);
            setTurnMessage(saved.urls ? 'TURN server saved on this device.' : 'TURN server cleared.');
          }}
          className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-4 border-t border-[var(--md-outline-variant)]"
        >
          <div className="sm:col-span-2">
            <h3 className="text-sm font-semibold text-[var(--md-on-surface)]">Optional TURN Server</h3>
            <p className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
              Adds a configurable relay candidate when direct STUN connectivity is blocked. Credentials stay in local device storage.
            </p>
          </div>
          <input
            type="text"
            value={turnDraft.urls}
            onChange={(event) => setTurnDraft((current) => ({ ...current, urls: event.target.value }))}
            placeholder="turn:turn.example.com:3478"
            aria-label="TURN server URL"
            className="min-h-[44px] px-4 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] font-mono-tabular text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
          />
          <input
            type="text"
            value={turnDraft.username}
            onChange={(event) => setTurnDraft((current) => ({ ...current, username: event.target.value }))}
            placeholder="TURN username"
            aria-label="TURN username"
            autoComplete="username"
            className="min-h-[44px] px-4 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
          />
          <input
            type="password"
            value={turnDraft.credential}
            onChange={(event) => setTurnDraft((current) => ({ ...current, credential: event.target.value }))}
            placeholder="TURN credential"
            aria-label="TURN credential"
            autoComplete="new-password"
            className="min-h-[44px] px-4 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="min-h-[44px] px-4 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs font-semibold cursor-pointer"
            >
              Save TURN
            </button>
            <button
              type="button"
              onClick={() => {
                const cleared = { urls: '', username: '', credential: '' };
                setTurnDraft(cleared);
                setTurnMessage(saveTurnServerConfig(cleared).urls ? 'Unable to clear TURN settings.' : 'TURN server cleared.');
              }}
              className="min-h-[44px] px-4 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] cursor-pointer"
            >
              Clear
            </button>
          </div>
          {turnMessage && (
            <p className="sm:col-span-2 text-xs text-[var(--md-on-surface-variant)]" role="status">
              {turnMessage}
            </p>
          )}
        </form>

        {/* Public Web Receiver URL (for Shareable Links generated on Android/Capacitor) */}
        <div className="pt-4 border-t border-[var(--md-outline-variant)] space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-[var(--md-on-surface)]">
                Public Web Receiver URL
              </h3>
              <p className="text-xs text-[var(--md-on-surface-variant)] mt-0.5 leading-relaxed">
                Base domain embedded into outgoing Web P2P, QR, and Drop receiver links so other phones and PCs never receive an unreachable <span className="font-mono-tabular">https://localhost</span> URL.
              </p>
              <p className="text-[11px] font-mono-tabular text-[var(--md-on-surface-variant)] mt-1 break-all">
                Active Share Base:{' '}
                <span className="text-[var(--md-on-surface)] font-semibold">
                  {effectiveShareBaseUrl}
                </span>
              </p>
            </div>
            {isLocalhostUrl(effectiveShareBaseUrl) && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--md-error-container)] text-[var(--md-on-error-container)] text-[11px] font-semibold self-start shrink-0">
                Localhost Override
              </span>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSavePublicReceiverUrl(receiverDraft);
            }}
            className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
          >
            <input
              type="url"
              inputMode="url"
              value={receiverDraft}
              onChange={(e) => setReceiverDraft(e.target.value)}
              placeholder={`Default: ${defaultPublicReceiverUrl}`}
              aria-label="Public Web Receiver URL"
              className="flex-1 min-w-0 min-h-[44px] px-4 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] font-mono-tabular text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
            />
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="submit"
                className="min-h-[44px] px-4 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs sm:text-sm font-semibold hover:opacity-90 transition whitespace-nowrap cursor-pointer"
              >
                Save Receiver URL
              </button>
              {publicReceiverUrl && (
                <button
                  type="button"
                  onClick={onResetPublicReceiverUrl}
                  className="min-h-[44px] px-4 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs sm:text-sm font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition whitespace-nowrap cursor-pointer"
                >
                  Reset to Default
                </button>
              )}
            </div>
          </form>
        </div>
      </section>

      {/* Direct IP / Router Port Mode */}
      {onRefreshDirectIp && (
        <DirectIpModeCard
          snapshot={directIpSnapshot ?? INITIAL_DIRECT_IP_SNAPSHOT}
          onRefresh={onRefreshDirectIp}
          publicIpLookupEnabled={publicIpLookupEnabled}
          onTogglePublicIpLookup={onTogglePublicIpLookup}
          defaultSftpPort={localSftpServer?.port || directSftpConfig.port || 2222}
          defaultHttpPort={resolvedHttpPort}
          defaultUsername={localSftpServer?.username || directSftpConfig.username || 'vela'}
          localSftpRunning={Boolean(localSftpServer?.running)}
          variant="surface"
        />
      )}

      {/* Wi-Fi 5+ Transfer Policy */}
      <section className="m3-surface rounded-3xl p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[var(--md-outline-variant)]">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-[var(--md-on-surface)] tracking-tight">
              Wi-Fi 5+ Transfer Policy
            </h2>
            <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-0.5">
              Requires IEEE 802.11ac (Wi-Fi 5) or newer.
              {nativeWifiLink
                ? ` Hardware link: ${nativeWifiLink.wifiStandard} · ${
                    nativeWifiLink.frequencyMhz > 0 ? `${nativeWifiLink.frequencyMhz} MHz` : 'Wired/Unknown band'
                  } · ${nativeWifiLink.linkSpeedMbps} Mbps${
                    nativeWifiLink.localIp ? ` · IP ${nativeWifiLink.localIp}` : ''
                  }.`
                : isNativePluginReady
                  ? ' Native hardware details are not currently available.'
                  : ' Browser profile is an estimate based on available network hints; it does not verify the actual Wi-Fi standard.'}
            </p>
          </div>

          <button
            type="button"
            onClick={onRunLinkProbe}
            disabled={isProbing}
            className="min-h-[44px] px-4 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs sm:text-sm font-medium hover:opacity-90 disabled:opacity-50 transition inline-flex items-center gap-2 whitespace-nowrap self-start cursor-pointer"
          >
            <Activity className={`w-4 h-4 ${isProbing ? 'animate-spin' : ''}`} />
            {isProbing ? 'Probing Link…' : 'Probe Live Link'}
          </button>
        </div>

        {/* Live Link Measurement Row */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-4 border-b border-[var(--md-outline-variant)]">
          <div>
            <div className="text-xs text-[var(--md-on-surface-variant)]">Gate Status</div>
            <div
              className={`text-sm font-semibold mt-0.5 inline-flex items-center gap-1.5 ${
                wifiProfile.compliant ? 'text-[var(--md-success)]' : 'text-[var(--md-error)]'
              }`}
            >
              {wifiProfile.compliant ? (
                <CheckCircle2 className="w-4 h-4" />
              ) : (
                <ShieldAlert className="w-4 h-4" />
              )}
              {wifiProfile.compliant
                ? isNativePluginReady
                  ? 'Allowed (profile)'
                  : 'Allowed (estimated)'
                : 'Blocked (profile)'}
            </div>
          </div>
          <div>
            <div className="text-xs text-[var(--md-on-surface-variant)]">Measured RTT</div>
            <div className="font-mono-tabular text-sm font-semibold text-[var(--md-on-surface)] mt-0.5">
              {linkProbe ? `${linkProbe.rttMs} ms` : '—'}
            </div>
          </div>
          <div>
            <div className="text-xs text-[var(--md-on-surface-variant)]">Probe Downlink</div>
            <div className="font-mono-tabular text-sm font-semibold text-[var(--md-on-surface)] mt-0.5">
              {linkProbe ? `${linkProbe.measuredMBps} MB/s` : '—'}
            </div>
          </div>
          <div>
            <div className="text-xs text-[var(--md-on-surface-variant)]">Last Probed</div>
            <div className="font-mono-tabular text-sm font-semibold text-[var(--md-on-surface)] mt-0.5">
              {linkProbe ? formatClock(linkProbe.checkedAt) : 'Not probed'}
            </div>
          </div>
        </div>

        {/* Radio Profile Selector */}
        <div className="pt-5">
          <div className="text-xs font-medium text-[var(--md-on-surface-variant)] mb-3">
            Select a profile to evaluate the transfer policy. Browser selections are estimates,
            not hardware verification.
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {WIFI_RADIO_PROFILES.map((profile) => {
              const selected = profile.id === wifiProfile.id;
              return (
                <button
                  key={profile.id}
                  type="button"
                  onClick={() => {
                    if (typeof (window as any).VelaNative !== 'undefined' && typeof (window as any).VelaNative.openWifiSelector === 'function') {
                      (window as any).VelaNative.openWifiSelector();
                    }
                    onSelectWifiStandard(profile.id);
                  }}
                  aria-pressed={selected}
                  className={`min-h-[68px] text-left p-3.5 rounded-2xl border transition cursor-pointer ${
                    selected
                      ? profile.compliant
                        ? 'bg-[var(--md-primary-container)] border-[var(--md-primary)] text-[var(--md-on-primary-container)]'
                        : 'bg-[var(--md-error-container)] border-[var(--md-error)] text-[var(--md-on-error-container)]'
                      : 'bg-[var(--md-surface-container-low)] border-[var(--md-outline-variant)] text-[var(--md-on-surface)] hover:border-[var(--md-outline)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold inline-flex items-center gap-1.5">
                      {profile.medium === 'ethernet' ? (
                        <Cable className="w-4 h-4 shrink-0" />
                      ) : profile.compliant ? (
                        <Wifi className="w-4 h-4 shrink-0" />
                      ) : (
                        <WifiOff className="w-4 h-4 shrink-0 text-[var(--md-error)]" />
                      )}
                      {profile.generationLabel}
                    </span>
                    <span
                      className={`text-xs font-medium ${
                        profile.compliant
                          ? selected
                            ? ''
                            : 'text-[var(--md-success)]'
                          : 'text-[var(--md-error)]'
                      }`}
                    >
                      {profile.compliant ? 'Permitted' : 'Blocked'}
                    </span>
                  </div>
                  <div className="font-mono-tabular text-xs opacity-80 mt-1">
                    {profile.ieeeLabel} · {profile.bandLabel} · {profile.maxLinkMbps} Mbps
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Multi-Radio Extreme-Speed Acceleration */}
      <section className="m3-surface rounded-3xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[var(--md-outline-variant)]">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-2xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] flex items-center justify-center shrink-0">
              <Zap className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-semibold text-[var(--md-on-surface)] tracking-tight">
                Multi-Radio Turbo Acceleration (Wi-Fi + Bluetooth{isNativePluginReady ? ' + NFC' : ''})
              </h2>
              <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-0.5 leading-relaxed">
                Combines parallel Wi-Fi 5+ encrypted data lanes with Bluetooth out-of-band Vela SFTP
                control signaling{isNativePluginReady ? ' and NFC instant handshake' : ''} to maximize local transfer throughput.
              </p>
            </div>
          </div>

          <div className="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-full bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] self-start shrink-0">
            <span className="text-xs font-medium text-[var(--md-on-surface)] whitespace-nowrap">
              Turbo Fusion
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={fusionProfile.turboEnabled}
              aria-label="Toggle Multi-Radio Turbo Acceleration"
              onClick={() => onToggleTurboFusion(!fusionProfile.turboEnabled)}
              className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer ${
                fusionProfile.turboEnabled
                  ? 'bg-[var(--md-primary)]'
                  : 'bg-[var(--md-outline-variant)]'
              }`}
            >
              <span
                className={`block w-4 h-4 rounded-full bg-[var(--md-surface-container-high)] shadow-xs transition-transform ${
                  fusionProfile.turboEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>

        {/* Vela SFTP Proximity Channel Selector */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-[var(--md-on-surface-variant)]">
              Vela SFTP Proximity Communication Channel
            </div>
            <div className="text-sm font-semibold text-[var(--md-on-surface)] mt-0.5">
              {fusionProfile.activeRadiosLabel} ·{' '}
              <span className="font-mono-tabular text-[var(--md-primary)]">
                {fusionProfile.parallelStreams}× Parallel Streams
              </span>
            </div>
          </div>

          <div
            role="radiogroup"
            aria-label={`Vela SFTP ${isNativePluginReady ? 'Bluetooth and NFC' : 'Bluetooth'} communication mode`}
            className="inline-flex flex-wrap items-center p-1 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] self-start"
          >
            {proximityModeOptions.map((opt) => {
              const active = proximityMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => onChangeProximityMode(opt.id)}
                  className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-medium transition whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                      : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 3-Radio Hardware Role Breakdown */}
        <div className={`grid grid-cols-1 ${isNativePluginReady ? 'md:grid-cols-3' : 'md:grid-cols-2'} gap-4 pt-3 border-t border-[var(--md-outline-variant)]`}>
          <div className="space-y-1">
            <div className="text-xs font-semibold text-[var(--md-on-surface)] inline-flex items-center gap-1.5">
              <Wifi className="w-4 h-4 text-[var(--md-primary)]" aria-hidden="true" />
              Wi-Fi 5+ / Ethernet Plane
            </div>
            <p className="text-xs text-[var(--md-on-surface-variant)] leading-relaxed">
              {fusionProfile.wifiRole}
            </p>
          </div>

          <div className="space-y-1">
            <div className="text-xs font-semibold text-[var(--md-on-surface)] inline-flex items-center gap-1.5">
              <Bluetooth
                className={`w-4 h-4 ${
                  btEnabled ? 'text-[var(--md-primary)]' : 'text-[var(--md-on-surface-variant)]'
                }`}
                aria-hidden="true"
              />
              Bluetooth LE Control Plane
            </div>
            <p className="text-xs text-[var(--md-on-surface-variant)] leading-relaxed">
              {fusionProfile.bluetoothRole || 'Bluetooth is disabled'}
            </p>
          </div>

          {isNativePluginReady && (
            <div className="space-y-1">
              <div className="text-xs font-semibold text-[var(--md-on-surface)] inline-flex items-center gap-1.5">
                <Nfc
                  className={`w-4 h-4 ${
                    nfcEnabled ? 'text-[var(--md-tertiary)]' : 'text-[var(--md-on-surface-variant)]'
                  }`}
                  aria-hidden="true"
                />
                NFC Tap Handshake Plane
              </div>
              <p className="text-xs text-[var(--md-on-surface-variant)] leading-relaxed">
                {fusionProfile.nfcRole || 'Disabled in Bluetooth-only mode'}
              </p>
            </div>
          )}
        </div>

        {/* Direct Bluetooth & NFC Communication Actions */}
        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[var(--md-outline-variant)]">
          {btEnabled && (
            <button
              type="button"
              onClick={() => {
                if (typeof (window as any).VelaNative !== 'undefined' && typeof (window as any).VelaNative.requestEnableBluetooth === 'function') {
                  (window as any).VelaNative.requestEnableBluetooth();
                }
                onScanBluetooth();
              }}
              disabled={isScanningBluetooth}
              className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs font-medium hover:opacity-90 disabled:opacity-45 transition inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Bluetooth className="w-4 h-4" aria-hidden="true" />
              {isScanningBluetooth ? 'Syncing Bluetooth…' : 'Sync Bluetooth Vela Peer'}
            </button>
          )}
          {nfcEnabled && (
            <>
              <button
                type="button"
                onClick={() => {
                  if (typeof (window as any).VelaNative !== 'undefined' && typeof (window as any).VelaNative.startNfcBeam === 'function') {
                    (window as any).VelaNative.startNfcBeam();
                  }
                  onToggleNfcListen();
                }}
                className={`min-h-[42px] px-4 py-2 rounded-full text-xs font-medium transition inline-flex items-center gap-1.5 cursor-pointer ${
                  nfcListening
                    ? 'bg-[var(--md-tertiary-container)] text-[var(--md-on-tertiary-container)]'
                    : 'bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] hover:opacity-90'
                }`}
              >
                <Nfc className="w-4 h-4" aria-hidden="true" />
                {nfcListening ? 'Stop NFC Listener' : 'Listen for NFC Tap'}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (typeof (window as any).VelaNative !== 'undefined' && typeof (window as any).VelaNative.startNfcBeam === 'function') {
                    (window as any).VelaNative.startNfcBeam();
                  }
                  onWriteNfcTag();
                }}
                disabled={isWritingNfc}
                className="min-h-[42px] px-4 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] disabled:opacity-45 transition inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Nfc className="w-4 h-4 text-[var(--md-tertiary)]" aria-hidden="true" />
                {isWritingNfc ? 'Hold Device to NFC…' : 'Write NFC Handshake'}
              </button>
            </>
          )}
        </div>
      </section>

      {/* Two-column SFTP Protocol & Material You Appearance */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* SFTP Encryption & Transport Config */}
        <section className="m3-surface rounded-3xl p-5 sm:p-6 space-y-5">
          <div className="pb-4 border-b border-[var(--md-outline-variant)]">
            <h3 className="text-base font-semibold text-[var(--md-on-surface)]">
              SFTP Encryption & Transport
            </h3>
            <p className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
              Zero-knowledge AES-256-GCM chunk encryption with per-chunk 96-bit IVs and SHA-256 integrity proofs.
            </p>
          </div>

          <div className="space-y-4">
            <div>
              <label
                htmlFor="sftp-target-path"
                className="block text-xs font-medium text-[var(--md-on-surface-variant)] mb-1.5"
              >
                Desktop SFTP Destination Directory
              </label>
              <input
                id="sftp-target-path"
                type="text"
                value={targetPath}
                onChange={(e) => onChangeTargetPath(e.target.value)}
                className="w-full min-h-[44px] px-4 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] font-mono-tabular text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
              />
            </div>

            <div>
              <div className="text-xs font-medium text-[var(--md-on-surface-variant)] mb-2">
                Encrypted SFTP Frame Size
              </div>
              <div className="inline-flex flex-wrap items-center p-1 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)]">
                {[256, 512, 1024, 2048].map((kb) => (
                  <button
                    key={kb}
                    type="button"
                    onClick={() => onChangeChunkSizeKB(kb)}
                    className={`min-h-[38px] px-3.5 py-1.5 rounded-xl font-mono-tabular text-xs font-medium transition cursor-pointer ${
                      chunkSizeKB === kb
                        ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                        : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
                    }`}
                  >
                    {kb >= 1024 ? `${kb / 1024} MB` : `${kb} KB`}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 pt-2 border-t border-[var(--md-outline-variant)]">
              <div>
                <div className="text-sm font-medium text-[var(--md-on-surface)]">
                  Realistic Radio Link Pacing
                </div>
                <div className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
                  Shapes local transfers to match selected Wi-Fi 5/6/7 throughput curves for live graphing.
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={paceToWifiProfile}
                onClick={() => onTogglePaceMode(!paceToWifiProfile)}
                className={`relative w-12 h-7 rounded-full transition-colors shrink-0 cursor-pointer ${
                  paceToWifiProfile
                    ? 'bg-[var(--md-primary)]'
                    : 'bg-[var(--md-outline-variant)]'
                }`}
              >
                <span
                  className={`block w-5 h-5 rounded-full bg-[var(--md-surface-container-high)] shadow-sm transition-transform ${
                    paceToWifiProfile ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="pt-3 border-t border-[var(--md-outline-variant)] flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs text-[var(--md-on-surface-variant)] inline-flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-[var(--md-primary)]" />
                  Local ECDH P-256 Key Fingerprint
                </div>
                <div className="font-mono-tabular text-xs text-[var(--md-on-surface)] mt-1 truncate">
                  {localFingerprint || 'Generating keypair…'}
                </div>
              </div>
              <button
                type="button"
                onClick={onRotateIdentityKeys}
                className="min-h-[44px] px-4 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Rotate Keys
              </button>
            </div>
          </div>
        </section>

        {/* Material You Theme & Dynamic Color Seed */}
        <section className="m3-surface rounded-3xl p-5 sm:p-6 space-y-5">
          <div className="pb-4 border-b border-[var(--md-outline-variant)]">
            <h3 className="text-base font-semibold text-[var(--md-on-surface)]">
              Material You Appearance
            </h3>
            <p className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
              Adaptive Material 3 tonal surfaces with dynamic wallpaper color extraction and OLED-friendly dark mode.
            </p>
          </div>

          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-[var(--md-on-surface)]">
                Color Theme
              </div>
              <div className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
                Currently using {theme === 'dark' ? 'Dark Mode' : 'Light Mode'}
              </div>
            </div>

            <button
              type="button"
              onClick={onToggleTheme}
              className="min-h-[44px] px-4 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs sm:text-sm font-medium hover:opacity-90 transition inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              {theme === 'dark' ? 'Switch to Light' : 'Switch to Dark'}
            </button>
          </div>

          <div className="pt-3 border-t border-[var(--md-outline-variant)]">
            <div className="text-xs font-medium text-[var(--md-on-surface-variant)] mb-3">
              Theme Color Palette
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {VELA_THEME_PALETTES.map((palette) => {
                const active = seed === palette.id;
                return (
                  <button
                    key={palette.id}
                    type="button"
                    onClick={() => onSelectSeed(palette.id)}
                    aria-pressed={active}
                    className={`min-h-[52px] px-3 py-2.5 rounded-2xl border flex items-center gap-2.5 transition cursor-pointer ${
                      active
                        ? 'bg-[var(--md-primary-container)] border-[var(--md-primary)] text-[var(--md-on-primary-container)]'
                        : 'bg-[var(--md-surface-container-low)] border-[var(--md-outline-variant)] text-[var(--md-on-surface)] hover:border-[var(--md-outline)]'
                    }`}
                  >
                    <span
                      className="w-5 h-5 rounded-full shrink-0 border border-black/15"
                      style={{
                        background: `linear-gradient(135deg, ${palette.swatch} 55%, ${palette.accentSwatch} 55%)`,
                      }}
                      aria-hidden="true"
                    />
                    <span className="text-xs font-semibold truncate">{palette.shortLabel}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pt-3 border-t border-[var(--md-outline-variant)] text-xs text-[var(--md-on-surface-variant)] flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-[var(--md-primary)] shrink-0 mt-0.5" />
            <span>
              All cryptographic keys stay in ephemeral browser memory and are cleared when the tab
              closes. Session bearer tokens are never written to local storage.
            </span>
          </div>
        </section>
      </div>

      {/* Download & Share App ZIP */}
      <section className="m3-surface rounded-3xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="w-11 h-11 rounded-2xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] flex items-center justify-center shrink-0">
            <Package className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-[var(--md-on-surface)]">
              Download &amp; Share App ZIP
            </h3>
            <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-0.5">
              Export the complete Vela SFTP source package (<span className="font-mono-tabular">vela-sftp-app.zip</span>) with quick-start guide. Private environment files are excluded.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onDownloadAppZip}
            disabled={isExportingZip}
            className="min-h-[44px] px-4 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs sm:text-sm font-semibold hover:opacity-90 disabled:opacity-50 transition inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            {isExportingZip ? 'Packaging ZIP…' : 'Download ZIP'}
          </button>
          <button
            type="button"
            onClick={onCopyAppZipLink}
            className="min-h-[44px] px-4 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs sm:text-sm font-medium hover:opacity-90 transition inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
          >
            <Copy className="w-4 h-4" aria-hidden="true" />
            Copy ZIP Link
          </button>
        </div>
      </section>
    </div>
  );
};
