import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  FlaskConical,
  Lock,
  Play,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Upload,
  Wifi,
  XCircle,
} from 'lucide-react';
import { formatBytes } from '../lib/format';
import {
  VelaNative,
  type DiagnosticsRuntimeState,
  type LocalSftpServerInfo,
  type SftpEndpointProbeResult,
  type WifiLinkInfo,
} from '../native/velaNative';
import type { DirectSftpConfig } from '../types/transfer';

type CheckStatus = 'idle' | 'running' | 'pass' | 'warn' | 'fail';

interface DiagnosticCheckState {
  status: CheckStatus;
  summary: string;
  details: string[];
  durationMs?: number;
}

interface DiagnosticsPanelProps {
  isNativePluginReady: boolean;
  directSftpConfig: DirectSftpConfig;
  localSftpServer: LocalSftpServerInfo | null;
  downloadTreeUri?: string | null;
  onWifiLinkChecked?: (info: WifiLinkInfo) => void;
  onLocalServerStarted?: (info: LocalSftpServerInfo) => void;
}

const INITIAL_CHECK: DiagnosticCheckState = {
  status: 'idle',
  summary: 'Not run yet',
  details: [],
};

function StatusBadge({ status }: { status: CheckStatus }) {
  switch (status) {
    case 'running':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]">
          <RefreshCw className="w-3 h-3 animate-spin" aria-hidden="true" />
          Running
        </span>
      );
    case 'pass':
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[var(--md-success-container)] text-[var(--md-on-success-container)]">
          <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
          PASS
        </span>
      );
    case 'warn':
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[var(--md-tertiary-container)] text-[var(--md-on-tertiary-container)]">
          <ShieldAlert className="w-3 h-3" aria-hidden="true" />
          WARN
        </span>
      );
    case 'fail':
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[var(--md-error-container)] text-[var(--md-on-error-container)]">
          <XCircle className="w-3 h-3" aria-hidden="true" />
          FAIL
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-[var(--md-surface-container)] text-[var(--md-on-surface-variant)]">
          Ready
        </span>
      );
  }
}

export const DiagnosticsPanel: React.FC<DiagnosticsPanelProps> = ({
  isNativePluginReady,
  directSftpConfig,
  localSftpServer,
  downloadTreeUri = null,
  onWifiLinkChecked,
  onLocalServerStarted,
}) => {
  const [wifiCheck, setWifiCheck] = useState<DiagnosticCheckState>(INITIAL_CHECK);
  const [serverCheck, setServerCheck] = useState<DiagnosticCheckState>(INITIAL_CHECK);
  const [uploadCheck, setUploadCheck] = useState<DiagnosticCheckState>(INITIAL_CHECK);

  const [runtimeState, setRuntimeState] = useState<DiagnosticsRuntimeState | null>(null);
  const [isRunningAll, setIsRunningAll] = useState(false);

  // Server check telemetry
  const [sftpCliCommand, setSftpCliCommand] = useState('');
  const [sftpCliToken, setSftpCliToken] = useState('');
  const [copiedCli, setCopiedCli] = useState(false);

  // >50 MB Upload test config & live progress
  const [testHost, setTestHost] = useState(directSftpConfig.host || '127.0.0.1');
  const [testPort, setTestPort] = useState<number>(directSftpConfig.port || 2222);
  const [testUser, setTestUser] = useState(directSftpConfig.username || 'vela');
  const [testPassword, setTestPassword] = useState(directSftpConfig.password || '');
  const [testRemoteDir, setTestRemoteDir] = useState(
    directSftpConfig.remoteDir || 'VelaDrops'
  );
  const [payloadSizeMb, setPayloadSizeMb] = useState<number>(55);
  const [lockCountdownSec, setLockCountdownSec] = useState<number>(0);
  const [countdownRemaining, setCountdownRemaining] = useState<number>(0);
  const [uploadProgressPct, setUploadProgressPct] = useState<number>(0);
  const [uploadSpeedMbps, setUploadSpeedMbps] = useState<number>(0);
  const [uploadTransferredBytes, setUploadTransferredBytes] = useState<number>(0);
  const [uploadTotalBytes, setUploadTotalBytes] = useState<number>(0);

  const activeDiagTransferIdRef = useRef<string | null>(null);

  // Sync defaults from saved Direct SFTP config or active Local SFTP server
  useEffect(() => {
    if (directSftpConfig.enabled && directSftpConfig.host.trim()) {
      setTestHost(directSftpConfig.host.trim());
      setTestPort(directSftpConfig.port || 2222);
      setTestUser(directSftpConfig.username || 'vela');
      if (directSftpConfig.password) {
        setTestPassword(directSftpConfig.password);
      }
      if (directSftpConfig.remoteDir) {
        setTestRemoteDir(directSftpConfig.remoteDir);
      }
    } else if (localSftpServer?.running) {
      setTestHost('127.0.0.1');
      setTestPort(localSftpServer.port || 2222);
      setTestUser(localSftpServer.username || 'vela');
      setTestPassword(localSftpServer.authToken || localSftpServer.password || '');
    }
  }, [
    directSftpConfig.enabled,
    directSftpConfig.host,
    directSftpConfig.port,
    directSftpConfig.username,
    directSftpConfig.password,
    directSftpConfig.remoteDir,
    localSftpServer?.running,
    localSftpServer?.port,
    localSftpServer?.username,
    localSftpServer?.authToken,
    localSftpServer?.password,
  ]);

  const refreshRuntimeState = useCallback(async () => {
    if (!isNativePluginReady) return;
    try {
      const state = await VelaNative.getDiagnosticsRuntimeState();
      setRuntimeState(state);
    } catch {
      // ignore on web
    }
  }, [isNativePluginReady]);

  useEffect(() => {
    void refreshRuntimeState();
  }, [refreshRuntimeState]);

  // Listen to native transferProgress for the active diagnostic >50 MB upload
  useEffect(() => {
    if (!isNativePluginReady) return;
    let handle: { remove: () => Promise<void> } | null = null;
    void VelaNative.addListener('transferProgress', (evt) => {
      if (evt.transferId !== activeDiagTransferIdRef.current) return;
      const total = Math.max(1, evt.totalBytes || 1);
      setUploadTransferredBytes(evt.bytesTransferred);
      setUploadTotalBytes(evt.totalBytes);
      setUploadSpeedMbps(evt.speedMbps);
      setUploadProgressPct(Math.min(100, (evt.bytesTransferred / total) * 100));
    })
      .then((h) => {
        handle = h;
      })
      .catch(() => {});

    return () => {
      void handle?.remove().catch(() => {});
    };
  }, [isNativePluginReady]);

  // Check 1: VelaNative.checkWifiLink()
  const runWifiDiagnostic = useCallback(async (): Promise<boolean> => {
    if (!isNativePluginReady) {
      setWifiCheck({
        status: 'fail',
        summary: 'Android native VelaNative plugin unavailable in browser mode.',
        details: ['Install & launch the Android APK on a device or emulator.'],
      });
      return false;
    }

    const started = performance.now();
    setWifiCheck({
      status: 'running',
      summary: 'Inspecting ConnectivityManager & WifiManager link…',
      details: [],
    });

    try {
      const link = await VelaNative.checkWifiLink({ strictWifi5Plus: false });
      onWifiLinkChecked?.(link);
      const durationMs = Math.round(performance.now() - started);

      const ip = (link.localIp || '').trim();
      const hasValidLocalIp =
        Boolean(ip) && ip !== '127.0.0.1' && ip !== '0.0.0.0' && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip);
      const hasBandOrEthernet = link.frequencyMhz > 0 || link.wifiStandard === 'ethernet';
      const hasSpeed = link.linkSpeedMbps > 0;

      const details = [
        `Connected: ${link.connected ? 'Yes' : 'No'} · Standard: ${link.wifiStandard}`,
        `Local IPv4: ${ip || '(none)'}`,
        `Band: ${
          link.frequencyMhz > 0
            ? `${link.frequencyMhz} MHz (${link.frequencyMhz >= 5925 ? '6 GHz' : link.frequencyMhz >= 4900 ? '5 GHz' : '2.4 GHz'})`
            : link.wifiStandard === 'ethernet'
              ? 'Wired Ethernet'
              : '0 MHz (Virtual/Emulator Wi-Fi)'
        } · Link Speed: ${link.linkSpeedMbps} Mbps`,
        `Wi-Fi 5+ Policy Compliant: ${link.isWifi5OrHigher ? 'Yes' : 'No'}`,
      ];

      if (!link.connected || !hasValidLocalIp) {
        setWifiCheck({
          status: 'fail',
          summary: !link.connected
            ? 'No active Wi-Fi or Ethernet link detected.'
            : `Invalid or loopback local IP returned (${ip || 'empty'}).`,
          details,
          durationMs,
        });
        return false;
      }

      if (!hasBandOrEthernet || !hasSpeed) {
        setWifiCheck({
          status: 'warn',
          summary: `Valid local IP ${ip}, partial radio telemetry (${link.wifiStandard}, ${link.linkSpeedMbps} Mbps)`,
          details,
          durationMs,
        });
        return true;
      }

      if (directSftpConfig.strictWifi5Plus && !link.isWifi5OrHigher) {
        setWifiCheck({
          status: 'warn',
          summary: `IP ${ip} ready, but ${link.frequencyMhz} MHz (${link.wifiStandard}) fails strict Wi-Fi 5+ gate`,
          details,
          durationMs,
        });
        return true;
      }

      setWifiCheck({
        status: 'pass',
        summary: `${ip} · ${link.wifiStandard} (${link.frequencyMhz > 0 ? `${link.frequencyMhz} MHz` : 'Ethernet'}) @ ${link.linkSpeedMbps} Mbps`,
        details,
        durationMs,
      });
      return true;
    } catch (err) {
      const durationMs = Math.round(performance.now() - started);
      setWifiCheck({
        status: 'fail',
        summary: err instanceof Error ? err.message : 'VelaNative.checkWifiLink() failed.',
        details: [],
        durationMs,
      });
      return false;
    } finally {
      void refreshRuntimeState();
    }
  }, [directSftpConfig.strictWifi5Plus, isNativePluginReady, onWifiLinkChecked, refreshRuntimeState]);

  // Check 2: VelaNative.startSftpServer() on port 2222 + probe reachability
  const runServerDiagnostic = useCallback(async (): Promise<LocalSftpServerInfo | null> => {
    if (!isNativePluginReady) {
      setServerCheck({
        status: 'fail',
        summary: 'Android native VelaNative plugin unavailable in browser mode.',
        details: [],
      });
      return null;
    }

    const started = performance.now();
    setServerCheck({
      status: 'running',
      summary: 'Starting Apache MINA SSHD server on port 2222 and probing SFTP socket…',
      details: [],
    });

    try {
      const info = await VelaNative.startSftpServer({
        port: 2222,
        rootUri: downloadTreeUri ?? undefined,
        strictWifi5Plus: false,
      });
      onLocalServerStarted?.(info);

      const authCred = info.authToken || info.password || '';
      const displayHost = info.hostIp || info.host || '127.0.0.1';
      const cliCmd = `sftp -P ${info.port} ${info.username}@${displayHost}`;
      setSftpCliCommand(cliCmd);
      setSftpCliToken(authCred);

      const loopbackProbe: SftpEndpointProbeResult = await VelaNative.probeSftpEndpoint({
        host: '127.0.0.1',
        port: info.port,
        username: info.username,
        passwordOrKey: authCred,
        timeoutMs: 6000,
      });

      let lanProbe: SftpEndpointProbeResult | null = null;
      if (displayHost && displayHost !== '127.0.0.1') {
        lanProbe = await VelaNative.probeSftpEndpoint({
          host: displayHost,
          port: info.port,
          username: info.username,
          passwordOrKey: authCred,
          timeoutMs: 6000,
        });
      }

      const durationMs = Math.round(performance.now() - started);
      const bestProbe = lanProbe?.sftpSubsystemOk ? lanProbe : loopbackProbe;

      const details = [
        `Bind: 0.0.0.0:${info.port} · User: ${info.username} · Root: ${info.rootDirectory}`,
        `Loopback Probe (127.0.0.1:${info.port}): ${
          loopbackProbe.sftpSubsystemOk
            ? `SFTP OK (${loopbackProbe.rttMs} ms)`
            : loopbackProbe.error || 'Failed'
        }`,
        ...(lanProbe
          ? [
              `LAN Interface Probe (${displayHost}:${info.port}): ${
                lanProbe.sftpSubsystemOk
                  ? `SFTP OK (${lanProbe.rttMs} ms)`
                  : lanProbe.error || 'Unreachable from self'
              }`,
            ]
          : []),
        `Host Fingerprint: ${bestProbe.fingerprint || info.fingerprint}`,
        `Desktop CLI Test: ${cliCmd} (Auth Token: ${authCred})`,
      ];

      if (!info.running || !loopbackProbe.reachable || !loopbackProbe.authenticated || !loopbackProbe.sftpSubsystemOk) {
        setServerCheck({
          status: 'fail',
          summary: loopbackProbe.error || `Port ${info.port} SFTP subsystem probe failed.`,
          details,
          durationMs,
        });
        return null;
      }

      setServerCheck({
        status: 'pass',
        summary: `Port ${info.port} bound & SFTP subsystem verified (${bestProbe.rttMs} ms) — ready for desktop/Android clients`,
        details,
        durationMs,
      });
      return info;
    } catch (err) {
      const durationMs = Math.round(performance.now() - started);
      setServerCheck({
        status: 'fail',
        summary: err instanceof Error ? err.message : 'Failed to start/probe SFTP server on port 2222.',
        details: [],
        durationMs,
      });
      return null;
    } finally {
      void refreshRuntimeState();
    }
  }, [downloadTreeUri, isNativePluginReady, onLocalServerStarted, refreshRuntimeState]);

  // Check 3: >50 MB VelaNative.sendFilesSftp() + screen-lock TransferForegroundService survival
  const runLargeUploadDiagnostic = useCallback(
    async (serverFallback?: LocalSftpServerInfo | null): Promise<boolean> => {
      if (!isNativePluginReady) {
        setUploadCheck({
          status: 'fail',
          summary: 'Android native VelaNative plugin unavailable in browser mode.',
          details: [],
        });
        return false;
      }

      const effectiveSizeMb = Math.max(51, payloadSizeMb);
      let targetHost = testHost.trim();
      let targetPort = Number(testPort) || 2222;
      let targetUser = testUser.trim() || 'vela';
      let targetPass = testPassword;
      const targetDir = testRemoteDir.trim() || 'VelaDrops';

      if (!targetHost || targetHost === '127.0.0.1') {
        const srv = serverFallback ?? localSftpServer;
        if (srv?.running) {
          targetHost = '127.0.0.1';
          targetPort = srv.port;
          targetUser = srv.username;
          targetPass = srv.authToken || srv.password || targetPass;
        } else if (!targetHost) {
          setUploadCheck({
            status: 'fail',
            summary: 'Specify a target Desktop/Vela SFTP host or start Local SFTP Server first.',
            details: [],
          });
          return false;
        }
      }

      const started = performance.now();
      let diagFilePath: string | null = null;
      setUploadProgressPct(0);
      setUploadSpeedMbps(0);
      setUploadTransferredBytes(0);
      setUploadTotalBytes(effectiveSizeMb * 1024 * 1024);

      setUploadCheck({
        status: 'running',
        summary: `Generating ${effectiveSizeMb} MB diagnostic file & checking SFTP target ${targetHost}:${targetPort}…`,
        details: [],
      });

      try {
        const preflight = await VelaNative.probeSftpEndpoint({
          host: targetHost,
          port: targetPort,
          username: targetUser,
          passwordOrKey: targetPass,
          timeoutMs: 6000,
        });
        if (!preflight.reachable || !preflight.authenticated || !preflight.sftpSubsystemOk) {
          throw new Error(
            preflight.error ||
              `Cannot authenticate to SFTP target ${targetUser}@${targetHost}:${targetPort}`
          );
        }

        const diagFile = await VelaNative.createDiagnosticFile({
          sizeMb: effectiveSizeMb,
          fileName: `vela-diag-${effectiveSizeMb}mb.bin`,
        });
        diagFilePath = diagFile.filePath;
        setUploadTotalBytes(diagFile.sizeBytes);

        if (lockCountdownSec > 0) {
          for (let sec = lockCountdownSec; sec > 0; sec--) {
            setCountdownRemaining(sec);
            setUploadCheck({
              status: 'running',
              summary: `Lock screen now! Starting ${effectiveSizeMb} MB SFTP upload in ${sec}s…`,
              details: [
                `Target: ${targetUser}@${targetHost}:${targetPort}/${targetDir}/${diagFile.fileName}`,
                `Payload: ${formatBytes(diagFile.sizeBytes)} · SHA-256: ${diagFile.sha256.slice(0, 16)}…`,
              ],
            });
            await new Promise((r) => window.setTimeout(r, 1000));
          }
          setCountdownRemaining(0);
        }

        const transferId = `diag-${crypto.randomUUID()}`;
        activeDiagTransferIdRef.current = transferId;

        setUploadCheck({
          status: 'running',
          summary: `Uploading ${formatBytes(diagFile.sizeBytes)} via TransferForegroundService (safe to lock screen)…`,
          details: [
            `Target: ${targetUser}@${targetHost}:${targetPort}/${targetDir}/${diagFile.fileName}`,
          ],
        });

        const sendResult = await VelaNative.sendFilesSftp({
          transferId,
          host: targetHost,
          port: targetPort,
          username: targetUser,
          passwordOrKey: targetPass,
          remoteDir: targetDir,
          strictWifi5Plus: false,
          fileUris: [
            {
              transferId,
              uri: diagFile.uri,
              fileName: diagFile.fileName,
              relativePath: diagFile.fileName,
              totalBytes: diagFile.sizeBytes,
            },
          ],
        });

        activeDiagTransferIdRef.current = null;
        setUploadProgressPct(100);
        setUploadTransferredBytes(sendResult.totalBytesTransferred);
        setUploadSpeedMbps(sendResult.averageSpeedMbps);

        const durationMs = Math.round(performance.now() - started);
        const bytesOk = sendResult.totalBytesTransferred >= 50 * 1024 * 1024;
        const serviceSurvived = Boolean(sendResult.foregroundServiceActive);
        const locksHeld =
          Boolean(sendResult.wakeLockHeldDuringTransfer) &&
          Boolean(sendResult.wifiLockHeldDuringTransfer);
        const screenLocked = Boolean(sendResult.screenLockedDuringTransfer);

        const details = [
          `Target: ${targetUser}@${targetHost}:${targetPort}/${targetDir}/${diagFile.fileName}`,
          `Transferred: ${formatBytes(sendResult.totalBytesTransferred)} in ${(sendResult.durationMs / 1000).toFixed(2)}s (${sendResult.averageSpeedMbps.toFixed(2)} Mbps avg)`,
          `Payload SHA-256: ${diagFile.sha256}`,
          `TransferForegroundService Active: ${serviceSurvived ? 'YES (Survived)' : 'NO'} · WakeLock: ${sendResult.wakeLockHeldDuringTransfer ? 'Held' : 'No'} · WifiLock: ${sendResult.wifiLockHeldDuringTransfer ? 'Held' : 'No'}`,
          `Screen Locked During Upload: ${
            screenLocked
              ? 'YES — verified lock-screen background survival'
              : 'NO (Screen stayed unlocked — press Power button or enable 5s countdown to test locked screen)'
          }`,
        ];

        if (!sendResult.success || !bytesOk || !serviceSurvived) {
          setUploadCheck({
            status: 'fail',
            summary: !bytesOk
              ? `Transferred ${formatBytes(sendResult.totalBytesTransferred)}, expected > 50 MB`
              : 'TransferForegroundService did not remain active throughout upload.',
            details,
            durationMs,
          });
          return false;
        }

        if (!locksHeld) {
          setUploadCheck({
            status: 'warn',
            summary: `Uploaded ${formatBytes(sendResult.totalBytesTransferred)} @ ${sendResult.averageSpeedMbps.toFixed(1)} Mbps (Wake/Wi-Fi lock telemetry partial)`,
            details,
            durationMs,
          });
          return true;
        }

        setUploadCheck({
          status: screenLocked ? 'pass' : 'warn',
          summary: screenLocked
            ? `Uploaded ${formatBytes(sendResult.totalBytesTransferred)} @ ${sendResult.averageSpeedMbps.toFixed(1)} Mbps while screen locked`
            : `Uploaded ${formatBytes(sendResult.totalBytesTransferred)} @ ${sendResult.averageSpeedMbps.toFixed(1)} Mbps (screen stayed awake)`,
          details,
          durationMs,
        });
        return true;
      } catch (err) {
        activeDiagTransferIdRef.current = null;
        const durationMs = Math.round(performance.now() - started);
        setUploadCheck({
          status: 'fail',
          summary: err instanceof Error ? err.message : 'Large (>50 MB) SFTP upload test failed.',
          details: [
            `Target: ${targetUser}@${targetHost}:${targetPort}/${targetDir}`,
          ],
          durationMs,
        });
        return false;
      } finally {
        setCountdownRemaining(0);
        if (diagFilePath) {
          void VelaNative.deleteDiagnosticFile({ filePath: diagFilePath }).catch(() => {});
        }
        void refreshRuntimeState();
      }
    },
    [
      isNativePluginReady,
      localSftpServer,
      lockCountdownSec,
      payloadSizeMb,
      refreshRuntimeState,
      testHost,
      testPassword,
      testPort,
      testRemoteDir,
      testUser,
    ]
  );

  const handleRunAll = useCallback(async () => {
    setIsRunningAll(true);
    try {
      await runWifiDiagnostic();
      const srv = await runServerDiagnostic();
      await runLargeUploadDiagnostic(srv);
    } finally {
      setIsRunningAll(false);
    }
  }, [runLargeUploadDiagnostic, runServerDiagnostic, runWifiDiagnostic]);

  const handleCopyCli = async () => {
    if (!sftpCliCommand) return;
    const text = sftpCliToken ? `${sftpCliCommand}   # token: ${sftpCliToken}` : sftpCliCommand;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCli(true);
      window.setTimeout(() => setCopiedCli(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  if (!isNativePluginReady) {
    return (
      <section className="m3-surface rounded-3xl p-5 sm:p-6 space-y-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-2xl bg-[var(--md-surface-container)] text-[var(--md-on-surface-variant)] flex items-center justify-center shrink-0">
            <FlaskConical className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-[var(--md-on-surface)]">
              Built-In SFTP Self-Test &amp; Diagnostics
            </h2>
            <p className="text-xs text-[var(--md-on-surface-variant)] mt-1">
              Open Vela SFTP in the Android APK to run hardware Wi-Fi link verification, port 2222 SFTP bind/reachability checks, and &gt;50 MB screen-lock foreground service stress tests.
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Built-in SFTP diagnostics"
      className="m3-surface rounded-3xl p-5 sm:p-6 space-y-5"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[var(--md-outline-variant)]">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-[var(--md-tertiary-container)] text-[var(--md-on-tertiary-container)] flex items-center justify-center shrink-0">
            <FlaskConical className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-[var(--md-on-surface)] tracking-tight">
              Built-In Self-Test &amp; SFTP Diagnostics
            </h2>
            <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-0.5 leading-relaxed">
              Verify live Wi-Fi IP/band/speed, port 2222 SFTP server reachability, and &gt;50 MB background upload survival under screen lock.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 self-start">
          <button
            type="button"
            onClick={() => void refreshRuntimeState()}
            className="min-h-[40px] px-3 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh State
          </button>
          <button
            type="button"
            disabled={isRunningAll}
            onClick={() => void handleRunAll()}
            className="min-h-[40px] px-4 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs font-semibold hover:opacity-90 disabled:opacity-50 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            {isRunningAll ? 'Running Suite…' : 'Run All Diagnostics'}
          </button>
        </div>
      </div>

      {/* Diagnostic Check 1: Wi-Fi Link */}
      <div className="rounded-2xl p-4 bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <Wifi className="w-4 h-4 text-[var(--md-primary)] shrink-0" aria-hidden="true" />
            <span className="text-sm font-semibold text-[var(--md-on-surface)]">
              1. Wi-Fi Link, Local IP &amp; Band/Speed
            </span>
            <StatusBadge status={wifiCheck.status} />
            {wifiCheck.durationMs !== undefined && (
              <span className="font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)]">
                {wifiCheck.durationMs} ms
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={wifiCheck.status === 'running' || isRunningAll}
            onClick={() => void runWifiDiagnostic()}
            className="min-h-[34px] px-3 py-1 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] disabled:opacity-50 transition cursor-pointer"
          >
            Run Check
          </button>
        </div>
        <p className="text-xs text-[var(--md-on-surface)] font-medium">{wifiCheck.summary}</p>
        {wifiCheck.details.length > 0 && (
          <ul className="space-y-0.5 text-[11px] font-mono-tabular text-[var(--md-on-surface-variant)]">
            {wifiCheck.details.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        )}
      </div>

      {/* Diagnostic Check 2: Local SFTP Server Bind (Port 2222) & Reachability */}
      <div className="rounded-2xl p-4 bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <Server className="w-4 h-4 text-[var(--md-primary)] shrink-0" aria-hidden="true" />
            <span className="text-sm font-semibold text-[var(--md-on-surface)]">
              2. Local SFTP Server Bind (Port 2222) &amp; Reachability
            </span>
            <StatusBadge status={serverCheck.status} />
            {serverCheck.durationMs !== undefined && (
              <span className="font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)]">
                {serverCheck.durationMs} ms
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={serverCheck.status === 'running' || isRunningAll}
            onClick={() => void runServerDiagnostic()}
            className="min-h-[34px] px-3 py-1 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] disabled:opacity-50 transition cursor-pointer"
          >
            Start &amp; Probe :2222
          </button>
        </div>
        <p className="text-xs text-[var(--md-on-surface)] font-medium">{serverCheck.summary}</p>
        {sftpCliCommand && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-[11px] font-mono-tabular">
            <span className="truncate text-[var(--md-on-surface)]">
              {sftpCliCommand}
              {sftpCliToken ? `  ·  Token: ${sftpCliToken}` : ''}
            </span>
            <button
              type="button"
              onClick={() => void handleCopyCli()}
              className="px-2.5 py-1 rounded-full bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer"
            >
              {copiedCli ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              {copiedCli ? 'Copied' : 'Copy sftp CLI'}
            </button>
          </div>
        )}
        {serverCheck.details.length > 0 && (
          <ul className="space-y-0.5 text-[11px] font-mono-tabular text-[var(--md-on-surface-variant)]">
            {serverCheck.details.map((line, i) => (
              <li key={i} className="break-all">
                {line}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Diagnostic Check 3: >50 MB Upload + Screen Lock Survival */}
      <div className="rounded-2xl p-4 bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <Upload className="w-4 h-4 text-[var(--md-primary)] shrink-0" aria-hidden="true" />
            <span className="text-sm font-semibold text-[var(--md-on-surface)]">
              3. &gt;50 MB SFTP Upload &amp; Screen-Lock Survival
            </span>
            <StatusBadge status={uploadCheck.status} />
            {uploadCheck.durationMs !== undefined && (
              <span className="font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)]">
                {(uploadCheck.durationMs / 1000).toFixed(1)}s
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={uploadCheck.status === 'running' || isRunningAll}
            onClick={() => void runLargeUploadDiagnostic()}
            className="min-h-[34px] px-3 py-1 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs font-semibold hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
          >
            Run &gt;50 MB Upload
          </button>
        </div>

        {/* Target Endpoint + Payload Size + Screen Lock Countdown Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2">
          <input
            type="text"
            value={testHost}
            onChange={(e) => setTestHost(e.target.value)}
            placeholder="Desktop/Vela Host IP"
            aria-label="Diagnostic SFTP Host"
            className="lg:col-span-2 min-h-[38px] px-3 py-1.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] font-mono-tabular text-xs text-[var(--md-on-surface)]"
          />
          <input
            type="number"
            min={1}
            max={65535}
            value={testPort}
            onChange={(e) => setTestPort(Number(e.target.value) || 2222)}
            placeholder="Port"
            aria-label="Diagnostic SFTP Port"
            className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] font-mono-tabular text-xs text-[var(--md-on-surface)]"
          />
          <input
            type="text"
            value={testUser}
            onChange={(e) => setTestUser(e.target.value)}
            placeholder="Username"
            aria-label="Diagnostic SFTP Username"
            className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] font-mono-tabular text-xs text-[var(--md-on-surface)]"
          />
          <input
            type="password"
            value={testPassword}
            onChange={(e) => setTestPassword(e.target.value)}
            placeholder="Password / Token"
            aria-label="Diagnostic SFTP Password"
            className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] font-mono-tabular text-xs text-[var(--md-on-surface)]"
          />
          <input
            type="text"
            value={testRemoteDir}
            onChange={(e) => setTestRemoteDir(e.target.value)}
            placeholder="VelaDrops"
            aria-label="Diagnostic Remote Dir"
            className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] font-mono-tabular text-xs text-[var(--md-on-surface)]"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-1.5 text-[var(--md-on-surface)]">
              Payload:
              <select
                value={payloadSizeMb}
                onChange={(e) => setPayloadSizeMb(Number(e.target.value))}
                className="px-2 py-1 rounded-lg bg-[var(--md-surface)] border border-[var(--md-outline-variant)] font-mono-tabular text-xs"
              >
                <option value={52}>52 MB (&gt;50 MB)</option>
                <option value={55}>55 MB (&gt;50 MB)</option>
                <option value={64}>64 MB (&gt;50 MB)</option>
                <option value={100}>100 MB (Stress)</option>
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5 text-[var(--md-on-surface)] cursor-pointer">
              <Lock className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
              <input
                type="checkbox"
                checked={lockCountdownSec > 0}
                onChange={(e) => setLockCountdownSec(e.target.checked ? 5 : 0)}
                className="rounded accent-[var(--md-primary)]"
              />
              5s countdown to lock screen before upload
            </label>
          </div>

          {localSftpServer?.running && (
            <button
              type="button"
              onClick={() => {
                setTestHost('127.0.0.1');
                setTestPort(localSftpServer.port);
                setTestUser(localSftpServer.username);
                setTestPassword(localSftpServer.authToken || localSftpServer.password || '');
              }}
              className="px-3 py-1 rounded-full border border-[var(--md-outline-variant)] text-[11px] font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface)] transition cursor-pointer"
            >
              Target Local :2222 Loopback
            </button>
          )}
        </div>

        {uploadCheck.status === 'running' && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--md-on-surface-variant)]">
              <span>
                {countdownRemaining > 0
                  ? `Lock screen now: ${countdownRemaining}s…`
                  : `${formatBytes(uploadTransferredBytes)} / ${formatBytes(uploadTotalBytes)}`}
              </span>
              <span>
                {uploadProgressPct.toFixed(1)}% · {uploadSpeedMbps.toFixed(1)} Mbps
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-[var(--md-surface-container)] overflow-hidden">
              <div
                className="h-full bg-[var(--md-primary)] transition-all duration-150"
                style={{ width: `${Math.min(100, Math.max(0, uploadProgressPct))}%` }}
              />
            </div>
          </div>
        )}

        <p className="text-xs text-[var(--md-on-surface)] font-medium">{uploadCheck.summary}</p>
        {uploadCheck.details.length > 0 && (
          <ul className="space-y-0.5 text-[11px] font-mono-tabular text-[var(--md-on-surface-variant)]">
            {uploadCheck.details.map((line, i) => (
              <li key={i} className="break-all">
                {line}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Live Foreground Service & Power Telemetry Footer */}
      {runtimeState && (
        <div className="rounded-2xl px-4 py-3 bg-[var(--md-surface-container-low)]/70 border border-[var(--md-outline-variant)] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-tabular text-[var(--md-on-surface-variant)]">
          <span className="inline-flex items-center gap-1.5 text-[var(--md-on-surface)] font-medium">
            {runtimeState.foregroundServiceRunning ? (
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--md-success)]" aria-hidden="true" />
            ) : (
              <Activity className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            TransferForegroundService: {runtimeState.foregroundServiceRunning ? 'RUNNING' : 'IDLE'}
          </span>
          <span>
            WakeLock: {runtimeState.wakeLockHeld ? 'HELD' : 'OFF'} · WifiLock:{' '}
            {runtimeState.wifiLockHeld ? 'HELD' : 'OFF'} · SFTP Server:{' '}
            {runtimeState.sftpServerRunning ? `:${runtimeState.sftpServerPort}` : 'OFF'} · Doze Exempt:{' '}
            {runtimeState.ignoringBatteryOptimizations ? 'YES' : 'NO'}
          </span>
        </div>
      )}
    </section>
  );
};
