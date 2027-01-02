'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { formatTokenCode } from '@rasayani/shared/clinicSuite';
import type { ClinicQueueToken, QueueTokenStatus, QueueVisitType } from '@rasayani/shared/types';
import {
  CheckCircle2,
  Clock,
  Plus,
  Receipt,
  RefreshCw,
  Stethoscope,
  X,
} from 'lucide-react';
import { StatCard, StatusBadge } from '../ui/Primitives';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useToast } from '../ui/ToastProvider';

const STATUS_META: Record<QueueTokenStatus, { label: string; tone: 'warn' | 'teal' | 'booking' | 'ok' | 'neutral' }> = {
  waiting: { label: 'Waiting', tone: 'warn' },
  with_doctor: { label: 'With Doctor', tone: 'teal' },
  billing: { label: 'Billing', tone: 'booking' },
  done: { label: 'Done', tone: 'ok' },
  skipped: { label: 'Skipped', tone: 'neutral' },
};

export default function FrontDeskQueuePanel() {
  const { pushToast } = useToast();
  const { subscribe, triggerImmediatePulse } = useLiveSync();
  const [tokens, setTokens] = useState<ClinicQueueToken[]>([]);
  const [avgWait, setAvgWait] = useState(0);
  const [loading, setLoading] = useState(true);
  const [migrationPending, setMigrationPending] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [draft, setDraft] = useState({
    patient_name: '',
    patient_phone: '',
    visit_type: 'walk_in' as QueueVisitType,
    resource_name: 'Dr. Hegde (Ayurveda OPD)',
    notes: '',
  });
  const [submitting, setSubmitting] = useState(false);

  const loadQueue = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/clinic/queue', { cache: 'no-store' });
      const json = (await res.json()) as {
        tokens?: ClinicQueueToken[];
        avgWaitMinutes?: number;
        migrationPending?: boolean;
      };
      if (res.ok) {
        setTokens(json.tokens ?? []);
        setAvgWait(json.avgWaitMinutes ?? 0);
        setMigrationPending(Boolean(json.migrationPending));
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadQueue(false);
  }, [loadQueue]);

  useEffect(() => {
    return subscribe(['queue'], () => {
      void loadQueue(true);
    });
  }, [subscribe, loadQueue]);

  const issueToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.patient_name.trim()) return;
    setSubmitting(true);
    try {
      const res = await fetch('/api/clinic/queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      const json = (await res.json()) as { token?: ClinicQueueToken; error?: string };
      if (!res.ok || !json.token) {
        pushToast(json.error ?? 'Failed to issue token.', 'error');
        return;
      }
      pushToast(
        `Issued Token ${formatTokenCode(json.token.token_number)} for ${json.token.patient_name}.`,
        'success'
      );
      setAddOpen(false);
      setDraft({
        patient_name: '',
        patient_phone: '',
        visit_type: 'walk_in',
        resource_name: 'Dr. Hegde (Ayurveda OPD)',
        notes: '',
      });
      await loadQueue();
    } finally {
      setSubmitting(false);
    }
  };

  const advance = async (id: string, nextStatus: QueueTokenStatus) => {
    // Optimistic 0ms status transition
    setTokens((prev) =>
      prev.map((t) => (t.id === id ? { ...t, status: nextStatus } : t))
    );
    const res = await fetch(`/api/clinic/queue/${id}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: nextStatus, send_wa: true }),
    });
    if (!res.ok) {
      pushToast('Failed to update token status.', 'error');
      await loadQueue(true);
      return;
    }
    pushToast(
      nextStatus === 'done'
        ? 'Completed & WhatsApp thank-you/receipt queued.'
        : `Token moved to ${STATUS_META[nextStatus].label}.`,
      'success'
    );
    triggerImmediatePulse();
    await loadQueue(true);
  };

  const waitingCount = tokens.filter((t) => t.status === 'waiting').length;
  const inRoomCount = tokens.filter((t) => t.status === 'with_doctor').length;
  const billingCount = tokens.filter((t) => t.status === 'billing').length;
  const doneCount = tokens.filter((t) => t.status === 'done').length;

  return (
    <div className="space-y-5">
      {migrationPending && (
        <div className="rounded-xl border border-[#F6D57A] bg-[#FEF3C7] px-4 py-2.5 text-xs text-[#92400E]">
          Apply <code>supabase/migrations/014_update10_clinic_ops_growth_suite.sql</code> in Supabase to enable live front-desk tokens.
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Waiting" value={waitingCount} tone="amber" />
        <StatCard label="With Doctor" value={inRoomCount} tone="teal" />
        <StatCard label="Billing / Done" value={`${billingCount} / ${doneCount}`} tone="emerald" />
        <StatCard
          label="Avg Wait Time"
          value={`${avgWait} min`}
          icon={<Clock className="h-4 w-4 text-[#0D8A5B]" />}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setAddOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#0D8A5B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0A734B]"
        >
          <Plus className="h-3.5 w-3.5" />
          Walk-In Token
        </button>
        <button
          type="button"
          onClick={() => void loadQueue()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6ECE9] bg-white px-3 py-1.5 text-xs font-semibold text-[#5B6E68]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      <div className="divide-y divide-[#E6ECE9] rounded-xl border border-[#E6ECE9] bg-white">
        {tokens.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#5B6E68]">
            No tokens issued today (IST). Click <strong>Walk-In Token</strong> or send <code>/token Name</code> in WhatsApp!
          </div>
        ) : (
          tokens.map((t) => {
            const meta = STATUS_META[t.status];
            return (
              <div
                key={t.id}
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#0F3D33] font-mono text-sm font-bold text-white tabular-nums">
                    {formatTokenCode(t.token_number)}
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-[#0F1F1B]">
                        {t.patient_name}
                      </span>
                      <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#5B6E68]">
                      {t.resource_name} · {t.visit_type.replace('_', ' ')}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {t.status === 'waiting' && (
                    <button
                      type="button"
                      onClick={() => void advance(t.id, 'with_doctor')}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#0F766E] px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      <Stethoscope className="h-3.5 w-3.5" />
                      Call In
                    </button>
                  )}
                  {t.status === 'with_doctor' && (
                    <button
                      type="button"
                      onClick={() => void advance(t.id, 'billing')}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#B45309] px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      <Receipt className="h-3.5 w-3.5" />
                      Move to Billing
                    </button>
                  )}
                  {(t.status === 'billing' || t.status === 'with_doctor') && (
                    <button
                      type="button"
                      onClick={() => void advance(t.id, 'done')}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#0D8A5B] px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Complete &amp; Send Receipt
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {addOpen && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center bg-[#0F1F1B]/40 p-4"
          onClick={() => setAddOpen(false)}
        >
          <form
            onSubmit={(e) => void issueToken(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-[#E6ECE9] bg-white p-5 shadow-2xl space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0F1F1B]">Issue Walk-In Token</h3>
              <button type="button" onClick={() => setAddOpen(false)}>
                <X className="h-4 w-4 text-[#849690]" />
              </button>
            </div>
            <input
              type="text"
              required
              placeholder="Patient name"
              value={draft.patient_name}
              onChange={(e) => setDraft({ ...draft, patient_name: e.target.value })}
              className="w-full rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs"
            />
            <input
              type="text"
              placeholder="WhatsApp phone (optional for live queue alerts)"
              value={draft.patient_phone}
              onChange={(e) => setDraft({ ...draft, patient_phone: e.target.value })}
              className="w-full rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs tabular-nums"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={draft.visit_type}
                onChange={(e) =>
                  setDraft({ ...draft, visit_type: e.target.value as QueueVisitType })
                }
                className="rounded-lg border border-[#E6ECE9] bg-white px-2.5 py-2 text-xs"
              >
                <option value="walk_in">Walk-In</option>
                <option value="consultation">Consultation</option>
                <option value="panchakarma">Panchakarma</option>
                <option value="followup">Follow-Up</option>
              </select>
              <input
                type="text"
                value={draft.resource_name}
                onChange={(e) => setDraft({ ...draft, resource_name: e.target.value })}
                placeholder="Doctor / Room"
                className="rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="rounded-lg border border-[#E6ECE9] px-3 py-1.5 text-xs font-semibold text-[#5B6E68]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-[#0D8A5B] px-4 py-1.5 text-xs font-semibold text-white"
              >
                {submitting ? 'Issuing...' : 'Issue Token'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
