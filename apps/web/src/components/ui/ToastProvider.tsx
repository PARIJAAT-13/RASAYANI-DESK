'use client';

import React, { createContext, useCallback, useContext, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';

export type ToastTone = 'success' | 'warning' | 'error' | 'info';

interface ToastItem {
  id: string;
  tone: ToastTone;
  message: string;
}

interface ToastContextValue {
  pushToast: (message: string, tone?: ToastTone) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const TONE_STYLE: Record<
  ToastTone,
  { wrap: string; icon: React.ReactNode }
> = {
  success: {
    wrap: 'border-[#B6E2C8] bg-[#E7F5EE] text-[#146C43]',
    icon: <CheckCircle2 className="h-4 w-4 shrink-0 text-[#0D8A5B]" />,
  },
  warning: {
    wrap: 'border-[#F2D27A] bg-[#FEF3C7] text-[#92400E]',
    icon: <AlertTriangle className="h-4 w-4 shrink-0 text-[#B45309]" />,
  },
  error: {
    wrap: 'border-[#F5B7B7] bg-[#FEE2E2] text-[#B91C1C]',
    icon: <XCircle className="h-4 w-4 shrink-0 text-[#B91C1C]" />,
  },
  info: {
    wrap: 'border-[#D1DDD8] bg-white text-[#0F1F1B]',
    icon: <Info className="h-4 w-4 shrink-0 text-[#0F766E]" />,
  },
};

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (message: string, tone: ToastTone = 'success') => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, tone, message }]);
      setTimeout(() => dismiss(id), 4200);
    },
    [dismiss]
  );

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed bottom-4 right-4 z-[90] flex w-full max-w-sm flex-col gap-2 px-4 sm:px-0"
      >
        {toasts.map((t) => {
          const style = TONE_STYLE[t.tone];
          return (
            <div
              key={t.id}
              className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-lg transition-all ${style.wrap}`}
            >
              {style.icon}
              <span className="flex-1 leading-snug">{t.message}</span>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                className="rounded p-0.5 opacity-60 hover:opacity-100"
                aria-label="Dismiss notification"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return {
      pushToast: () => {
        // Fallback when rendered outside ToastProvider
      },
    };
  }
  return ctx;
}
