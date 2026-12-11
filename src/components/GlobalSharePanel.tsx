import React, { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowDownToLine,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Eye,
  EyeOff,
  File as FileIcon,
  FileUp,
  Folder,
  FolderUp,
  Globe,
  Infinity as InfinityIcon,
  KeyRound,
  Link2,
  Lock,
  Play,
  QrCode,
  Radio,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  Wand2,
} from 'lucide-react';
import {
  formatBytes,
  formatDualSpeed,
  formatLinkExpiryRemaining,
  formatShortHash,
} from '../lib/format';
import {
  collectDroppedFiles,
  createSampleFolderBundle,
  createSampleTransferBatch,
  evaluateFolderPasswordStrength,
  generateHighSecurityPassword,
  SAFE_MEMORY_SNAPSHOT_BYTES,
  trySnapshotFile,
  type FolderSelectedFile,
} from '../lib/sftpCrypto';
import type { GlobalShareRecord, GlobalShareType, SpeedUnit, TransferItem } from '../types/transfer';

export type CreateGlobalShareOptions =
  | {
      shareType: 'file';
      file: File;
      expiresInMinutes: number | null;
      maxDownloads: number;
      passphrase: string;
    }
  | {
      shareType: 'folder';
      folderName: string;
      folderFiles: FolderSelectedFile[];
      expiresInMinutes: number | null;
      maxDownloads: number;
      passphrase: string;
    };

interface GlobalSharePanelProps {
  shares: GlobalShareRecord[];
  queueItemsWithFiles: TransferItem[];
  wifiCompliant: boolean;
  speedUnit: SpeedUnit;
  isCreating: boolean;
  uploadStageLabel: string;
  preselectedFile: File | null;
  hasServerConfigured?: boolean;
  isNativeApp?: boolean;
  onOpenSettings?: () => void;
  onAcceptServerlessAnswer?: (shareId: string, answerToken: string) => Promise<void>;
  onClearPreselected: () => void;
  onCreateShare: (options: CreateGlobalShareOptions) => Promise<void>;
  onRevokeShare: (share: GlobalShareRecord) => void;
  onPreviewShareUrl: (shareUrl: string) => void;
  onOpenShareLinkOrCode?: (rawInput: string) => Promise<void> | void;
}

type ExpiryMode = 'preset' | 'manual' | 'never';
type ManualExpiryUnit = 'minutes' | 'hours' | 'days';

const EXPIRY_OPTIONS = [
  { label: '15 min', minutes: 15 },
  { label: '1 hour', minutes: 60 },
  { label: '24 hours', minutes: 1440 },
  { label: '7 days', minutes: 10080 },
];

const MANUAL_UNIT_MULTIPLIER: Record<ManualExpiryUnit, number> = {
  minutes: 1,
  hours: 60,
  days: 1440,
};

const MAX_MANUAL_EXPIRY_MINUTES = 365 * 24 * 60; // 365 days

const DOWNLOAD_LIMIT_OPTIONS = [
  { label: '1 (Burn)', value: 1 },
  { label: '5', value: 5 },
  { label: '25', value: 25 },
  { label: 'Unlimited', value: 0 },
];

const MAX_FOLDER_SNAPSHOT_BUDGET_BYTES = 96 * 1024 * 1024; // Snapshot up to 96 MB of folder files in memory

async function sanitizeFolderSelection(
  entries: FolderSelectedFile[]
): Promise<{ files: FolderSelectedFile[]; skippedCount: number }> {
  const valid: FolderSelectedFile[] = [];
  let skippedCount = 0;
  let memoryUsed = 0;

  for (const entry of entries) {
    const budgetRemaining = Math.max(0, MAX_FOLDER_SNAPSHOT_BUDGET_BYTES - memoryUsed);
    const snapshotLimit = Math.min(SAFE_MEMORY_SNAPSHOT_BYTES, budgetRemaining);
    const result = await trySnapshotFile(entry.file, snapshotLimit);
    if (result.readable) {
      if (entry.file.size <= snapshotLimit) {
        memoryUsed += entry.file.size;
      }
      valid.push({ file: result.file, relativePath: entry.relativePath });
    } else {
      skippedCount += 1;
    }
  }

  return { files: valid, skippedCount };
}

export const GlobalSharePanel: React.FC<GlobalSharePanelProps> = ({
  shares,
  queueItemsWithFiles,
  wifiCompliant,
  speedUnit,
  isCreating,
  uploadStageLabel,
  preselectedFile,
  hasServerConfigured = true,
  isNativeApp = false,
  onOpenSettings,
  onAcceptServerlessAnswer,
  onClearPreselected,
  onCreateShare,
  onRevokeShare,
  onPreviewShareUrl,
  onOpenShareLinkOrCode,
}) => {
  const filePickerRef = useRef<HTMLInputElement | null>(null);
  const folderPickerRef = useRef<HTMLInputElement | null>(null);

  const [shareType, setShareType] = useState<GlobalShareType>('file');
  const [selectedFile, setSelectedFile] = useState<File | null>(preselectedFile);
  const [selectedFolderName, setSelectedFolderName] = useState<string>('');
  const [selectedFolderFiles, setSelectedFolderFiles] = useState<FolderSelectedFile[]>([]);
  const [showFolderPreview, setShowFolderPreview] = useState(false);

  const [expiryMode, setExpiryMode] = useState<ExpiryMode>('preset');
  const [presetExpiryMinutes, setPresetExpiryMinutes] = useState(60);
  const [manualExpiryValue, setManualExpiryValue] = useState('3');
  const [manualExpiryUnit, setManualExpiryUnit] = useState<ManualExpiryUnit>('hours');
  const [maxDownloads, setMaxDownloads] = useState(5);
  const [passphrase, setPassphrase] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [copiedPassword, setCopiedPassword] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedQrId, setExpandedQrId] = useState<string | null>(null);
  const [qrMap, setQrMap] = useState<Record<string, string>>({});
  const [answerDrafts, setAnswerDrafts] = useState<Record<string, string>>({});
  const [applyingAnswerId, setApplyingAnswerId] = useState<string | null>(null);
  const [answerFeedback, setAnswerFeedback] = useState<
    Record<string, { ok: boolean; msg: string }>
  >({});
  const [receiveInput, setReceiveInput] = useState('');
  const [receiveBusy, setReceiveBusy] = useState(false);
  const [receiveError, setReceiveError] = useState<string | null>(null);

  const handleOpenReceiveInput = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onOpenShareLinkOrCode) return;
    const trimmed = receiveInput.trim();
    if (!trimmed) {
      setReceiveError('Paste a Vela link, vela:// URL, z. code, or 6-char pairing code.');
      return;
    }
    setReceiveBusy(true);
    setReceiveError(null);
    try {
      await onOpenShareLinkOrCode(trimmed);
      setReceiveInput('');
    } catch (err) {
      setReceiveError(err instanceof Error ? err.message : 'Unable to open link or code.');
    } finally {
      setReceiveBusy(false);
    }
  };

  // Enable directory picker attributes on folder input safely across browsers
  useEffect(() => {
    const input = folderPickerRef.current;
    if (!input) return;
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
  }, []);

  useEffect(() => {
    if (preselectedFile) {
      setShareType('file');
      setSelectedFile(preselectedFile);
      setValidationError(null);
    }
  }, [preselectedFile]);

  const totalFolderBytes = useMemo(
    () => selectedFolderFiles.reduce((sum, entry) => sum + entry.file.size, 0),
    [selectedFolderFiles]
  );

  const folderPasswordStrength = useMemo(
    () => evaluateFolderPasswordStrength(passphrase),
    [passphrase]
  );

  const manualMinutesResult = useMemo(() => {
    const parsed = Number(manualExpiryValue);
    if (!Number.isFinite(parsed) || parsed < 1) {
      return { valid: false, minutes: 0, error: 'Enter a manual duration of at least 1.' };
    }
    const rawMinutes = Math.round(parsed * MANUAL_UNIT_MULTIPLIER[manualExpiryUnit]);
    if (rawMinutes > MAX_MANUAL_EXPIRY_MINUTES) {
      return {
        valid: false,
        minutes: MAX_MANUAL_EXPIRY_MINUTES,
        error: 'Manual duration can be up to 365 days (or pick No Expire).',
      };
    }
    return { valid: true, minutes: rawMinutes, error: null as string | null };
  }, [manualExpiryValue, manualExpiryUnit]);

  const resolvedExpiresInMinutes: number | null =
    expiryMode === 'never'
      ? null
      : expiryMode === 'manual'
        ? manualMinutesResult.minutes
        : presetExpiryMinutes;

  // Generate QR code lazily when toggled open for a share link
  useEffect(() => {
    if (!expandedQrId) return;
    const share = shares.find((s) => s.shareId === expandedQrId);
    if (!share || qrMap[expandedQrId]) return;

    let cancelled = false;
    QRCode.toDataURL(share.shareUrl, {
      width: 220,
      margin: 2,
      color: { dark: '#0f1714', light: '#ffffff' },
    })
      .then((url) => {
        if (!cancelled) {
          setQrMap((prev) => ({ ...prev, [expandedQrId]: url }));
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [expandedQrId, shares, qrMap]);

  const handleCopyUrl = async (share: GlobalShareRecord) => {
    try {
      await navigator.clipboard.writeText(share.shareUrl);
      setCopiedId(share.shareId);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Clipboard blocked in sandbox
    }
  };

  const handleNativeShareUrl = async (share: GlobalShareRecord) => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `Vela SFTP · ${share.name}`,
          text: `Download ${share.name} directly via Vela SFTP`,
          url: share.shareUrl,
        });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }
    await handleCopyUrl(share);
  };

  const handleApplyServerlessAnswer = async (shareId: string) => {
    if (!onAcceptServerlessAnswer) return;
    const token = (answerDrafts[shareId] || '').trim();
    if (!token) {
      setAnswerFeedback((prev) => ({
        ...prev,
        [shareId]: { ok: false, msg: 'Paste the receiver’s Answer Code first.' },
      }));
      return;
    }
    setApplyingAnswerId(shareId);
    setAnswerFeedback((prev) => {
      const next = { ...prev };
      delete next[shareId];
      return next;
    });
    try {
      await onAcceptServerlessAnswer(shareId, token);
      setAnswerFeedback((prev) => ({
        ...prev,
        [shareId]: {
          ok: true,
          msg: 'Answer applied! Establishing direct WebRTC connection with receiver…',
        },
      }));
    } catch (err) {
      setAnswerFeedback((prev) => ({
        ...prev,
        [shareId]: {
          ok: false,
          msg: err instanceof Error ? err.message : 'Invalid answer code.',
        },
      }));
    } finally {
      setApplyingAnswerId(null);
    }
  };

  const handleGenerateStrongPassword = () => {
    const pwd = generateHighSecurityPassword(18);
    setPassphrase(pwd);
    setShowPassphrase(true);
    setValidationError(null);
  };

  const handleCopyPassword = async () => {
    if (!passphrase) return;
    try {
      await navigator.clipboard.writeText(passphrase);
      setCopiedPassword(true);
      window.setTimeout(() => setCopiedPassword(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSingleFilePicked = async (file: File | null) => {
    if (!file) return;
    const snap = await trySnapshotFile(file);
    if (!snap.readable) {
      setValidationError(
        snap.error || 'Selected file could not be read. Please choose a readable local file.'
      );
      return;
    }
    setSelectedFile(snap.file);
    setValidationError(null);
  };

  const handleFolderFilesPicked = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const filesArr = Array.from(fileList);
    const firstWithRel = filesArr[0] as File & { webkitRelativePath?: string };
    const firstPath = firstWithRel.webkitRelativePath || '';
    const inferredRoot = firstPath.includes('/') ? firstPath.split('/')[0] : 'Shared_Folder';
    const rootPrefix = `${inferredRoot}/`;

    const normalized: FolderSelectedFile[] = filesArr.map((f) => {
      const relRaw = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      return {
        file: f,
        relativePath: relRaw.startsWith(rootPrefix) ? relRaw.slice(rootPrefix.length) : relRaw,
      };
    });

    const { files: readableFiles, skippedCount } = await sanitizeFolderSelection(normalized);
    if (readableFiles.length === 0) {
      setValidationError(
        'None of the files in that folder could be read (permission denied or cloud-only placeholders).'
      );
      return;
    }

    if (skippedCount > 0) {
      setValidationError(
        `Skipped ${skippedCount} unreadable system/cloud file${skippedCount > 1 ? 's' : ''}; ${readableFiles.length} readable files ready.`
      );
    } else {
      setValidationError(null);
    }

    setSelectedFolderName(inferredRoot);
    setSelectedFolderFiles(readableFiles);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCreating || !wifiCompliant) return;

    if (expiryMode === 'manual' && !manualMinutesResult.valid) {
      setValidationError(manualMinutesResult.error || 'Enter a valid manual expiration timing.');
      return;
    }

    if (shareType === 'file') {
      if (!selectedFile) return;
      setValidationError(null);
      await onCreateShare({
        shareType: 'file',
        file: selectedFile,
        expiresInMinutes: resolvedExpiresInMinutes,
        maxDownloads,
        passphrase: passphrase.trim(),
      });
      setSelectedFile(null);
      setPassphrase('');
      onClearPreselected();
      return;
    }

    // Folder Share validation (unlimited size + mandatory High-Security Password)
    if (selectedFolderFiles.length === 0) return;
    if (!folderPasswordStrength.valid) {
      setValidationError(
        'Folder sharing requires a High-Security Password (12+ chars with uppercase, lowercase, number, and symbol).'
      );
      return;
    }

    setValidationError(null);
    await onCreateShare({
      shareType: 'folder',
      folderName: selectedFolderName || 'Shared_Folder',
      folderFiles: selectedFolderFiles,
      expiresInMinutes: resolvedExpiresInMinutes,
      maxDownloads,
      passphrase: passphrase.trim(),
    });
    setSelectedFolderFiles([]);
    setSelectedFolderName('');
    setShowFolderPreview(false);
    setPassphrase('');
  };

  const handleUseQuickSample = () => {
    if (shareType === 'folder') {
      const bundle = createSampleFolderBundle();
      setSelectedFolderName(bundle.folderName);
      setSelectedFolderFiles(bundle.files);
      setValidationError(null);
      if (!passphrase) {
        setPassphrase(generateHighSecurityPassword(18));
        setShowPassphrase(true);
      }
    } else {
      const sample = createSampleTransferBatch()[3]; // 3.6 MB Architecture_Notes.pdf
      setSelectedFile(sample);
      setValidationError(null);
    }
  };

  const expiryValid = expiryMode !== 'manual' || manualMinutesResult.valid;

  const canSubmit =
    wifiCompliant &&
    !isCreating &&
    expiryValid &&
    (shareType === 'file'
      ? Boolean(selectedFile)
      : selectedFolderFiles.length > 0 && folderPasswordStrength.valid);

  return (
    <div className="space-y-6 overflow-x-hidden max-w-full min-w-0">
      {/* Hidden native File & Folder Pickers (reset on click so file handles stay readable after onChange) */}
      <input
        ref={filePickerRef}
        type="file"
        className="hidden"
        onClick={(e) => {
          e.currentTarget.value = '';
        }}
        onChange={(e) => {
          const file = e.target.files?.[0] ?? null;
          void handleSingleFilePicked(file);
        }}
      />
      <input
        ref={folderPickerRef}
        type="file"
        multiple
        className="hidden"
        onClick={(e) => {
          e.currentTarget.value = '';
        }}
        onChange={(e) => {
          void handleFolderFilesPicked(e.target.files);
        }}
      />

      {/* Create Direct Peer-to-Peer Global Link Card */}
      <section className="m3-surface rounded-3xl p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-5 border-b border-[var(--md-outline-variant)]">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-2xl bg-[var(--md-tertiary-container)] text-[var(--md-on-tertiary-container)] flex items-center justify-center shrink-0">
              {shareType === 'folder' ? (
                <Folder className="w-5 h-5" aria-hidden="true" />
              ) : (
                <Globe className="w-5 h-5" aria-hidden="true" />
              )}
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-semibold text-[var(--md-on-surface)] tracking-tight">
                Direct Peer-to-Peer Global Sharing (No Size Limit)
              </h2>
              <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-0.5 leading-relaxed">
                Share any file or folder of any size directly over encrypted WebRTC data channels
                with zero server upload. For folders, receivers unlock the encrypted file tree with
                your high-security password and download only the files they choose.
              </p>
            </div>
          </div>

          {/* Single File vs Folder Segmented Selector */}
          <div
            role="tablist"
            aria-label="Choose single file or folder P2P share"
            className="inline-flex items-center p-1 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] shrink-0 self-start"
          >
            <button
              type="button"
              role="tab"
              aria-selected={shareType === 'file'}
              onClick={() => {
                setShareType('file');
                setValidationError(null);
              }}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap cursor-pointer ${
                shareType === 'file'
                  ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                  : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
              }`}
            >
              <FileIcon className="w-3.5 h-3.5" aria-hidden="true" />
              Single File
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={shareType === 'folder'}
              onClick={() => {
                setShareType('folder');
                setValidationError(null);
              }}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap cursor-pointer ${
                shareType === 'folder'
                  ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                  : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
              }`}
            >
              <Folder className="w-3.5 h-3.5" aria-hidden="true" />
              Folder (No Limit)
            </button>
          </div>
        </div>

        {isNativeApp && !hasServerConfigured && (
          <div className="mt-4 px-4 py-3 rounded-2xl bg-[var(--md-secondary-container)]/70 border border-[var(--md-outline-variant)] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[var(--md-on-secondary-container)]">
            <span>
              <strong>Serverless WebRTC Mode:</strong> No signaling server configured — links embed an encrypted WebRTC STUN offer directly in the URL{' '}
              <code className="font-mono-tabular">#fragment</code> so you can share offline from Android without a local relay.
            </span>
            {onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="shrink-0 self-start sm:self-center px-3 py-1.5 rounded-full bg-[var(--md-surface)] text-[var(--md-on-surface)] font-medium border border-[var(--md-outline-variant)] hover:opacity-90 transition cursor-pointer"
              >
                Configure Server URL
              </button>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} className="pt-5 space-y-5">
          {/* File or Folder Selection Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (wifiCompliant) setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={async (e) => {
              e.preventDefault();
              setIsDragging(false);
              if (!wifiCompliant) return;
              const result = await collectDroppedFiles(e.dataTransfer);
              if (result.files.length === 0) {
                setValidationError('No readable files were found in the dropped item.');
                return;
              }
              if (shareType === 'folder' || result.isFolderDrop) {
                if (shareType !== 'folder') setShareType('folder');
                const { files: readableFiles, skippedCount } = await sanitizeFolderSelection(
                  result.files
                );
                if (readableFiles.length === 0) {
                  setValidationError('Dropped folder contained no readable files.');
                  return;
                }
                setSelectedFolderName(result.folderName);
                setSelectedFolderFiles(readableFiles);
                setValidationError(
                  skippedCount > 0
                    ? `Skipped ${skippedCount} unreadable file${skippedCount > 1 ? 's' : ''}; ${readableFiles.length} ready.`
                    : null
                );
              } else {
                await handleSingleFilePicked(result.files[0].file);
              }
            }}
            className={`rounded-2xl p-4 sm:p-5 border-2 border-dashed transition-colors ${
              isDragging
                ? 'border-[var(--md-primary)] bg-[var(--md-primary-container)]/35'
                : 'border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)]'
            }`}
          >
            {shareType === 'file' ? (
              selectedFile ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[var(--md-on-surface)] truncate">
                      {selectedFile.name}
                    </div>
                    <div className="font-mono-tabular text-xs text-[var(--md-on-surface-variant)] mt-0.5">
                      {formatBytes(selectedFile.size)} · Ready for instant direct WebRTC P2P seeding (0 B server upload)
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedFile(null);
                      onClearPreselected();
                    }}
                    disabled={isCreating}
                    className="min-h-[40px] px-3.5 py-1.5 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] transition cursor-pointer"
                  >
                    Change File
                  </button>
                </div>
              ) : (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <FileUp className="w-5 h-5 text-[var(--md-primary)] shrink-0" aria-hidden="true" />
                    <div>
                      <div className="text-sm font-medium text-[var(--md-on-surface)]">
                        Choose a local file to stream directly P2P
                      </div>
                      <div className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
                        Zero server upload — generates an instant link and seeds directly from your device with no size limit.
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={!wifiCompliant}
                      onClick={() => filePickerRef.current?.click()}
                      className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs font-medium hover:opacity-90 disabled:opacity-40 transition whitespace-nowrap cursor-pointer"
                    >
                      Browse File
                    </button>
                    <button
                      type="button"
                      disabled={!wifiCompliant}
                      onClick={handleUseQuickSample}
                      className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs font-medium hover:opacity-90 disabled:opacity-40 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      Sample PDF (3.6 MB)
                    </button>
                  </div>
                </div>
              )
            ) : selectedFolderFiles.length > 0 ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] flex items-center justify-center shrink-0">
                      <Folder className="w-5 h-5" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[var(--md-on-surface)] truncate">
                        {selectedFolderName}
                      </div>
                      <div className="font-mono-tabular text-xs text-[var(--md-on-surface-variant)] mt-0.5">
                        {selectedFolderFiles.length} file{selectedFolderFiles.length > 1 ? 's' : ''} ·{' '}
                        {formatBytes(totalFolderBytes)} · No size limit · 0 B server upload
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowFolderPreview((v) => !v)}
                      className="min-h-[38px] px-3 py-1.5 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] inline-flex items-center gap-1 cursor-pointer"
                    >
                      {showFolderPreview ? (
                        <>
                          <ChevronUp className="w-3.5 h-3.5" />
                          Hide Files
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3.5 h-3.5" />
                          Inspect ({selectedFolderFiles.length})
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFolderFiles([]);
                        setSelectedFolderName('');
                        setShowFolderPreview(false);
                        setValidationError(null);
                      }}
                      disabled={isCreating}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] transition cursor-pointer"
                    >
                      Change Folder
                    </button>
                  </div>
                </div>

                {showFolderPreview && (
                  <div className="max-h-44 overflow-y-auto rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] divide-y divide-[var(--md-outline-variant)]">
                    {selectedFolderFiles.slice(0, 100).map((entry, idx) => (
                      <div
                        key={`${entry.relativePath}-${idx}`}
                        className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                      >
                        <span className="truncate text-[var(--md-on-surface)] font-mono-tabular">
                          {entry.relativePath}
                        </span>
                        <span className="font-mono-tabular text-[var(--md-on-surface-variant)] shrink-0">
                          {formatBytes(entry.file.size)}
                        </span>
                      </div>
                    ))}
                    {selectedFolderFiles.length > 100 && (
                      <div className="px-3 py-2 text-[11px] text-[var(--md-on-surface-variant)]">
                        + {selectedFolderFiles.length - 100} additional files in folder
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <FolderUp className="w-5 h-5 text-[var(--md-primary)] shrink-0" aria-hidden="true" />
                  <div>
                    <div className="text-sm font-medium text-[var(--md-on-surface)]">
                      Select a folder to share peer-to-peer (any size, no limit)
                    </div>
                    <div className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
                      Drag &amp; drop a folder here or browse storage. Receiver chooses which files to download directly from you.
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={!wifiCompliant}
                    onClick={() => folderPickerRef.current?.click()}
                    className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs font-medium hover:opacity-90 disabled:opacity-40 transition whitespace-nowrap cursor-pointer"
                  >
                    Select Folder
                  </button>
                  <button
                    type="button"
                    disabled={!wifiCompliant}
                    onClick={handleUseQuickSample}
                    className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs font-medium hover:opacity-90 disabled:opacity-40 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                    Sample Folder (4 files)
                  </button>
                </div>
              </div>
            )}

            {/* Quick pick from existing local queue files (Single File mode only) */}
            {shareType === 'file' && !selectedFile && queueItemsWithFiles.length > 0 && (
              <div className="mt-4 pt-3 border-t border-[var(--md-outline-variant)]">
                <div className="text-xs text-[var(--md-on-surface-variant)] mb-2">
                  Or pick from your current SFTP queue:
                </div>
                <div className="flex flex-wrap gap-2">
                  {queueItemsWithFiles.slice(0, 5).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => item.file && setSelectedFile(item.file)}
                      className="min-h-[36px] px-3 py-1 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-high)] text-xs text-[var(--md-on-surface)] hover:border-[var(--md-primary)] transition truncate max-w-[220px] cursor-pointer"
                    >
                      {item.name} ({formatBytes(item.size)})
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Dedicated High-Security Folder Password Box (Mandatory for Folder Shares) */}
          {shareType === 'folder' && (
            <div className="rounded-2xl p-4 sm:p-5 bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <label
                    htmlFor="folder-high-security-password"
                    className="text-xs sm:text-sm font-semibold text-[var(--md-on-surface)] inline-flex items-center gap-1.5"
                  >
                    <Lock className="w-4 h-4 text-[var(--md-primary)]" aria-hidden="true" />
                    High-Security Folder Password (Required)
                  </label>
                  <p className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
                    Encrypts the entire folder file list and file keys with 310,000 PBKDF2-SHA256 iterations.
                    Share this password separately from the link.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleGenerateStrongPassword}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-full bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] text-xs font-medium hover:opacity-90 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Generate Strong Password
                  </button>
                  {passphrase && (
                    <button
                      type="button"
                      onClick={() => void handleCopyPassword()}
                      className="min-h-[38px] px-3 py-1.5 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)] transition inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                    >
                      {copiedPassword ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedPassword ? 'Copied' : 'Copy'}
                    </button>
                  )}
                </div>
              </div>

              <div className="relative">
                <input
                  id="folder-high-security-password"
                  type={showPassphrase ? 'text' : 'password'}
                  value={passphrase}
                  onChange={(e) => {
                    setPassphrase(e.target.value);
                    setValidationError(null);
                  }}
                  placeholder="Min 12 chars: uppercase, lowercase, digit & symbol"
                  autoComplete="new-password"
                  className="w-full min-h-[46px] pl-4 pr-11 py-2 rounded-2xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] font-mono-tabular text-sm text-[var(--md-on-surface)] placeholder:font-sans placeholder:text-[var(--md-on-surface-variant)] focus:border-[var(--md-primary)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassphrase((v) => !v)}
                  aria-label={showPassphrase ? 'Hide folder password' : 'Show folder password'}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)] cursor-pointer"
                >
                  {showPassphrase ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>

              {/* 4-Segment Strength Bar + Inline Requirement Checklist */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="grid grid-cols-4 gap-1.5 flex-1 max-w-xs">
                    {[1, 2, 3, 4].map((seg) => {
                      const active = folderPasswordStrength.score >= seg;
                      const barColor =
                        folderPasswordStrength.score >= 4
                          ? 'bg-[var(--md-success)]'
                          : folderPasswordStrength.score === 3
                            ? 'bg-[var(--md-primary)]'
                            : folderPasswordStrength.score === 2
                              ? 'bg-amber-500'
                              : 'bg-[var(--md-error)]';
                      return (
                        <div
                          key={seg}
                          className={`h-1.5 rounded-full transition-colors ${
                            active ? barColor : 'bg-[var(--md-surface-container-highest)]'
                          }`}
                        />
                      );
                    })}
                  </div>
                  <span
                    className={`text-xs font-medium ${
                      folderPasswordStrength.valid
                        ? 'text-[var(--md-success)]'
                        : 'text-[var(--md-on-surface-variant)]'
                    }`}
                  >
                    {folderPasswordStrength.label}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono-tabular">
                  <span
                    className={
                      folderPasswordStrength.checks.minLength
                        ? 'text-[var(--md-success)]'
                        : 'text-[var(--md-on-surface-variant)]'
                    }
                  >
                    {folderPasswordStrength.checks.minLength ? '✓' : '○'} 12+ chars
                  </span>
                  <span
                    className={
                      folderPasswordStrength.checks.hasUpper
                        ? 'text-[var(--md-success)]'
                        : 'text-[var(--md-on-surface-variant)]'
                    }
                  >
                    {folderPasswordStrength.checks.hasUpper ? '✓' : '○'} A–Z
                  </span>
                  <span
                    className={
                      folderPasswordStrength.checks.hasLower
                        ? 'text-[var(--md-success)]'
                        : 'text-[var(--md-on-surface-variant)]'
                    }
                  >
                    {folderPasswordStrength.checks.hasLower ? '✓' : '○'} a–z
                  </span>
                  <span
                    className={
                      folderPasswordStrength.checks.hasNumber
                        ? 'text-[var(--md-success)]'
                        : 'text-[var(--md-on-surface-variant)]'
                    }
                  >
                    {folderPasswordStrength.checks.hasNumber ? '✓' : '○'} 0–9
                  </span>
                  <span
                    className={
                      folderPasswordStrength.checks.hasSymbol
                        ? 'text-[var(--md-success)]'
                        : 'text-[var(--md-on-surface-variant)]'
                    }
                  >
                    {folderPasswordStrength.checks.hasSymbol ? '✓' : '○'} Symbol (!@#…)
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Link Policy Controls */}
          <div className={`grid grid-cols-1 ${shareType === 'file' ? 'md:grid-cols-3' : 'md:grid-cols-2'} gap-5`}>
            <div>
              <div className="text-xs font-medium text-[var(--md-on-surface-variant)] mb-2 inline-flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                Link Expiration
              </div>

              {/* Prefixed Presets -> Manual Timing -> No Expire (at last) */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                {EXPIRY_OPTIONS.map((opt) => {
                  const active = expiryMode === 'preset' && presetExpiryMinutes === opt.minutes;
                  return (
                    <button
                      key={opt.minutes}
                      type="button"
                      onClick={() => {
                        setExpiryMode('preset');
                        setPresetExpiryMinutes(opt.minutes);
                        setValidationError(null);
                      }}
                      className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-medium border transition cursor-pointer ${
                        active
                          ? 'bg-[var(--md-primary-container)] border-[var(--md-primary)] text-[var(--md-on-primary-container)]'
                          : 'bg-[var(--md-surface-container-low)] border-[var(--md-outline-variant)] text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() => {
                    setExpiryMode('manual');
                    setValidationError(null);
                  }}
                  className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-medium border transition cursor-pointer ${
                    expiryMode === 'manual'
                      ? 'bg-[var(--md-primary-container)] border-[var(--md-primary)] text-[var(--md-on-primary-container)]'
                      : 'bg-[var(--md-surface-container-low)] border-[var(--md-outline-variant)] text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
                  }`}
                >
                  Manual
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setExpiryMode('never');
                    setValidationError(null);
                  }}
                  className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-medium border transition inline-flex items-center justify-center gap-1 cursor-pointer ${
                    expiryMode === 'never'
                      ? 'bg-[var(--md-tertiary-container)] border-[var(--md-tertiary)] text-[var(--md-on-tertiary-container)]'
                      : 'bg-[var(--md-surface-container-low)] border-[var(--md-outline-variant)] text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
                  }`}
                >
                  <InfinityIcon className="w-3.5 h-3.5" aria-hidden="true" />
                  No Expire
                </button>
              </div>

              {expiryMode === 'manual' && (
                <div className="mt-2.5 p-2.5 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] space-y-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={manualExpiryUnit === 'days' ? 365 : manualExpiryUnit === 'hours' ? 8760 : 525600}
                      step={1}
                      value={manualExpiryValue}
                      onChange={(e) => {
                        setManualExpiryValue(e.target.value);
                        setValidationError(null);
                      }}
                      aria-label="Manual link expiration duration"
                      className="w-20 min-h-[38px] px-3 py-1.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] font-mono-tabular text-xs font-medium text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
                    />
                    <div
                      role="group"
                      aria-label="Manual expiration time unit"
                      className="flex-1 inline-flex items-center p-0.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)]"
                    >
                      {(
                        [
                          { id: 'minutes', label: 'Min' },
                          { id: 'hours', label: 'Hr' },
                          { id: 'days', label: 'Day' },
                        ] as const
                      ).map((u) => {
                        const active = manualExpiryUnit === u.id;
                        return (
                          <button
                            key={u.id}
                            type="button"
                            onClick={() => {
                              setManualExpiryUnit(u.id);
                              setValidationError(null);
                            }}
                            className={`flex-1 min-h-[34px] px-2 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                              active
                                ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                                : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
                            }`}
                          >
                            {u.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <p
                    className={`text-[11px] font-mono-tabular ${
                      manualMinutesResult.valid
                        ? 'text-[var(--md-on-surface-variant)]'
                        : 'text-[var(--md-error)]'
                    }`}
                  >
                    {manualMinutesResult.valid
                      ? `Expires after ${manualExpiryValue} ${manualExpiryUnit} (${manualMinutesResult.minutes.toLocaleString()} min)`
                      : manualMinutesResult.error}
                  </p>
                </div>
              )}

              {expiryMode === 'never' && (
                <p className="text-[11px] text-[var(--md-on-surface-variant)] mt-2">
                  No time limit — link stays active until manually revoked or download limit is reached.
                </p>
              )}
            </div>

            <div>
              <div className="text-xs font-medium text-[var(--md-on-surface-variant)] mb-2 inline-flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                {shareType === 'folder' ? 'Session Download Limit' : 'Download Limit'}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {DOWNLOAD_LIMIT_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setMaxDownloads(opt.value)}
                    className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-medium border transition cursor-pointer ${
                      maxDownloads === opt.value
                        ? 'bg-[var(--md-primary-container)] border-[var(--md-primary)] text-[var(--md-on-primary-container)]'
                        : 'bg-[var(--md-surface-container-low)] border-[var(--md-outline-variant)] text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {shareType === 'file' && (
              <div>
                <label
                  htmlFor="global-share-passphrase"
                  className="text-xs font-medium text-[var(--md-on-surface-variant)] mb-2 inline-flex items-center gap-1.5"
                >
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                  Passphrase Lock (Optional)
                </label>
                <div className="relative">
                  <input
                    id="global-share-passphrase"
                    type={showPassphrase ? 'text' : 'password'}
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder="Extra PBKDF2 lock"
                    autoComplete="new-password"
                    className="w-full min-h-[44px] pl-3.5 pr-11 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] text-sm text-[var(--md-on-surface)] placeholder:text-[var(--md-on-surface-variant)] focus:border-[var(--md-primary)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassphrase((v) => !v)}
                    aria-label={showPassphrase ? 'Hide passphrase' : 'Show passphrase'}
                    className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)] cursor-pointer"
                  >
                    {showPassphrase ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[11px] text-[var(--md-on-surface-variant)] mt-1.5">
                  Wraps the P2P file key with 200,000 PBKDF2-SHA256 iterations locally.
                </p>
              </div>
            )}
          </div>

          {validationError && (
            <p
              role="alert"
              className="text-xs sm:text-sm text-[var(--md-error)] bg-[var(--md-error-container)] px-4 py-2.5 rounded-2xl"
            >
              {validationError}
            </p>
          )}

          {isCreating && uploadStageLabel && (
            <div className="text-xs font-medium text-[var(--md-primary)]">{uploadStageLabel}</div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-xs text-[var(--md-on-surface-variant)] inline-flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-[var(--md-primary)]" aria-hidden="true" />
              {shareType === 'folder'
                ? 'Zero server upload · Encrypted file tree · 310k PBKDF2 + AES-256-GCM'
                : 'Zero server upload · Key stays in URL #fragment · Direct WebRTC DTLS + AES-256-GCM'}
            </span>

            <button
              type="submit"
              disabled={!canSubmit}
              className="min-h-[46px] px-6 py-2.5 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-sm font-medium hover:opacity-90 disabled:opacity-40 transition inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <Radio className="w-4 h-4" aria-hidden="true" />
              {isCreating
                ? 'Preparing P2P Link…'
                : shareType === 'folder'
                  ? 'Lock & Create Folder P2P Link'
                  : 'Create Direct P2P Link'}
            </button>
          </div>
        </form>
      </section>

      {/* Active Direct P2P Seeding Links Registry */}
      <section className="m3-surface rounded-3xl p-5 sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2 pb-4 border-b border-[var(--md-outline-variant)]">
          <div>
            <h3 className="text-base font-semibold text-[var(--md-on-surface)]">
              Live Direct P2P Links (Seeding from This Device)
            </h3>
            <p className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
              Keep this tab open while receivers browse and download directly from your device over the internet. Zero bytes are stored on any server.
            </p>
          </div>
          <span className="font-mono-tabular text-xs text-[var(--md-on-surface-variant)]">
            {shares.filter((s) => !s.revoked).length} seeding
          </span>
        </div>

        {shares.length === 0 ? (
          <div className="py-10 text-center text-sm text-[var(--md-on-surface-variant)]">
            No live P2P share links yet. Choose a file or folder above to generate an instant direct link with zero server upload.
          </div>
        ) : (
          <ul className="divide-y divide-[var(--md-outline-variant)]">
            {shares.map((share) => {
              const isCopied = copiedId === share.shareId;
              const qrOpen = expandedQrId === share.shareId;
              const limitText =
                share.maxDownloads === 0
                  ? `${share.downloadCount} completed · Unlimited`
                  : `${share.downloadCount}/${share.maxDownloads} completed`;

              const statusColorClass =
                share.seedingState === 'transferring'
                  ? 'text-[var(--md-tertiary)]'
                  : share.seedingState === 'seeding' || share.seedingState === 'serverless-ready'
                    ? 'text-[var(--md-success)]'
                    : share.seedingState === 'connecting'
                      ? 'text-[var(--md-primary)]'
                      : 'text-[var(--md-error)]';

              const statusText =
                share.seedingState === 'transferring'
                  ? `Streaming P2P to ${share.activePeers} receiver${share.activePeers > 1 ? 's' : ''}`
                  : share.seedingState === 'serverless-ready'
                    ? 'Serverless P2P Link · Self-Contained #fragment'
                    : share.seedingState === 'seeding'
                      ? 'Online · Seeding Direct P2P'
                      : share.seedingState === 'connecting'
                        ? 'Connecting Signaling…'
                        : 'Offline · Reconnecting';

              return (
                <li key={share.shareId} className="py-4 space-y-3 min-w-0">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 min-w-0">
                        {share.shareType === 'folder' ? (
                          <Folder
                            className="w-4 h-4 text-[var(--md-tertiary)] shrink-0"
                            aria-hidden="true"
                          />
                        ) : (
                          <FileIcon
                            className="w-4 h-4 text-[var(--md-primary)] shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span className="text-sm sm:text-[15px] font-semibold text-[var(--md-on-surface)] truncate">
                          {share.name}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--md-on-surface-variant)] mt-1">
                        <span className={`font-medium inline-flex items-center gap-1 ${statusColorClass}`}>
                          <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                          {statusText}
                        </span>
                        <span aria-hidden="true">·</span>
                        {share.shareType === 'folder' && (
                          <>
                            <span className="font-medium text-[var(--md-on-surface)]">
                              Folder ({share.fileCount} files)
                            </span>
                            <span aria-hidden="true">·</span>
                          </>
                        )}
                        <span className="font-mono-tabular">{formatBytes(share.size)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">0 B on server</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">{limitText}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatLinkExpiryRemaining(share.expiresAt)}</span>
                        {share.shareType === 'file' &&
                          share.sha256 &&
                          share.sha256 !== 'stream-gcm-verified' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-tabular">
                                SHA-256 {formatShortHash(share.sha256)}
                              </span>
                            </>
                          )}
                        {share.passphraseProtected && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[var(--md-primary)] font-medium inline-flex items-center gap-1">
                              <Lock className="w-3 h-3" aria-hidden="true" />
                              {share.shareType === 'folder'
                                ? 'High-Security Password (310k PBKDF2)'
                                : 'Passphrase Locked'}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleCopyUrl(share)}
                        className="min-h-[40px] px-3.5 py-1.5 rounded-full bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] text-xs font-medium hover:opacity-90 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        {isCopied ? 'Copied Link' : 'Copy Link'}
                      </button>

                      {(isNativeApp || (typeof navigator !== 'undefined' && typeof navigator.share === 'function')) && (
                        <button
                          type="button"
                          onClick={() => void handleNativeShareUrl(share)}
                          className="min-h-[40px] px-3.5 py-1.5 rounded-full bg-[var(--md-surface-container)] text-[var(--md-on-surface)] border border-[var(--md-outline-variant)] text-xs font-medium hover:opacity-90 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          Share
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onPreviewShareUrl(share.shareUrl)}
                        className="min-h-[40px] px-3.5 py-1.5 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs font-medium hover:opacity-90 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        {share.shareType === 'folder' ? 'Test Folder P2P' : 'Test P2P Download'}
                      </button>

                      <button
                        type="button"
                        onClick={() => setExpandedQrId(qrOpen ? null : share.shareId)}
                        aria-label="Toggle QR code for direct P2P share link"
                        className="min-h-[40px] min-w-[40px] rounded-full border border-[var(--md-outline-variant)] flex items-center justify-center text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition cursor-pointer"
                      >
                        <QrCode className="w-4 h-4" />
                      </button>

                      <button
                        type="button"
                        onClick={() => onRevokeShare(share)}
                        aria-label={`Stop seeding and revoke link for ${share.name}`}
                        title="Stop seeding & close P2P link"
                        className="min-h-[40px] min-w-[40px] rounded-full border border-[var(--md-outline-variant)] flex items-center justify-center text-[var(--md-on-surface-variant)] hover:text-[var(--md-error)] hover:bg-[var(--md-error-container)] transition cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Live Outbound Direct P2P Progress Bar when streaming to a receiver */}
                  {share.seedingState === 'transferring' && (
                    <div className="space-y-1.5 pt-0.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-[var(--md-tertiary)] inline-flex items-center gap-1.5 truncate">
                          <Users className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          {share.liveFileName
                            ? `Sending ${share.liveFileName} via WebRTC`
                            : 'Sending encrypted WebRTC chunks directly to peer'}
                        </span>
                        <span className="font-mono-tabular text-[var(--md-on-surface)] shrink-0">
                          {share.liveProgress}%
                          {share.liveSpeedMBps > 0
                            ? ` · ${formatDualSpeed(share.liveSpeedMBps, speedUnit)}`
                            : ''}
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-[var(--md-surface-container)] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[var(--md-tertiary)] transition-[width] duration-150"
                          style={{ width: `${Math.max(2, Math.min(100, share.liveProgress))}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Unique URL display bar */}
                  <div className="px-3.5 py-2.5 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] font-mono-tabular text-xs text-[var(--md-on-surface)] min-w-0 max-w-full overflow-hidden text-ellipsis whitespace-nowrap select-all">
                    {share.shareUrl}
                  </div>

                  {/* Always-Expanded 2-Step Serverless WebRTC Handshake Banner */}
                  {share.transport === 'webrtc-serverless' && onAcceptServerlessAnswer && (
                    <div className="rounded-2xl bg-[var(--md-primary-container)]/35 border border-[var(--md-primary)]/40 p-4 space-y-3 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs sm:text-sm font-semibold text-[var(--md-on-surface)]">
                          Step 1: Send Link/Offer to Receiver → Step 2: Paste Receiver&apos;s Answer Code
                        </span>
                        <span className="font-mono-tabular text-[11px] px-2.5 py-0.5 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-[var(--md-on-surface-variant)]">
                          {share.shareUrl.length} chars · No signaling server needed
                        </span>
                      </div>

                      <ol className="space-y-1.5 text-xs text-[var(--md-on-surface-variant)] list-decimal list-inside">
                        <li>
                          <strong className="text-[var(--md-on-surface)]">
                            Step 1 — Send link to receiver:
                          </strong>{' '}
                          Tap Copy Link or Share above. When the receiver opens it and clicks{' '}
                          <em>Connect &amp; Download</em>, their device generates an Answer Code.
                        </li>
                        <li>
                          <strong className="text-[var(--md-on-surface)]">
                            Step 2 — Paste receiver&apos;s Answer Code below:
                          </strong>{' '}
                          Apply it here to start streaming directly over WebRTC.
                        </li>
                      </ol>

                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={answerDrafts[share.shareId] || ''}
                          onChange={(e) =>
                            setAnswerDrafts((prev) => ({
                              ...prev,
                              [share.shareId]: e.target.value,
                            }))
                          }
                          placeholder="Paste receiver’s Answer Code here (z.…)…"
                          aria-label="Paste receiver Answer Code"
                          className="flex-1 min-w-0 min-h-[42px] px-3 py-1.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] font-mono-tabular text-xs text-[var(--md-on-surface)] placeholder:font-sans focus:border-[var(--md-primary)] focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={applyingAnswerId === share.shareId}
                          onClick={() => void handleApplyServerlessAnswer(share.shareId)}
                          className="min-h-[42px] px-4 py-1.5 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs font-semibold hover:opacity-90 disabled:opacity-50 transition whitespace-nowrap cursor-pointer shrink-0"
                        >
                          {applyingAnswerId === share.shareId
                            ? 'Connecting…'
                            : 'Apply Answer & Stream'}
                        </button>
                      </div>
                      {answerFeedback[share.shareId] && (
                        <p
                          className={`text-xs ${
                            answerFeedback[share.shareId].ok
                              ? 'text-[var(--md-success)]'
                              : 'text-[var(--md-error)]'
                          }`}
                        >
                          {answerFeedback[share.shareId].msg}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Optional Expandable Scannable Global QR Code */}
                  {qrOpen && (
                    <div className="flex items-center gap-4 pt-1">
                      <div className="w-32 h-32 rounded-2xl bg-white p-2 border border-[var(--md-outline-variant)] shrink-0 flex items-center justify-center">
                        {qrMap[share.shareId] ? (
                          <img
                            src={qrMap[share.shareId]}
                            alt={`QR code for direct P2P share of ${share.name}`}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <span className="text-[11px] text-slate-500">Generating…</span>
                        )}
                      </div>
                      <p className="text-xs text-[var(--md-on-surface-variant)] max-w-sm leading-relaxed">
                        Scan this QR code from any phone or computer on the internet to connect directly
                        to your device via WebRTC and{' '}
                        {share.shareType === 'folder'
                          ? 'unlock & choose files from '
                          : 'decrypt '}
                        <strong className="text-[var(--md-on-surface)]">{share.name}</strong> with zero
                        server storage.
                      </p>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Receive from Link or Code quick-open card */}
      {onOpenShareLinkOrCode && (
        <section className="m3-surface rounded-3xl p-5 sm:p-6 space-y-3 min-w-0">
          <div className="flex items-center gap-2 text-sm sm:text-base font-semibold text-[var(--md-on-surface)]">
            <Link2 className="w-4 h-4 text-[var(--md-primary)] shrink-0" aria-hidden="true" />
            <span>Receive from Link or Code</span>
          </div>
          <p className="text-xs text-[var(--md-on-surface-variant)] leading-relaxed">
            Have a Vela share link (<span className="font-mono-tabular">https://…</span> or{' '}
            <span className="font-mono-tabular">vela://…</span>), compressed{' '}
            <span className="font-mono-tabular">z.</span> code, or 6-character pairing code? Paste
            it here to open and receive directly inside Vela SFTP.
          </p>
          <form onSubmit={(e) => void handleOpenReceiveInput(e)} className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={receiveInput}
              onChange={(e) => {
                setReceiveInput(e.target.value);
                if (receiveError) setReceiveError(null);
              }}
              placeholder="Paste share link, vela:// URL, or pairing code…"
              aria-label="Paste share link or code to receive"
              className="flex-1 min-w-0 min-h-[44px] px-3.5 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] font-mono-tabular text-xs text-[var(--md-on-surface)] placeholder:font-sans focus:border-[var(--md-primary)] focus:outline-none"
            />
            <button
              type="submit"
              disabled={receiveBusy || !receiveInput.trim()}
              className="min-h-[44px] px-5 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs sm:text-sm font-semibold hover:opacity-90 disabled:opacity-45 transition inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer shrink-0"
            >
              <ArrowDownToLine className="w-4 h-4" aria-hidden="true" />
              {receiveBusy ? 'Opening…' : 'Open & Receive'}
            </button>
          </form>
          {receiveError && (
            <p role="alert" className="text-xs text-[var(--md-error)]">
              {receiveError}
            </p>
          )}
        </section>
      )}
    </div>
  );
};
