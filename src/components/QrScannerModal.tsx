import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, Flashlight, Image, ShieldAlert, X } from 'lucide-react';

interface QrScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onScanResult: (decodedText: string) => void;
}

export const QrScannerModal: React.FC<QrScannerModalProps> = ({
  isOpen,
  onClose,
  onScanResult,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  const [stream, setStream] = useState<MediaStream | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchActive, setTorchActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const animFrameIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isOpen) return;

    let localStream: MediaStream | null = null;
    let active = true;

    async function startCamera() {
      setCameraError(null);
      try {
        const s = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        if (!active) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        localStream = s;
        setStream(s);

        if (videoRef.current) {
          videoRef.current.srcObject = s;
          await videoRef.current.play().catch(() => {});
        }

        const videoTrack = s.getVideoTracks()[0];
        if (videoTrack) {
          const caps = (videoTrack.getCapabilities ? videoTrack.getCapabilities() : {}) as Record<string, unknown>;
          setTorchSupported(Boolean(caps.torch));
        }

        scanLoop();
      } catch (err) {
        if (!active) return;
        setCameraError(
          err instanceof Error
            ? err.message
            : 'Camera permission denied or camera unavailable. You can still scan from a gallery image.'
        );
      }
    }

    function scanLoop() {
      if (!active) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const code = jsQR(imageData.data, imageData.width, imageData.height, {
            inversionAttempts: 'dontInvert',
          });
          if (code && code.data && code.data.trim()) {
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
              navigator.vibrate([40, 30, 40]);
            }
            active = false;
            stopTracks(localStream);
            onScanResult(code.data.trim());
            onClose();
            return;
          }
        }
      }
      animFrameIdRef.current = requestAnimationFrame(scanLoop);
    }

    void startCamera();

    return () => {
      active = false;
      if (animFrameIdRef.current !== null) {
        cancelAnimationFrame(animFrameIdRef.current);
      }
      stopTracks(localStream);
      setStream(null);
      setTorchActive(false);
    };
  }, [isOpen, onClose, onScanResult]);

  function stopTracks(s: MediaStream | null) {
    if (s) {
      s.getTracks().forEach((t) => t.stop());
    }
  }

  const toggleTorch = async () => {
    if (!stream) return;
    const track = stream.getVideoTracks()[0];
    if (!track) return;
    try {
      const nextState = !torchActive;
      await (track as any).applyConstraints({
        advanced: [{ torch: nextState }],
      });
      setTorchActive(nextState);
    } catch {
      // Torch constraint not supported
    }
  };

  const handleGalleryPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const img = document.createElement('img');
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(imageData.data, imageData.width, imageData.height);
        if (code && code.data) {
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate([40, 30, 40]);
          }
          onScanResult(code.data.trim());
          onClose();
        } else {
          setCameraError('No valid Vela SFTP QR code detected in the selected gallery image.');
        }
      }
      URL.revokeObjectURL(img.src);
    };
    img.onerror = () => {
      setCameraError('Failed to load image file.');
      URL.revokeObjectURL(img.src);
    };
    img.src = URL.createObjectURL(file);
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Scan Vela SFTP Peer QR Code"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fade-in"
    >
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleGalleryPick}
      />
      <canvas ref={canvasRef} className="hidden" />

      <div className="w-full max-w-md bg-[var(--md-surface)] rounded-3xl overflow-hidden border border-[var(--md-outline-variant)] shadow-2xl flex flex-col min-w-0">
        {/* Header */}
        <div className="p-4 sm:p-5 flex items-center justify-between border-b border-[var(--md-outline-variant)]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] flex items-center justify-center shrink-0">
              <Camera className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-[var(--md-on-surface)]">
                Scan Peer QR Code
              </h3>
              <p className="text-xs text-[var(--md-on-surface-variant)]">
                Align QR viewfinder to connect instantly
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close scanner"
            className="min-h-[38px] min-w-[38px] rounded-full border border-[var(--md-outline-variant)] flex items-center justify-center text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container)] transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Viewfinder Viewport */}
        <div className="relative w-full aspect-square bg-black overflow-hidden flex items-center justify-center">
          <video
            ref={videoRef}
            playsInline
            muted
            className="w-full h-full object-cover"
          />

          {/* Target Reticle Overlay */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="w-64 h-64 border-2 border-[var(--md-primary)] rounded-3xl relative shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]">
              <div className="absolute top-0 left-0 w-6 h-6 border-t-4 border-l-4 border-[var(--md-primary)] -mt-1 -ml-1 rounded-tl-xl" />
              <div className="absolute top-0 right-0 w-6 h-6 border-t-4 border-r-4 border-[var(--md-primary)] -mt-1 -mr-1 rounded-tr-xl" />
              <div className="absolute bottom-0 left-0 w-6 h-6 border-b-4 border-l-4 border-[var(--md-primary)] -mb-1 -ml-1 rounded-bl-xl" />
              <div className="absolute bottom-0 right-0 w-6 h-6 border-b-4 border-r-4 border-[var(--md-primary)] -mb-1 -mr-1 rounded-br-xl" />
              <div className="w-full h-0.5 bg-[var(--md-primary)]/80 animate-pulse absolute top-1/2 -translate-y-1/2" />
            </div>
          </div>

          {cameraError && (
            <div className="absolute inset-x-4 top-4 p-3 rounded-2xl bg-[var(--md-error-container)] text-[var(--md-on-error-container)] text-xs flex items-start gap-2 shadow-lg">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{cameraError}</span>
            </div>
          )}
        </div>

        {/* Actions Footer */}
        <div className="p-4 sm:p-5 flex items-center justify-between gap-3 border-t border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)]">
          {torchSupported ? (
            <button
              type="button"
              onClick={toggleTorch}
              className={`min-h-[42px] px-4 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-2 transition cursor-pointer ${
                torchActive
                  ? 'bg-[var(--md-primary)] text-[var(--md-on-primary)]'
                  : 'border border-[var(--md-outline-variant)] text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)]'
              }`}
            >
              <Flashlight className="w-4 h-4" />
              {torchActive ? 'Torch On' : 'Torch Off'}
            </button>
          ) : (
            <div className="text-xs text-[var(--md-on-surface-variant)]">
              Point camera at QR code
            </div>
          )}

          <button
            type="button"
            onClick={() => galleryInputRef.current?.click()}
            className="min-h-[42px] px-4 py-2 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs font-semibold hover:opacity-90 transition inline-flex items-center gap-2 cursor-pointer"
          >
            <Image className="w-4 h-4" />
            Scan Gallery Image
          </button>
        </div>
      </div>
    </div>
  );
};
