'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  EMOJI_QUICK_ACTIONS,
  MAIN_TOUCH_MENU_OPTIONS,
} from '@rasayani/shared/touchMenu';
import { Loader2, Send, Smartphone, Sparkles } from 'lucide-react';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useToast } from '../ui/ToastProvider';

interface TouchMenuStatusPayload {
  activeSessionsCount: number;
  lastMenuSentAt: string | null;
  migrationPending?: boolean;
}

export default function WhatsAppTouchRemote({
  compact = false,
}: {
  compact?: boolean;
}) {
  const { pushToast } = useToast();
  const { subscribe, triggerImmediatePulse } = useLiveSync();
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState<TouchMenuStatusPayload>({
    activeSessionsCount: 0,
    lastMenuSentAt: null,
  });

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/gateway/touch-menu', { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as TouchMenuStatusPayload;
      setStatus(json);
    } catch {
      // Non-fatal status check
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    return subscribe(['gateway'], () => {
      void loadStatus();
    });
  }, [subscribe, loadStatus]);

  const sendMenu = async () => {
    setSending(true);
    try {
      const res = await fetch('/api/gateway/touch-menu', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        pushToast(json.error ?? 'Could not send 1-Tap Menu to WhatsApp.', 'error');
        return;
      }
      pushToast(
        '1-Tap Menu queued! It will appear in your clinic WhatsApp group within ~3 seconds.',
        'success'
      );
      triggerImmediatePulse();
      await loadStatus();
    } catch {
      pushToast('Network error while sending WhatsApp menu.', 'error');
    } finally {
      setSending(false);
    }
  };

  if (compact) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D1DDD8] bg-[#F3EFE6] px-3 py-2">
        <div className="flex items-center gap-2 text-[11px] font-semibold text-[#0F3D33]">
          <Smartphone className="h-3.5 w-3.5 text-[#0D8A5B]" />
          <span>Zero-Typing WhatsApp Tap Menu</span>
          {status.activeSessionsCount > 0 && (
            <span className="rounded-full bg-[#E7F5EE] px-1.5 py-0.5 text-[10px] font-bold text-[#146C43] tabular-nums">
              {status.activeSessionsCount} active
            </span>
          )}
        </div>
        <button
          type="button"
          disabled={sending}
          onClick={() => void sendMenu()}
          className="inline-flex items-center gap-1 rounded-lg bg-[#0D8A5B] px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-[#0A734B] disabled:opacity-50"
        >
          {sending ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Send className="h-3 w-3" />
          )}
          Send Tap Menu
        </button>
      </div>
    );
  }

  return (
    <section className="rounded-2xl border border-[#E6ECE9] bg-[#F3EFE6] p-5 sm:p-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-[#BFE6D0] bg-[#E7F5EE] px-2.5 py-0.5 text-[11px] font-bold text-[#146C43]">
            <Sparkles className="h-3 w-3" />
            Zero-Typing Native Polls
          </div>
          <h2 className="text-base font-bold text-[#0F3D33]">
            WhatsApp Tap Menu (Zero-Typing)
          </h2>
          <p className="text-sm text-[#5B6E68]">
            Staff can pin the menu in WhatsApp or reply{' '}
            <code className="rounded bg-white px-1.5 py-0.5 font-mono text-xs font-semibold text-[#0F3D33]">
              menu
            </code>{' '}
            anytime — no #hashtags to memorize.
          </p>
          {status.migrationPending && (
            <p className="pt-1 text-xs font-medium text-[#92400E]">
              Apply <code>021_update16_whatsapp_touch_menu.sql</code> in Supabase to enable live Tap Menus.
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-col items-start gap-1.5 md:items-end">
          <button
            type="button"
            disabled={sending}
            onClick={() => void sendMenu()}
            className="inline-flex items-center gap-2 rounded-xl bg-[#0D8A5B] px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#0A734B] disabled:opacity-50"
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            {sending ? 'Sending...' : 'Send 1-Tap Menu to WhatsApp Group'}
          </button>
          <div className="flex items-center gap-2 text-[11px] text-[#5B6E68]">
            {status.activeSessionsCount > 0 && (
              <span className="rounded-full bg-[#E7F5EE] px-2 py-0.5 font-semibold text-[#146C43] tabular-nums">
                {status.activeSessionsCount} tap session{status.activeSessionsCount === 1 ? '' : 's'} active
              </span>
            )}
            {status.lastMenuSentAt && (
              <span className="tabular-nums">
                Last sent:{' '}
                {new Intl.DateTimeFormat('en-IN', {
                  hour: '2-digit',
                  minute: '2-digit',
                  timeZone: 'Asia/Kolkata',
                }).format(new Date(status.lastMenuSentAt))}{' '}
                IST
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 10 Native Poll Options Preview */}
      <div className="mt-4 flex flex-wrap gap-2">
        {MAIN_TOUCH_MENU_OPTIONS.map((opt) => (
          <span
            key={opt.actionKey}
            className="inline-flex items-center rounded-full border border-[#D1DDD8] bg-white px-3 py-1 text-xs font-medium text-[#0F3D33] shadow-[0_1px_1px_rgba(15,31,27,0.03)]"
          >
            {opt.label}
          </span>
        ))}
      </div>

      {/* 4 Emoji Quick-Actions */}
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[#E0DACD] pt-3 text-xs text-[#0F3D33]">
        <span className="font-bold text-[#0F3D33]">Emoji Quick-Actions:</span>
        {EMOJI_QUICK_ACTIONS.map((ea) => (
          <span key={ea.emoji} className="inline-flex items-center gap-1" title={ea.detail}>
            <span>{ea.emoji}</span>
            <span className="font-medium text-[#475569]">{ea.label}</span>
          </span>
        ))}
      </div>
    </section>
  );
}
