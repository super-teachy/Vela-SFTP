import React from 'react';
import {
  Activity,
  Bluetooth,
  Cable,
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  Moon,
  Nfc,
  Package,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import { formatClock } from '../lib/format';
import { isBluetoothEnabled, isNfcEnabled } from '../lib/proximityRadio';
import { VELA_THEME_PALETTES } from '../lib/themes';
import { WIFI_RADIO_PROFILES } from '../lib/wifiGuard';
import type {
  LinkProbeResult,
  MaterialSeed,
  MultiRadioFusionProfile,
  ProximityMode,
  WifiRadioProfile,
  WifiStandardId,
} from '../types/transfer';

interface SecurityRadioPanelProps {
  wifiProfile: WifiRadioProfile;
  fusionProfile: MultiRadioFusionProfile;
  proximityMode: ProximityMode;
  nfcListening: boolean;
  isWritingNfc: boolean;
  isScanningBluetooth: boolean;
  linkProbe: LinkProbeResult | null;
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
}


export const SecurityRadioPanel: React.FC<SecurityRadioPanelProps> = ({
  wifiProfile,
  fusionProfile,
  proximityMode,
  nfcListening,
  isWritingNfc,
  isScanningBluetooth,
  linkProbe,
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
}) => {
  const btEnabled = isBluetoothEnabled(proximityMode);
  const nfcEnabled = isNfcEnabled(proximityMode);

  return (
    <div className="space-y-6">
      {/* Wi-Fi 5+ Strict Hardware Gate */}
      <section className="m3-surface rounded-3xl p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[var(--md-outline-variant)]">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-[var(--md-on-surface)] tracking-tight">
              Wi-Fi 5+ Radio Enforcement Gate
            </h2>
            <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-0.5">
              Requires IEEE 802.11ac (Wi-Fi 5) or newer on 5 GHz / 6 GHz. Verified on both Android client and SFTP relay server (HTTP 426 gate).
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
              {wifiProfile.compliant ? 'Allowed (Wi-Fi 5+)' : 'Blocked'}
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
            <div className="text-xs text-[var(--md-on-surface-variant)]">Last Verified</div>
            <div className="font-mono-tabular text-sm font-semibold text-[var(--md-on-surface)] mt-0.5">
              {linkProbe ? formatClock(linkProbe.checkedAt) : 'Not probed'}
            </div>
          </div>
        </div>

        {/* Radio Profile Selector (Test Compliant vs Blocked Hardware Links) */}
        <div className="pt-5">
          <div className="text-xs font-medium text-[var(--md-on-surface-variant)] mb-3">
            Active Radio Link Profile (select a legacy band below to verify strict Wi-Fi 5+ lockout)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {WIFI_RADIO_PROFILES.map((profile) => {
              const selected = profile.id === wifiProfile.id;
              return (
                <button
                  key={profile.id}
                  type="button"
                  onClick={() => onSelectWifiStandard(profile.id)}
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

      {/* Multi-Radio Extreme-Speed Acceleration (Wi-Fi + Bluetooth + NFC) */}
      <section className="m3-surface rounded-3xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[var(--md-outline-variant)]">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-2xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] flex items-center justify-center shrink-0">
              <Zap className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-semibold text-[var(--md-on-surface)] tracking-tight">
                Multi-Radio Turbo Acceleration (Wi-Fi + Bluetooth + NFC)
              </h2>
              <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-0.5 leading-relaxed">
                Combines parallel Wi-Fi 5+ encrypted data lanes with Bluetooth out-of-band Vela SFTP
                control signaling and NFC instant handshake to eliminate round-trip stalls and
                maximize local transfer throughput.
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
            aria-label="Vela SFTP Bluetooth and NFC communication mode"
            className="inline-flex flex-wrap items-center p-1 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] self-start"
          >
            {(
              [
                { id: 'nfc+bluetooth', label: 'NFC + Bluetooth (6×)' },
                { id: 'bluetooth', label: 'Bluetooth Only (4×)' },
                { id: 'nfc', label: 'NFC Only (4×)' },
              ] as const
            ).map((opt) => {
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
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-[var(--md-outline-variant)]">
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
              {fusionProfile.bluetoothRole || 'Disabled in NFC-only mode'}
            </p>
          </div>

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
        </div>

        {/* Direct Bluetooth & NFC Communication Actions */}
        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[var(--md-outline-variant)]">
          {btEnabled && (
            <button
              type="button"
              onClick={onScanBluetooth}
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
                onClick={onToggleNfcListen}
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
                onClick={onWriteNfcTag}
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
