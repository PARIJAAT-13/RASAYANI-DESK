'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { EMOJI_QUICK_ACTIONS } from '@rasayani/shared/touchMenu';
import { ChevronRight, Loader2, Send, Smartphone, Sparkles } from 'lucide-react';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useToast } from '../ui/ToastProvider';

interface TouchMenuStatusPayload {
  activeSessionsCount: number;
  lastMenuSentAt: string | null;
  migrationPending?: boolean;
}

interface PreviewSubButton {
  id: string;
  label: string;
  level3Hint: string;
}

interface PreviewCategory {
  id: string;
  label: string;
  subButtons: PreviewSubButton[];
}

const CASCADING_PREVIEW: readonly PreviewCategory[] = [
  {
    id: 'btn:cat:queue',
    label: '🎫 Clinic Queue',
    subButtons: [
      {
        id: 'btn:act:token',
        label: '➕ New Walk-In Token',
        level3Hint: 'Prompts for patient name/reason → ❌ Cancel · ⬅️ Back, then 📢 Call In Now · ➕ Add Another · 🏠 Main Menu.',
      },
      {
        id: 'btn:act:next',
        label: '📢 Call Next Patient',
        level3Hint: 'Calls next waiting patient immediately → returns contextual follow-up buttons.',
      },
      {
        id: 'btn:nav:home',
        label: '⬅️ Main Menu',
        level3Hint: 'Returns to the 4 Level-1 category buttons.',
      },
    ],
  },
  {
    id: 'btn:cat:money',
    label: '💰 Money & Bills',
    subButtons: [
      {
        id: 'btn:act:expense',
        label: '💸 Log Expense',
        level3Hint: 'Accepts text, bill photo, or voice → ❌ Cancel · ⬅️ Back, then ➕ Log Another · 📊 Today Summary.',
      },
      {
        id: 'btn:act:income',
        label: '💰 Log Income',
        level3Hint: 'Accepts amount, UPI screenshot, or voice → ❌ Cancel · ⬅️ Back, then ➕ Log Another · 📊 Today Summary.',
      },
      {
        id: 'btn:act:therapy',
        label: '🌿 Log Therapy',
        level3Hint: 'Accepts patient + therapy or voice → ❌ Cancel · ⬅️ Back, then ➕ Log Another · 📊 Today Summary.',
      },
      {
        id: 'btn:nav:home',
        label: '⬅️ Main Menu',
        level3Hint: 'Returns to the 4 Level-1 category buttons.',
      },
    ],
  },
  {
    id: 'btn:cat:notes',
    label: '📋 Notes & Reminders',
    subButtons: [
      {
        id: 'btn:act:reminder',
        label: '⏰ Set Reminder',
        level3Hint: 'Accepts time + task or voice → ❌ Cancel · ⬅️ Back, then ⏰ Add Another · 🏠 Main Menu.',
      },
      {
        id: 'btn:act:notes',
        label: '📝 Quick Note',
        level3Hint: 'Saves note, photo, or voice note → ❌ Cancel · ⬅️ Back, then contextual follow-ups.',
      },
      {
        id: 'btn:cat:tags',
        label: '🏷️ My Hashtags',
        level3Hint: 'Opens live clinic hashtags with Next ➡️ pagination & ➕ Add New Tag.',
      },
      {
        id: 'btn:nav:home',
        label: '⬅️ Main Menu',
        level3Hint: 'Returns to the 4 Level-1 category buttons.',
      },
    ],
  },
  {
    id: 'btn:cat:calls',
    label: '📞 Calls & Summary',
    subButtons: [
      {
        id: 'btn:act:missed',
        label: '📞 Log Missed Call',
        level3Hint: 'Prompts for phone number & optional name → ❌ Cancel · ⬅️ Back.',
      },
      {
        id: 'btn:act:summary',
        label: '📊 Today Summary',
        level3Hint: 'Sends today’s clinic summary immediately with 🏠 Main Menu.',
      },
      {
        id: 'btn:nav:home',
        label: '⬅️ Main Menu',
        level3Hint: 'Returns to the 4 Level-1 category buttons.',
      },
    ],
  },
] as const;

export default function WhatsAppTouchRemote({
  compact = false,
}: {
  compact?: boolean;
}) {
  const { pushToast } = useToast();
  const { subscribe, triggerImmediatePulse } = useLiveSync();
  const [sending, setSending] = useState(false);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('btn:cat:queue');
  const [status, setStatus] = useState<TouchMenuStatusPayload>({
    activeSessionsCount: 0,
    lastMenuSentAt: null,
  });

  const activeCategory =
    CASCADING_PREVIEW.find((c) => c.id === selectedCategoryId) ?? CASCADING_PREVIEW[0];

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
        pushToast(
          json.error ?? 'Could not send Interactive Button Menu to WhatsApp.',
          'error'
        );
        return;
      }
      pushToast(
        'Interactive Button Menu queued! It will appear in your clinic WhatsApp group within ~3 seconds.',
        'success'
      );
      triggerImmediatePulse();
      await loadStatus();
    } catch {
      pushToast('Network error while sending WhatsApp button menu.', 'error');
    } finally {
      setSending(false);
    }
  };

  if (compact) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D1DDD8] bg-[#F3EFE6] px-3 py-2">
        <div className="flex items-center gap-2 text-[11px] font-semibold text-[#0F3D33]">
          <Smartphone className="h-3.5 w-3.5 text-[#0D8A5B]" />
          <span>Zero-Typing Interactive Buttons</span>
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
          {sending ? 'Sending...' : 'Send Button Menu'}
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
            Zero-Typing Interactive Buttons
          </div>
          <h2 className="text-base font-bold text-[#0F3D33]">
            WhatsApp Interactive Button Menu
          </h2>
          <p className="text-sm text-[#5B6E68]">
            Staff can tap buttons directly in WhatsApp or reply{' '}
            <code className="rounded bg-white px-1.5 py-0.5 font-mono text-xs font-semibold text-[#0F3D33]">
              menu
            </code>{' '}
            anytime — no #hashtags to memorize.
          </p>
          {status.migrationPending && (
            <p className="pt-1 text-xs font-medium text-[#92400E]">
              Apply <code>021_update16_whatsapp_touch_menu.sql</code> in Supabase to enable live Interactive Button Menus.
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
            {sending ? 'Sending...' : 'Send Interactive Button Menu to WhatsApp'}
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

      {/* 3-Level Cascading Contextual Menu Preview */}
      <div className="mt-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-[#5B6E68]">
          <span>
            Level 1 Categories → Only related Level 2 sub-buttons appear on tap
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-[#D1DDD8] bg-white px-2 py-0.5 text-[10px] font-bold text-[#0F3D33]">
            3-Level Cascading Flow
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {CASCADING_PREVIEW.map((cat) => {
            const isSelected = cat.id === selectedCategoryId;
            return (
              <div
                key={cat.id}
                onMouseEnter={() => setSelectedCategoryId(cat.id)}
                className={`flex flex-col rounded-xl border bg-white p-2.5 transition ${
                  isSelected
                    ? 'border-[#0D8A5B] shadow-[0_2px_8px_rgba(13,138,91,0.12)]'
                    : 'border-[#D1DDD8] hover:border-[#8AB8A6]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedCategoryId(cat.id)}
                  aria-pressed={isSelected}
                  className={`flex w-full items-center justify-between gap-1.5 rounded-lg px-2.5 py-2 text-left text-xs font-bold transition ${
                    isSelected
                      ? 'bg-[#0F3D33] text-white'
                      : 'bg-[#F3EFE6] text-[#0F3D33] hover:bg-[#E7F5EE]'
                  }`}
                >
                  <span className="truncate">{cat.label}</span>
                  <ChevronRight
                    className={`h-3.5 w-3.5 shrink-0 transition-transform ${
                      isSelected ? 'rotate-90 text-[#A7F3D0]' : 'text-[#5B6E68]'
                    }`}
                  />
                </button>

                <div className="mt-2 flex flex-col gap-1 border-t border-dashed border-[#E0DACD] pt-2">
                  {cat.subButtons.map((sub) => (
                    <span
                      key={`${cat.id}-${sub.id}`}
                      title={sub.level3Hint}
                      className={`inline-flex items-center rounded-lg border px-2 py-1 text-[11px] font-medium ${
                        sub.id === 'btn:nav:home'
                          ? 'border-[#E6ECE9] bg-[#F8FAF9] text-[#5B6E68]'
                          : 'border-[#D1DDD8] bg-white text-[#0F3D33]'
                      }`}
                    >
                      {sub.label}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        {/* Selected Category Level-3 Contextual Hint */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-[#D1DDD8] bg-white/80 px-3 py-2 text-[11px] text-[#475569]">
          <span className="font-bold text-[#0F3D33]">
            Level 3 ({activeCategory.label}):
          </span>
          <span>
            {activeCategory.subButtons
              .filter((sub) => sub.id !== 'btn:nav:home')
              .map((sub) => `${sub.label} → ${sub.level3Hint.replace(/\.$/, '')}`)
              .join('  •  ')}
          </span>
        </div>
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
