import { useEffect, useId, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { Camera, Keyboard, X } from 'lucide-react';

interface CameraScannerModalProps {
  open: boolean;
  title: string;
  description: string;
  placeholder?: string;
  scanMode?: 'any' | 'barcode';
  onScan: (decodedText: string) => void;
  onClose: () => void;
}

const BOOK_BARCODE_FORMATS: Html5QrcodeSupportedFormats[] = [
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.UPC_E,
  Html5QrcodeSupportedFormats.CODE_128,
  Html5QrcodeSupportedFormats.CODE_39,
  Html5QrcodeSupportedFormats.CODABAR,
  Html5QrcodeSupportedFormats.ITF,
  Html5QrcodeSupportedFormats.QR_CODE,
];

export function CameraScannerModal({
  open,
  title,
  description,
  placeholder = 'Enter card ID or book barcode manually',
  scanMode = 'any',
  onScan,
  onClose,
}: CameraScannerModalProps) {
  const rawId = useId();
  const containerId = `scanner-${rawId.replace(/[^a-zA-Z0-9]/g, '')}`;
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const onScanRef = useRef(onScan);
  const onCloseRef = useRef(onClose);
  const [cameraError, setCameraError] = useState<string>('');
  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [manualValue, setManualValue] = useState<string>('');
  const hasScannedRef = useRef<boolean>(false);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    hasScannedRef.current = false;
    setCameraError('');
    setCameraActive(false);
    setManualValue('');

    let cancelled = false;
    let instance: Html5Qrcode | null = null;

    const startCamera = async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError('Camera access is not available on this device or browser. Enter the barcode or card number manually below.');
        return;
      }
      try {
        instance = new Html5Qrcode(containerId, {
          verbose: false,
          formatsToSupport: scanMode === 'barcode' ? BOOK_BARCODE_FORMATS : undefined,
          experimentalFeatures: {
            useBarCodeDetectorIfSupported: true,
          },
        });
        scannerRef.current = instance;
        await instance.start(
          { facingMode: 'environment' },
          {
            fps: scanMode === 'barcode' ? 12 : 10,
            qrbox: (viewfinderWidth: number, viewfinderHeight: number) => {
              if (scanMode === 'barcode') {
                const width = Math.max(180, Math.min(300, Math.floor(viewfinderWidth * 0.84)));
                const height = Math.max(100, Math.min(150, Math.floor(viewfinderHeight * 0.55)));
                return { width, height };
              }
              const width = Math.max(160, Math.min(250, Math.floor(viewfinderWidth * 0.72)));
              const height = Math.max(140, Math.min(200, Math.floor(viewfinderHeight * 0.7)));
              return { width, height };
            },
            aspectRatio: scanMode === 'barcode' ? 1.5 : 1.333,
          },
          (decodedText) => {
            if (hasScannedRef.current || cancelled) return;
            hasScannedRef.current = true;
            const cleaned = decodedText.trim();
            if (cleaned) {
              onScanRef.current(cleaned);
              onCloseRef.current();
            }
          },
          () => {
            // Frame read miss is expected during live scan
          }
        );
        if (!cancelled) {
          setCameraActive(true);
        }
      } catch {
        if (!cancelled) {
          setCameraError('Could not start the camera (permission denied or no camera detected). You can enter the code manually below.');
        }
      }
    };

    const timer = window.setTimeout(startCamera, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      const current = scannerRef.current;
      scannerRef.current = null;
      if (current) {
        current
          .stop()
          .then(() => current.clear())
          .catch(() => {
            try {
              current.clear();
            } catch {
              // Ignore cleanup errors
            }
          });
      }
    };
  }, [open, containerId, scanMode]);

  if (!open) return null;

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = manualValue.trim();
    if (!cleaned) return;
    onScan(cleaned);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${containerId}-title`}
    >
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-slate-200">
          <div>
            <h3 id={`${containerId}-title`} className="text-base font-semibold text-slate-900">
              {title}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">{description}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close scanner"
            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="relative rounded-lg overflow-hidden bg-slate-900 border border-slate-200 min-h-[220px] flex items-center justify-center">
            <div id={containerId} className="w-full" />
            {!cameraActive && !cameraError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-200 gap-2 p-4 text-center">
                <Camera className="w-6 h-6" />
                <span className="text-xs">Starting camera scanner...</span>
              </div>
            )}
            {cameraError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-50 text-slate-700 gap-2 p-5 text-center">
                <Camera className="w-6 h-6 text-slate-400" />
                <p className="text-xs leading-relaxed">{cameraError}</p>
              </div>
            )}
          </div>

          <form onSubmit={handleManualSubmit} className="space-y-2.5 pt-2 border-t border-slate-200">
            <label htmlFor={`${containerId}-manual`} className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
              <Keyboard className="w-3.5 h-3.5 text-slate-500" />
              Manual entry / USB barcode scanner
            </label>
            <div className="flex gap-2">
              <input
                id={`${containerId}-manual`}
                type="text"
                value={manualValue}
                onChange={(e) => setManualValue(e.target.value)}
                placeholder={placeholder}
                autoFocus
                className="flex-1 min-w-0 px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
              <button
                type="submit"
                className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Use Code
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
