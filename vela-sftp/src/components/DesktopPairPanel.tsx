import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Bluetooth,
  Check,
  Copy,
  Download,
  Laptop,
  Link2,
  Nfc,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { formatBytes, formatShortHash } from '../lib/format';
import { isBluetoothEnabled, isNfcEnabled } from '../lib/proximityRadio';
import type {
  DeviceRole,
  ProximityMode,
  RemoteSessionFile,
  SftpSessionState,
} from '../types/transfer';

interface DesktopPairPanelProps {
  session: SftpSessionState | null;
  deviceRole: DeviceRole;
  deviceName: string;
  wifiCompliant: boolean;
  isPairingBusy: boolean;
  pairingError: string | null;
  decryptingFileId: string | null;
  proximityMode: ProximityMode;
  nfcListening: boolean;
  isWritingNfc: boolean;
  isScanningBluetooth: boolean;
  onChangeRole: (role: DeviceRole) => void;
  onChangeDeviceName: (name: string) => void;
  onCreateNewSession: () => void;
  onJoinSession: (code: string) => void;
  onDecryptRemoteFile: (file: RemoteSessionFile) => void;
  onWriteNfcTag: () => void;
  onToggleNfcListen: () => void;
  onScanBluetooth: () => void;
}

export const DesktopPairPanel: React.FC<DesktopPairPanelProps> = ({
  session,
  deviceRole,
  deviceName,
  wifiCompliant,
  isPairingBusy,
  pairingError,
  decryptingFileId,
  proximityMode,
  nfcListening,
  isWritingNfc,
  isScanningBluetooth,
  onChangeRole,
  onChangeDeviceName,
  onCreateNewSession,
  onJoinSession,
  onDecryptRemoteFile,
  onWriteNfcTag,
  onToggleNfcListen,
  onScanBluetooth,
}) => {
  const nfcEnabled = isNfcEnabled(proximityMode);
  const bluetoothEnabled = isBluetoothEnabled(proximityMode);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const pairUrl = session
    ? `${window.location.origin}${window.location.pathname}?pair=${session.code}&role=${
        deviceRole === 'android' ? 'desktop' : 'android'
      }`
    : '';

  useEffect(() => {
    if (!pairUrl) {
      setQrDataUrl(null);
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(pairUrl, {
      width: 220,
      margin: 2,
      color: {
        dark: '#0f1714',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [pairUrl]);

  const handleCopy = async (text: string, which: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'code') {
        setCopiedCode(true);
        setTimeout(() => setCopiedCode(false), 1800);
      } else {
        setCopiedLink(true);
        setTimeout(() => setCopiedLink(false), 1800);
      }
    } catch {
      // Clipboard blocked in sandboxed iframe — silent fallback
    }
  };

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = joinCodeInput.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (cleaned.length === 6) {
      onJoinSession(cleaned);
    }
  };

  return (
    <div className="space-y-6">
      {/* Device Role & Endpoint Identity */}
      <section className="m3-surface rounded-3xl p-5 sm:p-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 border-b border-[var(--md-outline-variant)]">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-[var(--md-on-surface)] tracking-tight">
              Android & Desktop SFTP Pairing
            </h2>
            <p className="text-xs sm:text-sm text-[var(--md-on-surface-variant)] mt-0.5">
              Pair an Android device with your desktop over Wi-Fi 5+, Bluetooth, or NFC tap using ECDH P-256 key exchange. No file size limit.
            </p>
          </div>

          <div
            role="group"
            aria-label="Device role selector"
            className="inline-flex items-center p-1 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] self-start"
          >
            <button
              type="button"
              onClick={() => onChangeRole('android')}
              className={`min-h-[40px] px-4 py-1.5 rounded-xl text-xs sm:text-sm font-medium inline-flex items-center gap-2 transition whitespace-nowrap cursor-pointer ${
                deviceRole === 'android'
                  ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                  : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
              }`}
            >
              <Smartphone className="w-4 h-4" aria-hidden="true" />
              Android Sender
            </button>
            <button
              type="button"
              onClick={() => onChangeRole('desktop')}
              className={`min-h-[40px] px-4 py-1.5 rounded-xl text-xs sm:text-sm font-medium inline-flex items-center gap-2 transition whitespace-nowrap cursor-pointer ${
                deviceRole === 'desktop'
                  ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                  : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
              }`}
            >
              <Laptop className="w-4 h-4" aria-hidden="true" />
              Desktop Receiver
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-5 items-start">
          {/* Left: Active Session Code + Scannable QR */}
          <div className="lg:col-span-7 space-y-4">
            <div>
              <label
                htmlFor="device-name-input"
                className="block text-xs font-medium text-[var(--md-on-surface-variant)] mb-1.5"
              >
                This Device Name
              </label>
              <input
                id="device-name-input"
                type="text"
                value={deviceName}
                onChange={(e) => onChangeDeviceName(e.target.value)}
                maxLength={48}
                className="w-full max-w-sm min-h-[44px] px-4 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] text-sm text-[var(--md-on-surface)] focus:border-[var(--md-primary)] focus:outline-none"
              />
            </div>

            {session ? (
              <div className="flex flex-col sm:flex-row gap-5 pt-2">
                <div className="w-[164px] h-[164px] rounded-2xl bg-white p-2.5 border border-[var(--md-outline-variant)] shrink-0 flex items-center justify-center">
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt={`Pairing QR code for session ${session.code}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="text-xs text-slate-500 text-center">Generating QR…</div>
                  )}
                </div>

                <div className="flex-1 min-w-0 space-y-3">
                  <div>
                    <div className="text-xs text-[var(--md-on-surface-variant)]">
                      Active SFTP Pairing Code · Port {session.sftpPort}
                    </div>
                    <div className="font-mono-tabular text-3xl font-semibold tracking-[0.18em] text-[var(--md-primary)] mt-1">
                      {session.code}
                    </div>
                  </div>

                  <div className="text-xs text-[var(--md-on-surface-variant)] space-y-1">
                    <div className="font-mono-tabular truncate">
                      Host Fingerprint: {formatShortHash(session.hostFingerprint)}
                    </div>
                    <div>
                      Key Exchange:{' '}
                      <span className="text-[var(--md-on-surface)] font-medium">
                        {session.keyExchangeStatus === 'ecdh-verified'
                          ? 'ECDH P-256 Shared Secret Active'
                          : 'Local AES-256-GCM Session Key (awaiting peer)'}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleCopy(session.code, 'code')}
                      className="min-h-[44px] px-4 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 transition cursor-pointer"
                    >
                      {copiedCode ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedCode ? 'Copied Code' : 'Copy Code'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopy(pairUrl, 'link')}
                      className="min-h-[44px] px-4 py-2 rounded-full border border-[var(--md-outline-variant)] text-[var(--md-on-surface)] text-xs font-medium inline-flex items-center gap-1.5 hover:bg-[var(--md-surface-container-low)] transition cursor-pointer"
                    >
                      {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Link2 className="w-3.5 h-3.5" />}
                      {copiedLink ? 'Copied Link' : 'Copy Pair Link'}
                    </button>
                    <button
                      type="button"
                      onClick={onCreateNewSession}
                      disabled={!wifiCompliant || isPairingBusy}
                      className="min-h-[44px] px-3.5 py-2 rounded-full text-xs font-medium text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] disabled:opacity-40 inline-flex items-center gap-1.5 transition cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isPairingBusy ? 'animate-spin' : ''}`} />
                      New Code
                    </button>
                  </div>

                  {(nfcEnabled || bluetoothEnabled) && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {nfcEnabled && (
                        <button
                          type="button"
                          onClick={onWriteNfcTag}
                          disabled={isWritingNfc}
                          className="min-h-[40px] px-3.5 py-1.5 rounded-full bg-[var(--md-tertiary-container)] text-[var(--md-on-tertiary-container)] text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-45 transition cursor-pointer"
                        >
                          <Nfc className="w-3.5 h-3.5" aria-hidden="true" />
                          {isWritingNfc ? 'Hold NFC Device…' : 'NFC Tap-to-Pair'}
                        </button>
                      )}
                      {bluetoothEnabled && (
                        <button
                          type="button"
                          onClick={onScanBluetooth}
                          disabled={isScanningBluetooth}
                          className="min-h-[40px] px-3.5 py-1.5 rounded-full bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-45 transition cursor-pointer"
                        >
                          <Bluetooth className="w-3.5 h-3.5" aria-hidden="true" />
                          {isScanningBluetooth ? 'Searching…' : 'Find Bluetooth Peer'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={onCreateNewSession}
                  disabled={!wifiCompliant || isPairingBusy}
                  className="min-h-[44px] px-5 py-2.5 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-sm font-medium hover:opacity-90 disabled:opacity-45 transition cursor-pointer"
                >
                  {isPairingBusy ? 'Creating SFTP Session…' : 'Create Pairing Session'}
                </button>
              </div>
            )}
          </div>

          {/* Right: Join Another Device's Pairing Code */}
          <div className="lg:col-span-5 lg:border-l lg:border-[var(--md-outline-variant)] lg:pl-6 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-[var(--md-on-surface)]">
                Join Existing Session
              </h3>
              <p className="text-xs text-[var(--md-on-surface-variant)] mt-1 leading-relaxed">
                Open this app on your desktop or another browser tab and enter the 6-character code
                to perform a live end-to-end encrypted transfer.
              </p>
            </div>

            <form onSubmit={handleJoinSubmit} className="space-y-3">
              <div>
                <label
                  htmlFor="join-code-input"
                  className="block text-xs font-medium text-[var(--md-on-surface-variant)] mb-1.5"
                >
                  6-Character Pairing Code
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="join-code-input"
                    type="text"
                    value={joinCodeInput}
                    onChange={(e) =>
                      setJoinCodeInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))
                    }
                    placeholder="e.g. K7M4QX"
                    className="flex-1 min-h-[44px] px-4 py-2 rounded-2xl bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)] font-mono-tabular text-base tracking-[0.16em] uppercase text-[var(--md-on-surface)] placeholder:tracking-normal placeholder:text-sm placeholder:text-[var(--md-on-surface-variant)] focus:border-[var(--md-primary)] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!wifiCompliant || isPairingBusy || joinCodeInput.length !== 6}
                    className="min-h-[44px] px-5 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-sm font-medium hover:opacity-90 disabled:opacity-40 transition whitespace-nowrap cursor-pointer"
                  >
                    Connect
                  </button>
                </div>
              </div>
              {pairingError && (
                <p role="alert" className="text-xs text-[var(--md-error)]">
                  {pairingError}
                </p>
              )}

              {nfcEnabled && (
                <button
                  type="button"
                  onClick={onToggleNfcListen}
                  className="w-full min-h-[42px] px-4 py-2 rounded-full border border-[var(--md-outline-variant)] text-xs font-medium text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container-low)] transition inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Nfc className="w-4 h-4 text-[var(--md-tertiary)]" aria-hidden="true" />
                  {nfcListening ? 'Listening for NFC Peer Tap (Stop)' : 'Tap NFC Device to Auto-Join'}
                </button>
              )}
            </form>

            {/* Connected Peers */}
            {session && (
              <div className="pt-3 border-t border-[var(--md-outline-variant)]">
                <div className="text-xs font-medium text-[var(--md-on-surface-variant)] mb-2.5">
                  Paired Endpoints ({session.peers.length})
                </div>
                <ul className="space-y-2.5">
                  {session.peers.map((peer) => {
                    const isSelf = peer.id === session.peerId;
                    return (
                      <li
                        key={peer.id}
                        className="flex items-center justify-between gap-3 py-2 px-3 rounded-2xl bg-[var(--md-surface-container-low)]"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {peer.role === 'android' ? (
                            <Smartphone className="w-4 h-4 text-[var(--md-primary)] shrink-0" />
                          ) : (
                            <Laptop className="w-4 h-4 text-[var(--md-primary)] shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-[var(--md-on-surface)] truncate">
                              {peer.deviceName} {isSelf ? '(This device)' : ''}
                            </div>
                            <div className="font-mono-tabular text-[11px] text-[var(--md-on-surface-variant)] truncate">
                              {peer.wifiStandard} · {formatShortHash(peer.fingerprint)}
                            </div>
                          </div>
                        </div>
                        <ShieldCheck className="w-4 h-4 text-[var(--md-success)] shrink-0" />
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Desktop Receiver Inbox (Real Encrypted Files Ready to Decrypt & Download) */}
      <section className="m3-surface rounded-3xl p-5 sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2 pb-4 border-b border-[var(--md-outline-variant)]">
          <div>
            <h3 className="text-base font-semibold text-[var(--md-on-surface)]">
              Session Received Files
            </h3>
            <p className="text-xs text-[var(--md-on-surface-variant)] mt-0.5">
              Encrypted chunks streamed through local relay storage (no file size limit) — decrypted locally in your browser with AES-256-GCM.
            </p>
          </div>
          <span className="font-mono-tabular text-xs text-[var(--md-on-surface-variant)]">
            {session ? `${session.remoteFiles.length} file(s)` : '0 files'}
          </span>
        </div>

        {!session || session.remoteFiles.length === 0 ? (
          <div className="py-10 text-center text-sm text-[var(--md-on-surface-variant)]">
            Files uploaded from your Android device in session{' '}
            <span className="font-mono-tabular text-[var(--md-on-surface)] font-medium">
              {session?.code ?? '—'}
            </span>{' '}
            will appear here for verified decryption and saving.
          </div>
        ) : (
          <ul className="divide-y divide-[var(--md-outline-variant)]">
            {session.remoteFiles.map((rf) => {
              const ready = rf.receivedChunks === rf.totalChunks;
              const busy = decryptingFileId === rf.id;
              return (
                <li key={rf.id} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-[var(--md-on-surface)] truncate">
                      {rf.name}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 text-xs text-[var(--md-on-surface-variant)] mt-0.5 font-mono-tabular">
                      <span>{formatBytes(rf.size)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {rf.receivedChunks}/{rf.totalChunks} chunks
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{rf.cipher}</span>
                      <span aria-hidden="true">·</span>
                      <span>SHA-256 {formatShortHash(rf.sha256)}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={!ready || busy}
                    onClick={() => onDecryptRemoteFile(rf)}
                    className="min-h-[44px] px-4 py-2 rounded-full bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] text-xs sm:text-sm font-medium hover:opacity-90 disabled:opacity-45 transition inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    {busy ? 'Decrypting…' : ready ? 'Decrypt & Save' : 'Receiving…'}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
};
