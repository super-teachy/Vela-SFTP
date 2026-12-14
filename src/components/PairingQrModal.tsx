import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, QrCode, X } from 'lucide-react';

interface PairingQrModalProps {
  isOpen: boolean;
  onClose: () => void;
  deviceName: string;
  velaTag: string;
  ipAddress?: string;
  sftpPort?: number;
  shareId?: string;
  pin?: string;
}

export const PairingQrModal: React.FC<PairingQrModalProps> = ({
  isOpen,
  onClose,
  deviceName,
  velaTag,
  ipAddress = '192.168.1.50',
  sftpPort = 2222,
  shareId = '',
  pin = '',
}) => {
  const [qrUrl, setQrUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  const pairingUri = `velasftp://pair?id=${encodeURIComponent(velaTag)}&ip=${encodeURIComponent(
    ipAddress
  )}&port=${sftpPort}${shareId ? `&s=${encodeURIComponent(shareId)}` : ''}${
    pin ? `&pin=${encodeURIComponent(pin)}` : ''
  }`;

  useEffect(() => {
    if (!isOpen) return;
    QRCode.toDataURL(pairingUri, {
      width: 240,
      margin: 1,
      color: { dark: '#0f1714', light: '#ffffff' },
    })
      .then(setQrUrl)
      .catch(() => setQrUrl(''));
  }, [isOpen, pairingUri]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(pairingUri);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Vela SFTP Pairing QR Code"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fade-in"
    >
      <div className="w-full max-w-sm bg-[var(--md-surface)] rounded-3xl p-5 sm:p-6 border border-[var(--md-outline-variant)] shadow-2xl space-y-5 min-w-0">
        <div className="flex items-center justify-between border-b border-[var(--md-outline-variant)] pb-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-[var(--md-tertiary-container)] text-[var(--md-on-tertiary-container)] flex items-center justify-center shrink-0">
              <QrCode className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-semibold text-[var(--md-on-surface)] truncate">
                Pairing QR Code
              </h3>
              <p className="text-xs text-[var(--md-on-surface-variant)] truncate">
                {deviceName} ({velaTag})
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close QR Modal"
            className="min-h-[38px] min-w-[38px] rounded-full border border-[var(--md-outline-variant)] flex items-center justify-center text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container)] transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* High Contrast QR Render */}
        <div className="p-4 rounded-2xl bg-white border border-gray-200 flex items-center justify-center shadow-inner">
          {qrUrl ? (
            <img
              src={qrUrl}
              alt={`Pairing QR code for ${deviceName}`}
              className="w-56 h-56 object-contain"
            />
          ) : (
            <div className="w-56 h-56 flex items-center justify-center text-xs text-gray-500">
              Generating QR…
            </div>
          )}
        </div>

        <div className="space-y-2 text-xs">
          <div className="flex items-center justify-between font-mono-tabular text-[var(--md-on-surface-variant)]">
            <span>LAN Endpoint:</span>
            <span className="font-semibold text-[var(--md-on-surface)]">
              {ipAddress}:{sftpPort}
            </span>
          </div>
          {pin && (
            <div className="flex items-center justify-between font-mono-tabular text-[var(--md-on-surface-variant)]">
              <span>Security PIN:</span>
              <span className="font-semibold text-[var(--md-primary)]">{pin}</span>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="w-full min-h-[44px] px-4 py-2 rounded-full bg-[var(--md-primary)] text-[var(--md-on-primary)] text-xs font-semibold hover:opacity-90 transition inline-flex items-center justify-center gap-2 cursor-pointer"
        >
          {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
          {copied ? 'Copied Pairing URI' : 'Copy Pairing URI'}
        </button>
      </div>
    </div>
  );
};
