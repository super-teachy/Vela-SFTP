import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileText,
  FolderPlus,
  Globe,
  Pause,
  Play,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { formatBytes, formatDualSpeed, formatEta, formatShortHash } from '../lib/format';
import type { SpeedUnit, TransferItem, TransferStatus } from '../types/transfer';

type QueueFilter = 'all' | 'active' | 'queued' | 'completed';

interface QueuePanelProps {
  items: TransferItem[];
  compact?: boolean;
  wifiCompliant: boolean;
  speedUnit: SpeedUnit;
  allPaused: boolean;
  onAddFilesClick: () => void;
  onPickFolderClick?: () => void;
  onLoadSampleBatch: () => void;
  onTogglePauseAll: () => void;
  onClearCompleted: () => void;
  onPauseItem: (id: string) => void;
  onResumeItem: (id: string) => void;
  onRetryItem: (id: string) => void;
  onRemoveItem: (id: string) => void;
  onMoveItem: (id: string, direction: 'up' | 'down') => void;
  onDownloadVerified: (item: TransferItem) => void;
  onShareGlobally?: (item: TransferItem) => void;
}

function getFileIcon(name: string, mimeType: string) {
  const lower = name.toLowerCase();
  if (mimeType.startsWith('image/') || lower.endsWith('.dng') || lower.endsWith('.raw')) {
    return FileImage;
  }
  if (mimeType.startsWith('audio/') || lower.endsWith('.wav') || lower.endsWith('.flac')) {
    return FileAudio;
  }
  if (lower.endsWith('.zip') || lower.endsWith('.apk') || lower.endsWith('.tar') || lower.endsWith('.gz')) {
    return FileArchive;
  }
  if (lower.endsWith('.ts') || lower.endsWith('.kt') || lower.endsWith('.json')) {
    return FileCode2;
  }
  return FileText;
}

function getStatusText(status: TransferStatus): { label: string; colorClass: string } {
  switch (status) {
    case 'encrypting':
      return { label: 'Encrypting AES-256-GCM', colorClass: 'text-[var(--md-primary)]' };
    case 'transferring':
      return { label: 'Transferring SFTP', colorClass: 'text-[var(--md-primary)]' };
    case 'queued':
      return { label: 'Queued', colorClass: 'text-[var(--md-on-surface-variant)]' };
    case 'paused':
      return { label: 'Paused', colorClass: 'text-[var(--md-warning)]' };
    case 'completed':
      return { label: 'Verified & Delivered', colorClass: 'text-[var(--md-success)]' };
    case 'blocked':
      return { label: 'Blocked (Wi-Fi < 5)', colorClass: 'text-[var(--md-error)]' };
    case 'failed':
      return { label: 'Failed', colorClass: 'text-[var(--md-error)]' };
  }
}

export const QueuePanel: React.FC<QueuePanelProps> = ({
  items,
  compact = false,
  wifiCompliant,
  speedUnit,
  allPaused,
  onAddFilesClick,
  onPickFolderClick,
  onLoadSampleBatch,
  onTogglePauseAll,
  onClearCompleted,
  onPauseItem,
  onResumeItem,
  onRetryItem,
  onRemoveItem,
  onMoveItem,
  onDownloadVerified,
  onShareGlobally,
}) => {
  const [filter, setFilter] = useState<QueueFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const counts = useMemo(() => {
    let active = 0;
    let queued = 0;
    let completed = 0;
    for (const item of items) {
      if (item.status === 'transferring' || item.status === 'encrypting' || item.status === 'paused') {
        active++;
      } else if (item.status === 'queued' || item.status === 'blocked' || item.status === 'failed') {
        queued++;
      } else if (item.status === 'completed') {
        completed++;
      }
    }
    return { all: items.length, active, queued, completed };
  }, [items]);

  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (filter === 'active') {
        if (!['transferring', 'encrypting', 'paused'].includes(item.status)) return false;
      } else if (filter === 'queued') {
        if (!['queued', 'blocked', 'failed'].includes(item.status)) return false;
      } else if (filter === 'completed') {
        if (item.status !== 'completed') return false;
      }
      if (query && !item.name.toLowerCase().includes(query) && !item.targetPath.toLowerCase().includes(query)) {
        return false;
      }
      return true;
    });
  }, [items, filter, searchQuery]);

  const visibleItems = compact ? filteredItems.slice(0, 6) : filteredItems;
  const hasRunningOrQueued = items.some((i) =>
    ['queued', 'encrypting', 'transferring', 'paused'].includes(i.status)
  );

  return (
    <section
      aria-label="Transfer queue management"
      className="m3-surface rounded-3xl p-5 sm:p-6 transition-colors"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[var(--md-outline-variant)]">
        <div>
          <h2 className="text-base sm:text-lg font-semibold text-[var(--md-on-surface)] tracking-tight">
            Transfer Queue
          </h2>
          <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-0.5 font-mono-tabular">
            {counts.all} total · {counts.active} active · {counts.completed} delivered
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasRunningOrQueued && (
            <button
              type="button"
              onClick={onTogglePauseAll}
              disabled={!wifiCompliant && allPaused}
              className="min-h-[44px] px-4 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs sm:text-sm font-medium hover:opacity-90 disabled:opacity-45 transition whitespace-nowrap inline-flex items-center gap-2 cursor-pointer"
            >
              {allPaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
              {allPaused ? 'Resume Queue' : 'Pause Queue'}
            </button>
          )}
          {counts.completed > 0 && (
            <button
              type="button"
              onClick={onClearCompleted}
              className="min-h-[44px] px-4 py-2 rounded-full border border-[var(--md-outline-variant)] text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] text-xs sm:text-sm font-medium transition whitespace-nowrap inline-flex items-center gap-2 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              Clear Completed
            </button>
          )}
        </div>
      </div>

      {/* Filter segmented control + search bar */}
      {items.length > 0 && (
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 py-4 border-b border-[var(--md-outline-variant)]">
          <div
            role="tablist"
            aria-label="Filter queue by transfer state"
            className="inline-flex items-center p-1 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] self-start overflow-x-auto max-w-full"
          >
            {(
              [
                { id: 'all', label: `All (${counts.all})` },
                { id: 'active', label: `Active (${counts.active})` },
                { id: 'queued', label: `Queued (${counts.queued})` },
                { id: 'completed', label: `Done (${counts.completed})` },
              ] as const
            ).map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(tab.id)}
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

          <div className="relative w-full md:w-64">
            <Search
              className="w-4 h-4 text-[var(--md-on-surface-variant)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search filename or path"
              aria-label="Search queued transfers"
              className="w-full min-h-[44px] pl-10 pr-4 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] text-sm text-[var(--md-on-surface)] placeholder:text-[var(--md-on-surface-variant)] focus:border-[var(--md-primary)] focus:outline-none transition"
            />
          </div>
        </div>
      )}

      {/* Queue list or Empty state */}
      {items.length === 0 ? (
        <div className="py-12 px-4 text-center">
          <div className="w-12 h-12 rounded-2xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] mx-auto flex items-center justify-center mb-4">
            <FolderPlus className="w-6 h-6" aria-hidden="true" />
          </div>
          <h3 className="text-base font-semibold text-[var(--md-on-surface)]">
            No files in the SFTP queue
          </h3>
          <p className="text-sm text-[var(--md-on-surface-variant)] mt-1.5 max-w-md mx-auto leading-relaxed">
            Pick files from your Android storage or load a 31.7 MB sample payload batch to test real
            AES-256-GCM encryption and live throughput graphing.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={onAddFilesClick}
              disabled={!wifiCompliant}
              className="min-h-[44px] px-5 py-2.5 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-sm font-medium hover:opacity-90 disabled:opacity-45 transition whitespace-nowrap cursor-pointer"
            >
              Select Files
            </button>
            {onPickFolderClick && (
              <button
                type="button"
                onClick={onPickFolderClick}
                disabled={!wifiCompliant}
                className="min-h-[44px] px-5 py-2.5 rounded-full border border-[var(--md-outline-variant)] text-[var(--md-on-surface)] text-sm font-medium hover:bg-[var(--md-surface-container-low)] disabled:opacity-45 transition whitespace-nowrap cursor-pointer"
              >
                Select Folder
              </button>
            )}
            <button
              type="button"
              onClick={onLoadSampleBatch}
              disabled={!wifiCompliant}
              className="min-h-[44px] px-5 py-2.5 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-sm font-medium hover:opacity-90 disabled:opacity-45 transition whitespace-nowrap cursor-pointer"
            >
              Load Sample Batch
            </button>
          </div>
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="py-10 text-center text-sm text-[var(--md-on-surface-variant)]">
          No transfers match your current filter.
        </div>
      ) : (
        <ul className="divide-y divide-[var(--md-outline-variant)]">
          {visibleItems.map((item, idx) => {
            const Icon = getFileIcon(item.name, item.mimeType);
            const statusMeta = getStatusText(item.status);
            const isExpanded = expandedId === item.id;
            const isQueued = item.status === 'queued';
            const isActive = item.status === 'transferring' || item.status === 'encrypting';

            return (
              <li key={item.id} className="py-4 first:pt-4 last:pb-1">
                <div className="flex items-start gap-3.5">
                  <div className="w-10 h-10 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] flex items-center justify-center shrink-0 mt-0.5 text-[var(--md-primary)]">
                    <Icon className="w-5 h-5" aria-hidden="true" />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : item.id)}
                        className="text-left text-sm sm:text-[15px] font-medium text-[var(--md-on-surface)] hover:text-[var(--md-primary)] truncate max-w-full cursor-pointer inline-flex items-center gap-1.5"
                      >
                        <span className="truncate">{item.name}</span>
                        {isExpanded ? (
                          <ChevronUp className="w-4 h-4 shrink-0 text-[var(--md-on-surface-variant)]" />
                        ) : (
                          <ChevronDown className="w-4 h-4 shrink-0 text-[var(--md-on-surface-variant)]" />
                        )}
                      </button>

                      <span className="font-mono-tabular text-xs font-medium text-[var(--md-on-surface)] shrink-0">
                        {item.progress.toFixed(0)}%
                      </span>
                    </div>

                    {/* Clean unboxed inline metadata — zero pill badges */}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--md-on-surface-variant)] mt-1">
                      <span className={`font-medium ${statusMeta.colorClass}`}>
                        {statusMeta.label}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">
                        {formatBytes(item.transferredBytes)} / {formatBytes(item.size)}
                      </span>
                      {isActive && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-tabular text-[var(--md-on-surface)]">
                            {formatDualSpeed(item.currentSpeedMBps, speedUnit)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-tabular">
                            ETA {formatEta(item.etaSeconds)}
                          </span>
                        </>
                      )}
                      {item.status === 'completed' && item.verified && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 text-[var(--md-success)]">
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                            SHA-256 Verified
                          </span>
                        </>
                      )}
                    </div>

                    {/* Material 3 linear progress bar */}
                    <div
                      className="mt-2.5 h-1.5 w-full rounded-full bg-[var(--md-surface-container)] overflow-hidden"
                      role="progressbar"
                      aria-valuenow={Math.round(item.progress)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`Transfer progress for ${item.name}`}
                    >
                      <div
                        className="h-full rounded-full transition-[width] duration-150 ease-out"
                        style={{
                          width: `${Math.min(100, Math.max(0, item.progress))}%`,
                          backgroundColor:
                            item.status === 'failed' || item.status === 'blocked'
                              ? 'var(--md-error)'
                              : item.status === 'completed'
                                ? 'var(--md-success)'
                                : item.status === 'paused'
                                  ? 'var(--md-warning)'
                                  : 'var(--md-primary)',
                        }}
                      />
                    </div>

                    {item.errorMessage && (
                      <p className="text-xs text-[var(--md-error)] mt-2">{item.errorMessage}</p>
                    )}

                    {/* Expandable SFTP & Cryptographic verification details */}
                    {isExpanded && (
                      <div className="mt-3 pt-3 border-t border-[var(--md-outline-variant)] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                        <div>
                          <div className="text-[var(--md-on-surface-variant)]">Desktop Destination</div>
                          <div className="font-mono-tabular text-[var(--md-on-surface)] mt-0.5 truncate">
                            {item.targetPath}/{item.name}
                          </div>
                        </div>
                        <div>
                          <div className="text-[var(--md-on-surface-variant)]">Cipher & Chunks</div>
                          <div className="font-mono-tabular text-[var(--md-on-surface)] mt-0.5">
                            {item.cipher} · {item.completedChunks}/{item.totalChunks} chunks
                          </div>
                        </div>
                        <div>
                          <div className="text-[var(--md-on-surface-variant)]">SHA-256 Digest</div>
                          <div className="font-mono-tabular text-[var(--md-on-surface)] mt-0.5">
                            {formatShortHash(item.sha256)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[var(--md-on-surface-variant)]">Average Speed</div>
                          <div className="font-mono-tabular text-[var(--md-on-surface)] mt-0.5 inline-flex items-center gap-1">
                            <ShieldCheck className="w-3.5 h-3.5 text-[var(--md-primary)]" />
                            {formatDualSpeed(item.averageSpeedMBps, speedUnit)}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Row action buttons — 44px touch targets */}
                  <div className="flex items-center gap-1 shrink-0">
                    {isQueued && (
                      <>
                        <button
                          type="button"
                          onClick={() => onMoveItem(item.id, 'up')}
                          disabled={idx === 0}
                          aria-label={`Move ${item.name} up in queue`}
                          className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container-low)] hover:text-[var(--md-on-surface)] disabled:opacity-30 transition cursor-pointer"
                        >
                          <ArrowUp className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onMoveItem(item.id, 'down')}
                          disabled={idx === visibleItems.length - 1}
                          aria-label={`Move ${item.name} down in queue`}
                          className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container-low)] hover:text-[var(--md-on-surface)] disabled:opacity-30 transition cursor-pointer"
                        >
                          <ArrowDown className="w-4 h-4" />
                        </button>
                      </>
                    )}

                    {isActive && (
                      <button
                        type="button"
                        onClick={() => onPauseItem(item.id)}
                        aria-label={`Pause ${item.name}`}
                        className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container-low)] hover:text-[var(--md-on-surface)] transition cursor-pointer"
                      >
                        <Pause className="w-4 h-4" />
                      </button>
                    )}

                    {item.status === 'paused' && (
                      <button
                        type="button"
                        onClick={() => onResumeItem(item.id)}
                        disabled={!wifiCompliant}
                        aria-label={`Resume ${item.name}`}
                        className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[var(--md-primary)] hover:bg-[var(--md-primary-container)]/50 disabled:opacity-35 transition cursor-pointer"
                      >
                        <Play className="w-4 h-4" />
                      </button>
                    )}

                    {(item.status === 'failed' || item.status === 'blocked') && (
                      <button
                        type="button"
                        onClick={() => onRetryItem(item.id)}
                        disabled={!wifiCompliant}
                        aria-label={`Retry ${item.name}`}
                        className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[var(--md-primary)] hover:bg-[var(--md-primary-container)]/50 disabled:opacity-35 transition cursor-pointer"
                      >
                        <RotateCcw className="w-4 h-4" />
                      </button>
                    )}

                    {item.status === 'completed' && item.remoteFileId && (
                      <button
                        type="button"
                        onClick={() => onDownloadVerified(item)}
                        aria-label={`Decrypt and download ${item.name}`}
                        title="Decrypt from SFTP relay & save"
                        className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[var(--md-primary)] hover:bg-[var(--md-primary-container)]/50 transition cursor-pointer"
                      >
                        <Download className="w-4 h-4" />
                      </button>
                    )}

                    {item.file && onShareGlobally && (
                      <button
                        type="button"
                        disabled={!wifiCompliant}
                        onClick={() => onShareGlobally(item)}
                        aria-label={`Generate global web share link for ${item.name}`}
                        title="Create global encrypted web link"
                        className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[var(--md-tertiary)] hover:bg-[var(--md-tertiary-container)]/60 disabled:opacity-35 transition cursor-pointer"
                      >
                        <Globe className="w-4 h-4" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onRemoveItem(item.id)}
                      aria-label={`Remove ${item.name} from queue`}
                      className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[var(--md-on-surface-variant)] hover:bg-[var(--md-error-container)] hover:text-[var(--md-error)] transition cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
