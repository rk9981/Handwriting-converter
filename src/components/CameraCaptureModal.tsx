import { useEffect, useRef, useState } from 'react';
import { Camera, X } from 'lucide-react';
import type { UiLocale } from '../types';
import { getCopy } from '../i18n';

interface CameraCaptureModalProps {
  open: boolean;
  locale: UiLocale;
  onClose: () => void;
  onCapture: (dataUrl: string, fileName: string) => void;
}

export function CameraCaptureModal({
  open,
  locale,
  onClose,
  onCapture,
}: CameraCaptureModalProps) {
  const copy = getCopy(locale);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setError(null);
    setReady(false);

    async function startCamera() {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error('Camera API unavailable');
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setReady(true);
        }
      } catch {
        if (active) {
          setError(copy.cameraError);
        }
      }
    }

    startCamera();

    return () => {
      active = false;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [open, copy.cameraError]);

  if (!open) return null;

  const handleCapture = () => {
    const video = videoRef.current;
    if (!video || !ready) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    onCapture(dataUrl, `camera_scan_${stamp}.jpg`);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/60 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="camera-modal-title"
    >
      <div className="w-full max-w-2xl overflow-hidden rounded-xl border border-line bg-surface shadow-lg">
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 id="camera-modal-title" className="text-base font-semibold text-ink">
            {copy.cameraTitle}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-surface-subtle hover:text-ink"
            aria-label={copy.cameraCancel}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="relative bg-ink">
          {error ? (
            <div className="flex aspect-[4/3] flex-col items-center justify-center px-8 text-center">
              <p className="max-w-md text-sm leading-relaxed text-surface">{error}</p>
            </div>
          ) : (
            <video
              ref={videoRef}
              playsInline
              muted
              className="aspect-[4/3] w-full object-cover"
            />
          )}
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-line px-5 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-line bg-surface px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-surface-subtle whitespace-nowrap shrink-0"
          >
            {copy.cameraCancel}
          </button>
          {!error && (
            <button
              type="button"
              onClick={handleCapture}
              disabled={!ready}
              className="inline-flex items-center gap-2 rounded-lg bg-excel px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-excel-hover disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Camera className="h-4 w-4" />
              {copy.cameraCapture}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
