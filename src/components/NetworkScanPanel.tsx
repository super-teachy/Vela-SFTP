import React, { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  Bluetooth,
  Cable,
  Check,
  CheckCircle2,
  Copy,
  Laptop,
  Link2,
  Nfc,
  Radar,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  Smartphone,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { formatClock, formatShortHash } from '../lib/format';
import { triggerHapticFeedback } from '../lib/haptics';
import {
  isBluetoothEnabled,
  isNfcEnabled,
  type ProximityCapabilities,
} from '../lib/proximityRadio';
import { isGitHubPagesStaticHostWithoutServer, shareBaseUrl } from '../lib/serverConfig';
import type {
  DiscoveredDevice,
  NetworkInterfaceSummary,
  ProximityMode,
  SftpSessionState,
} from '../types/transfer';

declare global {
  interface Window {
    velaDesktop?: {
      getNetworkUrl(): Promise<string>;
    };
  }
}

type MediumFilter = 'all' | 'wifi' | 'ethernet' | 'bluetooth' | 'nfc';

interface NetworkScanPanelProps {
  devices: DiscoveredDevice[];
  interfaces: NetworkInterfaceSummary[];
  selfDeviceId: string;
  session: SftpSessionState | null;
  autoScanEnabled: boolean;
  isScanning: boolean;
  lastScannedAt: number | null;
  wifiCompliant: boolean;
  connectingDeviceId: string | null;
  proximityMode: ProximityMode;
  proximityCapabilities: ProximityCapabilities;
  nfcListening: boolean;
  isWritingNfc: boolean;
  isScanningBluetooth: boolean;
  isNativePluginReady?: boolean;
  isBleAdvertising?: boolean;
  proximityStatusMessage: string | null;
  onToggleAutoScan: (enabled: boolean) => void;
  onScanNow: () => void;
  onConnectDevice: (device: DiscoveredDevice) => void;
  onChangeProximityMode: (mode: ProximityMode) => void;
  onToggleNfcListen: () => void;
  onWriteNfcTag: () => void;
  onScanBluetooth: () => void;
  onToggleBleAdvertise?: () => void;
  onDropFilesOnNearby?: (files: File[]) => void;
}

const PROXIMITY_MODE_OPTIONS: Array<{ id: ProximityMode; label: string }> = [
  { id: 'nfc+bluetooth', label: 'NFC + Bluetooth' },
  { id: 'bluetooth', label: 'Bluetooth Only' },
  { id: 'nfc', label: 'NFC Only' },
];

export const NetworkScanPanel: React.FC<NetworkScanPanelProps> = ({
  devices,
  interfaces,
  selfDeviceId,
  session,
  autoScanEnabled,
  isScanning,
  lastScannedAt,
  wifiCompliant,
  connectingDeviceId,
  proximityMode,
  proximityCapabilities,
  nfcListening,
  isWritingNfc,
  isScanningBluetooth,
  isNativePluginReady = false,
  isBleAdvertising = false,
  proximityStatusMessage,
  onToggleAutoScan,
  onScanNow,
  onConnectDevice,
  onChangeProximityMode,
  onToggleNfcListen,
  onWriteNfcTag,
  onScanBluetooth,
  onToggleBleAdvertise,
  onDropFilesOnNearby,
}) => {
  const [mediumFilter, setMediumFilter] = useState<MediumFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [isDraggingOverRadar, setIsDraggingOverRadar] = useState(false);
  const staticHostWithoutServer = isGitHubPagesStaticHostWithoutServer();

  const btActive = isBluetoothEnabled(proximityMode);
  const nfcActive = isNativePluginReady && isNfcEnabled(proximityMode);
  const proximityModeOptions = isNativePluginReady
    ? PROXIMITY_MODE_OPTIONS
    : PROXIMITY_MODE_OPTIONS.filter((option) => option.id === 'bluetooth');

  const matchesBluetooth = (d: DiscoveredDevice) =>
    d.medium === 'bluetooth' ||
    d.medium === 'nfc+bluetooth' ||
    Boolean(d.proximityRadios?.includes('bluetooth'));

  const matchesNfc = (d: DiscoveredDevice) =>
    d.medium === 'nfc' ||
    d.medium === 'nfc+bluetooth' ||
    Boolean(d.proximityRadios?.includes('nfc'));

  const counts = useMemo(() => {
    let wifi = 0;
    let ethernet = 0;
    let bluetooth = 0;
    let nfc = 0;
    for (const d of devices) {
      if (d.medium === 'ethernet') ethernet++;
      else if (d.medium === 'wifi') wifi++;
      if (matchesBluetooth(d)) bluetooth++;
      if (matchesNfc(d)) nfc++;
    }
    const all = devices.filter((device) => isNativePluginReady || device.medium !== 'nfc').length;
    return { all, wifi, ethernet, bluetooth, nfc };
  }, [devices, isNativePluginReady]);

  const filteredDevices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return devices.filter((d) => {
      if (!isNativePluginReady && d.medium === 'nfc') return false;
      if (mediumFilter === 'wifi' && d.medium !== 'wifi') return false;
      if (mediumFilter === 'ethernet' && d.medium !== 'ethernet') return false;
      if (mediumFilter === 'bluetooth' && !matchesBluetooth(d)) return false;
      if (mediumFilter === 'nfc' && !matchesNfc(d)) return false;

      if (
        q &&
        !d.deviceName.toLowerCase().includes(q) &&
        !d.ipAddress.toLowerCase().includes(q) &&
        !d.linkLabel.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [devices, isNativePluginReady, mediumFilter, searchQuery]);

  const pairedPeerIds = useMemo(
    () => new Set(session?.peers.map((p) => p.id) ?? []),
    [session]
  );

  const pairedFingerprints = useMemo(
    () => new Set(session?.peers.map((p) => p.fingerprint) ?? []),
    [session]
  );

  const handleCopyLanUrl = async () => {
    try {
      const networkUrl = await window.velaDesktop?.getNetworkUrl();
      await navigator.clipboard.writeText(networkUrl || shareBaseUrl());
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // Clipboard blocked in sandbox
    }
  };

  return (
    <div className="space-y-6 overflow-x-hidden max-w-full min-w-0">
      <section
        aria-label="Automatic local network and proximity scanner"
        className="m3-surface rounded-3xl p-5 sm:p-6 transition-colors"
      >
        {/* Header & Auto-Scan Controls */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 border-b border-[var(--md-outline-variant)]">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-2xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] flex items-center justify-center shrink-0">
              <Radar className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-semibold text-[var(--md-on-surface)] tracking-tight">
                Auto-Scan Local &amp; Nearby Devices
              </h2>
              <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-0.5">
                Finds nearby Vela SFTP users and local endpoints across Wi-Fi, Ethernet, and Bluetooth for instant encrypted pairing.
                {isNativePluginReady && ' Native Android also supports NFC pairing.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <div className="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-full bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)]">
              <span className="text-xs font-medium text-[var(--md-on-surface)] whitespace-nowrap">
                Auto-Scan
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={autoScanEnabled}
                aria-label="Toggle automatic network scanning"
                onClick={() => onToggleAutoScan(!autoScanEnabled)}
                className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer ${
                  autoScanEnabled ? 'bg-[var(--md-primary)]' : 'bg-[var(--md-outline-variant)]'
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-[var(--md-surface-container-high)] shadow-xs transition-transform ${
                    autoScanEnabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <button
              type="button"
              onClick={onScanNow}
              disabled={isScanning}
              className="min-h-[44px] px-4 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs sm:text-sm font-medium hover:opacity-90 disabled:opacity-55 transition inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${isScanning ? 'animate-spin' : ''}`} />
              {isScanning ? 'Scanning…' : 'Scan Now'}
            </button>
          </div>
        </div>

        {staticHostWithoutServer && (
          <div
            role="status"
            className="mt-4 flex items-start gap-3 rounded-2xl border border-[var(--md-error)]/30 bg-[var(--md-error-container)]/35 p-4 text-[var(--md-on-surface)]"
          >
            <ShieldAlert
              className="mt-0.5 h-5 w-5 shrink-0 text-[var(--md-error)]"
              aria-hidden="true"
            />
            <div className="space-y-1 text-xs sm:text-sm">
              <p className="font-semibold">GitHub Pages cannot host local-network discovery.</p>
              <p className="text-[var(--md-on-surface-variant)]">
                Run <code>npm run dev</code> on a computer on this Wi-Fi, then open{' '}
                <code>http://&lt;LAN-IP&gt;:3000</code> on every device. You can also configure a
                reachable Vela server URL in Settings. Web Bluetooth needs HTTPS; use a trusted
                HTTPS LAN server or the Android app to use Bluetooth scanning.
              </p>
            </div>
          </div>
        )}

        {/* Animated Material 3 Scan Sweep Track */}
        <div className="h-1 w-full bg-[var(--md-surface-container)] overflow-hidden relative">
          {(isScanning || autoScanEnabled || nfcListening || isScanningBluetooth) && (
            <motion.div
              className="h-full w-1/3 rounded-full bg-[var(--md-primary)]"
              initial={{ x: '-100%' }}
              animate={{ x: ['-100%', '300%'] }}
              transition={{
                duration: isScanning || isScanningBluetooth ? 0.9 : 3.2,
                repeat: Infinity,
                ease: 'linear',
              }}
            />
          )}
        </div>

        {/* Interactive Sonar / Radar Canvas + Drag-and-Drop Zone */}
        <div
          onDragOver={(e) => {
            if (!onDropFilesOnNearby) return;
            e.preventDefault();
            setIsDraggingOverRadar(true);
          }}
          onDragLeave={() => setIsDraggingOverRadar(false)}
          onDrop={(e) => {
            if (!onDropFilesOnNearby) return;
            e.preventDefault();
            setIsDraggingOverRadar(false);
            const dropped = Array.from(e.dataTransfer.files || []);
            if (dropped.length > 0) {
              triggerHapticFeedback('tap');
              onDropFilesOnNearby(dropped);
            }
          }}
          className={`relative mt-4 rounded-3xl border overflow-hidden transition-all ${
            isDraggingOverRadar
              ? 'border-[var(--md-primary)] bg-[var(--md-primary-container)]/35 scale-[0.995]'
              : 'border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)]'
          }`}
        >
          <div className="relative h-64 sm:h-72 w-full flex items-center justify-center overflow-hidden">
            {/* Concentric Sonar Pulse Rings */}
            {[1, 2, 3].map((ring) => (
              <motion.div
                key={ring}
                aria-hidden="true"
                className="absolute rounded-full border border-[var(--md-primary)]/25 pointer-events-none"
                style={{ width: `${ring * 76}px`, height: `${ring * 76}px` }}
                animate={
                  isScanning || autoScanEnabled
                    ? { scale: [0.95, 1.06, 0.95], opacity: [0.45, 0.15, 0.45] }
                    : undefined
                }
                transition={{
                  duration: 2.6,
                  delay: ring * 0.45,
                  repeat: Infinity,
                  ease: 'easeInOut',
                }}
              />
            ))}

            {/* Central Self Beacon */}
            <div className="relative z-10 flex flex-col items-center pointer-events-none">
              <div className="w-14 h-14 rounded-2xl bg-[var(--md-primary)] text-[var(--md-on-primary)] flex items-center justify-center shadow-sm">
                <Radar className={`w-6 h-6 ${isScanning ? 'animate-spin' : ''}`} aria-hidden="true" />
              </div>
              <span className="mt-1.5 px-2.5 py-0.5 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-[10px] font-semibold text-[var(--md-on-surface)]">
                This Device
              </span>
            </div>

            {/* Clickable Discovered Peer Avatars on Radar Orbit */}
            {filteredDevices
              .filter((d) => d.id !== selfDeviceId)
              .slice(0, 8)
              .map((peer, idx, arr) => {
                const total = Math.max(1, arr.length);
                const angle = (-55 + (idx * 360) / total) * (Math.PI / 180);
                const radiusPct = idx % 2 === 0 ? 34 : 42;
                const leftPct = 50 + Math.cos(angle) * radiusPct;
                const topPct = 50 + Math.sin(angle) * radiusPct;
                const PeerIcon = peer.isHostReceiver
                  ? Server
                  : peer.role === 'android'
                    ? Smartphone
                    : Laptop;
                const linkBadge =
                  peer.medium === 'bluetooth'
                    ? 'BLE'
                    : peer.medium === 'nfc'
                      ? 'NFC'
                      : peer.ipAddress.startsWith('192.168.43.') || peer.ipAddress.startsWith('192.168.49.')
                        ? 'Hotspot'
                        : peer.medium === 'wifi'
                          ? 'Wi-Fi LAN'
                          : 'Direct P2P';

                return (
                  <button
                    key={peer.id}
                    type="button"
                    onClick={() => {
                      triggerHapticFeedback('tap');
                      onConnectDevice(peer);
                    }}
                    style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 z-20 group flex flex-col items-center cursor-pointer active:scale-95 transition-transform"
                    title={`1-tap connect to ${peer.deviceName} (${peer.ipAddress})`}
                  >
                    <span className="w-11 h-11 rounded-2xl bg-[var(--md-surface-container-high)] border border-[var(--md-primary)]/50 text-[var(--md-primary)] group-hover:bg-[var(--md-primary)] group-hover:text-[var(--md-on-primary)] flex items-center justify-center shadow-xs transition-colors">
                      <PeerIcon className="w-5 h-5" aria-hidden="true" />
                    </span>
                    <span className="mt-1 px-2 py-0.5 rounded-full bg-[var(--md-surface)]/95 border border-[var(--md-outline-variant)] text-[10px] font-semibold text-[var(--md-on-surface)] max-w-[110px] truncate">
                      {peer.deviceName}
                    </span>
                    <span className="text-[9px] font-mono-tabular text-[var(--md-on-surface-variant)] bg-[var(--md-surface)]/85 px-1.5 rounded-full">
                      {linkBadge} · {peer.ipAddress}
                    </span>
                  </button>
                );
              })}

            {filteredDevices.filter((d) => d.id !== selfDeviceId).length === 0 && (
              <div className="absolute bottom-3 inset-x-4 text-center">
                {isScanning ? (
                  <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs text-[var(--md-on-surface-variant)]">
                    <span className="w-2 h-2 rounded-full bg-[var(--md-primary)] animate-ping" />
                    Scanning Wi-Fi LAN, Hotspot &amp; mDNS peers…
                  </div>
                ) : (
                  <span className="text-xs text-[var(--md-on-surface-variant)]">
                    {onDropFilesOnNearby
                      ? 'Tap a discovered peer avatar for 1-tap transfer or drop files here'
                      : 'Tap Scan Now to discover Wi-Fi LAN and mDNS peers'}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Skeleton Loader while initial scan is running */}
        {isScanning && filteredDevices.length === 0 && (
          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3" aria-label="Scanning for devices">
            {[0, 1].map((skeleton) => (
              <div
                key={skeleton}
                className="p-4 rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] animate-pulse flex items-center gap-3"
              >
                <div className="w-10 h-10 rounded-2xl bg-[var(--md-surface-container)] shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-2/3 rounded bg-[var(--md-surface-container)]" />
                  <div className="h-2.5 w-1/2 rounded bg-[var(--md-surface-container)]" />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Bluetooth Proximity Communication Controls */}
        <div className="py-4 border-b border-[var(--md-outline-variant)] space-y-3.5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="text-xs sm:text-sm font-semibold text-[var(--md-on-surface)] flex items-center gap-2">
                <Bluetooth className="w-4 h-4 text-[var(--md-primary)]" aria-hidden="true" />
                {isNativePluginReady && (
                  <Nfc className="w-4 h-4 text-[var(--md-tertiary)]" aria-hidden="true" />
                )}
                <span>
                  Nearby Proximity Radio ({isNativePluginReady ? 'NFC & Bluetooth' : 'Bluetooth'})
                </span>
              </div>
              <p className="text-xs text-[var(--md-on-surface-variant)]">
                {isNativePluginReady
                  ? 'Use NFC and Bluetooth together, or switch radios to search nearby Vela SFTP users and hand off pairing.'
                  : 'Use Bluetooth to find nearby Vela SFTP devices and hand off pairing.'}
              </p>
            </div>

            {/* 3-Mode Segmented Selector: NFC + Bluetooth | Bluetooth Only | NFC Only */}
            <div
              role="radiogroup"
              aria-label={`Choose ${isNativePluginReady ? 'NFC and Bluetooth' : 'Bluetooth'} proximity mode`}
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

          {/* Direct Hardware Proximity Actions + Real Capability Readout */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {btActive && (
                <>
                  <button
                    type="button"
                    onClick={onScanBluetooth}
                    disabled={isScanningBluetooth}
                    className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs font-medium hover:opacity-90 disabled:opacity-45 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Bluetooth className="w-4 h-4" aria-hidden="true" />
                    {isScanningBluetooth
                      ? 'Searching BLE…'
                      : isNativePluginReady
                        ? 'Scan & Pair BLE Peers'
                        : 'Search Bluetooth Nearby'}
                  </button>

                  {isNativePluginReady && onToggleBleAdvertise && (
                    <button
                      type="button"
                      onClick={onToggleBleAdvertise}
                      className={`min-h-[42px] px-4 py-2 rounded-full text-xs font-medium transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                        isBleAdvertising
                          ? 'bg-[var(--md-tertiary-container)] text-[var(--md-on-tertiary-container)]'
                          : 'border border-[var(--md-outline-variant)] text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)]'
                      }`}
                    >
                      <Bluetooth className="w-4 h-4" aria-hidden="true" />
                      {isBleAdvertising ? 'Stop BLE Broadcast' : 'Broadcast BLE Handshake'}
                    </button>
                  )}
                </>
              )}

              {nfcActive && (
                <>
                  <button
                    type="button"
                    onClick={onToggleNfcListen}
                    className={`min-h-[42px] px-4 py-2 rounded-full text-xs font-medium transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                      nfcListening
                        ? 'bg-[var(--md-tertiary-container)] text-[var(--md-on-tertiary-container)]'
                        : 'bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] hover:opacity-90'
                    }`}
                  >
                    <Nfc className="w-4 h-4" aria-hidden="true" />
                    {nfcListening ? 'Listening for NFC Tap (Stop)' : 'Scan NFC Nearby'}
                  </button>

                  <button
                    type="button"
                    onClick={onWriteNfcTag}
                    disabled={!session || isWritingNfc}
                    className="min-h-[42px] px-4 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] disabled:opacity-45 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Nfc className="w-4 h-4 text-[var(--md-tertiary)]" aria-hidden="true" />
                    {isWritingNfc ? 'Hold Device to NFC…' : 'Broadcast Session via NFC'}
                  </button>
                </>
              )}
            </div>

            <div className="text-[11px] font-mono-tabular text-[var(--md-on-surface-variant)] flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {isNativePluginReady && (
                <>
                  <span>
                    mDNS:{' '}
                    <strong className="text-[var(--md-on-surface)] font-medium">
                      _velasftp._tcp.
                    </strong>
                  </span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <span>
                Bluetooth:{' '}
                <strong className="text-[var(--md-on-surface)] font-medium">
                  {isNativePluginReady
                    ? 'Native BLE GATT Ready'
                    : proximityCapabilities.webBluetoothSupported
                      ? 'Ready'
                      : 'Browser Restricted'}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              {isNativePluginReady && (
                <span>
                  NFC:{' '}
                  <strong className="text-[var(--md-on-surface)] font-medium">
                    {proximityCapabilities.webNfcSupported ? 'Ready' : 'Unavailable'}
                  </strong>
                </span>
              )}
            </div>
          </div>

          {proximityStatusMessage && (
            <p className="text-xs text-[var(--md-primary)] font-medium">
              {proximityStatusMessage}
            </p>
          )}
        </div>

        {/* Detected Host Network Interfaces & Last Sweep Summary */}
        <div className="flex flex-wrap items-center justify-between gap-3 py-4 border-b border-[var(--md-outline-variant)] text-xs text-[var(--md-on-surface-variant)]">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono-tabular">
            <span className="font-sans font-medium text-[var(--md-on-surface)]">
              Active Subnets:
            </span>
            {interfaces.length > 0 ? (
              interfaces.map((iface, idx) => (
                <React.Fragment key={`${iface.name}-${iface.address}`}>
                  {idx > 0 && <span aria-hidden="true">·</span>}
                  <span className="inline-flex items-center gap-1">
                    {iface.medium === 'ethernet' ? (
                      <Cable className="w-3.5 h-3.5 text-[var(--md-tertiary)]" aria-hidden="true" />
                    ) : (
                      <Wifi className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
                    )}
                    {iface.name} ({iface.medium === 'ethernet' ? 'Ethernet' : 'Wi-Fi'}) {iface.subnet}
                  </span>
                </React.Fragment>
              ))
            ) : (
              <span>
                {staticHostWithoutServer ? 'Unavailable on static hosting' : 'Inspecting interfaces…'}
              </span>
            )}
          </div>

          <div className="font-mono-tabular shrink-0">
            {staticHostWithoutServer
              ? 'LAN scan requires a Vela server'
              : lastScannedAt
                ? `Last scan ${formatClock(lastScannedAt)}`
                : 'Starting scan…'}
            {!staticHostWithoutServer && ` · ${autoScanEnabled ? 'Every 4s' : 'Manual'}`}
          </div>
        </div>

        {/* Medium Segmented Filter (All / Wi-Fi / Ethernet / Bluetooth / NFC) + Search */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 py-4 border-b border-[var(--md-outline-variant)]">
          <div
            role="tablist"
            aria-label="Filter discovered devices by connection medium"
            className="inline-flex flex-wrap items-center p-1 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] self-start"
          >
            {([
                { id: 'all', label: `All (${counts.all})` },
                { id: 'wifi', label: `Wi-Fi (${counts.wifi})` },
                { id: 'ethernet', label: `Ethernet (${counts.ethernet})` },
                { id: 'bluetooth', label: `Bluetooth (${counts.bluetooth})` },
                ...(isNativePluginReady ? [{ id: 'nfc' as const, label: `NFC (${counts.nfc})` }] : []),
              ] as const).map((tab) => {
              const active = mediumFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setMediumFilter(tab.id)}
                  className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-medium transition whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                      : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="relative w-full lg:w-64">
            <Search
              className="w-4 h-4 text-[var(--md-on-surface-variant)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter by device or IP"
              aria-label="Filter discovered network devices"
              className="w-full min-h-[44px] pl-10 pr-4 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] text-sm text-[var(--md-on-surface)] placeholder:text-[var(--md-on-surface-variant)] focus:border-[var(--md-primary)] focus:outline-none transition"
            />
          </div>
        </div>

        {/* Discovered Devices List */}
        {filteredDevices.length === 0 ? (
          <div className="py-12 px-4 text-center">
            <p className="text-sm font-medium text-[var(--md-on-surface)]">
              No {mediumFilter === 'all' ? '' : `${mediumFilter} `}devices found matching this filter
            </p>
            <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-1 max-w-md mx-auto">
              Open Vela SFTP on another device on the same network, or use Bluetooth discovery above.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-[var(--md-outline-variant)]">
            {filteredDevices.map((device) => {
              const isSelf = device.id === selfDeviceId;
              const isPaired =
                !isSelf &&
                (pairedPeerIds.has(device.id) ||
                  pairedFingerprints.has(device.fingerprint) ||
                  (Boolean(device.sessionCode) && device.sessionCode === session?.code));
              const isConnecting = connectingDeviceId === device.id;

              const DeviceIcon = device.isHostReceiver
                ? Server
                : device.role === 'android'
                  ? Smartphone
                  : Laptop;

              const isProximityOnly = device.medium === 'bluetooth' || device.medium === 'nfc';

              const iconToneClass = !device.compliant
                ? 'bg-[var(--md-error-container)] text-[var(--md-error)]'
                : device.medium === 'ethernet' || device.medium === 'nfc'
                  ? 'bg-[var(--md-tertiary-container)] text-[var(--md-on-tertiary-container)]'
                  : 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]';

              const proximityLabel =
                device.proximityRadios && device.proximityRadios.length > 0
                  ? device.proximityRadios.includes('nfc') && device.proximityRadios.includes('bluetooth')
                    ? 'NFC + Bluetooth'
                    : device.proximityRadios.includes('bluetooth')
                      ? 'Bluetooth'
                      : 'NFC'
                  : null;

              const mediumText =
                device.medium === 'ethernet'
                  ? 'Ethernet'
                  : device.medium === 'bluetooth'
                    ? 'Bluetooth'
                    : device.medium === 'nfc'
                      ? 'NFC'
                      : 'Wi-Fi';

              return (
                <li
                  key={device.id}
                  className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 min-w-0"
                >
                  <div className="flex items-start gap-3.5 min-w-0 flex-1">
                    <div
                      className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 mt-0.5 ${iconToneClass}`}
                    >
                      <DeviceIcon className="w-5 h-5" aria-hidden="true" />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
                        <span className="text-sm sm:text-[15px] font-semibold text-[var(--md-on-surface)] min-w-0 truncate break-all">
                          {device.deviceName}
                        </span>
                        {isSelf && (
                          <span className="text-xs font-medium text-[var(--md-primary)]">
                            This Device
                          </span>
                        )}
                        {device.isHostReceiver && (
                          <span className="text-xs font-medium text-[var(--md-tertiary)]">
                            Local Host Listener
                          </span>
                        )}
                      </div>

                      {/* Clean unboxed network + proximity metadata with typographic separators */}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--md-on-surface-variant)] mt-1">
                        <span className="inline-flex items-center gap-1 font-medium text-[var(--md-on-surface)]">
                          {device.medium === 'ethernet' ? (
                            <Cable className="w-3.5 h-3.5 text-[var(--md-tertiary)]" aria-hidden="true" />
                          ) : device.medium === 'bluetooth' ? (
                            <Bluetooth className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
                          ) : device.medium === 'nfc' ? (
                            <Nfc className="w-3.5 h-3.5 text-[var(--md-tertiary)]" aria-hidden="true" />
                          ) : device.compliant ? (
                            <Wifi className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
                          ) : (
                            <WifiOff className="w-3.5 h-3.5 text-[var(--md-error)]" aria-hidden="true" />
                          )}
                          {mediumText}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{device.linkLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">
                          {isProximityOnly ? device.ipAddress : `${device.ipAddress}:${device.sftpPort}`}
                        </span>
                        {!isProximityOnly && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">
                              {device.linkSpeedMbps} Mbps · {device.rttMs} ms
                            </span>
                          </>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--md-on-surface-variant)] mt-1 font-mono-tabular">
                        <span>Key {formatShortHash(device.fingerprint)}</span>
                        {proximityLabel && !isProximityOnly && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-sans text-[var(--md-primary)] font-medium">
                              {proximityLabel} ready
                            </span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        {device.compliant ? (
                          <span className="font-sans text-[var(--md-success)] font-medium inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                            {device.medium === 'ethernet'
                              ? 'Ethernet SFTP Ready'
                              : device.medium === 'bluetooth'
                                ? 'Bluetooth Proximity Peer'
                                : device.medium === 'nfc'
                                  ? 'NFC Tap Peer'
                                  : 'Wi-Fi 5+ Ready'}
                          </span>
                        ) : (
                          <span className="font-sans text-[var(--md-error)] font-medium inline-flex items-center gap-1">
                            <ShieldAlert className="w-3 h-3" aria-hidden="true" />
                            Blocked (Wi-Fi &lt; 5)
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right Action Control */}
                  <div className="flex items-center shrink-0 self-end sm:self-center">
                    {isSelf ? (
                      <span className="text-xs font-medium text-[var(--md-on-surface-variant)] px-3 py-2">
                        Broadcasting
                      </span>
                    ) : isPaired ? (
                      <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium text-[var(--md-success)] px-3 py-2">
                        <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                        Connected
                      </span>
                    ) : !device.compliant ? (
                      <span className="text-xs font-medium text-[var(--md-error)] px-3 py-2">
                        Incompatible Link
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={!wifiCompliant || isConnecting}
                        onClick={() => onConnectDevice(device)}
                        className="min-h-[44px] px-5 py-2 rounded-full bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] text-xs sm:text-sm font-medium hover:opacity-90 disabled:opacity-40 transition inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
                      >
                        <Link2 className="w-4 h-4" aria-hidden="true" />
                        {isConnecting
                          ? 'Pairing…'
                          : device.medium === 'bluetooth'
                            ? 'Pair Bluetooth'
                            : device.medium === 'nfc'
                              ? 'Connect NFC'
                              : 'Connect SFTP'}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {/* Multi-Device Network Helper Footer */}
        <div className="mt-4 pt-4 border-t border-[var(--md-outline-variant)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs text-[var(--md-on-surface-variant)] leading-relaxed">
            Want to see another phone or desktop appear live? Open this URL on any nearby device
            connected to the same Vela server over Wi-Fi or Ethernet, or discover peers via Bluetooth.
          </p>
          <button
            type="button"
            onClick={handleCopyLanUrl}
            className="min-h-[40px] px-4 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition inline-flex items-center gap-1.5 whitespace-nowrap self-start sm:self-center cursor-pointer"
          >
            {copiedUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedUrl ? 'Copied Network URL' : 'Copy Network URL'}
          </button>
        </div>
      </section>
    </div>
  );
};
