import type { SpeedUnit } from '../types/transfer';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatSpeedMBps(mbpsBytes: number): string {
  if (!Number.isFinite(mbpsBytes) || mbpsBytes <= 0.01) return '0.0 MB/s';
  if (mbpsBytes >= 100) return `${mbpsBytes.toFixed(0)} MB/s`;
  return `${mbpsBytes.toFixed(1)} MB/s`;
}

export function formatSpeedMbps(mbpsBytes: number): string {
  const bitsMbps = mbpsBytes * 8;
  if (!Number.isFinite(bitsMbps) || bitsMbps <= 0.08) return '0.0 Mb/s';
  if (bitsMbps >= 100) return `${Math.round(bitsMbps)} Mb/s`;
  return `${bitsMbps.toFixed(1)} Mb/s`;
}

export function convertSpeedValue(mbpsBytes: number, unit: SpeedUnit): number {
  if (!Number.isFinite(mbpsBytes) || mbpsBytes <= 0) return 0;
  return unit === 'Mb' ? mbpsBytes * 8 : mbpsBytes;
}

export function formatSpeedByUnit(mbpsBytes: number, unit: SpeedUnit): string {
  return unit === 'Mb' ? formatSpeedMbps(mbpsBytes) : formatSpeedMBps(mbpsBytes);
}

export function formatAlternateSpeedByUnit(mbpsBytes: number, unit: SpeedUnit): string {
  return unit === 'Mb' ? formatSpeedMBps(mbpsBytes) : formatSpeedMbps(mbpsBytes);
}

export function formatDualSpeed(mbpsBytes: number, primaryUnit: SpeedUnit = 'MB'): string {
  return `${formatSpeedByUnit(mbpsBytes, primaryUnit)} (${formatAlternateSpeedByUnit(mbpsBytes, primaryUnit)})`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 1) return '< 1s';
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.ceil(seconds % 60);
  return `${mins}m ${secs}s`;
}

export function formatShortHash(hash: string | null): string {
  if (!hash) return 'Pending';
  if (hash.length <= 18) return hash;
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

export function formatClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatLinkExpiryRemaining(expiresAt: number | null): string {
  if (expiresAt === null) return 'No expiry';
  const diffMs = expiresAt - Date.now();
  if (diffMs <= 0) return 'Expired';
  const mins = Math.ceil(diffMs / 60_000);
  if (mins < 60) return `Expires in ${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) {
    const remMins = mins % 60;
    return remMins > 0 && hrs < 6 ? `Expires in ${hrs}h ${remMins}m` : `Expires in ${hrs}h`;
  }
  const days = Math.ceil(hrs / 24);
  return `Expires in ${days}d`;
}
