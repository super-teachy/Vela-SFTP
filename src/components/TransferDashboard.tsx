import React from 'react';
import { motion } from 'motion/react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Clock,
  Download,
  FolderOpen,
  Pause,
  Play,
  Send,
  X,
  Zap,
} from 'lucide-react';
import {
  formatAlternateSpeedByUnit,
  formatBytes,
  formatEta,
  formatSpeedByUnit,
} from '../lib/format';
import { getSavedTurnServerConfig } from '../lib/serverConfig';
import type {
  ActiveDownloadState,
  MultiRadioFusionProfile,
  ProximityMode,
  SpeedSample,
  SpeedUnit,
  TransferItem,
  WifiRadioProfile,
} from '../types/transfer';

interface TransferDashboardProps {
  queue: TransferItem[];
  samples?: SpeedSample[];
  activeUpload: TransferItem | undefined;
  activeDownload: ActiveDownloadState | null;
  currentUploadMBps: number;
  currentDownloadMBps: number;
  overallEtaSeconds: number | null;
  wifiProfile: WifiRadioProfile;
  fusionProfile: MultiRadioFusionProfile;
  proximityMode: ProximityMode;
  isNativePluginReady: boolean;
  speedUnit: SpeedUnit;
  hasDownloadableFiles: boolean;
  hasTransferDestination?: boolean;
  allPaused?: boolean;
  activeTransportLabel?: 'Direct LAN' | 'WebRTC P2P' | 'TURN Relay';
  onStartQueuedTransfers?: () => void;
  onTogglePauseAll?: () => void;
  onCancelActiveTransfer?: () => void;
  onToggleTurboFusion: (enabled: boolean) => void;
  onChangeProximityMode: (mode: ProximityMode) => void;
  onRunDuplexDemo: () => void;
  onPullLatestToDesktop: () => void;
}

export const TransferDashboard: React.FC<TransferDashboardProps> = ({
  queue,
  samples = [],
  activeUpload,
  activeDownload,
  currentUploadMBps,
  currentDownloadMBps,
  overallEtaSeconds,
  wifiProfile,
  fusionProfile,
  proximityMode,
  isNativePluginReady,
  speedUnit,
  hasDownloadableFiles,
  hasTransferDestination = false,
  allPaused = false,
  activeTransportLabel,
  onStartQueuedTransfers,
  onTogglePauseAll,
  onCancelActiveTransfer,
  onToggleTurboFusion,
  onChangeProximityMode,
  onRunDuplexDemo,
  onPullLatestToDesktop,
}) => {
  const queueTotalBytes = queue.reduce((acc, i) => acc + i.size, 0);
  const queueSentBytes = queue.reduce((acc, i) => acc + i.transferredBytes, 0);
  const completedCount = queue.filter((i) => i.status === 'completed').length;
  const queuedItems = queue.filter((i) => i.status === 'queued');
  const pausedItems = queue.filter((i) => i.status === 'paused');
  const attentionItems = queue.filter((i) => i.status === 'blocked' || i.status === 'failed');
  const queuedBytes = queuedItems.reduce((acc, i) => acc + i.size, 0);

  let overallProgress = 0;
  let primaryBytesDone = queueSentBytes;
  let primaryBytesTotal = queueTotalBytes;
  let progressCaption = `${completedCount} of ${queue.length} files done`;

  if (activeDownload && !activeUpload) {
    overallProgress = activeDownload.progress;
    primaryBytesDone = activeDownload.downloadedBytes;
    primaryBytesTotal = activeDownload.totalBytes;
    progressCaption = `Receiving chunk ${activeDownload.completedChunks} of ${activeDownload.totalChunks}`;
  } else if (queueTotalBytes > 0) {
    overallProgress = Math.min(100, (queueSentBytes / queueTotalBytes) * 100);
    if (!activeUpload && queuedItems.length > 0) {
      progressCaption = hasTransferDestination
        ? `${queuedItems.length} ready to stream · Tap Start Transfer`
        : `${queuedItems.length} queued · Tap Start Transfer to choose peer or SFTP target`;
    } else if (!activeUpload && pausedItems.length > 0) {
      progressCaption = `${pausedItems.length} paused · ${completedCount} of ${queue.length} done`;
    } else if (!activeUpload && attentionItems.length > 0) {
      progressCaption = `${attentionItems.length} blocked or failed · Check Queue`;
    }
  }

  const ringSize = 116;
  const strokeWidth = 9;
  const radius = (ringSize - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - overallProgress / 100);

  const linkMaxMBps = Math.max(
    20,
    wifiProfile.typicalThroughputMBps * fusionProfile.throughputBoostFactor * 1.15
  );
  const uploadGaugeRatio = Math.min(1, currentUploadMBps / linkMaxMBps);
  const downloadGaugeRatio = Math.min(1, currentDownloadMBps / linkMaxMBps);

  const activeHeadline = activeUpload
    ? `Sending ${activeUpload.name}`
    : activeDownload
      ? `Receiving ${activeDownload.fileName}`
      : queuedItems.length > 0
        ? `${queuedItems.length} ${queuedItems.length === 1 ? 'file' : 'files'} queued (${formatBytes(queuedBytes)})`
        : pausedItems.length > 0
          ? `${pausedItems.length} ${pausedItems.length === 1 ? 'file' : 'files'} paused`
          : attentionItems.length > 0
            ? `${attentionItems.length} ${attentionItems.length === 1 ? 'transfer' : 'transfers'} need attention`
            : queue.length > 0 && completedCount === queue.length
              ? 'All files delivered'
              : 'Ready to transfer';

  const isStreamActive = Boolean(activeUpload || activeDownload);
  const resolvedTransportLabel =
    activeTransportLabel ||
    (getSavedTurnServerConfig().urls ? 'TURN Relay' : wifiProfile.compliant ? 'Direct LAN' : 'WebRTC P2P');

  const sparkSamples = samples.slice(-24);
  const sparkMax = Math.max(
    1,
    ...sparkSamples.map((s) => Math.max(s.uploadMBps, s.downloadMBps))
  );
  const sparkUpPath =
    sparkSamples.length > 1
      ? sparkSamples
          .map((s, idx) => {
            const x = (idx / (sparkSamples.length - 1)) * 160;
            const y = 30 - Math.min(28, (s.uploadMBps / sparkMax) * 26);
            return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
          })
          .join(' ')
      : '';
  const sparkDownPath =
    sparkSamples.length > 1
      ? sparkSamples
          .map((s, idx) => {
            const x = (idx / (sparkSamples.length - 1)) * 160;
            const y = 30 - Math.min(28, (s.downloadMBps / sparkMax) * 26);
            return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
          })
          .join(' ')
      : '';

  return (
    <section
      aria-label="Transfer progress, live speeds, and estimated time remaining"
      className="vela-hero-surface rounded-[28px] p-5 sm:p-7 transition-colors overflow-x-hidden max-w-full"
    >
      {/* Main 3-Column Telemetry Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center min-w-0">
        {/* Column 1: Animated Overall Progress Ring */}
        <div className="lg:col-span-4 min-w-0 flex items-center gap-5">
          <div className="relative w-[116px] h-[116px] shrink-0">
            <svg
              width={ringSize}
              height={ringSize}
              viewBox={`0 0 ${ringSize} ${ringSize}`}
              className="-rotate-90"
              role="progressbar"
              aria-valuenow={Math.round(overallProgress)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Overall transfer progress"
            >
              <circle
                cx={ringSize / 2}
                cy={ringSize / 2}
                r={radius}
                fill="none"
                stroke="var(--md-surface-container)"
                strokeWidth={strokeWidth}
              />
              <motion.circle
                cx={ringSize / 2}
                cy={ringSize / 2}
                r={radius}
                fill="none"
                stroke={activeDownload && !activeUpload ? 'var(--md-tertiary)' : 'var(--md-primary)'}
                strokeWidth={strokeWidth}
                strokeLinecap="round"
                strokeDasharray={circumference}
                initial={false}
                animate={{ strokeDashoffset: dashOffset }}
                transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="font-mono-tabular text-2xl font-bold text-[var(--md-on-surface)] leading-none">
                {Math.round(overallProgress)}%
              </span>
              <span className="text-[11px] text-[var(--md-on-surface-variant)] mt-1">
                Progress
              </span>
            </div>
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5 mb-1">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-[10px] font-semibold">
                {resolvedTransportLabel}
              </span>
            </div>
            <div className="font-display text-base sm:text-lg font-bold text-[var(--md-on-surface)] truncate">
              {activeHeadline}
            </div>
            <div className="font-mono-tabular text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-1">
              {primaryBytesTotal > 0
                ? `${formatBytes(primaryBytesDone)} / ${formatBytes(primaryBytesTotal)}`
                : 'No files queued yet'}
            </div>
            <div className="text-xs text-[var(--md-on-surface-variant)] mt-0.5 truncate">
              {queue.length > 0 || activeDownload
                ? progressCaption
                : 'No size limit · End-to-end encrypted'}
            </div>
          </div>
        </div>

        {/* Column 2: Upload & Download Live Speed Bars */}
        <div className="lg:col-span-4 min-w-0 lg:border-x lg:border-[var(--md-outline-variant)] lg:px-6 space-y-4">
          <div>
            <div className="flex items-baseline justify-between gap-2 mb-1.5">
              <span className="text-xs font-medium text-[var(--md-on-surface-variant)] inline-flex items-center gap-1.5">
                <ArrowUpRight className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
                Upload
              </span>
              <span className="font-mono-tabular text-sm font-semibold text-[var(--md-primary)]">
                {formatSpeedByUnit(currentUploadMBps, speedUnit)}
                <span className="text-[11px] font-normal text-[var(--md-on-surface-variant)] ml-1.5">
                  ({formatAlternateSpeedByUnit(currentUploadMBps, speedUnit)})
                </span>
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-[var(--md-surface-container)] overflow-hidden">
              <motion.div
                className="h-full w-full rounded-full origin-left bg-[var(--md-primary)]"
                initial={false}
                animate={{ scaleX: Math.max(currentUploadMBps > 0.05 ? 0.04 : 0, uploadGaugeRatio) }}
                transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              />
            </div>
          </div>

          <div>
            <div className="flex items-baseline justify-between gap-2 mb-1.5">
              <span className="text-xs font-medium text-[var(--md-on-surface-variant)] inline-flex items-center gap-1.5">
                <ArrowDownLeft className="w-3.5 h-3.5 text-[var(--md-tertiary)]" aria-hidden="true" />
                Download
              </span>
              <span className="font-mono-tabular text-sm font-semibold text-[var(--md-tertiary)]">
                {formatSpeedByUnit(currentDownloadMBps, speedUnit)}
                <span className="text-[11px] font-normal text-[var(--md-on-surface-variant)] ml-1.5">
                  ({formatAlternateSpeedByUnit(currentDownloadMBps, speedUnit)})
                </span>
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-[var(--md-surface-container)] overflow-hidden">
              <motion.div
                className="h-full w-full rounded-full origin-left bg-[var(--md-tertiary)]"
                initial={false}
                animate={{ scaleX: Math.max(currentDownloadMBps > 0.05 ? 0.04 : 0, downloadGaugeRatio) }}
                transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              />
            </div>
          </div>
        </div>

        {/* Column 3: Estimated Time Remaining + Quick Test Controls */}
        <div className="lg:col-span-4 min-w-0 flex flex-col justify-between gap-3.5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs text-[var(--md-on-surface-variant)] inline-flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
                Time Remaining
              </div>
              <div className="font-mono-tabular text-3xl font-bold text-[var(--md-on-surface)] mt-1 leading-none">
                {isStreamActive ? formatEta(overallEtaSeconds) : '—'}
              </div>
            </div>
            {sparkSamples.length > 1 && (
              <svg
                width="160"
                height="34"
                viewBox="0 0 160 34"
                className="shrink-0 opacity-90"
                aria-label="Live throughput sparkline"
              >
                {sparkUpPath && (
                  <path
                    d={sparkUpPath}
                    fill="none"
                    stroke="var(--md-primary)"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                )}
                {sparkDownPath && (
                  <path
                    d={sparkDownPath}
                    fill="none"
                    stroke="var(--md-tertiary)"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                )}
              </svg>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {queuedItems.length > 0 && !activeUpload && onStartQueuedTransfers && (
              <button
                type="button"
                onClick={onStartQueuedTransfers}
                disabled={!wifiProfile.compliant}
                className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs font-semibold hover:opacity-90 active:scale-95 disabled:opacity-40 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" aria-hidden="true" />
                Start Transfer
              </button>
            )}

            {(isStreamActive || pausedItems.length > 0) && onTogglePauseAll && (
              <button
                type="button"
                onClick={onTogglePauseAll}
                className="min-h-[42px] px-3.5 py-2 rounded-full border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] text-[var(--md-on-surface)] text-xs font-semibold hover:bg-[var(--md-surface-container)] active:scale-95 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                {allPaused ? (
                  <>
                    <Play className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
                    Resume
                  </>
                ) : (
                  <>
                    <Pause className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
                    Pause
                  </>
                )}
              </button>
            )}

            {isStreamActive && onCancelActiveTransfer && (
              <button
                type="button"
                onClick={onCancelActiveTransfer}
                className="min-h-[42px] px-3.5 py-2 rounded-full bg-[var(--md-error-container)] text-[var(--md-on-error-container)] text-xs font-semibold hover:opacity-90 active:scale-95 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
                Cancel
              </button>
            )}

            <button
              type="button"
              onClick={onRunDuplexDemo}
              disabled={!wifiProfile.compliant}
              className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] text-xs font-semibold hover:opacity-90 active:scale-95 disabled:opacity-40 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              Speed Test
            </button>

            <button
              type="button"
              onClick={onPullLatestToDesktop}
              disabled={!wifiProfile.compliant || !hasDownloadableFiles || Boolean(activeDownload)}
              className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-tertiary-container)] text-[var(--md-on-tertiary-container)] text-xs font-semibold hover:opacity-90 active:scale-95 disabled:opacity-40 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {hasDownloadableFiles ? (
                <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {activeDownload ? 'Pulling…' : hasDownloadableFiles ? 'Open / Save Received' : 'Pull File'}
            </button>
          </div>
        </div>
      </div>

      {/* Compact Turbo Boost & Proximity Channel Bar */}
      <div className="mt-5 pt-4 border-t border-[var(--md-outline-variant)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            role="switch"
            aria-checked={fusionProfile.turboEnabled}
            aria-label="Toggle Multi-Radio Turbo Boost"
            onClick={() => onToggleTurboFusion(!fusionProfile.turboEnabled)}
            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 cursor-pointer ${
              fusionProfile.turboEnabled ? 'bg-[var(--md-primary)]' : 'bg-[var(--md-outline-variant)]'
            }`}
          >
            <span
              className={`block w-4 h-4 rounded-full bg-[var(--md-surface-container-high)] shadow-xs transition-transform ${
                fusionProfile.turboEnabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs sm:text-sm min-w-0">
            <span className="font-semibold text-[var(--md-on-surface)] inline-flex items-center gap-1.5">
              <Zap
                className={`w-4 h-4 shrink-0 ${
                  fusionProfile.turboEnabled
                    ? 'text-[var(--md-primary)]'
                    : 'text-[var(--md-on-surface-variant)]'
                }`}
                aria-hidden="true"
              />
              Turbo Boost
            </span>
            <span className="text-[var(--md-on-surface-variant)]">·</span>
            <span className="text-xs text-[var(--md-on-surface-variant)] truncate">
              {fusionProfile.activeRadiosLabel}
            </span>
            <span className="font-mono-tabular text-xs font-semibold text-[var(--md-primary)]">
              ({fusionProfile.parallelStreams}×)
            </span>
          </div>
        </div>

        <div
          role="radiogroup"
          aria-label={`Choose Vela SFTP ${isNativePluginReady ? 'Bluetooth and NFC' : 'Bluetooth'} channel`}
          className="inline-flex items-center p-1 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] self-start sm:self-center shrink-0"
        >
          {(isNativePluginReady
            ? [
                { id: 'nfc+bluetooth', label: 'NFC + BT' },
                { id: 'bluetooth', label: 'Bluetooth' },
                { id: 'nfc', label: 'NFC' },
              ] as const
            : [{ id: 'bluetooth', label: 'Bluetooth' }] as const
          ).map((opt) => {
            const active = proximityMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onChangeProximityMode(opt.id)}
                className={`min-h-[34px] px-3 py-1 rounded-xl text-xs font-medium transition whitespace-nowrap cursor-pointer ${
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
    </section>
  );
};
