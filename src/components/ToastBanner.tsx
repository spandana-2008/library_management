import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

export interface ToastMessage {
  id: string;
  tone: 'success' | 'error' | 'info';
  text: string;
}

interface ToastBannerProps {
  toast: ToastMessage | null;
  onDismiss: () => void;
}

export function ToastBanner({ toast, onDismiss }: ToastBannerProps) {
  if (!toast) return null;

  const styles =
    toast.tone === 'success'
      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
      : toast.tone === 'error'
      ? 'bg-red-50 border-red-200 text-red-900'
      : 'bg-blue-50 border-blue-200 text-blue-900';

  const iconStyles =
    toast.tone === 'success'
      ? 'text-emerald-600'
      : toast.tone === 'error'
      ? 'text-red-600'
      : 'text-blue-600';

  const Icon =
    toast.tone === 'success' ? CheckCircle2 : toast.tone === 'error' ? AlertCircle : Info;

  return (
    <div
      role={toast.tone === 'error' ? 'alert' : 'status'}
      className={`flex items-start justify-between gap-3 px-4 py-3.5 border rounded-xl text-sm shadow-xs ${styles}`}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${iconStyles}`} />
        <p className="break-words leading-snug font-medium">{toast.text}</p>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss message"
        className="p-1 -m-1 rounded-lg opacity-65 hover:opacity-100 hover:bg-black/5 transition-all shrink-0"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
