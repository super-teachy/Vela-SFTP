import React, { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import {
  convertSpeedValue,
  formatAlternateSpeedByUnit,
  formatClock,
  formatDualSpeed,
  formatSpeedByUnit,
} from '../lib/format';
import type { SpeedSample, SpeedUnit, WifiRadioProfile } from '../types/transfer';

type SeriesFilter = 'both' | 'upload' | 'download';

interface TransferGraphProps {
  samples: SpeedSample[];
  currentUploadMBps: number;
  currentDownloadMBps: number;
  peakUploadMBps: number;
  peakDownloadMBps: number;
  averageUploadMBps: number;
  averageDownloadMBps: number;
  wifiProfile: WifiRadioProfile;
  speedUnit: SpeedUnit;
  onChangeSpeedUnit: (unit: SpeedUnit) => void;
}

const CHART_WIDTH = 740;
const CHART_HEIGHT = 224;
const PAD_TOP = 18;
const PAD_RIGHT = 72;
const PAD_BOTTOM = 28;
const PAD_LEFT = 12;

function buildSmoothPaths(
  pts: Array<{ x: number; y: number }>,
  baselineY: number
): { line: string; area: string } {
  if (pts.length === 0) return { line: '', area: '' };
  let line = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const midX = ((prev.x + curr.x) / 2).toFixed(1);
    line += ` C ${midX} ${prev.y.toFixed(1)}, ${midX} ${curr.y.toFixed(1)}, ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`;
  }
  const base = baselineY.toFixed(1);
  const area = `${line} L ${pts[pts.length - 1].x.toFixed(1)} ${base} L ${pts[0].x.toFixed(1)} ${base} Z`;
  return { line, area };
}

export const TransferGraph: React.FC<TransferGraphProps> = ({
  samples,
  currentUploadMBps,
  currentDownloadMBps,
  peakUploadMBps,
  peakDownloadMBps,
  averageUploadMBps,
  averageDownloadMBps,
  wifiProfile,
  speedUnit,
  onChangeSpeedUnit,
}) => {
  const [seriesFilter, setSeriesFilter] = useState<SeriesFilter>('both');
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const unitLabel = speedUnit === 'Mb' ? 'Mb/s' : 'MB/s';

  const plotW = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotH = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;
  const baselineY = PAD_TOP + plotH;

  const showUpload = seriesFilter === 'both' || seriesFilter === 'upload';
  const showDownload = seriesFilter === 'both' || seriesFilter === 'download';

  const {
    uploadLine,
    uploadArea,
    downloadLine,
    downloadArea,
    points,
    yMax,
    displayYMax,
    yTicks,
    avgUpY,
    avgDownY,
    histogramSamples,
  } = useMemo(() => {
    const visible = samples.slice(-48);
    let maxVal = 0;
    for (const s of visible) {
      if (showUpload) maxVal = Math.max(maxVal, s.uploadMBps);
      if (showDownload) maxVal = Math.max(maxVal, s.downloadMBps);
    }

    const rawMax = Math.max(maxVal * 1.18, wifiProfile.compliant ? 20 : 12);
    const niceMax = Math.ceil(rawMax / 10) * 10;
    const displayMax = Math.round(convertSpeedValue(niceMax, speedUnit));

    const tickCount = 4;
    const ticks = Array.from({ length: tickCount + 1 }, (_, i) => ({
      value: (displayMax / tickCount) * (tickCount - i),
      y: PAD_TOP + (plotH / tickCount) * i,
    }));

    if (visible.length === 0) {
      return {
        uploadLine: '',
        uploadArea: '',
        downloadLine: '',
        downloadArea: '',
        points: [] as Array<{ x: number; upY: number; downY: number; sample: SpeedSample }>,
        yMax: niceMax,
        displayYMax: displayMax,
        yTicks: ticks,
        avgUpY: null as number | null,
        avgDownY: null as number | null,
        histogramSamples: [] as SpeedSample[],
      };
    }

    const stepX = visible.length > 1 ? plotW / (visible.length - 1) : 0;
    const pts = visible.map((sample, idx) => {
      const x = visible.length === 1 ? PAD_LEFT + plotW : PAD_LEFT + idx * stepX;
      const clampedUp = Math.min(niceMax, Math.max(0, sample.uploadMBps));
      const clampedDown = Math.min(niceMax, Math.max(0, sample.downloadMBps));
      const upY = PAD_TOP + plotH - (clampedUp / niceMax) * plotH;
      const downY = PAD_TOP + plotH - (clampedDown / niceMax) * plotH;
      return { x, upY, downY, sample };
    });

    const upPaths = buildSmoothPaths(
      pts.map((p) => ({ x: p.x, y: p.upY })),
      baselineY
    );
    const downPaths = buildSmoothPaths(
      pts.map((p) => ({ x: p.x, y: p.downY })),
      baselineY
    );

    const calcAvgY = (avg: number) =>
      avg > 0.05 ? PAD_TOP + plotH - (Math.min(niceMax, avg) / niceMax) * plotH : null;

    return {
      uploadLine: upPaths.line,
      uploadArea: upPaths.area,
      downloadLine: downPaths.line,
      downloadArea: downPaths.area,
      points: pts,
      yMax: niceMax,
      displayYMax: displayMax,
      yTicks: ticks,
      avgUpY: showUpload ? calcAvgY(averageUploadMBps) : null,
      avgDownY: showDownload ? calcAvgY(averageDownloadMBps) : null,
      histogramSamples: visible.slice(-24),
    };
  }, [
    samples,
    showUpload,
    showDownload,
    wifiProfile.compliant,
    speedUnit,
    plotW,
    plotH,
    baselineY,
    averageUploadMBps,
    averageDownloadMBps,
  ]);

  const activePoint =
    hoveredIndex !== null && points[hoveredIndex]
      ? points[hoveredIndex]
      : points.length > 0
        ? points[points.length - 1]
        : null;

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (points.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * CHART_WIDTH;
    let nearestIdx = 0;
    let nearestDist = Infinity;
    for (let i = 0; i < points.length; i++) {
      const dist = Math.abs(points[i].x - relX);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearestIdx = i;
      }
    }
    setHoveredIndex(nearestIdx);
  };

  return (
    <section
      aria-label="Real-time upload and download throughput charts"
      className="m3-surface rounded-3xl p-5 sm:p-6 transition-colors"
    >
      {/* Header + Series Filter Segmented Control */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 border-b border-[var(--md-outline-variant)]">
        <div>
          <h2 className="text-base sm:text-lg font-semibold text-[var(--md-on-surface)] tracking-tight">
            Upload & Download Speed Telemetry
          </h2>
          <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-0.5">
            {wifiProfile.generationLabel} · {wifiProfile.ieeeLabel} · {wifiProfile.bandLabel} · AES-256-GCM
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start">
          <div
            role="group"
            aria-label="Chart speed unit"
            className="inline-flex items-center p-1 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)]"
          >
            {(
              [
                { id: 'MB', label: 'MB/s' },
                { id: 'Mb', label: 'Mb/s' },
              ] as const
            ).map((opt) => {
              const active = speedUnit === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeSpeedUnit(opt.id)}
                  aria-pressed={active}
                  className={`min-h-[36px] px-3 py-1.5 rounded-xl font-mono-tabular text-xs font-medium transition whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)]'
                      : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div
            role="tablist"
            aria-label="Toggle chart speed series"
            className="inline-flex items-center p-1 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)]"
          >
            {(
              [
                { id: 'both', label: 'Both Streams' },
                { id: 'upload', label: 'Upload' },
                { id: 'download', label: 'Download' },
              ] as const
            ).map((tab) => {
              const active = seriesFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSeriesFilter(tab.id)}
                  className={`min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-medium transition whitespace-nowrap cursor-pointer ${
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
        </div>
      </div>

      {/* Live Dual-Stream Legend & Peak/Average Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 py-4 border-b border-[var(--md-outline-variant)]">
        <div>
          <div className="text-xs text-[var(--md-on-surface-variant)] inline-flex items-center gap-1.5">
            <ArrowUpRight className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
            Upload Now
          </div>
          <div className="font-mono-tabular text-base sm:text-lg font-semibold text-[var(--md-primary)] mt-0.5">
            {formatSpeedByUnit(currentUploadMBps, speedUnit)}
          </div>
          <div className="font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)]">
            {formatAlternateSpeedByUnit(currentUploadMBps, speedUnit)} · Peak{' '}
            {formatSpeedByUnit(peakUploadMBps, speedUnit)}
          </div>
        </div>

        <div>
          <div className="text-xs text-[var(--md-on-surface-variant)] inline-flex items-center gap-1.5">
            <ArrowDownLeft className="w-3.5 h-3.5 text-[var(--md-tertiary)]" aria-hidden="true" />
            Download Now
          </div>
          <div className="font-mono-tabular text-base sm:text-lg font-semibold text-[var(--md-tertiary)] mt-0.5">
            {formatSpeedByUnit(currentDownloadMBps, speedUnit)}
          </div>
          <div className="font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)]">
            {formatAlternateSpeedByUnit(currentDownloadMBps, speedUnit)} · Peak{' '}
            {formatSpeedByUnit(peakDownloadMBps, speedUnit)}
          </div>
        </div>

        <div>
          <div className="text-xs text-[var(--md-on-surface-variant)]">Avg Upload</div>
          <div className="font-mono-tabular text-base sm:text-lg font-semibold text-[var(--md-on-surface)] mt-0.5">
            {formatSpeedByUnit(averageUploadMBps, speedUnit)}
          </div>
          <div className="font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)]">
            {formatAlternateSpeedByUnit(averageUploadMBps, speedUnit)} sustained
          </div>
        </div>

        <div>
          <div className="text-xs text-[var(--md-on-surface-variant)]">Avg Download</div>
          <div className="font-mono-tabular text-base sm:text-lg font-semibold text-[var(--md-on-surface)] mt-0.5">
            {formatSpeedByUnit(averageDownloadMBps, speedUnit)}
          </div>
          <div className="font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)]">
            {formatAlternateSpeedByUnit(averageDownloadMBps, speedUnit)} sustained
          </div>
        </div>
      </div>

      {/* Interactive Dual-Series Animated Spline Area Chart */}
      <div className="relative pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--md-on-surface-variant)] mb-2 min-h-[20px]">
          {activePoint ? (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono-tabular">
              {showUpload && (
                <span className="text-[var(--md-primary)] font-medium">
                  Up {formatDualSpeed(activePoint.sample.uploadMBps, speedUnit)}
                </span>
              )}
              {showUpload && showDownload && <span aria-hidden="true">·</span>}
              {showDownload && (
                <span className="text-[var(--md-tertiary)] font-medium">
                  Down {formatDualSpeed(activePoint.sample.downloadMBps, speedUnit)}
                </span>
              )}
              <span aria-hidden="true">·</span>
              <span>AES {activePoint.sample.encryptionOverheadMs.toFixed(1)} ms</span>
              <span aria-hidden="true">·</span>
              <span>RTT {Math.round(activePoint.sample.latencyMs)} ms</span>
              <span aria-hidden="true">·</span>
              <span>{formatClock(activePoint.sample.timestamp)}</span>
            </div>
          ) : (
            <span>Start an upload or desktop pull to stream real-time throughput curves.</span>
          )}
          <span className="font-mono-tabular shrink-0">
            Scale 0–{displayYMax} {unitLabel}
          </span>
        </div>

        <svg
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          className="w-full h-[200px] sm:h-[224px] select-none touch-none overflow-visible"
          role="img"
          aria-label={`Animated real-time upload and download SFTP speed chart in ${unitLabel}`}
          onPointerMove={handlePointerMove}
          onPointerLeave={() => setHoveredIndex(null)}
        >
          <defs>
            <linearGradient id="velaUploadAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--md-chart-stroke)" stopOpacity="0.28" />
              <stop offset="100%" stopColor="var(--md-chart-stroke)" stopOpacity="0.01" />
            </linearGradient>
            <linearGradient id="velaDownloadAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--md-chart-down-stroke)" stopOpacity="0.26" />
              <stop offset="100%" stopColor="var(--md-chart-down-stroke)" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Grid lines & Y-axis labels */}
          {yTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={PAD_LEFT}
                x2={CHART_WIDTH - PAD_RIGHT}
                y1={tick.y}
                y2={tick.y}
                stroke="var(--md-outline-variant)"
                strokeWidth="1"
                strokeDasharray={idx === yTicks.length - 1 ? undefined : '3 4'}
              />
              <text
                x={CHART_WIDTH - 4}
                y={tick.y + 4}
                textAnchor="end"
                className="font-mono-tabular fill-[var(--md-on-surface-variant)]"
                fontSize="11"
              >
                {tick.value.toFixed(0)} {unitLabel}
              </text>
            </g>
          ))}

          {/* Rolling average reference lines */}
          {avgUpY !== null && (
            <line
              x1={PAD_LEFT}
              x2={CHART_WIDTH - PAD_RIGHT}
              y1={avgUpY}
              y2={avgUpY}
              stroke="var(--md-chart-stroke)"
              strokeOpacity="0.45"
              strokeWidth="1"
              strokeDasharray="6 4"
            />
          )}
          {avgDownY !== null && (
            <line
              x1={PAD_LEFT}
              x2={CHART_WIDTH - PAD_RIGHT}
              y1={avgDownY}
              y2={avgDownY}
              stroke="var(--md-chart-down-stroke)"
              strokeOpacity="0.45"
              strokeWidth="1"
              strokeDasharray="4 4"
            />
          )}

          {/* Download series (Tertiary Material You color) */}
          {showDownload && downloadArea && (
            <motion.path
              d={downloadArea}
              fill="url(#velaDownloadAreaGrad)"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.25 }}
            />
          )}
          {showDownload && downloadLine && (
            <motion.path
              d={downloadLine}
              fill="none"
              stroke="var(--md-chart-down-stroke)"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.25 }}
            />
          )}

          {/* Upload series (Primary Material You color) */}
          {showUpload && uploadArea && (
            <motion.path
              d={uploadArea}
              fill="url(#velaUploadAreaGrad)"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.25 }}
            />
          )}
          {showUpload && uploadLine && (
            <motion.path
              d={uploadLine}
              fill="none"
              stroke="var(--md-chart-stroke)"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.25 }}
            />
          )}

          {/* Crosshair & live/hovered data points */}
          {activePoint && (
            <g>
              <line
                x1={activePoint.x}
                x2={activePoint.x}
                y1={PAD_TOP}
                y2={baselineY}
                stroke="var(--md-outline)"
                strokeWidth="1"
                strokeDasharray="2 3"
              />
              {showDownload && (
                <circle
                  cx={activePoint.x}
                  cy={activePoint.downY}
                  r="4.5"
                  fill="var(--md-surface-container-high)"
                  stroke="var(--md-chart-down-stroke)"
                  strokeWidth="2.5"
                />
              )}
              {showUpload && (
                <circle
                  cx={activePoint.x}
                  cy={activePoint.upY}
                  r="5"
                  fill="var(--md-surface-container-high)"
                  stroke="var(--md-chart-stroke)"
                  strokeWidth="2.5"
                />
              )}
            </g>
          )}

          {/* X-axis timestamps */}
          <text
            x={PAD_LEFT}
            y={CHART_HEIGHT - 6}
            className="font-mono-tabular fill-[var(--md-on-surface-variant)]"
            fontSize="11"
          >
            {points.length > 0 ? formatClock(points[0].sample.timestamp) : 'Window start'}
          </text>
          <text
            x={CHART_WIDTH - PAD_RIGHT}
            y={CHART_HEIGHT - 6}
            textAnchor="end"
            className="font-mono-tabular fill-[var(--md-on-surface-variant)]"
            fontSize="11"
          >
            {points.length > 0 ? formatClock(points[points.length - 1].sample.timestamp) : 'Now'}
          </text>
        </svg>
      </div>

      {/* Animated Chunk Velocity Bar Histogram (last 24 intervals) */}
      <div className="pt-5 mt-4 border-t border-[var(--md-outline-variant)]">
        <div className="flex items-center justify-between text-xs text-[var(--md-on-surface-variant)] mb-3">
          <span className="font-medium text-[var(--md-on-surface)]">
            Recent Chunk Velocity Distribution (Last 24 Frames)
          </span>
          <span className="font-mono-tabular">
            {histogramSamples.length} / 24 frames
          </span>
        </div>

        <div
          className="h-16 flex items-end gap-1.5"
          role="img"
          aria-label="Animated bar chart of recent upload and download chunk transfer velocities"
        >
          {Array.from({ length: 24 }).map((_, slotIdx) => {
            const offset = Math.max(0, 24 - histogramSamples.length);
            const sample = slotIdx >= offset ? histogramSamples[slotIdx - offset] : null;
            const upRatio = sample && showUpload ? Math.min(1, sample.uploadMBps / yMax) : 0;
            const downRatio = sample && showDownload ? Math.min(1, sample.downloadMBps / yMax) : 0;
            const isEmpty = !sample || (upRatio < 0.01 && downRatio < 0.01);

            return (
              <div
                key={slotIdx}
                className="flex-1 h-full flex items-end gap-[2px]"
                title={
                  sample
                    ? `Up ${formatDualSpeed(sample.uploadMBps, speedUnit)} · Down ${formatDualSpeed(sample.downloadMBps, speedUnit)}`
                    : 'Idle slot'
                }
              >
                {isEmpty ? (
                  <div className="w-full h-1 rounded-full bg-[var(--md-surface-container)]" />
                ) : (
                  <>
                    {showUpload && (
                      <motion.div
                        className="flex-1 h-full rounded-t-md origin-bottom bg-[var(--md-primary)]"
                        initial={{ scaleY: 0.05 }}
                        animate={{ scaleY: Math.max(0.06, upRatio) }}
                        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                      />
                    )}
                    {showDownload && (
                      <motion.div
                        className="flex-1 h-full rounded-t-md origin-bottom bg-[var(--md-tertiary)]"
                        initial={{ scaleY: 0.05 }}
                        animate={{ scaleY: Math.max(0.06, downRatio) }}
                        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                      />
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
