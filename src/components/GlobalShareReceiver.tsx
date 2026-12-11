import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  EyeOff,
  FileCheck2,
  File as FileIcon,
  Folder,
  FolderOpen,
  Globe,
  KeyRound,
  Lock,
  Moon,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Unlock,
  X,
} from 'lucide-react';
import {
  formatBytes,
  formatDualSpeed,
  formatEta,
  formatLinkExpiryRemaining,
  formatShortHash,
} from '../lib/format';
import {
  DISK_STREAM_THRESHOLD_BYTES,
  decodeServerlessSharePayload,
  downloadFileViaP2P,
  downloadFolderSelectionViaP2P,
  serverlessPayloadToPublicMeta,
  startServerlessReceiverSession,
  tryOpenDiskSaveStream,
  type DiskWritableStream,
} from '../lib/p2pShare';
import {
  decryptJsonPayload,
  importGlobalShareKey,
  unwrapShareKeyWithPassphrase,
} from '../lib/sftpCrypto';
import { saveDownloadedBlob } from '../lib/saveFile';
import {
  SERVER_OFFLINE_MESSAGE,
  apiUrl,
  hasConfiguredServerUrl,
  isCapacitorNative,
  parseJsonResponseSafe,
} from '../lib/serverConfig';
import type { FolderManifestEntry, GlobalSharePublicMeta, SpeedUnit } from '../types/transfer';

interface GlobalShareReceiverProps {
  shareId: string;
  fragmentKey: string;
  serverlessPayloadEncoded?: string;
  theme: 'light' | 'dark';
  speedUnit?: SpeedUnit;
  onChangeSpeedUnit?: (unit: SpeedUnit) => void;
  mode?: 'standalone' | 'modal';
  onToggleTheme: () => void;
  onExitShareView: () => void;
}

function triggerBrowserSave(blob: Blob, fileName: string): void {
  void saveDownloadedBlob(blob, fileName);
}

export const GlobalShareReceiver: React.FC<GlobalShareReceiverProps> = ({
  shareId,
  fragmentKey,
  serverlessPayloadEncoded = '',
  theme,
  speedUnit,
  onChangeSpeedUnit,
  mode = 'standalone',
  onToggleTheme,
  onExitShareView,
}) => {
  const [localSpeedUnit, setLocalSpeedUnit] = useState<SpeedUnit>(speedUnit ?? 'MB');
  const activeSpeedUnit: SpeedUnit = speedUnit ?? localSpeedUnit;
  const handleSelectSpeedUnit = (nextUnit: SpeedUnit) => {
    setLocalSpeedUnit(nextUnit);
    onChangeSpeedUnit?.(nextUnit);
  };
  const [meta, setMeta] = useState<GlobalSharePublicMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [passphrase, setPassphrase] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);

  // Unlocked folder state (decrypted strictly in receiver's browser!)
  const [isUnlockingFolder, setIsUnlockingFolder] = useState(false);
  const [unlockedFolderKey, setUnlockedFolderKey] = useState<CryptoKey | null>(null);
  const [folderEntries, setFolderEntries] = useState<FolderManifestEntry[] | null>(null);
  const [selectedFileIds, setSelectedFileIds] = useState<Set<string>>(new Set());
  const [downloadedFileIds, setDownloadedFileIds] = useState<Set<string>>(new Set());
  const [activeDownloadingFileId, setActiveDownloadingFileId] = useState<string | null>(null);
  const [folderFilter, setFolderFilter] = useState('');

  // Active P2P transfer telemetry
  const [isStreaming, setIsStreaming] = useState(false);
  const [progress, setProgress] = useState(0);
  const [speedMBps, setSpeedMBps] = useState(0);
  const [etaSeconds, setEtaSeconds] = useState<number | null>(null);
  const [iceStatus, setIceStatus] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [decryptError, setDecryptError] = useState<string | null>(null);
  const [verifiedComplete, setVerifiedComplete] = useState(false);
  const [serverlessAnswerToken, setServerlessAnswerToken] = useState<string | null>(null);
  const [copiedAnswer, setCopiedAnswer] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const [decodedServerlessMeta, setDecodedServerlessMeta] = useState<GlobalSharePublicMeta | null>(
    null
  );
  const [serverlessDecodeDone, setServerlessDecodeDone] = useState<boolean>(
    !serverlessPayloadEncoded
  );

  useEffect(() => {
    let cancelled = false;
    if (!serverlessPayloadEncoded) {
      setDecodedServerlessMeta(null);
      setServerlessDecodeDone(true);
      return;
    }
    setServerlessDecodeDone(false);
    void decodeServerlessSharePayload(serverlessPayloadEncoded)
      .then((decoded) => {
        if (cancelled) return;
        setDecodedServerlessMeta(decoded ? serverlessPayloadToPublicMeta(decoded) : null);
        setServerlessDecodeDone(true);
      })
      .catch(() => {
        if (cancelled) return;
        setDecodedServerlessMeta(null);
        setServerlessDecodeDone(true);
      });
    return () => {
      cancelled = true;
    };
  }, [serverlessPayloadEncoded]);

  const fetchMeta = useCallback(
    async (silent = false) => {
      if (serverlessPayloadEncoded && !serverlessDecodeDone) {
        return;
      }
      if (decodedServerlessMeta) {
        setMeta(decodedServerlessMeta);
        setFetchError(null);
        setLoading(false);
        return;
      }
      if (serverlessPayloadEncoded && serverlessDecodeDone && !decodedServerlessMeta) {
        setMeta(null);
        setFetchError('This serverless P2P share link is invalid or corrupted.');
        setLoading(false);
        return;
      }
      if (isCapacitorNative() && !hasConfiguredServerUrl()) {
        setMeta(null);
        setFetchError(SERVER_OFFLINE_MESSAGE);
        setLoading(false);
        return;
      }
      if (!silent) {
        setLoading(true);
        setFetchError(null);
      }
      try {
        const res = await fetch(apiUrl(`/api/shares/${encodeURIComponent(shareId)}`), {
          cache: 'no-store',
        });
        const parsed = await parseJsonResponseSafe<GlobalSharePublicMeta>(res, SERVER_OFFLINE_MESSAGE);
        if (!parsed.ok || !parsed.data) {
          setFetchError(
            parsed.errorMessage ||
              'This direct P2P share link has expired, been revoked, or reached its download limit.'
          );
          setMeta(null);
        } else {
          setMeta(parsed.data);
          setFetchError(null);
        }
      } catch {
        if (!silent) {
          setFetchError(SERVER_OFFLINE_MESSAGE);
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [decodedServerlessMeta, serverlessDecodeDone, serverlessPayloadEncoded, shareId]
  );

  useEffect(() => {
    setVerifiedComplete(false);
    setDecryptError(null);
    setStatusMessage(null);
    setIceStatus(null);
    setProgress(0);
    setUnlockedFolderKey(null);
    setFolderEntries(null);
    setSelectedFileIds(new Set());
    setDownloadedFileIds(new Set());
    setActiveDownloadingFileId(null);
    setFolderFilter('');
    setServerlessAnswerToken(null);
    void fetchMeta(false);

    return () => {
      abortRef.current?.abort();
    };
  }, [shareId, fetchMeta]);

  // Auto-poll sender presence every 3s while sender is offline so receiver unlocks automatically
  useEffect(() => {
    if (!meta || meta.transport === 'webrtc-serverless' || meta.senderOnline || isStreaming) {
      return;
    }
    const timer = window.setInterval(() => {
      void fetchMeta(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [meta, isStreaming, fetchMeta]);

  const filteredFolderEntries = useMemo(() => {
    if (!folderEntries) return [];
    const q = folderFilter.trim().toLowerCase();
    if (!q) return folderEntries;
    return folderEntries.filter(
      (e) => e.name.toLowerCase().includes(q) || e.relativePath.toLowerCase().includes(q)
    );
  }, [folderEntries, folderFilter]);

  const selectedFolderEntries = useMemo(() => {
    if (!folderEntries) return [];
    return folderEntries.filter((e) => selectedFileIds.has(e.id));
  }, [folderEntries, selectedFileIds]);

  const selectedBytes = useMemo(
    () => selectedFolderEntries.reduce((sum, e) => sum + e.size, 0),
    [selectedFolderEntries]
  );

  const handleCancelTransfer = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
    setActiveDownloadingFileId(null);
    setStatusMessage(null);
    setIceStatus(null);
  };

  // Unlock zero-knowledge encrypted folder manifest using High-Security Folder Password
  const handleUnlockFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!meta || meta.shareType !== 'folder' || isUnlockingFolder) return;

    if (!fragmentKey) {
      setDecryptError('Missing decryption key in URL #fragment. Request the complete share link.');
      return;
    }
    if (!passphrase.trim()) {
      setDecryptError('Enter the High-Security Folder Password to unlock this folder.');
      return;
    }
    if (
      !meta.pbkdf2SaltBase64 ||
      !meta.wrappedKeyBase64 ||
      !meta.wrapIvBase64 ||
      !meta.encryptedManifestBase64 ||
      !meta.manifestIvBase64
    ) {
      setDecryptError('Encrypted folder metadata is incomplete.');
      return;
    }

    setIsUnlockingFolder(true);
    setDecryptError(null);
    try {
      const aesKey = await unwrapShareKeyWithPassphrase(
        passphrase.trim(),
        fragmentKey,
        meta.pbkdf2SaltBase64,
        meta.wrappedKeyBase64,
        meta.wrapIvBase64,
        meta.pbkdf2Iterations || 310_000
      );
      const manifest = await decryptJsonPayload<FolderManifestEntry[]>(
        aesKey,
        meta.encryptedManifestBase64,
        meta.manifestIvBase64
      );
      if (!Array.isArray(manifest) || manifest.length === 0) {
        throw new Error('Decrypted folder manifest is empty.');
      }

      setUnlockedFolderKey(aesKey);
      setFolderEntries(manifest);
      setSelectedFileIds(new Set(manifest.map((m) => m.id)));
      setDecryptError(null);
    } catch {
      setDecryptError(
        'Incorrect High-Security Folder Password or corrupted link key. Please double-check with the sender.'
      );
    } finally {
      setIsUnlockingFolder(false);
    }
  };

  // Selective P2P Folder Download (streams only receiver's chosen files directly over WebRTC)
  const startSelectiveFolderDownload = async (entriesToDownload: FolderManifestEntry[]) => {
    if (!meta || !unlockedFolderKey || isStreaming || entriesToDownload.length === 0) return;

    setIsStreaming(true);
    setDecryptError(null);
    setProgress(0);
    setSpeedMBps(0);
    setEtaSeconds(null);
    setVerifiedComplete(false);
    setIceStatus('Initializing WebRTC…');

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await downloadFolderSelectionViaP2P({
        shareId: meta.shareId,
        aesKey: unlockedFolderKey,
        selectedEntries: entriesToDownload,
        signal: controller.signal,
        callbacks: {
          onStage: (stage) => setStatusMessage(stage),
          onIceState: (state) => setIceStatus(state),
          onFileStart: (entry) => setActiveDownloadingFileId(entry.id),
          onProgress: (info) => {
            setProgress(info.overallProgress);
            setSpeedMBps(info.speedMBps);
            setEtaSeconds(info.etaSeconds);
          },
          onFileComplete: (entry, blob) => {
            triggerBrowserSave(blob, entry.name);
            setDownloadedFileIds((prev) => {
              const next = new Set(prev);
              next.add(entry.id);
              return next;
            });
          },
        },
      });

      // Record download session completion on signaling broker (skip in serverless mode)
      if (meta.transport !== 'webrtc-serverless') {
        const completeRes = await fetch(
          apiUrl(`/api/shares/${encodeURIComponent(meta.shareId)}/complete`),
          { method: 'POST' }
        );
        const completeParsed = await parseJsonResponseSafe<{ downloadCount?: number }>(completeRes);
        if (completeParsed.ok && completeParsed.data) {
          setMeta((prev) =>
            prev
              ? {
                  ...prev,
                  downloadCount: completeParsed.data?.downloadCount ?? prev.downloadCount + 1,
                }
              : prev
          );
        }
      }

      setProgress(100);
      setSpeedMBps(result.averageSpeedMBps);
      setEtaSeconds(0);
      setVerifiedComplete(true);
      setIceStatus('Direct P2P Verified');
      setStatusMessage(
        `Downloaded ${result.completedFiles} chosen file${result.completedFiles > 1 ? 's' : ''} directly at ${formatDualSpeed(result.averageSpeedMBps, activeSpeedUnit)} · Decrypted & verified locally.`
      );
    } catch (err) {
      setDecryptError(err instanceof Error ? err.message : 'Selective folder P2P download failed.');
      setStatusMessage(null);
      setIceStatus(null);
    } finally {
      abortRef.current = null;
      setActiveDownloadingFileId(null);
      setIsStreaming(false);
    }
  };

  // Single-File Direct P2P Download
  const handleDirectSingleFileDownload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!meta || meta.shareType !== 'file' || isStreaming) return;

    if (!fragmentKey) {
      setDecryptError('Missing decryption key in the URL #fragment. Request the complete share link.');
      return;
    }

    setIsStreaming(true);
    setDecryptError(null);
    setProgress(0);
    setSpeedMBps(0);
    setEtaSeconds(null);
    setVerifiedComplete(false);
    setIceStatus('Initializing WebRTC…');

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      // For large files (> 256 MB), attempt native direct-to-disk streaming inside the click gesture
      let diskStream: DiskWritableStream | null = null;
      if (meta.size > DISK_STREAM_THRESHOLD_BYTES) {
        const diskAttempt = await tryOpenDiskSaveStream(meta.name);
        if (diskAttempt.cancelled) {
          setIsStreaming(false);
          setStatusMessage(null);
          setIceStatus(null);
          return;
        }
        diskStream = diskAttempt.stream;
      }

      setStatusMessage(
        meta.passphraseProtected
          ? 'Deriving PBKDF2-SHA256 key & unlocking AES-256-GCM key…'
          : 'Importing AES-256-GCM key from URL #fragment…'
      );

      let aesKey: CryptoKey;
      if (meta.passphraseProtected) {
        if (!passphrase.trim()) {
          throw new Error('Enter the share passphrase to unlock this file.');
        }
        if (!meta.pbkdf2SaltBase64 || !meta.wrappedKeyBase64 || !meta.wrapIvBase64) {
          throw new Error('Passphrase wrapping metadata is incomplete.');
        }
        try {
          aesKey = await unwrapShareKeyWithPassphrase(
            passphrase.trim(),
            fragmentKey,
            meta.pbkdf2SaltBase64,
            meta.wrappedKeyBase64,
            meta.wrapIvBase64,
            meta.pbkdf2Iterations || 200_000
          );
        } catch {
          throw new Error('Incorrect passphrase or corrupted share link key.');
        }
      } else {
        aesKey = await importGlobalShareKey(fragmentKey);
      }

      let result;
      if (meta.transport === 'webrtc-serverless' && meta.serverlessSdpOffer) {
        setStatusMessage('Generating serverless WebRTC answer via STUN…');
        const session = await startServerlessReceiverSession({
          sdpOfferJson: meta.serverlessSdpOffer,
          aesKey,
          expectedMimeType: meta.mimeType,
          expectedSize: meta.size,
          expectedTotalChunks: meta.totalChunks,
          expectedSha256: meta.sha256,
          writableStream: diskStream,
          signal: controller.signal,
          callbacks: {
            onStage: (stage) => setStatusMessage(stage),
            onIceState: (state) => setIceStatus(state),
            onProgress: (info) => {
              setProgress(info.progress);
              setSpeedMBps(info.speedMBps);
              setEtaSeconds(info.etaSeconds);
            },
          },
        });
        setServerlessAnswerToken(session.answerToken);
        setStatusMessage(
          'Answer code ready — send it to the sender to open the direct WebRTC stream.'
        );
        result = await session.completion;
      } else {
        result = await downloadFileViaP2P({
          shareId: meta.shareId,
          aesKey,
          expectedName: meta.name,
          expectedMimeType: meta.mimeType,
          expectedSize: meta.size,
          expectedTotalChunks: meta.totalChunks,
          expectedSha256: meta.sha256,
          writableStream: diskStream,
          signal: controller.signal,
          callbacks: {
            onStage: (stage) => setStatusMessage(stage),
            onIceState: (state) => setIceStatus(state),
            onProgress: (info) => {
              setProgress(info.progress);
              setSpeedMBps(info.speedMBps);
              setEtaSeconds(info.etaSeconds);
            },
          },
        });

        const completeRes = await fetch(
          apiUrl(`/api/shares/${encodeURIComponent(meta.shareId)}/complete`),
          { method: 'POST' }
        );
        const completeParsed = await parseJsonResponseSafe<{ downloadCount?: number }>(completeRes);
        if (completeParsed.ok && completeParsed.data) {
          setMeta((prev) =>
            prev
              ? {
                  ...prev,
                  downloadCount: completeParsed.data?.downloadCount ?? prev.downloadCount + 1,
                }
              : prev
          );
        }
      }

      if (!result.savedToDisk && result.blob) {
        triggerBrowserSave(result.blob, meta.name);
      }

      setProgress(100);
      setSpeedMBps(result.averageSpeedMBps);
      setEtaSeconds(0);
      setVerifiedComplete(true);
      setIceStatus('Direct P2P Verified');
      setStatusMessage(
        result.savedToDisk
          ? `Streamed directly to disk at ${formatDualSpeed(result.averageSpeedMBps, activeSpeedUnit)} · Decrypted & authenticated via AES-256-GCM.`
          : `Received directly from sender at ${formatDualSpeed(result.averageSpeedMBps, activeSpeedUnit)} · Decrypted & verified locally.`
      );
    } catch (err) {
      setDecryptError(err instanceof Error ? err.message : 'Direct P2P download failed.');
      setStatusMessage(null);
      setIceStatus(null);
    } finally {
      abortRef.current = null;
      setIsStreaming(false);
    }
  };

  const toggleFileSelection = (id: string) => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const remainingText = meta
    ? meta.maxDownloads === 0
      ? 'Unlimited downloads'
      : `${Math.max(0, meta.maxDownloads - meta.downloadCount)} of ${meta.maxDownloads} left`
    : '';

  const expirySummary = meta ? formatLinkExpiryRemaining(meta.expiresAt) : '';

  const isFolder = meta?.shareType === 'folder';
  const cardWidthClass = isFolder && folderEntries ? 'max-w-2xl' : 'max-w-xl';

  const cardBody = (
    <div className={`w-full ${cardWidthClass} min-w-0 m3-surface rounded-3xl p-5 sm:p-8 space-y-6 overflow-x-hidden`}>
      {mode === 'modal' && (
        <div className="flex items-center justify-between gap-3 pb-4 border-b border-[var(--md-outline-variant)]">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--md-tertiary)]">
              Live Loopback Direct P2P Test (Sender Active in Background)
            </div>
            <div className="text-sm font-semibold text-[var(--md-on-surface)]">
              {isFolder ? 'Receiver Folder Explorer & WebRTC View' : 'Receiver WebRTC View'}
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              handleCancelTransfer();
              onExitShareView();
            }}
            aria-label="Close P2P receiver preview"
            className="min-h-[40px] min-w-[40px] rounded-full border border-[var(--md-outline-variant)] flex items-center justify-center text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] mx-auto flex items-center justify-center">
            <Globe className="w-6 h-6" />
          </div>
          <p className="text-sm text-[var(--md-on-surface-variant)]">
            Checking direct P2P sender status…
          </p>
        </div>
      ) : fetchError || !meta ? (
        <div className="py-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[var(--md-error-container)] text-[var(--md-error)] mx-auto flex items-center justify-center">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-[var(--md-on-surface)]">
              Direct P2P Link Unavailable
            </h1>
            <p className="text-sm text-[var(--md-on-surface-variant)] mt-1.5 max-w-md mx-auto leading-relaxed">
              {fetchError || 'This direct peer-to-peer share link could not be found.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onExitShareView}
            className="min-h-[44px] px-5 py-2.5 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-sm font-medium hover:opacity-90 transition cursor-pointer"
          >
            {mode === 'modal' ? 'Close Preview' : 'Return to Vela SFTP'}
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Header Summary */}
          <div className="flex items-start gap-4 pb-5 border-b border-[var(--md-outline-variant)]">
            <div className="w-12 h-12 rounded-2xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] flex items-center justify-center shrink-0">
              {isFolder ? (
                folderEntries ? (
                  <FolderOpen className="w-6 h-6" />
                ) : (
                  <Folder className="w-6 h-6" />
                )
              ) : verifiedComplete ? (
                <FileCheck2 className="w-6 h-6" />
              ) : (
                <Radio className="w-6 h-6" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-[var(--md-primary)]">
                {isFolder
                  ? 'High-Security Encrypted P2P Folder · No Size Limit · Zero Server Storage'
                  : 'Direct Device-to-Device WebRTC Stream · No Size Limit · Zero Server Storage'}
              </div>
              <h1 className="text-lg sm:text-xl font-semibold text-[var(--md-on-surface)] mt-0.5 break-words">
                {meta.name}
              </h1>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--md-on-surface-variant)] mt-1.5 font-mono-tabular">
                {isFolder && (
                  <>
                    <span>{meta.fileCount} files</span>
                    <span aria-hidden="true">·</span>
                  </>
                )}
                <span>{formatBytes(meta.size)}</span>
                <span aria-hidden="true">·</span>
                <span>{meta.cipher}</span>
              </div>
            </div>
          </div>

          {/* Sender Live Presence & Verification Details */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div>
              <div className="text-[var(--md-on-surface-variant)]">Sender Device Status</div>
              <div
                className={`mt-0.5 font-medium inline-flex items-center gap-1.5 ${
                  meta.senderOnline ? 'text-[var(--md-success)]' : 'text-[var(--md-error)]'
                }`}
              >
                <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                {meta.senderOnline
                  ? 'Sender Online · Ready for Direct P2P'
                  : 'Sender Offline · Waiting for sender tab'}
              </div>
            </div>

            <div>
              <div className="text-[var(--md-on-surface-variant)]">Availability</div>
              <div className="text-[var(--md-on-surface)] mt-0.5 inline-flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
                {remainingText} · {expirySummary}
              </div>
            </div>

            <div>
              <div className="text-[var(--md-on-surface-variant)]">URL Key Fragment</div>
              <div className="text-[var(--md-on-surface)] mt-0.5 inline-flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-[var(--md-success)]" aria-hidden="true" />
                {fragmentKey ? 'Present locally (zero-knowledge)' : 'Missing from URL'}
              </div>
            </div>

            <div>
              <div className="text-[var(--md-on-surface-variant)]">Protection Mode</div>
              <div className="text-[var(--md-on-surface)] mt-0.5 inline-flex items-center gap-1.5">
                {isFolder ? (
                  <>
                    <Lock className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
                    High-Security Password ({Math.round((meta.pbkdf2Iterations || 310000) / 1000)}k PBKDF2)
                  </>
                ) : meta.passphraseProtected ? (
                  <>
                    <Lock className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
                    PBKDF2 Passphrase Required
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-3.5 h-3.5 text-[var(--md-success)]" aria-hidden="true" />
                    {meta.sha256 && meta.sha256 !== 'stream-gcm-verified'
                      ? `SHA-256 ${formatShortHash(meta.sha256)}`
                      : 'AES-256-GCM Authenticated Stream'}
                  </>
                )}
              </div>
            </div>
          </div>

          {!meta.senderOnline && !isStreaming && (
            <div className="rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] p-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-[var(--md-on-surface-variant)] leading-relaxed flex-1">
                Files transfer directly from the sender&apos;s device without server uploads. Ask the
                sender to keep their Vela SFTP link open; this page checks automatically.
              </p>
              <button
                type="button"
                onClick={() => void fetchMeta(false)}
                className="min-h-[38px] px-3.5 py-1.5 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Check Now
              </button>
            </div>
          )}

          {/* FOLDER FLOW STEP 1: High-Security Password Unlock Gate */}
          {isFolder && !folderEntries && (
            <form onSubmit={handleUnlockFolder} className="space-y-4">
              <div className="rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] p-4 text-xs text-[var(--md-on-surface-variant)] leading-relaxed">
                The file names and contents inside <strong className="text-[var(--md-on-surface)]">{meta.name}</strong>{' '}
                are encrypted end-to-end. Enter the High-Security Folder Password from the sender to
                browse the folder and choose which files to download.
              </div>

              <div>
                <label
                  htmlFor="recipient-folder-password"
                  className="block text-xs font-medium text-[var(--md-on-surface-variant)] mb-1.5"
                >
                  High-Security Folder Password
                </label>
                <div className="relative">
                  <input
                    id="recipient-folder-password"
                    type={showPassphrase ? 'text' : 'password'}
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder="Enter folder password from sender"
                    className="w-full min-h-[46px] pl-4 pr-11 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] font-mono-tabular text-sm text-[var(--md-on-surface)] placeholder:font-sans focus:border-[var(--md-primary)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassphrase((v) => !v)}
                    aria-label={showPassphrase ? 'Hide password' : 'Show password'}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center text-[var(--md-on-surface-variant)] cursor-pointer"
                  >
                    {showPassphrase ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {serverlessAnswerToken && isStreaming && !verifiedComplete && (
                <div className="rounded-2xl bg-[var(--md-primary-container)]/35 border border-[var(--md-primary)]/40 p-3.5 space-y-2 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--md-on-surface)]">
                      Step 2 of 2: Send Answer Code Back to Sender
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(serverlessAnswerToken).catch(() => {});
                        setCopiedAnswer(true);
                        window.setTimeout(() => setCopiedAnswer(false), 1800);
                      }}
                      className="min-h-[32px] px-3 py-1 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs font-medium cursor-pointer shrink-0"
                    >
                      {copiedAnswer ? 'Copied Answer' : 'Copy Answer'}
                    </button>
                  </div>
                  <div className="px-3 py-2 rounded-xl bg-[var(--md-surface)] font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)] break-all max-h-24 overflow-y-auto select-all">
                    {serverlessAnswerToken}
                  </div>
                </div>
              )}

              {decryptError && (
                <p
                  role="alert"
                  className="text-xs sm:text-sm text-[var(--md-error)] bg-[var(--md-error-container)] px-4 py-3 rounded-2xl"
                >
                  {decryptError}
                </p>
              )}

              <button
                type="submit"
                disabled={isUnlockingFolder || !fragmentKey || !passphrase.trim()}
                className="w-full min-h-[50px] px-6 py-3 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-sm font-medium hover:opacity-90 disabled:opacity-45 transition inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <Unlock className="w-4 h-4" aria-hidden="true" />
                {isUnlockingFolder ? 'Deriving 310k PBKDF2 Key…' : 'Unlock Folder & Choose Files'}
              </button>
            </form>
          )}

          {/* FOLDER FLOW STEP 2: Interactive Selective File Browser */}
          {isFolder && folderEntries && (
            <div className="space-y-4">
              {/* Filter & Select Controls */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="relative flex-1">
                  <Search
                    className="w-4 h-4 text-[var(--md-on-surface-variant)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={folderFilter}
                    onChange={(e) => setFolderFilter(e.target.value)}
                    placeholder="Filter files or subfolders…"
                    aria-label="Filter files inside shared folder"
                    className="w-full min-h-[42px] pl-10 pr-3.5 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] text-xs sm:text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
                  />
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={isStreaming}
                    onClick={() =>
                      setSelectedFileIds(new Set(filteredFolderEntries.map((e) => e.id)))
                    }
                    className="min-h-[38px] px-3 py-1.5 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] disabled:opacity-45 cursor-pointer"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    disabled={isStreaming}
                    onClick={() => setSelectedFileIds(new Set())}
                    className="min-h-[38px] px-3 py-1.5 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] disabled:opacity-45 cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              </div>

              {/* Scrollable Selectable File List */}
              <div className="max-h-64 overflow-y-auto rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] divide-y divide-[var(--md-outline-variant)]">
                {filteredFolderEntries.length === 0 ? (
                  <div className="py-8 text-center text-xs text-[var(--md-on-surface-variant)]">
                    No files match &ldquo;{folderFilter}&rdquo;.
                  </div>
                ) : (
                  filteredFolderEntries.map((entry) => {
                    const checked = selectedFileIds.has(entry.id);
                    const isSaved = downloadedFileIds.has(entry.id);
                    const isActive = activeDownloadingFileId === entry.id;
                    const folderPrefix = entry.relativePath.includes('/')
                      ? entry.relativePath.slice(0, entry.relativePath.lastIndexOf('/'))
                      : null;

                    return (
                      <div
                        key={entry.id}
                        className={`px-3.5 py-2.5 flex items-center justify-between gap-3 transition-colors ${
                          isActive
                            ? 'bg-[var(--md-primary-container)]/35'
                            : 'hover:bg-[var(--md-surface-container)]/60'
                        }`}
                      >
                        <label className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={isStreaming}
                            onChange={() => toggleFileSelection(entry.id)}
                            className="w-4 h-4 accent-[var(--md-primary)] rounded cursor-pointer shrink-0"
                          />
                          <FileIcon
                            className="w-4 h-4 text-[var(--md-on-surface-variant)] shrink-0"
                            aria-hidden="true"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs sm:text-sm font-medium text-[var(--md-on-surface)] truncate">
                              {entry.name}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 text-[11px] font-mono-tabular text-[var(--md-on-surface-variant)]">
                              <span>{formatBytes(entry.size)}</span>
                              {folderPrefix && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="truncate">{folderPrefix}/</span>
                                </>
                              )}
                              {isActive && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-[var(--md-primary)] font-sans font-medium">
                                    Streaming P2P…
                                  </span>
                                </>
                              )}
                              {isSaved && !isActive && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-[var(--md-success)] font-sans font-medium inline-flex items-center gap-0.5">
                                    <Check className="w-3 h-3" />
                                    Saved
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </label>

                        {/* 1-Click Direct Download of Just This Single File */}
                        <button
                          type="button"
                          disabled={isStreaming || !meta.senderOnline}
                          onClick={() => void startSelectiveFolderDownload([entry])}
                          aria-label={`Download ${entry.name} directly via P2P`}
                          title="Download just this file via P2P"
                          className="min-h-[36px] min-w-[36px] rounded-full border border-[var(--md-outline-variant)] flex items-center justify-center text-[var(--md-on-surface-variant)] hover:text-[var(--md-primary)] hover:border-[var(--md-primary)] disabled:opacity-40 transition shrink-0 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Live Streaming Progress Bar */}
              {(isStreaming || verifiedComplete) && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[var(--md-primary)] inline-flex items-center gap-1.5">
                      {verifiedComplete && (
                        <CheckCircle2 className="w-4 h-4 text-[var(--md-success)] shrink-0" />
                      )}
                      {statusMessage}
                    </span>
                    <span className="font-mono-tabular text-[var(--md-on-surface)]">
                      {progress}%
                      {isStreaming && speedMBps > 0
                        ? ` · ${formatDualSpeed(speedMBps, activeSpeedUnit)}`
                        : ''}
                      {isStreaming && etaSeconds !== null && etaSeconds > 0
                        ? ` · ETA ${formatEta(etaSeconds)}`
                        : ''}
                    </span>
                  </div>
                  <div className="h-2.5 w-full rounded-full bg-[var(--md-surface-container)] overflow-hidden">
                    <motion.div
                      className="h-full w-full rounded-full origin-left"
                      style={{
                        backgroundColor: verifiedComplete ? 'var(--md-success)' : 'var(--md-primary)',
                      }}
                      initial={false}
                      animate={{ scaleX: Math.max(0.02, progress / 100) }}
                      transition={{ duration: 0.16 }}
                    />
                  </div>
                  {iceStatus && (
                    <div className="text-[11px] font-mono-tabular text-[var(--md-on-surface-variant)]">
                      Transport: WebRTC DataChannel · {iceStatus} · 0 B server relay
                    </div>
                  )}
                </div>
              )}

              {serverlessAnswerToken && isStreaming && !verifiedComplete && (
                <div className="rounded-2xl bg-[var(--md-primary-container)]/35 border border-[var(--md-primary)]/40 p-3.5 space-y-2 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--md-on-surface)]">
                      Step 2 of 2: Send Answer Code Back to Sender
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(serverlessAnswerToken).catch(() => {});
                        setCopiedAnswer(true);
                        window.setTimeout(() => setCopiedAnswer(false), 1800);
                      }}
                      className="min-h-[32px] px-3 py-1 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs font-medium cursor-pointer shrink-0"
                    >
                      {copiedAnswer ? 'Copied Answer' : 'Copy Answer'}
                    </button>
                  </div>
                  <div className="px-3 py-2 rounded-xl bg-[var(--md-surface)] font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)] break-all max-h-24 overflow-y-auto select-all">
                    {serverlessAnswerToken}
                  </div>
                </div>
              )}

              {decryptError && (
                <p
                  role="alert"
                  className="text-xs sm:text-sm text-[var(--md-error)] bg-[var(--md-error-container)] px-4 py-3 rounded-2xl"
                >
                  {decryptError}
                </p>
              )}

              {/* Selective Batch Download CTA */}
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={
                    isStreaming || !meta.senderOnline || selectedFolderEntries.length === 0
                  }
                  onClick={() => void startSelectiveFolderDownload(selectedFolderEntries)}
                  className="flex-1 min-h-[50px] px-6 py-3 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-sm font-medium hover:opacity-90 disabled:opacity-45 transition inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  {isStreaming
                    ? 'Streaming Chosen Files Direct P2P…'
                    : selectedFolderEntries.length === 0
                      ? 'Select Files Above to Download'
                      : `Download Selected (${selectedFolderEntries.length} file${selectedFolderEntries.length > 1 ? 's' : ''} · ${formatBytes(selectedBytes)})`}
                </button>

                {isStreaming && (
                  <button
                    type="button"
                    onClick={handleCancelTransfer}
                    className="min-h-[50px] px-5 py-3 rounded-full border border-[var(--md-outline-variant)] text-sm font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          )}

          {/* SINGLE FILE FLOW */}
          {!isFolder && (
            <form onSubmit={handleDirectSingleFileDownload} className="space-y-5">
              {meta.passphraseProtected && (
                <div>
                  <label
                    htmlFor="recipient-passphrase"
                    className="block text-xs font-medium text-[var(--md-on-surface-variant)] mb-1.5"
                  >
                    Enter Share Passphrase
                  </label>
                  <div className="relative">
                    <input
                      id="recipient-passphrase"
                      type={showPassphrase ? 'text' : 'password'}
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      placeholder="Passphrase provided by sender"
                      className="w-full min-h-[46px] pl-4 pr-11 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassphrase((v) => !v)}
                      aria-label={showPassphrase ? 'Hide passphrase' : 'Show passphrase'}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center text-[var(--md-on-surface-variant)] cursor-pointer"
                    >
                      {showPassphrase ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              )}

              {(isStreaming || verifiedComplete) && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[var(--md-primary)] inline-flex items-center gap-1.5">
                      {verifiedComplete && (
                        <CheckCircle2 className="w-4 h-4 text-[var(--md-success)] shrink-0" />
                      )}
                      {statusMessage}
                    </span>
                    <span className="font-mono-tabular text-[var(--md-on-surface)]">
                      {progress}%
                      {isStreaming && speedMBps > 0
                        ? ` · ${formatDualSpeed(speedMBps, activeSpeedUnit)}`
                        : ''}
                      {isStreaming && etaSeconds !== null && etaSeconds > 0
                        ? ` · ETA ${formatEta(etaSeconds)}`
                        : ''}
                    </span>
                  </div>
                  <div className="h-2.5 w-full rounded-full bg-[var(--md-surface-container)] overflow-hidden">
                    <motion.div
                      className="h-full w-full rounded-full origin-left"
                      style={{
                        backgroundColor: verifiedComplete ? 'var(--md-success)' : 'var(--md-primary)',
                      }}
                      initial={false}
                      animate={{ scaleX: Math.max(0.02, progress / 100) }}
                      transition={{ duration: 0.16 }}
                    />
                  </div>
                  {iceStatus && (
                    <div className="text-[11px] font-mono-tabular text-[var(--md-on-surface-variant)]">
                      Transport: WebRTC DataChannel · {iceStatus} · 0 B server relay
                    </div>
                  )}
                </div>
              )}

              {serverlessAnswerToken && isStreaming && !verifiedComplete && (
                <div className="rounded-2xl bg-[var(--md-primary-container)]/35 border border-[var(--md-primary)]/40 p-3.5 space-y-2 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--md-on-surface)]">
                      Step 2 of 2: Send Answer Code Back to Sender
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(serverlessAnswerToken).catch(() => {});
                        setCopiedAnswer(true);
                        window.setTimeout(() => setCopiedAnswer(false), 1800);
                      }}
                      className="min-h-[32px] px-3 py-1 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs font-medium cursor-pointer shrink-0"
                    >
                      {copiedAnswer ? 'Copied Answer' : 'Copy Answer'}
                    </button>
                  </div>
                  <div className="px-3 py-2 rounded-xl bg-[var(--md-surface)] font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)] break-all max-h-24 overflow-y-auto select-all">
                    {serverlessAnswerToken}
                  </div>
                </div>
              )}

              {decryptError && (
                <p
                  role="alert"
                  className="text-xs sm:text-sm text-[var(--md-error)] bg-[var(--md-error-container)] px-4 py-3 rounded-2xl"
                >
                  {decryptError}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="submit"
                  disabled={isStreaming || !fragmentKey || !meta.senderOnline}
                  className="flex-1 min-h-[50px] px-6 py-3 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-sm font-medium hover:opacity-90 disabled:opacity-45 transition inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  {isStreaming
                    ? 'Streaming Directly from Sender…'
                    : verifiedComplete
                      ? 'Download Directly Again (P2P)'
                      : meta.senderOnline
                        ? 'Connect & Download Direct P2P'
                        : 'Waiting for Sender Device…'}
                </button>

                {isStreaming && (
                  <button
                    type="button"
                    onClick={handleCancelTransfer}
                    className="min-h-[50px] px-5 py-3 rounded-full border border-[var(--md-outline-variant)] text-sm font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );

  if (mode === 'modal') {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Direct P2P Receiver Preview"
        className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6 overflow-y-auto"
      >
        {cardBody}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--md-surface)] text-[var(--md-on-surface)] flex flex-col transition-colors overflow-x-hidden max-w-full">
      {/* Compact Top Bar */}
      <header className="pt-8 lg:pt-0 pt-safe px-3.5 sm:px-8 border-b border-[var(--md-outline-variant)] bg-[var(--md-surface)]/90 backdrop-blur-md">
        <div className="min-h-14 sm:min-h-16 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-1.5 sm:gap-2.5 flex-1 min-w-0 overflow-hidden">
            <span className="font-display text-base sm:text-lg font-bold tracking-tight text-[var(--md-on-surface)] whitespace-nowrap shrink-0">
              Vela SFTP
            </span>
            <span className="text-[var(--md-outline)] shrink-0" aria-hidden="true">
              /
            </span>
            <span className="text-xs sm:text-sm font-medium text-[var(--md-on-surface-variant)] min-w-0 truncate">
              Direct P2P
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            <div
              role="group"
              aria-label="Speed display unit"
              className="hidden sm:inline-flex items-center p-0.5 rounded-full bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)]"
            >
              {(['MB', 'Mb'] as const).map((unit) => {
                const active = activeSpeedUnit === unit;
                return (
                  <button
                    key={unit}
                    type="button"
                    onClick={() => handleSelectSpeedUnit(unit)}
                    aria-pressed={active}
                    className={`min-h-[34px] px-2.5 py-1 rounded-full font-mono-tabular text-[11px] font-medium transition cursor-pointer ${
                      active
                        ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                        : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
                    }`}
                  >
                    {unit}/s
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="min-h-[40px] min-w-[40px] sm:min-h-[44px] sm:min-w-[44px] rounded-full flex items-center justify-center text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container)] transition cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            </button>

            <button
              type="button"
              onClick={onExitShareView}
              className="min-h-[38px] sm:min-h-[40px] px-3 sm:px-4 py-1.5 sm:py-2 rounded-full border border-[var(--md-outline-variant)] text-xs sm:text-sm font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" />
              <span className="sm:hidden">Studio</span>
              <span className="hidden sm:inline">Open SFTP Studio</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Centered Material You Recipient Card */}
      <main className="flex-1 flex items-center justify-center p-4 sm:p-8 min-w-0 overflow-x-hidden">{cardBody}</main>
    </div>
  );
};
