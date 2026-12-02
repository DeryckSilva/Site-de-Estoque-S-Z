import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastEntry {
  id: number;
  message: string;
  action?: ToastAction;
}

interface ToastEventDetail {
  message: string;
  action?: ToastAction;
}

const ERROR_TOAST_EVENT = 'app:error-toast';
let nextToastId = 0;
let lastToastMessage = '';
let lastToastAt = 0;
let toastViewportMounted = false;
const pendingToasts: ToastEventDetail[] = [];

export function notifyError(message: string, action?: ToastAction): void {
  const normalizedMessage = message.trim();
  if (!normalizedMessage) return;

  const now = Date.now();
  if (normalizedMessage === lastToastMessage && now - lastToastAt < 500) return;
  lastToastMessage = normalizedMessage;
  lastToastAt = now;

  const detail = { message: normalizedMessage, action };
  if (!toastViewportMounted) {
    pendingToasts.push(detail);
    return;
  }
  window.dispatchEvent(new CustomEvent<ToastEventDetail>(ERROR_TOAST_EVENT, { detail }));
}

export function ErrorToast({ message, action }: ToastEventDetail) {
  const actionRef = useRef(action);
  actionRef.current = action;

  useEffect(() => {
    if (message) notifyError(message, actionRef.current);
  }, [message]);

  return null;
}

export function ToastViewport() {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const timers = useRef(new Map<number, number>());

  useEffect(() => {
    const removeToast = (id: number) => {
      const timer = timers.current.get(id);
      if (timer !== undefined) window.clearTimeout(timer);
      timers.current.delete(id);
      setToasts((current) => current.filter((toast) => toast.id !== id));
    };

    const handleErrorToast = (event: Event) => {
      const { message, action } = (event as CustomEvent<ToastEventDetail>).detail;
      const id = ++nextToastId;
      setToasts((current) => [...current, { id, message, action }]);
      timers.current.set(id, window.setTimeout(() => removeToast(id), 5000));
    };

    window.addEventListener(ERROR_TOAST_EVENT, handleErrorToast);
    toastViewportMounted = true;
    pendingToasts.splice(0).forEach((detail) => {
      handleErrorToast(new CustomEvent<ToastEventDetail>(ERROR_TOAST_EVENT, { detail }));
    });
    return () => {
      toastViewportMounted = false;
      window.removeEventListener(ERROR_TOAST_EVENT, handleErrorToast);
      timers.current.forEach((timer) => window.clearTimeout(timer));
      timers.current.clear();
    };
  }, []);

  function dismiss(id: number) {
    const timer = timers.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    timers.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }

  return (
    <div
      className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
      aria-live="assertive"
      aria-atomic="false"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role="alert"
          className="pointer-events-auto flex items-start gap-3 rounded-lg border border-red-200 bg-white p-3 text-sm text-red-800 shadow-lg shadow-slate-900/15"
        >
          <span className="min-w-0 flex-1 whitespace-pre-wrap">{toast.message}</span>
          {toast.action && (
            <button
              type="button"
              onClick={() => {
                toast.action?.onClick();
                dismiss(toast.id);
              }}
              className="shrink-0 rounded border border-red-300 px-2 py-1 text-xs font-semibold text-red-800 hover:bg-red-50"
            >
              {toast.action.label}
            </button>
          )}
          <button
            type="button"
            aria-label="Fechar notificação"
            onClick={() => dismiss(toast.id)}
            className="shrink-0 rounded p-0.5 text-red-500 hover:bg-red-50 hover:text-red-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
