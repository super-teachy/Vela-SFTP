import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Globe,
  Info,
  Network,
  RefreshCw,
  Router,
  ShieldAlert,
  Wifi,
} from 'lucide-react';
import { formatClock } from '../lib/format';
import type { DirectIpSnapshot } from '../lib/directIp';

interface DirectIpModeCardProps {
  snapshot: DirectIpSnapshot;
  onRefresh: () => void;
  publicIpLookupEnabled: boolean;
  onTogglePublicIpLookup: (enabled: boolean) => void;
  defaultSftpPort?: number;
  defaultHttpPort?: number;
  defaultUsername?: string;
  localSftpRunning?: boolean;
  variant?: 'surface' | 'tonal';
}

interface CopyLinkRowProps {
  id: string;
  label: string;
  value: string;
  copiedId: string | null;
  onCopy: (id: string, value: string) => void;
}

const CopyLinkRow: React.FC<CopyLinkRowProps> = ({ id, label, value, copiedId, onCopy }) => {
  const isCopied = copiedId === id;
  return (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-2xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] px-3.5 py-2.5 min-w-0">
      <div className="min-w-0 flex-1">
        <div className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">{label}</div>
        <div className="font-mono-tabular text-xs font-semibold text-[var(--md-on-surface)] break-all mt-0.5 select-all">
          {value}
        </div>
      </div>
      <button
        type="button"
        onClick={() => onCopy(id, value)}
        className="min-h-[36px] px-3 py-1.5 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs font-medium hover:opacity-90 transition inline-flex items-center gap-1.5 whitespace-nowrap self-start sm:self-center shrink-0 cursor-pointer"
      >
        {isCopied ? (
          <Check className="w-3.5 h-3.5 text-[var(--md-success)]" aria-hidden="true" />
        ) : (
          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
        )}
        {isCopied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
};

export const DirectIpModeCard: React.FC<DirectIpModeCardProps> = ({
  snapshot,
  onRefresh,
  publicIpLookupEnabled,
  onTogglePublicIpLookup,
  defaultSftpPort = 2222,
  defaultHttpPort = 8080,
  defaultUsername = 'vela',
  localSftpRunning = false,
  variant = 'surface',
}) => {
  const [sftpPort, setSftpPort] = useState<string>(String(defaultSftpPort));
  const [httpPort, setHttpPort] = useState<string>(String(defaultHttpPort));
  const [username, setUsername] = useState<string>(defaultUsername || 'vela');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    setSftpPort(String(defaultSftpPort));
  }, [defaultSftpPort]);

  useEffect(() => {
    setHttpPort(String(defaultHttpPort));
  }, [defaultHttpPort]);

  useEffect(() => {
    if (defaultUsername) {
      setUsername(defaultUsername);
    }
  }, [defaultUsername]);

  const parsedSftpPort = useMemo(() => {
    const n = Number(sftpPort);
    return Number.isFinite(n) && n >= 1 && n <= 65535 ? Math.floor(n) : 2222;
  }, [sftpPort]);

  const parsedHttpPort = useMemo(() => {
    const n = Number(httpPort);
    return Number.isFinite(n) && n >= 1 && n <= 65535 ? Math.floor(n) : 8080;
  }, [httpPort]);

  const cleanUser = username.trim() || 'vela';

  const handleCopy = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const containerClass =
    variant === 'tonal'
      ? 'rounded-3xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] p-5 sm:p-6 space-y-5 min-w-0'
      : 'm3-surface rounded-3xl p-5 sm:p-6 space-y-5 min-w-0';

  const lanSourceLabel =
    snapshot.lanSource === 'native-wifi'
      ? 'Android WifiManager'
      : snapshot.lanSource === 'webrtc-ice'
        ? 'WebRTC Host ICE'
        : snapshot.lanSource === 'relay-interface'
          ? 'Host Network Interface'
          : 'Not detected';

  const wanSourceLabel = !publicIpLookupEnabled
    ? 'Lookup disabled'
    : snapshot.wanSource === 'webrtc+ipify'
      ? 'STUN + ipify'
      : snapshot.wanSource === 'webrtc-stun'
        ? 'WebRTC STUN (srflx)'
        : snapshot.wanSource === 'ipify'
          ? 'ipify HTTPS'
          : 'Unavailable';

  return (
    <section aria-label="Direct IP and Router Port Mode" className={containerClass}>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[var(--md-outline-variant)]">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="w-11 h-11 rounded-2xl bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] flex items-center justify-center shrink-0">
            <Router className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base sm:text-lg font-semibold text-[var(--md-on-surface)] tracking-tight">
                Direct IP / Router Port Mode
              </h3>
              {localSftpRunning && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] text-[11px] font-semibold">
                  SFTP Listening :{parsedSftpPort}
                </span>
              )}
            </div>
            <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-0.5 leading-relaxed">
              Local Router/LAN IP and optional public Internet IPs for direct same-Wi-Fi transfers
              or router port-forwarding / UPnP sharing.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={snapshot.isLoading}
          className="min-h-[40px] px-4 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs font-semibold hover:opacity-90 disabled:opacity-50 transition inline-flex items-center gap-1.5 whitespace-nowrap self-start shrink-0 cursor-pointer"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${snapshot.isLoading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          {snapshot.isLoading ? 'Detecting IPs…' : 'Refresh IPs'}
        </button>
      </div>

      <label className="flex items-start gap-3 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] p-3.5 text-xs text-[var(--md-on-surface-variant)]">
        <input
          type="checkbox"
          checked={publicIpLookupEnabled}
          onChange={(event) => onTogglePublicIpLookup(event.target.checked)}
          className="mt-0.5 accent-[var(--md-primary)]"
        />
        <span>
          <span className="block font-semibold text-[var(--md-on-surface)]">
            Allow public IP lookup
          </span>
          When enabled, this diagnostic contacts Google STUN and ipify to detect your public IP.
          This preference does not disable STUN used separately for WebRTC transfers.
        </span>
      </label>

      {/* Live IP Readouts */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {/* Local LAN IP */}
        <div className="rounded-2xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] p-3.5 space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--md-on-surface-variant)] inline-flex items-center gap-1.5">
              <Wifi className="w-3.5 h-3.5 text-[var(--md-primary)] shrink-0" aria-hidden="true" />
              Local Router / LAN IP
            </span>
            <span className="text-[10px] font-mono-tabular text-[var(--md-on-surface-variant)] truncate">
              {lanSourceLabel}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="font-mono-tabular text-sm font-bold text-[var(--md-on-surface)] truncate">
              {snapshot.lanIpv4 || (snapshot.isLoading ? 'Scanning…' : 'Not detected')}
            </span>
            {snapshot.lanIpv4 && (
              <button
                type="button"
                onClick={() => void handleCopy('raw-lan', snapshot.lanIpv4!)}
                aria-label="Copy Local LAN IP"
                className="min-h-[30px] px-2.5 py-1 rounded-full border border-[var(--md-outline-variant)] text-[11px] font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                {copiedId === 'raw-lan' ? (
                  <Check className="w-3 h-3 text-[var(--md-success)]" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                {copiedId === 'raw-lan' ? 'Copied' : 'Copy'}
              </button>
            )}
          </div>
          <p className="text-[11px] text-[var(--md-on-surface-variant)] leading-snug">
            Same-Wi-Fi / hotspot instant transfer without internet
            {snapshot.wifiBandLabel ? ` (${snapshot.wifiBandLabel})` : ''}.
          </p>
        </div>

        {/* Public WAN IPv4 */}
        <div className="rounded-2xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] p-3.5 space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--md-on-surface-variant)] inline-flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5 text-[var(--md-tertiary)] shrink-0" aria-hidden="true" />
              Public Internet IPv4
            </span>
            <span className="text-[10px] font-mono-tabular text-[var(--md-on-surface-variant)] truncate">
              {wanSourceLabel}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="font-mono-tabular text-sm font-bold text-[var(--md-on-surface)] truncate">
              {snapshot.publicIpv4 ||
                (snapshot.isLoading
                  ? 'Looking up…'
                  : publicIpLookupEnabled
                    ? 'Not detected'
                    : 'Lookup disabled')}
            </span>
            {snapshot.publicIpv4 && (
              <button
                type="button"
                onClick={() => void handleCopy('raw-wan4', snapshot.publicIpv4!)}
                aria-label="Copy Public Internet IPv4"
                className="min-h-[30px] px-2.5 py-1 rounded-full border border-[var(--md-outline-variant)] text-[11px] font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                {copiedId === 'raw-wan4' ? (
                  <Check className="w-3 h-3 text-[var(--md-success)]" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                {copiedId === 'raw-wan4' ? 'Copied' : 'Copy'}
              </button>
            )}
          </div>
          <p className="text-[11px] text-[var(--md-on-surface-variant)] leading-snug">
            Use with Router Port Forwarding or UPnP (<span className="font-mono-tabular">TCP {parsedSftpPort}</span> / <span className="font-mono-tabular">{parsedHttpPort}</span>).
          </p>
        </div>

        {/* Public IPv6 */}
        <div className="rounded-2xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] p-3.5 space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--md-on-surface-variant)] inline-flex items-center gap-1.5">
              <Network className="w-3.5 h-3.5 text-[var(--md-primary)] shrink-0" aria-hidden="true" />
              Public IPv6
            </span>
            <span className="text-[10px] font-mono-tabular text-[var(--md-on-surface-variant)]">
              {snapshot.publicIpv6
                ? 'Global Unicast'
                : publicIpLookupEnabled
                  ? 'IPv4-only link'
                  : 'Lookup disabled'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="font-mono-tabular text-xs font-bold text-[var(--md-on-surface)] truncate">
              {snapshot.publicIpv6 ||
                (snapshot.isLoading
                  ? 'Looking up…'
                  : publicIpLookupEnabled
                    ? 'Unavailable on network'
                    : 'Lookup disabled')}
            </span>
            {snapshot.publicIpv6 && (
              <button
                type="button"
                onClick={() => void handleCopy('raw-wan6', snapshot.publicIpv6!)}
                aria-label="Copy Public IPv6"
                className="min-h-[30px] px-2.5 py-1 rounded-full border border-[var(--md-outline-variant)] text-[11px] font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                {copiedId === 'raw-wan6' ? (
                  <Check className="w-3 h-3 text-[var(--md-success)]" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                {copiedId === 'raw-wan6' ? 'Copied' : 'Copy'}
              </button>
            )}
          </div>
          <p className="text-[11px] text-[var(--md-on-surface-variant)] leading-snug">
            {snapshot.publicIpv6
              ? 'Routable end-to-end without IPv4 NAT on IPv6-capable peers.'
              : publicIpLookupEnabled
                ? 'No global IPv6 prefix detected; WebRTC STUN works across NAT.'
                : 'Enable public IP lookup to check whether this network has a global IPv6 address.'}
          </p>
        </div>
      </div>

      {/* Port & User Inputs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label
            htmlFor={`direct-ip-user-${variant}`}
            className="block text-[11px] font-medium text-[var(--md-on-surface-variant)] mb-1"
          >
            SFTP Username
          </label>
          <input
            id={`direct-ip-user-${variant}`}
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="w-full min-h-[40px] px-3 py-1.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] font-mono-tabular text-xs text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
          />
        </div>
        <div>
          <label
            htmlFor={`direct-ip-sftp-port-${variant}`}
            className="block text-[11px] font-medium text-[var(--md-on-surface-variant)] mb-1"
          >
            SFTP Port (Default 2222)
          </label>
          <input
            id={`direct-ip-sftp-port-${variant}`}
            type="number"
            min={1}
            max={65535}
            value={sftpPort}
            onChange={(e) => setSftpPort(e.target.value)}
            className="w-full min-h-[40px] px-3 py-1.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] font-mono-tabular text-xs text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
          />
        </div>
        <div>
          <label
            htmlFor={`direct-ip-http-port-${variant}`}
            className="block text-[11px] font-medium text-[var(--md-on-surface-variant)] mb-1"
          >
            Web / HTTP Port (Default 8080)
          </label>
          <input
            id={`direct-ip-http-port-${variant}`}
            type="number"
            min={1}
            max={65535}
            value={httpPort}
            onChange={(e) => setHttpPort(e.target.value)}
            className="w-full min-h-[40px] px-3 py-1.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] font-mono-tabular text-xs text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
          />
        </div>
      </div>

      {/* Copyable Direct Share Links */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[var(--md-on-surface)]">
            Copyable Direct IP Share Links
          </span>
          {snapshot.detectedAt && (
            <span className="text-[11px] font-mono-tabular text-[var(--md-on-surface-variant)]">
              Updated {formatClock(snapshot.detectedAt)}
            </span>
          )}
        </div>

        <div className="space-y-2">
          {snapshot.lanIpv4 && (
            <>
              <CopyLinkRow
                id="lan-sftp"
                label="Local LAN SFTP (Same Wi-Fi / Hotspot — No Internet Needed)"
                value={`sftp://${cleanUser}@${snapshot.lanIpv4}:${parsedSftpPort}`}
                copiedId={copiedId}
                onCopy={(id, val) => void handleCopy(id, val)}
              />
              <CopyLinkRow
                id="lan-http"
                label="Local LAN Web Share (Same Wi-Fi / Hotspot)"
                value={`http://${snapshot.lanIpv4}:${parsedHttpPort}`}
                copiedId={copiedId}
                onCopy={(id, val) => void handleCopy(id, val)}
              />
            </>
          )}

          {snapshot.publicIpv4 && (
            <>
              <CopyLinkRow
                id="wan4-sftp"
                label="Public WAN IPv4 SFTP (Requires Router Port Forward / UPnP)"
                value={`sftp://${cleanUser}@${snapshot.publicIpv4}:${parsedSftpPort}`}
                copiedId={copiedId}
                onCopy={(id, val) => void handleCopy(id, val)}
              />
              <CopyLinkRow
                id="wan4-http"
                label="Public WAN IPv4 Web Share (Requires Router Port Forward / UPnP)"
                value={`http://${snapshot.publicIpv4}:${parsedHttpPort}`}
                copiedId={copiedId}
                onCopy={(id, val) => void handleCopy(id, val)}
              />
            </>
          )}

          {snapshot.publicIpv6 && (
            <>
              <CopyLinkRow
                id="wan6-sftp"
                label="Public IPv6 SFTP (Direct End-to-End)"
                value={`sftp://${cleanUser}@[${snapshot.publicIpv6}]:${parsedSftpPort}`}
                copiedId={copiedId}
                onCopy={(id, val) => void handleCopy(id, val)}
              />
              <CopyLinkRow
                id="wan6-http"
                label="Public IPv6 Web Share (Direct End-to-End)"
                value={`http://[${snapshot.publicIpv6}]:${parsedHttpPort}`}
                copiedId={copiedId}
                onCopy={(id, val) => void handleCopy(id, val)}
              />
            </>
          )}

          {!snapshot.lanIpv4 && !snapshot.publicIpv4 && !snapshot.publicIpv6 && !snapshot.isLoading && (
            <div className="rounded-2xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] p-3.5 text-xs text-[var(--md-on-surface-variant)] flex items-center gap-2">
              <Info className="w-4 h-4 text-[var(--md-primary)] shrink-0" aria-hidden="true" />
              <span>
                {snapshot.error ||
                  (publicIpLookupEnabled
                    ? 'No active LAN or public IP detected yet. Connect to Wi-Fi or tap Refresh IPs.'
                    : 'No LAN IP detected. Enable public IP lookup to check for public addresses.')}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Carrier CGNAT & Router Port Forwarding Notice */}
      <div className="rounded-2xl bg-[var(--md-primary-container)]/25 border border-[var(--md-outline-variant)] p-3.5 flex items-start gap-2.5 text-xs text-[var(--md-on-surface-variant)] leading-relaxed">
        <ShieldAlert className="w-4 h-4 text-[var(--md-warning)] shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <span className="font-semibold text-[var(--md-on-surface)]">
            Carrier CGNAT &amp; Router Port Note:
          </span>{' '}
          Mobile 4G/5G SIMs usually sit behind carrier-grade NAT (CGNAT), which blocks inbound IPv4
          connections to <span className="font-mono-tabular">{snapshot.publicIpv4 || 'your public IPv4'}</span>.
          For internet transfers from mobile data, use{' '}
          <strong className="text-[var(--md-on-surface)]">WebRTC STUN hole-punching</strong> (in{' '}
          <span className="font-medium">Global Web Links</span>) or{' '}
          <strong className="text-[var(--md-on-surface)]">Public IPv6</strong> when available. On
          home Wi-Fi, forward <span className="font-mono-tabular">TCP {parsedSftpPort}</span> (or{' '}
          <span className="font-mono-tabular">{parsedHttpPort}</span>) on your router / enable UPnP
          to share your Public IPv4 directly.
        </div>
      </div>
    </section>
  );
};
