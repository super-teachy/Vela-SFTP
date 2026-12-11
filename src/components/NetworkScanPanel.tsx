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
import {
  isBluetoothEnabled,
  isNfcEnabled,
  type ProximityCapabilities,
} from '../lib/proximityRadio';
import { shareBaseUrl } from '../lib/serverConfig';
import type {
  DiscoveredDevice,
  NetworkInterfaceSummary,
  ProximityMode,
  SftpSessionState,
} from '../types/transfer';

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
}) => {
  const [mediumFilter, setMediumFilter] = useState<MediumFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);

  const btActive = isBluetoothEnabled(proximityMode);
  const nfcActive = isNfcEnabled(proximityMode);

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
    return { all: devices.length, wifi, ethernet, bluetooth, nfc };
  }, [devices]);

  const filteredDevices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return devices.filter((d) => {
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
  }, [devices, mediumFilter, searchQuery]);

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
      await navigator.clipboard.writeText(shareBaseUrl());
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
                Finds nearby Vela SFTP users and local endpoints across Wi-Fi, Ethernet, Bluetooth, and NFC for instant encrypted pairing.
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

        {/* NFC & Bluetooth Proximity Communication Controls */}
        <div className="py-4 border-b border-[var(--md-outline-variant)] space-y-3.5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="text-xs sm:text-sm font-semibold text-[var(--md-on-surface)] flex items-center gap-2">
                <Bluetooth className="w-4 h-4 text-[var(--md-primary)]" aria-hidden="true" />
                <Nfc className="w-4 h-4 text-[var(--md-tertiary)]" aria-hidden="true" />
                <span>Nearby Proximity Radio (NFC &amp; Bluetooth)</span>
              </div>
              <p className="text-xs text-[var(--md-on-surface-variant)]">
                Use both NFC and Bluetooth together, or switch to Bluetooth only or NFC only to search nearby Vela SFTP users and hand off pairing.
              </p>
            </div>

            {/* 3-Mode Segmented Selector: NFC + Bluetooth | Bluetooth Only | NFC Only */}
            <div
              role="radiogroup"
              aria-label="Choose NFC and Bluetooth proximity mode"
              className="inline-flex flex-wrap items-center p-1 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] self-start"
            >
              {PROXIMITY_MODE_OPTIONS.map((opt) => {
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
              <span>
                Web NFC:{' '}
                <strong className="text-[var(--md-on-surface)] font-medium">
                  {proximityCapabilities.webNfcSupported ? 'Ready' : 'Android Chrome HTTPS'}
                </strong>
              </span>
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
              <span>Inspecting interfaces…</span>
            )}
          </div>

          <div className="font-mono-tabular shrink-0">
            {lastScannedAt ? `Last scan ${formatClock(lastScannedAt)}` : 'Starting scan…'} ·{' '}
            {autoScanEnabled ? 'Every 4s' : 'Manual'}
          </div>
        </div>

        {/* Medium Segmented Filter (All / Wi-Fi / Ethernet / Bluetooth / NFC) + Search */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 py-4 border-b border-[var(--md-outline-variant)]">
          <div
            role="tablist"
            aria-label="Filter discovered devices by connection medium"
            className="inline-flex flex-wrap items-center p-1 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] self-start"
          >
            {(
              [
                { id: 'all', label: `All (${counts.all})` },
                { id: 'wifi', label: `Wi-Fi (${counts.wifi})` },
                { id: 'ethernet', label: `Ethernet (${counts.ethernet})` },
                { id: 'bluetooth', label: `Bluetooth (${counts.bluetooth})` },
                { id: 'nfc', label: `NFC (${counts.nfc})` },
              ] as const
            ).map((tab) => {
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
              Open Vela SFTP on another Android phone or desktop on the same network, or use Search Bluetooth Nearby / Scan NFC Nearby above.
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
            over Wi-Fi 5+ or Ethernet, or discover peers via NFC and Bluetooth above.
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
