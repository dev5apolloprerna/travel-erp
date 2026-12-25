import { createContext, useContext, useState, useCallback, useEffect, useMemo, useRef } from 'react';

/**
 * Global Toast notifications — top-right, auto-dismiss, manual close, 4 variants.
 * Use the hook inside components:   const toast = useToast(); toast.success('Saved');
 * Non-React code (e.g. the axios interceptor) pushes via `toastBus.emit({...})`.
 */
const ToastContext = createContext(null);
export const useToast = () => useContext(ToastContext) || toastBus; // falls back to the bus

// Bridge so non-React modules can raise toasts.
let handler = null;
export const toastBus = {
  emit: (t) => { try { handler && handler(t); } catch { /* noop */ } },
  _register: (fn) => { handler = fn; },
  success: (message, o) => toastBus.emit({ ...(o || {}), type: 'success', message }),
  error: (message, o) => toastBus.emit({ ...(o || {}), type: 'error', message }),
  warning: (message, o) => toastBus.emit({ ...(o || {}), type: 'warning', message }),
  info: (message, o) => toastBus.emit({ ...(o || {}), type: 'info', message }),
};

// High-contrast, clearly-visible styles: solid colored panel, white text/icons,
// a darker left accent bar and a strong shadow so a toast is never easy to miss.
const STYLES = {
  success: { panel: 'bg-emerald-600 border-emerald-700', accent: 'bg-emerald-800', icon: '✓' },
  error: { panel: 'bg-red-600 border-red-700', accent: 'bg-red-800', icon: '!' },
  warning: { panel: 'bg-amber-500 border-amber-600', accent: 'bg-amber-700', icon: '!' },
  info: { panel: 'bg-blue-600 border-blue-700', accent: 'bg-blue-800', icon: 'i' },
};

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const recent = useRef(new Map());

  const dismiss = useCallback((id) => setToasts((ts) => ts.filter((t) => t.id !== id)), []);

  const show = useCallback((input) => {
    const t = typeof input === 'string' ? { message: input } : (input || {});
    const type = STYLES[t.type] ? t.type : 'info';
    const message = (t.message || '').toString().trim();
    if (!message) return;
    // De-duplicate identical toasts fired within a short window.
    const key = `${type}|${message}`;
    const now = Date.now();
    if (now - (recent.current.get(key) || 0) < 1500) return;
    recent.current.set(key, now);

    const id = `${now}-${Math.random().toString(36).slice(2, 7)}`;
    const duration = t.duration ?? 4000;
    setToasts((ts) => [...ts, { id, type, message, title: t.title }].slice(-5));
    if (duration > 0) setTimeout(() => dismiss(id), duration);
  }, [dismiss]);

  // Register with the bus so non-React code (axios) can raise toasts.
  useEffect(() => { toastBus._register(show); return () => toastBus._register(null); }, [show]);

  const api = useMemo(() => ({
    show,
    dismiss,
    success: (m, o) => show({ ...(o || {}), type: 'success', message: m }),
    error: (m, o) => show({ ...(o || {}), type: 'error', message: m }),
    warning: (m, o) => show({ ...(o || {}), type: 'warning', message: m }),
    info: (m, o) => show({ ...(o || {}), type: 'info', message: m }),
  }), [show, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed top-4 right-4 z-[100] flex w-[min(92vw,380px)] flex-col gap-2.5">
        {toasts.map((t) => {
          const s = STYLES[t.type];
          return (
            <div key={t.id}
              role="status" aria-live="polite"
              className={`pointer-events-auto flex items-stretch gap-0 overflow-hidden rounded-xl border ${s.panel} text-white shadow-2xl ring-1 ring-black/10 animate-[fadeIn_.15s_ease-out]`}>
              <span className={`flex w-10 flex-none items-center justify-center ${s.accent} text-base font-extrabold`}>{s.icon}</span>
              <div className="min-w-0 flex-1 px-3 py-3">
                {t.title && <div className="text-[13px] font-bold leading-tight">{t.title}</div>}
                <div className="break-words text-sm font-semibold leading-snug">{t.message}</div>
              </div>
              <button type="button" onClick={() => dismiss(t.id)}
                className="flex-none px-3 text-lg leading-none text-white/80 hover:text-white" aria-label="Close">✕</button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}
