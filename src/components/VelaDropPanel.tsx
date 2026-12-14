import React, { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowDownToLine,
  ArrowUpRight,
  Bluetooth,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  File as FileIcon,
  FolderPlus,
  Laptop,
  Link2,
  Nfc,
  Plus,
  Radar,
  RefreshCw,
  Send,
  Share2,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  Wifi,
  Zap,
} from 'lucide-react';
import { formatBytes, formatClock, formatEta, formatSpeedByUnit } from '../lib/format';
import { INITIAL_DIRECT_IP_SNAPSHOT, type DirectIpSnapshot } from '../lib/directIp';
import { shareBaseUrl } from '../lib/serverConfig';
import { DirectIpModeCard } from './DirectIpModeCard';
import {
  getDropDiscoveryLabel,
  getDropDiscoveryShortLabel,
  isBluetoothDropIncluded,
  isNfcDropIncluded,
  isWifiRadarIncluded,
  type RadarStatus,
} from '../lib/velaDrop';
import type { PickedDocumentFile } from '../native/velaNative';
import type {
  ActiveDropTransfer,
  DeviceRole,
  DropDiscoveryMode,
  DropHistoryEntry,
  DropRoleMode,
  IncomingVelaDropOffer,
  SpeedUnit,
  VelaDropPeer,
} from '../types/transfer';

interface VelaDropPanelProps {
  selfDeviceId: string;
  selfVelaTag: string;
  deviceName: string;
  deviceRole: DeviceRole;
  radarConnected: boolean;
  radarStatus?: RadarStatus;
  isNativeApp?: boolean;
  hasServerConfigured?: boolean;
  effectiveShareBaseUrl?: string;
  wifiCompliant: boolean;
  speedUnit: SpeedUnit;
  dropMode: DropRoleMode;
  discoveryMode: DropDiscoveryMode;
  peers: VelaDropPeer[];
  selectedFiles: File[];
  nativeStagedFiles?: PickedDocumentFile[];
  isNativePluginReady?: boolean;
  incomingOffer: IncomingVelaDropOffer | null;
  activeTransfer: ActiveDropTransfer | null;
  history: DropHistoryEntry[];
  isScanningBluetooth: boolean;
  nfcListening: boolean;
  isBeamingNfc: boolean;
  onChangeDropMode: (mode: DropRoleMode) => void;
  onChangeDiscoveryMode: (mode: DropDiscoveryMode) => void;
  onChangeDeviceName: (name: string) => void;
  onRetryRadar?: () => void;
  onOpenServerSettings?: () => void;
  onAddFiles: (files: File[]) => void;
  onPickNativeFiles?: (mode: 'files' | 'folder') => void;
  onRemoveNativeFile?: (index: number) => void;
  onClearNativeFiles?: () => void;
  onRemoveFile: (index: number) => void;
  onClearFiles: () => void;
  onLoadSampleFiles: () => void;
  onBeamToPeer: (peer: VelaDropPeer) => void;
  onBeamViaNfc: () => void;
  onScanBluetooth: () => void;
  onToggleNfcListen: () => void;
  onAcceptIncoming: (offer: IncomingVelaDropOffer) => void;
  onDeclineIncoming: (offer: IncomingVelaDropOffer) => void;
  onCancelActiveTransfer: () => void;
  onOpenShareLinkOrCode?: (rawInput: string) => Promise<void> | void;
  directIpSnapshot?: DirectIpSnapshot;
  onRefreshDirectIp?: () => void;
  publicIpLookupEnabled: boolean;
  onTogglePublicIpLookup: (enabled: boolean) => void;
  directSftpPort?: number;
  directHttpPort?: number;
  directSftpUsername?: string;
  localSftpRunning?: boolean;
}

const DISCOVERY_MODES: Array<{ id: DropDiscoveryMode; label: string; hint: string }> = [
  { id: 'nfc+bluetooth', label: 'NFC + Bluetooth', hint: 'Dual proximity' },
  { id: 'bluetooth', label: 'Bluetooth', hint: 'BLE GATT' },
  { id: 'wifi', label: 'Wi-Fi', hint: 'LAN radar' },
  { id: 'all', label: 'All Radios', hint: 'Wi-Fi + BT + NFC' },
];

function getVisibleDropDiscoveryLabel(mode: DropDiscoveryMode, supportsNfc: boolean): string {
  if (!supportsNfc && mode === 'all') return 'Wi-Fi + Bluetooth';
  return getDropDiscoveryLabel(mode);
}

function getVisibleDropDiscoveryShortLabel(mode: DropDiscoveryMode, supportsNfc: boolean): string {
  if (!supportsNfc && mode === 'all') return 'Wi-Fi + Bluetooth';
  return getDropDiscoveryShortLabel(mode);
}

function getPeerOrbitCoords(index: number, total: number): { leftPct: number; topPct: number } {
  const safeTotal = Math.max(1, total);
  // Distribute peers cleanly around an inner or outer orbit starting at top-right (-55 deg)
  const ringRadius = index % 2 === 0 ? 34 : 42;
  const angleDeg = -55 + (index * 360) / safeTotal;
  const rad = (angleDeg * Math.PI) / 180;
  return {
    leftPct: 50 + Math.cos(rad) * ringRadius,
    topPct: 50 + Math.sin(rad) * ringRadius,
  };
}

function getSourceChannelLabel(source: VelaDropPeer['source'], discoveryMode: DropDiscoveryMode): string {
  if (source === 'bluetooth-gatt') return 'Bluetooth LE · Vela GATT';
  if (source === 'nfc-tap') return 'NFC Tap · Vela Direct';
  if (discoveryMode === 'nfc+bluetooth') return 'NFC + Bluetooth · Vela';
  if (discoveryMode === 'bluetooth') return 'Bluetooth · Vela';
  return 'Wi-Fi · Vela Radar';
}

export const VelaDropPanel: React.FC<VelaDropPanelProps> = ({
  selfVelaTag,
  deviceName,
  deviceRole,
  radarConnected,
  radarStatus,
  isNativeApp = false,
  hasServerConfigured = true,
  effectiveShareBaseUrl,
  wifiCompliant,
  speedUnit,
  dropMode,
  discoveryMode,
  peers,
  selectedFiles,
  nativeStagedFiles = [],
  isNativePluginReady = false,
  incomingOffer,
  activeTransfer,
  history,
  isScanningBluetooth,
  nfcListening,
  isBeamingNfc,
  onChangeDropMode,
  onChangeDiscoveryMode,
  onChangeDeviceName,
  onRetryRadar,
  onOpenServerSettings,
  onAddFiles,
  onPickNativeFiles,
  onRemoveNativeFile,
  onClearNativeFiles,
  onRemoveFile,
  onClearFiles,
  onLoadSampleFiles,
  onBeamToPeer,
  onBeamViaNfc,
  onScanBluetooth,
  onToggleNfcListen,
  onAcceptIncoming,
  onDeclineIncoming,
  onCancelActiveTransfer,
  onOpenShareLinkOrCode,
  directIpSnapshot,
  onRefreshDirectIp,
  publicIpLookupEnabled,
  onTogglePublicIpLookup,
  directSftpPort = 2222,
  directHttpPort = 8080,
  directSftpUsername = 'vela',
  localSftpRunning = false,
}) => {
  const filePickerRef = useRef<HTMLInputElement | null>(null);
  const folderPickerRef = useRef<HTMLInputElement | null>(null);
  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(null);
  const [copiedReceiveLink, setCopiedReceiveLink] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [pasteInput, setPasteInput] = useState('');
  const [pasteBusy, setPasteBusy] = useState(false);
  const [pasteError, setPasteError] = useState<string | null>(null);

  const receiveUrl = useMemo(() => {
    if (typeof window === 'undefined') return '';
    void effectiveShareBaseUrl;
    return `${shareBaseUrl()}?drop=receive`;
  }, [effectiveShareBaseUrl]);

  const handleOpenPastedLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onOpenShareLinkOrCode) return;
    const trimmed = pasteInput.trim();
    if (!trimmed) {
      setPasteError('Paste a Vela link (https://... or vela://...), z. code, or 6-char pairing code.');
      return;
    }
    setPasteBusy(true);
    setPasteError(null);
    try {
      await onOpenShareLinkOrCode(trimmed);
      setPasteInput('');
    } catch (err) {
      setPasteError(err instanceof Error ? err.message : 'Unable to open link or code.');
    } finally {
      setPasteBusy(false);
    }
  };

  useEffect(() => {
    if (!receiveUrl) return;
    QRCode.toDataURL(receiveUrl, {
      width: 148,
      margin: 1,
      color: { dark: '#111827', light: '#ffffff' },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [receiveUrl]);

  // Keep selectedPeerId valid when radar peers update
  const selectedPeer = useMemo(
    () => peers.find((p) => p.id === selectedPeerId) ?? (peers.length === 1 ? peers[0] : null),
    [peers, selectedPeerId]
  );

  const totalStagedCount = selectedFiles.length + nativeStagedFiles.length;
  const totalSelectedBytes = useMemo(
    () =>
      selectedFiles.reduce((sum, f) => sum + f.size, 0) +
      nativeStagedFiles.reduce((sum, f) => sum + f.size, 0),
    [selectedFiles, nativeStagedFiles]
  );

  const isBusyTransferring =
    activeTransfer !== null &&
    (activeTransfer.status === 'waiting-accept' ||
      activeTransfer.status === 'connecting' ||
      activeTransfer.status === 'transferring');

  const bluetoothActive = isBluetoothDropIncluded(discoveryMode);
  const supportsNfc = isNativeApp && isNativePluginReady;
  const nfcActive = supportsNfc && isNfcDropIncluded(discoveryMode);
  const wifiActive = isWifiRadarIncluded(discoveryMode);
  const visibleDiscoveryModes = supportsNfc
    ? DISCOVERY_MODES
    : DISCOVERY_MODES.filter((option) => option.id !== 'nfc+bluetooth').map((option) =>
        option.id === 'all'
          ? { ...option, label: 'Wi-Fi + Bluetooth', hint: 'Local network + BLE' }
          : option
      );

  const handleCopyReceiveLink = async () => {
    if (!receiveUrl) return;
    try {
      await navigator.clipboard.writeText(receiveUrl);
      setCopiedReceiveLink(true);
      window.setTimeout(() => setCopiedReceiveLink(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleShareReceiveLink = async () => {
    if (!receiveUrl) return;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `Vela Drop · ${deviceName}`,
          text: `Send or receive files with ${deviceName} (${selfVelaTag})`,
          url: receiveUrl,
        });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }
    await handleCopyReceiveLink();
  };

  const effectiveRadarStatus: RadarStatus =
    radarStatus ??
    (radarConnected ? 'live' : isNativeApp && !hasServerConfigured ? 'local-wifi' : 'connecting');

  const radarStatusLabel =
    effectiveRadarStatus === 'live'
      ? 'Radar Live'
      : effectiveRadarStatus === 'local-wifi'
        ? 'Local Wi-Fi Mode'
        : effectiveRadarStatus === 'offline'
          ? 'Server Offline — Configure in Settings'
          : 'Connecting…';

  const radarStatusBadgeClass =
    effectiveRadarStatus === 'live'
      ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
      : effectiveRadarStatus === 'local-wifi'
        ? 'bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)]'
        : effectiveRadarStatus === 'offline'
          ? 'bg-[var(--md-error-container)] text-[var(--md-on-error-container)]'
          : 'bg-[var(--md-surface-container)] text-[var(--md-on-surface-variant)]';

  return (
    <div className="space-y-6 overflow-x-hidden max-w-full">
      {/* Hidden file & folder pickers */}
      <input
        ref={filePickerRef}
        type="file"
        multiple
        className="hidden"
        onClick={(e) => {
          e.currentTarget.value = '';
        }}
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          if (picked.length > 0) onAddFiles(picked);
        }}
      />
      <input
        ref={folderPickerRef}
        type="file"
        multiple
        {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        className="hidden"
        onClick={(e) => {
          e.currentTarget.value = '';
        }}
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          if (picked.length > 0) onAddFiles(picked);
        }}
      />

      {/* Top Header Strip: Proprietary Vela Drop Send / Receive Mode + Radio Discovery Selector */}
      <section className="rounded-3xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] p-5 sm:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="font-display text-lg sm:text-xl font-bold text-[var(--md-on-surface)] tracking-tight">
              Vela Drop · Instant Peer Radar
            </h2>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-1">
              <span>
                Your ID{' '}
                <span className="font-mono-tabular font-semibold text-[var(--md-on-surface)]">
                  {selfVelaTag}
                </span>
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold ${radarStatusBadgeClass}`}
              >
                {radarStatusLabel}
              </span>
              {effectiveRadarStatus !== 'live' && onRetryRadar && (
                <button
                  type="button"
                  onClick={onRetryRadar}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] transition cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" aria-hidden="true" />
                  Retry
                </button>
              )}
              {effectiveRadarStatus === 'offline' && onOpenServerSettings && (
                <button
                  type="button"
                  onClick={onOpenServerSettings}
                  className="text-xs font-semibold text-[var(--md-primary)] hover:underline cursor-pointer"
                >
                  Settings
                </button>
              )}
              <span aria-hidden="true">·</span>
              <span>No file size limit</span>
            </div>
          </div>

          {/* Primary SHAREit / Xender-style Send vs Receive Switch */}
          <div
            role="tablist"
            aria-label="Choose Vela Drop Send or Receive mode"
            className="inline-flex items-center p-1 rounded-2xl bg-[var(--md-surface-container)] border border-[var(--md-outline-variant)] self-start lg:self-auto shrink-0"
          >
            <button
              type="button"
              role="tab"
              aria-selected={dropMode === 'send'}
              onClick={() => onChangeDropMode('send')}
              className={`min-h-[44px] px-5 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-2 transition whitespace-nowrap cursor-pointer ${
                dropMode === 'send'
                  ? 'bg-[var(--md-primary)] text-[var(--md-on-primary)]'
                  : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
              }`}
            >
              <ArrowUpRight className="w-4 h-4" aria-hidden="true" />
              Send
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={dropMode === 'receive'}
              onClick={() => onChangeDropMode('receive')}
              className={`min-h-[44px] px-5 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-2 transition whitespace-nowrap cursor-pointer ${
                dropMode === 'receive'
                  ? 'bg-[var(--md-tertiary)] text-[var(--md-on-tertiary)]'
                  : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
              }`}
            >
              <ArrowDownToLine className="w-4 h-4" aria-hidden="true" />
              Receive
            </button>
          </div>
        </div>

        {/* Proprietary Vela SFTP Discovery Channel Selector */}
        <div className="pt-4 border-t border-[var(--md-outline-variant)] flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="text-xs text-[var(--md-on-surface-variant)]">
            <span className="font-semibold text-[var(--md-on-surface)]">
              Vela Proprietary Discovery:
            </span>{' '}
            {getVisibleDropDiscoveryLabel(discoveryMode, supportsNfc)}
          </div>

          <div
            role="group"
            aria-label="Proprietary Vela SFTP discovery radio mode"
            className="flex flex-wrap items-center gap-1.5"
          >
            {visibleDiscoveryModes.map((opt) => {
              const active = discoveryMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeDiscoveryMode(opt.id)}
                  className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)]'
                      : 'text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container)] hover:text-[var(--md-on-surface)]'
                  }`}
                >
                  {opt.id === 'nfc+bluetooth' && (
                    <>
                      <Nfc className="w-3.5 h-3.5" aria-hidden="true" />
                      <Bluetooth className="w-3.5 h-3.5" aria-hidden="true" />
                    </>
                  )}
                  {opt.id === 'bluetooth' && <Bluetooth className="w-3.5 h-3.5" aria-hidden="true" />}
                  {opt.id === 'wifi' && <Wifi className="w-3.5 h-3.5" aria-hidden="true" />}
                  {opt.id === 'all' && <Zap className="w-3.5 h-3.5" aria-hidden="true" />}
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Live Incoming Vela Drop Invitation Banner (Inline inside Vela Drop) */}
      {incomingOffer && (
        <section
          aria-live="assertive"
          className="rounded-3xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4"
        >
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 text-xs font-medium opacity-85">
              <span>Incoming Vela Drop</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular">{incomingOffer.fromPeer.velaTag}</span>
              <span aria-hidden="true">·</span>
              <span>{incomingOffer.discoveryChannel}</span>
            </div>
            <h3 className="font-display text-base sm:text-lg font-bold truncate">
              {incomingOffer.fromPeer.deviceName} wants to send {incomingOffer.fileCount}{' '}
              {incomingOffer.fileCount === 1 ? 'file' : 'files'} (
              <span className="font-mono-tabular">{formatBytes(incomingOffer.totalSize)}</span>)
            </h3>
            <p className="text-xs opacity-90 truncate">
              {incomingOffer.files
                .slice(0, 3)
                .map((f) => f.name)
                .join(', ')}
              {incomingOffer.files.length > 3
                ? ` +${incomingOffer.files.length - 3} more`
                : ''}{' '}
              · Direct AES-256-GCM P2P (0 bytes stored on server)
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onDeclineIncoming(incomingOffer)}
              className="min-h-[44px] px-4 py-2 rounded-full border border-current/30 text-xs sm:text-sm font-medium hover:bg-black/10 transition whitespace-nowrap cursor-pointer"
            >
              Decline
            </button>
            <button
              type="button"
              onClick={() => onAcceptIncoming(incomingOffer)}
              className="min-h-[44px] px-5 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs sm:text-sm font-semibold hover:opacity-90 transition inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <Check className="w-4 h-4" aria-hidden="true" />
              Accept &amp; Save
            </button>
          </div>
        </section>
      )}

      {/* Active Vela Drop Live Transfer Telemetry */}
      {activeTransfer && (
        <section className="rounded-3xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 text-xs text-[var(--md-on-surface-variant)]">
                <span className="font-semibold text-[var(--md-on-surface)]">
                  {activeTransfer.direction === 'sending' ? 'Beaming to' : 'Receiving from'}{' '}
                  {activeTransfer.peerName}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">{activeTransfer.peerVelaTag}</span>
                <span aria-hidden="true">·</span>
                <span>{activeTransfer.discoveryChannel}</span>
              </div>
              <p className="text-sm font-semibold text-[var(--md-on-surface)] mt-1 truncate">
                {activeTransfer.activeFileName || `${activeTransfer.fileCount} files`}
              </p>
              <p className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
                {activeTransfer.stageMessage}
              </p>
            </div>

            <div className="flex items-center gap-4 shrink-0">
              <div className="text-right">
                <div className="font-mono-tabular text-lg font-bold text-[var(--md-primary)]">
                  {activeTransfer.speedMBps > 0
                    ? formatSpeedByUnit(activeTransfer.speedMBps, speedUnit)
                    : `${Math.round(activeTransfer.progress)}%`}
                </div>
                <div className="font-mono-tabular text-xs text-[var(--md-on-surface-variant)]">
                  {activeTransfer.completedFiles}/{activeTransfer.fileCount} files ·{' '}
                  {formatEta(activeTransfer.etaSeconds)}
                </div>
              </div>

              {(activeTransfer.status === 'waiting-accept' ||
                activeTransfer.status === 'connecting' ||
                activeTransfer.status === 'transferring') && (
                <button
                  type="button"
                  onClick={onCancelActiveTransfer}
                  className="min-h-[40px] px-3.5 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] transition whitespace-nowrap cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>
          </div>

          <div className="w-full h-2.5 rounded-full bg-[var(--md-surface-container-high)] overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--md-primary)] transition-[width] duration-150"
              style={{ width: `${Math.max(2, Math.min(100, activeTransfer.progress))}%` }}
            />
          </div>
        </section>
      )}

      {/* Main 2-Column SHAREit / Xender Workspace: Left = Interactive Radar, Right = File Tray or Receiver Desk */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch min-w-0">
        {/* Left Column: Proprietary Vela SFTP Radar Stage */}
        <section className="lg:col-span-6 min-w-0 rounded-3xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] p-5 sm:p-6 flex flex-col justify-between gap-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-[var(--md-on-surface)]">
                {dropMode === 'send' ? 'Nearby Vela SFTP Users' : 'Broadcasting on Vela Radar'}
              </h3>
              <p className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
                {peers.length > 0
                  ? `${peers.length} verified Vela ${peers.length === 1 ? 'user' : 'users'} on ${getVisibleDropDiscoveryShortLabel(discoveryMode, supportsNfc)}`
                  : `Scanning ${getVisibleDropDiscoveryShortLabel(discoveryMode, supportsNfc)} for verified Vela SFTP devices`}
              </p>
            </div>
            <span className="font-mono-tabular text-xs font-medium text-[var(--md-primary)] whitespace-nowrap">
              {peers.length} online
            </span>
          </div>

          {/* Interactive Concentric Radar Canvas */}
          <div className="relative w-full max-w-[360px] aspect-square mx-auto select-none">
            {/* Concentric rings & crosshairs */}
            <svg
              viewBox="0 0 360 360"
              className="w-full h-full"
              aria-hidden="true"
            >
              <circle
                cx="180"
                cy="180"
                r="164"
                fill="none"
                stroke="var(--md-outline-variant)"
                strokeWidth="1"
                strokeDasharray="4 4"
              />
              <circle
                cx="180"
                cy="180"
                r="116"
                fill="none"
                stroke="var(--md-outline-variant)"
                strokeWidth="1"
              />
              <circle
                cx="180"
                cy="180"
                r="68"
                fill="none"
                stroke="var(--md-outline-variant)"
                strokeWidth="1"
              />
              <line
                x1="180"
                y1="16"
                x2="180"
                y2="344"
                stroke="var(--md-outline-variant)"
                strokeWidth="1"
                opacity="0.45"
              />
              <line
                x1="16"
                y1="180"
                x2="344"
                y2="180"
                stroke="var(--md-outline-variant)"
                strokeWidth="1"
                opacity="0.45"
              />
            </svg>

            {/* Rotating Radar Sweep Wedge (compositor-only transform) */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-[16px] rounded-full overflow-hidden motion-reduce:hidden"
            >
              <div
                className="w-full h-full animate-spin"
                style={{
                  animationDuration: '4.8s',
                  background:
                    dropMode === 'receive'
                      ? 'conic-gradient(from 0deg, color-mix(in srgb, var(--md-tertiary) 24%, transparent) 0deg, transparent 78deg, transparent 360deg)'
                      : 'conic-gradient(from 0deg, color-mix(in srgb, var(--md-primary) 24%, transparent) 0deg, transparent 78deg, transparent 360deg)',
                }}
              />
            </div>

            {/* Center Node: Your Own Vela SFTP Device */}
            <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center text-center z-10">
              <div
                className={`w-16 h-16 rounded-full flex items-center justify-center shadow-sm border-2 ${
                  dropMode === 'receive'
                    ? 'bg-[var(--md-tertiary-container)] text-[var(--md-on-tertiary-container)] border-[var(--md-tertiary)]'
                    : 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] border-[var(--md-primary)]'
                }`}
              >
                {deviceRole === 'desktop' ? (
                  <Laptop className="w-7 h-7" aria-hidden="true" />
                ) : (
                  <Smartphone className="w-7 h-7" aria-hidden="true" />
                )}
              </div>
              <span className="mt-1.5 text-xs font-semibold text-[var(--md-on-surface)] max-w-[128px] truncate">
                You · {selfVelaTag}
              </span>
              <span className="text-[11px] text-[var(--md-on-surface-variant)]">
                {dropMode === 'receive' ? 'Waiting to receive' : 'Ready to beam'}
              </span>
            </div>

            {/* Real Plotted Vela SFTP Peer Avatars on Radar */}
            {peers.map((peer, idx) => {
              const { leftPct, topPct } = getPeerOrbitCoords(idx, peers.length);
              const isSelected = selectedPeer?.id === peer.id;
              return (
                <button
                  key={peer.id}
                  type="button"
                  onClick={() => {
                    setSelectedPeerId(peer.id);
                    if (dropMode === 'send' && totalStagedCount > 0 && !isBusyTransferring) {
                      onBeamToPeer(peer);
                    }
                  }}
                  style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 z-20 flex flex-col items-center group cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--md-primary)] rounded-2xl p-1"
                  title={`${peer.deviceName} (${peer.velaTag}) · Click to ${
                    selectedFiles.length > 0 ? 'beam files' : 'select'
                  }`}
                >
                  <span
                    className={`w-13 h-13 rounded-full flex items-center justify-center border-2 transition-transform duration-150 group-hover:scale-105 ${
                      isSelected
                        ? 'bg-[var(--md-primary)] text-[var(--md-on-primary)] border-[var(--md-on-surface)]'
                        : peer.dropMode === 'receive'
                          ? 'bg-[var(--md-tertiary-container)] text-[var(--md-on-tertiary-container)] border-[var(--md-tertiary)]'
                          : 'bg-[var(--md-surface-container-high)] text-[var(--md-on-surface)] border-[var(--md-outline)]'
                    }`}
                  >
                    {peer.role === 'desktop' ? (
                      <Laptop className="w-5 h-5" aria-hidden="true" />
                    ) : (
                      <Smartphone className="w-5 h-5" aria-hidden="true" />
                    )}
                  </span>
                  <span className="mt-1 px-1.5 py-0.5 rounded-md bg-[var(--md-surface)]/90 text-[11px] font-semibold text-[var(--md-on-surface)] max-w-[116px] truncate">
                    {peer.deviceName}
                  </span>
                  <span className="font-mono-tabular text-[10px] text-[var(--md-on-surface-variant)]">
                    {peer.velaTag} · {peer.dropMode === 'receive' ? 'Receiving' : 'Online'}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Hardware Radio Controls + Open 2nd Device Receiver Link */}
          <div className="pt-4 border-t border-[var(--md-outline-variant)] space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {bluetoothActive && (
                <button
                  type="button"
                  onClick={() => {
                    if (typeof (window as any).VelaNative !== 'undefined' && typeof (window as any).VelaNative.requestEnableBluetooth === 'function') {
                      (window as any).VelaNative.requestEnableBluetooth();
                    }
                    onScanBluetooth();
                  }}
                  disabled={isScanningBluetooth}
                  className="min-h-[42px] px-3.5 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs font-medium hover:opacity-90 disabled:opacity-50 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Bluetooth className="w-4 h-4" aria-hidden="true" />
                  {isScanningBluetooth ? 'Scanning Bluetooth…' : 'Scan Bluetooth Vela Peer'}
                </button>
              )}

              {nfcActive && dropMode === 'send' && (
                <button
                  type="button"
                  onClick={() => {
                    if (typeof (window as any).VelaNative !== 'undefined' && typeof (window as any).VelaNative.startNfcBeam === 'function') {
                      (window as any).VelaNative.startNfcBeam();
                    }
                    onBeamViaNfc();
                  }}
                  disabled={isBeamingNfc || selectedFiles.length === 0}
                  className="min-h-[42px] px-3.5 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs font-medium hover:opacity-90 disabled:opacity-45 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Nfc className="w-4 h-4" aria-hidden="true" />
                  {isBeamingNfc ? 'Hold Phone Near NFC…' : 'NFC Tap-to-Beam'}
                </button>
              )}

              {nfcActive && dropMode === 'receive' && (
                <button
                  type="button"
                  onClick={() => {
                    if (typeof (window as any).VelaNative !== 'undefined' && typeof (window as any).VelaNative.startNfcBeam === 'function') {
                      (window as any).VelaNative.startNfcBeam();
                    }
                    onToggleNfcListen();
                  }}
                  className={`min-h-[42px] px-3.5 py-2 rounded-full text-xs font-medium transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                    nfcListening
                      ? 'bg-[var(--md-tertiary)] text-[var(--md-on-tertiary)]'
                      : 'bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] hover:opacity-90'
                  }`}
                >
                  <Nfc className="w-4 h-4" aria-hidden="true" />
                  {nfcListening ? 'NFC Listening… (Stop)' : 'Listen for NFC Tap'}
                </button>
              )}

              {wifiActive && !isNativeApp && !isNativePluginReady && (
                <a
                  href="?drop=receive"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[42px] px-3.5 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] transition inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  Open 2nd Receiver Tab
                </a>
              )}

              <button
                type="button"
                onClick={() => void handleShareReceiveLink()}
                className="min-h-[42px] px-3.5 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
                Share Receiver Link
              </button>

              <button
                type="button"
                onClick={() => void handleCopyReceiveLink()}
                className="min-h-[42px] px-3.5 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                {copiedReceiveLink ? (
                  <Check className="w-3.5 h-3.5 text-[var(--md-success)]" aria-hidden="true" />
                ) : (
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                {copiedReceiveLink ? 'Receiver Link Copied' : 'Copy Receiver Link'}
              </button>
            </div>

            {peers.length === 0 && (
              <p className="text-xs text-[var(--md-on-surface-variant)] leading-relaxed">
                {isNativeApp || isNativePluginReady
                  ? 'Open Vela SFTP on another phone or computer on the same Wi-Fi (or tap Share Receiver Link / scan the QR code) to connect on Local Wi-Fi Mode.'
                  : 'Open Vela SFTP on another phone or computer on the same Wi-Fi (or click Open 2nd Receiver Tab above) and it will appear instantly on this radar. Only authenticated Vela SFTP users can join.'}
              </p>
            )}
          </div>
        </section>

        {/* Right Column: Send File Tray (Send Mode) OR Receiver Desk & History (Receive Mode) */}
        <section className="lg:col-span-6 min-w-0 rounded-3xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] p-5 sm:p-6 flex flex-col justify-between gap-5">
          {dropMode === 'send' ? (
            <>
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-semibold text-[var(--md-on-surface)]">
                      Files to Beam
                    </h3>
                    <p className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
                      {totalStagedCount > 0 ? (
                        <>
                          <span className="font-mono-tabular font-semibold text-[var(--md-on-surface)]">
                            {totalStagedCount}
                          </span>{' '}
                          {totalStagedCount === 1 ? 'file' : 'files'} ·{' '}
                          <span className="font-mono-tabular">{formatBytes(totalSelectedBytes)}</span>{' '}
                          · Unlimited size
                        </>
                      ) : (
                        'Pick any files or folders, then tap a Vela SFTP peer on the radar'
                      )}
                    </p>
                  </div>

                  {totalStagedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        onClearFiles();
                        onClearNativeFiles?.();
                      }}
                      className="text-xs font-medium text-[var(--md-on-surface-variant)] hover:text-[var(--md-error)] transition cursor-pointer"
                    >
                      Clear all
                    </button>
                  )}
                </div>

                {/* Quick Pick Toolbar */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (isNativePluginReady && onPickNativeFiles) {
                        onPickNativeFiles('files');
                      } else {
                        filePickerRef.current?.click();
                      }
                    }}
                    disabled={!wifiCompliant}
                    className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] text-xs sm:text-sm font-medium hover:opacity-90 disabled:opacity-45 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Plus className="w-4 h-4" aria-hidden="true" />
                    Add Files
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (isNativePluginReady && onPickNativeFiles) {
                        onPickNativeFiles('folder');
                      } else {
                        folderPickerRef.current?.click();
                      }
                    }}
                    disabled={!wifiCompliant}
                    className="min-h-[42px] px-4 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs sm:text-sm font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] disabled:opacity-45 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <FolderPlus className="w-4 h-4" aria-hidden="true" />
                    Add Folder
                  </button>
                  <button
                    type="button"
                    onClick={onLoadSampleFiles}
                    disabled={!wifiCompliant}
                    className="min-h-[42px] px-4 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container)] hover:text-[var(--md-on-surface)] disabled:opacity-45 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
                    Sample Files
                  </button>
                </div>

                {/* File List or Clean Empty State */}
                {totalStagedCount === 0 ? (
                  <div className="rounded-2xl border border-dashed border-[var(--md-outline-variant)] py-10 px-5 text-center space-y-2">
                    <FileIcon
                      className="w-7 h-7 mx-auto text-[var(--md-on-surface-variant)]"
                      aria-hidden="true"
                    />
                    <p className="text-sm font-medium text-[var(--md-on-surface)]">
                      No files staged for Vela Drop
                    </p>
                    <p className="text-xs text-[var(--md-on-surface-variant)] max-w-sm mx-auto">
                      Add photos, videos, APKs, or full folders of any size. They stream directly
                      device-to-device with AES-256-GCM encryption.
                    </p>
                  </div>
                ) : (
                  <ul className="divide-y divide-[var(--md-outline-variant)] max-h-[240px] overflow-y-auto pr-1">
                    {nativeStagedFiles.map((doc, idx) => (
                      <li
                        key={`${doc.uri}-${idx}`}
                        className="py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-xs sm:text-sm font-medium text-[var(--md-on-surface)] truncate">
                            {doc.relativePath || doc.name}
                          </p>
                          <p className="font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)]">
                            {formatBytes(doc.size)} · Scoped Storage Stream
                          </p>
                        </div>
                        {onRemoveNativeFile && (
                          <button
                            type="button"
                            onClick={() => onRemoveNativeFile(idx)}
                            aria-label={`Remove ${doc.name}`}
                            className="min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center text-[var(--md-on-surface-variant)] hover:text-[var(--md-error)] hover:bg-[var(--md-surface-container)] transition cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-4 h-4" aria-hidden="true" />
                          </button>
                        )}
                      </li>
                    ))}
                    {selectedFiles.map((file, idx) => (
                      <li
                        key={`${file.name}-${file.size}-${idx}`}
                        className="py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-xs sm:text-sm font-medium text-[var(--md-on-surface)] truncate">
                            {file.name}
                          </p>
                          <p className="font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)]">
                            {formatBytes(file.size)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onRemoveFile(idx)}
                          aria-label={`Remove ${file.name}`}
                          className="min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center text-[var(--md-on-surface-variant)] hover:text-[var(--md-error)] hover:bg-[var(--md-surface-container)] transition cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Selected Peer Target & Direct Beam Action */}
              <div className="pt-4 border-t border-[var(--md-outline-variant)] space-y-3">
                {peers.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-[var(--md-on-surface-variant)]">
                      Discovered Vela SFTP Peers
                    </p>
                    <div className="space-y-1.5 max-h-[120px] overflow-y-auto">
                      {peers.map((peer) => {
                        const isSelected = selectedPeer?.id === peer.id;
                        return (
                          <button
                            key={peer.id}
                            type="button"
                            onClick={() => setSelectedPeerId(peer.id)}
                            className={`w-full px-3.5 py-2.5 rounded-2xl border text-left flex items-center justify-between gap-3 transition cursor-pointer ${
                              isSelected
                                ? 'border-[var(--md-primary)] bg-[var(--md-primary-container)]/40'
                                : 'border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-container)]'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="text-xs sm:text-sm font-semibold text-[var(--md-on-surface)] truncate">
                                {peer.deviceName}
                              </div>
                              <div className="text-[11px] text-[var(--md-on-surface-variant)] truncate">
                                <span className="font-mono-tabular">{peer.velaTag}</span> ·{' '}
                                {getSourceChannelLabel(peer.source, peer.discoveryMode)} ·{' '}
                                {peer.dropMode === 'receive' ? 'Waiting to Receive' : 'Online'}
                              </div>
                            </div>
                            <span className="text-xs font-medium text-[var(--md-primary)] whitespace-nowrap shrink-0">
                              {isSelected ? 'Selected' : 'Select'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  disabled={
                    !wifiCompliant ||
                    totalStagedCount === 0 ||
                    !selectedPeer ||
                    isBusyTransferring
                  }
                  onClick={() => {
                    if (selectedPeer) onBeamToPeer(selectedPeer);
                  }}
                  className="w-full min-h-[48px] px-5 py-3 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-sm font-semibold hover:opacity-90 disabled:opacity-45 transition inline-flex items-center justify-center gap-2 min-w-0 cursor-pointer"
                >
                  <Send className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    {isBusyTransferring
                      ? 'Transfer In Progress…'
                      : selectedPeer
                        ? `Beam ${totalStagedCount || ''} ${
                            totalStagedCount === 1 ? 'File' : 'Files'
                          } to ${selectedPeer.deviceName}`
                        : 'Select a Vela Peer on Radar to Beam'}
                  </span>
                </button>
              </div>
            </>
          ) : (
            /* RECEIVE MODE DESK */
            <div className="flex flex-col justify-between h-full gap-5">
              <div className="space-y-4">
                <div>
                  <h3 className="text-base font-semibold text-[var(--md-on-surface)]">
                    Ready to Receive Files
                  </h3>
                  <p className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
                    Nearby Vela SFTP senders see your device on their radar and can push files
                    directly to you.
                  </p>
                </div>

                {/* Editable Device Display Name */}
                <div className="space-y-1.5">
                  <label
                    htmlFor="vela-drop-device-name"
                    className="block text-xs font-medium text-[var(--md-on-surface-variant)]"
                  >
                    Your Radar Display Name
                  </label>
                  <input
                    id="vela-drop-device-name"
                    type="text"
                    value={deviceName}
                    maxLength={48}
                    onChange={(e) => onChangeDeviceName(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-sm text-[var(--md-on-surface)] focus:outline-none focus:border-[var(--md-primary)]"
                  />
                </div>

                {/* QR & Proprietary Vela Identity Summary */}
                <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 pt-2">
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt="Scan to open Vela Drop on another device"
                      referrerPolicy="no-referrer"
                      className="w-[132px] h-[132px] rounded-2xl bg-white p-2 border border-[var(--md-outline-variant)] shrink-0"
                    />
                  ) : (
                    <div className="w-[132px] h-[132px] rounded-2xl bg-[var(--md-surface-container)] border border-[var(--md-outline-variant)] flex items-center justify-center shrink-0">
                      <Radar className="w-7 h-7 text-[var(--md-on-surface-variant)]" />
                    </div>
                  )}

                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--md-success)]">
                      <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                      Proprietary Vela SFTP Verified
                    </div>
                    <p className="text-xs text-[var(--md-on-surface-variant)] leading-relaxed">
                      Handle{' '}
                      <span className="font-mono-tabular font-semibold text-[var(--md-on-surface)]">
                        {selfVelaTag}
                      </span>{' '}
                      · Channel{' '}
                      <span className="font-medium text-[var(--md-on-surface)]">
                        {getVisibleDropDiscoveryLabel(discoveryMode, supportsNfc)}
                      </span>
                    </p>
                    <p className="text-xs text-[var(--md-on-surface-variant)] leading-relaxed">
                      Scan this QR on a second phone or laptop on the same network to join Vela Drop
                      instantly.
                      {supportsNfc && ' Native Android also supports tap-to-pair with NFC.'}
                    </p>
                  </div>
                </div>
              </div>

              <div className="pt-4 border-t border-[var(--md-outline-variant)] flex items-center justify-between gap-3 text-xs text-[var(--md-on-surface-variant)]">
                <span>Incoming files decrypt locally via AES-256-GCM</span>
                <span className="font-mono-tabular font-medium text-[var(--md-on-surface)]">
                  0 B server storage
                </span>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Receive from Link or Code inside the APK (always accessible in Drop Send & Receive modes) */}
      {onOpenShareLinkOrCode && (
        <section className="rounded-3xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] p-5 sm:p-6 space-y-2.5 min-w-0">
          <form onSubmit={(e) => void handleOpenPastedLink(e)} className="space-y-2.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--md-on-surface)]">
              <Link2 className="w-4 h-4 text-[var(--md-primary)] shrink-0" aria-hidden="true" />
              <span>Receive from Link or Code</span>
            </div>
            <p className="text-xs text-[var(--md-on-surface-variant)] leading-relaxed">
              Paste a shared <span className="font-mono-tabular">https://</span> or{' '}
              <span className="font-mono-tabular">vela://</span> link, compressed{' '}
              <span className="font-mono-tabular">z.</span> token, or 6-character pairing code to
              receive directly inside Vela SFTP.
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={pasteInput}
                onChange={(e) => {
                  setPasteInput(e.target.value);
                  if (pasteError) setPasteError(null);
                }}
                placeholder="Paste share link, vela:// URL, or pairing code…"
                aria-label="Receive from Link or Code"
                className="flex-1 min-w-0 min-h-[44px] px-3.5 py-2 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] font-mono-tabular text-xs text-[var(--md-on-surface)] placeholder:font-sans focus:outline-none focus:border-[var(--md-primary)]"
              />
              <button
                type="submit"
                disabled={pasteBusy || !pasteInput.trim()}
                className="min-h-[44px] px-5 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs sm:text-sm font-semibold hover:opacity-90 disabled:opacity-45 transition inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer shrink-0"
              >
                <ArrowDownToLine className="w-4 h-4" aria-hidden="true" />
                {pasteBusy ? 'Opening…' : 'Open & Receive'}
              </button>
            </div>
            {pasteError && (
              <p role="alert" className="text-xs text-[var(--md-error)]">
                {pasteError}
              </p>
            )}
          </form>
        </section>
      )}

      {/* Direct IP / Router Port Mode (LAN IP, Public IPv4, Public IPv6, Copyable Links) */}
      {onRefreshDirectIp && (
        <DirectIpModeCard
          snapshot={directIpSnapshot ?? INITIAL_DIRECT_IP_SNAPSHOT}
          onRefresh={onRefreshDirectIp}
          publicIpLookupEnabled={publicIpLookupEnabled}
          onTogglePublicIpLookup={onTogglePublicIpLookup}
          defaultSftpPort={directSftpPort}
          defaultHttpPort={directHttpPort}
          defaultUsername={directSftpUsername}
          localSftpRunning={localSftpRunning}
          variant="tonal"
        />
      )}

      {/* Recent Vela Drop Transfer History */}
      {history.length > 0 && (
        <section className="rounded-3xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] p-5 sm:p-6 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm sm:text-base font-semibold text-[var(--md-on-surface)]">
              Recent Vela Drops
            </h3>
            <span className="font-mono-tabular text-xs text-[var(--md-on-surface-variant)]">
              {history.length} completed
            </span>
          </div>

          <div className="divide-y divide-[var(--md-outline-variant)]">
            {history.map((entry) => (
              <div
                key={entry.id}
                className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs sm:text-sm font-medium text-[var(--md-on-surface)]">
                    <CheckCircle2
                      className="w-4 h-4 text-[var(--md-success)] shrink-0"
                      aria-hidden="true"
                    />
                    <span className="truncate">{entry.summaryName}</span>
                  </div>
                  <div className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
                    {entry.direction === 'sent' ? 'Sent to' : 'Received from'} {entry.peerName} (
                    <span className="font-mono-tabular">{entry.peerVelaTag}</span>) ·{' '}
                    {entry.discoveryChannel} · {formatClock(entry.completedAt)}
                  </div>
                </div>

                <div className="font-mono-tabular text-xs text-[var(--md-on-surface-variant)] sm:text-right shrink-0">
                  <span className="font-semibold text-[var(--md-on-surface)]">
                    {formatBytes(entry.totalSize)}
                  </span>{' '}
                  · {formatSpeedByUnit(entry.averageSpeedMBps, speedUnit)}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
