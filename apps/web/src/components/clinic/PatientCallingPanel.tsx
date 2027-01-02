'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { CallTaskOutcome, PatientCallTask } from '@rasayani/shared/types';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Phone,
  PhoneMissed,
  RefreshCw,
} from 'lucide-react';
import { StatusBadge } from '../ui/Primitives';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useToast } from '../ui/ToastProvider';

export default function PatientCallingPanel() {
  const { pushToast } = useToast();
  const { subscribe } = useLiveSync();
  const [tasks, setTasks] = useState<Array<PatientCallTask & { missed_count?: number; latest_at?: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [migrationPending, setMigrationPending] = useState(false);
  const [noteById, setNoteById] = useState<Record<string, string>>({});
  const [webhookOpen, setWebhookOpen] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('/api/clinic/calls/missed-webhook');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setWebhookUrl(`${window.location.origin}/api/clinic/calls/missed-webhook`);
    }
  }, []);

  const loadCalls = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/clinic/calls', { cache: 'no-store' });
      const json = (await res.json()) as {
        tasks?: PatientCallTask[];
        migrationPending?: boolean;
      };
      if (res.ok) {
        setTasks(json.tasks ?? []);
        setMigrationPending(Boolean(json.migrationPending));
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCalls(false);
  }, [loadCalls]);

  useEffect(() => {
    return subscribe(['calls'], () => {
      void loadCalls(true);
    });
  }, [subscribe, loadCalls]);

  const logOutcome = async (id: string, outcome: CallTaskOutcome) => {
    const res = await fetch(`/api/clinic/calls/${id}/outcome`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        outcome,
        outcome_notes: noteById[id]?.trim() || null,
      }),
    });
    if (!res.ok) {
      pushToast('Could not log call outcome.', 'error');
      return;
    }
    pushToast(
      outcome === 'callback'
        ? 'Logged Callback — follow-up scheduled in 2h.'
        : `Call marked "${outcome.replace('_', ' ')}".`,
      'success'
    );
    await loadCalls();
  };

  return (
    <div className="space-y-5">
      {migrationPending && (
        <div className="rounded-xl border border-[#F6D57A] bg-[#FEF3C7] px-4 py-2.5 text-xs text-[#92400E]">
          Apply <code>supabase/migrations/014_update10_clinic_ops_growth_suite.sql</code> in Supabase to enable the Daily Call Queue.
        </div>
      )}

      {/* Collapsible Missed-Call 5s Auto-Reply Webhook Setup */}
      <div className="rounded-xl border border-[#E6ECE9] bg-white overflow-hidden">
        <button
          type="button"
          onClick={() => setWebhookOpen((v) => !v)}
          className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-bold text-[#0F3D33] hover:bg-[#F2F6F4]"
        >
          <span className="inline-flex items-center gap-2">
            <PhoneMissed className="h-4 w-4 text-[#B91C1C]" />
            Missed-Call → 5-Second WhatsApp Auto-Reply (Auto-Connect Link)
          </span>
          {webhookOpen ? (
            <ChevronUp className="h-4 w-4" />
          ) : (
            <ChevronDown className="h-4 w-4" />
          )}
        </button>
        {webhookOpen && (
          <div className="border-t border-[#E6ECE9] bg-[#F6F8F7] p-4 space-y-2 text-xs">
            <p className="text-[#5B6E68]">
              Point Android MacroDroid / Exotel / MyOperator missed-call trigger to this URL to automatically create a Priority-1 callback task and send a WhatsApp apology reply within ~5 seconds.
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 truncate rounded-lg bg-[#0F1F1B] px-3 py-2 font-mono text-[11px] text-[#C7DFD7]">
                {webhookUrl}
              </code>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(webhookUrl);
                  pushToast('Copied Missed-Call Webhook URL.', 'success');
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-[#0D8A5B] px-3 py-2 font-semibold text-white"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-[#0F1F1B]">
          Prioritized Daily Call Queue ({tasks.filter((t) => t.status === 'pending').length} pending)
        </h3>
        <button
          type="button"
          onClick={() => void loadCalls()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6ECE9] bg-white px-3 py-1.5 text-xs font-semibold text-[#5B6E68]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      <div className="divide-y divide-[#E6ECE9] rounded-xl border border-[#E6ECE9] bg-white">
        {tasks.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#5B6E68]">
            Zero pending patient calls! Missed calls and unconfirmed appointments automatically appear here.
          </div>
        ) : (
          tasks.map((t) => (
            <div key={t.id} className="p-4 space-y-2.5">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-[#0F1F1B]">
                      {t.patient_name}
                    </span>
                    <StatusBadge
                      tone={
                        t.reason === 'missed_call'
                          ? 'err'
                          : t.reason === 'unconfirmed_appt'
                            ? 'warn'
                            : 'teal'
                      }
                    >
                      {t.reason === 'missed_call' && (t.missed_count ?? 1) > 1
                        ? `Missed ×${t.missed_count}`
                        : t.reason.replace('_', ' ')}
                    </StatusBadge>
                    {t.outcome && (
                      <StatusBadge tone="ok">{t.outcome.replace('_', ' ')}</StatusBadge>
                    )}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-[#5B6E68] tabular-nums">
                    +{t.patient_phone}
                    {t.latest_at && (
                      <span className="ml-2 font-sans text-[#849690]">
                        · Last:{' '}
                        {new Intl.DateTimeFormat('en-IN', {
                          hour: '2-digit',
                          minute: '2-digit',
                          day: 'numeric',
                          month: 'short',
                          timeZone: 'Asia/Kolkata',
                        }).format(new Date(t.latest_at))}
                      </span>
                    )}
                  </div>
                </div>

                <a
                  href={`tel:+${t.patient_phone}`}
                  className="inline-flex items-center gap-1.5 self-start rounded-xl bg-[#0D8A5B] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#0A734B]"
                >
                  <Phone className="h-3.5 w-3.5" />
                  1-Click Call
                </a>
              </div>

              {t.status === 'pending' && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={noteById[t.id] ?? ''}
                    onChange={(e) =>
                      setNoteById((prev) => ({ ...prev, [t.id]: e.target.value }))
                    }
                    placeholder="Quick call note (optional)..."
                    className="flex-1 min-w-[180px] rounded-lg border border-[#E6ECE9] bg-[#F6F8F7] px-2.5 py-1.5 text-xs"
                  />
                  {(
                    [
                      ['answered', 'Answered'],
                      ['no_answer', 'No Answer'],
                      ['callback', 'Callback'],
                      ['booked', 'Booked'],
                    ] as Array<[CallTaskOutcome, string]>
                  ).map(([code, lbl]) => (
                    <button
                      key={code}
                      type="button"
                      onClick={() => void logOutcome(t.id, code)}
                      className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
                        code === 'booked'
                          ? 'bg-[#0F3D33] text-white'
                          : code === 'callback'
                            ? 'bg-[#FEF3C7] text-[#92400E] border border-[#F6D57A]'
                            : 'border border-[#E6ECE9] bg-white text-[#5B6E68] hover:bg-[#F2F6F4]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
