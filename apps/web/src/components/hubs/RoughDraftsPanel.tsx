'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { formatIST } from '@rasayani/shared/parser';
import type {
  DeskRoughDraft,
  HashtagTargetBucket,
} from '@rasayani/shared/types';
import {
  CheckCircle2,
  FileQuestion,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { EmptyState, StatusBadge } from '../ui/Primitives';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useToast } from '../ui/ToastProvider';
import { logAndFormatError } from '@/lib/friendlyError';

const FILE_OPTIONS: Array<{ hashtag: string; bucket: HashtagTargetBucket; label: string }> = [
  { hashtag: '#expense', bucket: 'expense', label: '#expense → Expenses' },
  { hashtag: '#vendor', bucket: 'vendor_payment', label: '#vendor → Vendor Payments' },
  { hashtag: '#income', bucket: 'income', label: '#income → Income' },
  { hashtag: '#finance', bucket: 'finance', label: '#finance → Finance' },
  { hashtag: '#therapy', bucket: 'therapy', label: '#therapy → Therapy Logs' },
  { hashtag: '#notes', bucket: 'notes', label: '#notes → Clinic Notes' },
  { hashtag: '#reminder', bucket: 'reminders', label: '#reminder → Reminders' },
];

export default function RoughDraftsPanel({
  onCountChange,
}: {
  onCountChange?: (count: number) => void;
}) {
  const { pushToast } = useToast();
  const { subscribe, triggerImmediatePulse } = useLiveSync();
  const [drafts, setDrafts] = useState<DeskRoughDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [migrationPending, setMigrationPending] = useState(false);
  const [actingId, setActingId] = useState<string | null>(null);
  const [edits, setEdits] = useState<
    Record<string, { choice: string; party: string; amount: string }>
  >({});

  const loadDrafts = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/rough-drafts', { cache: 'no-store' });
      const json = (await res.json()) as {
        drafts?: DeskRoughDraft[];
        migrationPending?: boolean;
      };
      if (res.ok) {
        const list = json.drafts ?? [];
        setDrafts(list);
        setMigrationPending(Boolean(json.migrationPending));
        onCountChange?.(list.length);
      }
    } catch (err) {
      if (!silent) pushToast(logAndFormatError('rough-drafts', err), 'error');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [onCountChange, pushToast]);

  useEffect(() => {
    void loadDrafts(false);
  }, [loadDrafts]);

  useEffect(() => {
    return subscribe(['drafts'], () => {
      void loadDrafts(true);
    });
  }, [subscribe, loadDrafts]);

  const getEdit = (d: DeskRoughDraft) => {
    if (edits[d.id]) return edits[d.id];
    const defaultTag =
      d.suggested_hashtag ||
      (d.rough_category === 'vendor_payment'
        ? '#vendor'
        : d.rough_category === 'income'
          ? '#income'
          : d.rough_category === 'therapy'
            ? '#therapy'
            : d.rough_category === 'notes'
              ? '#notes'
              : '#expense');
    return {
      choice: defaultTag,
      party: typeof d.extracted_json?.party_name === 'string' ? d.extracted_json.party_name : '',
      amount:
        typeof d.extracted_json?.amount_inr === 'number'
          ? String(d.extracted_json.amount_inr)
          : '',
    };
  };

  const handleFile = async (d: DeskRoughDraft) => {
    const e = getEdit(d);
    const opt = FILE_OPTIONS.find((o) => o.hashtag === e.choice) ?? FILE_OPTIONS[0];
    setActingId(d.id);
    try {
      const res = await fetch(`/api/rough-drafts/${d.id}/file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hashtag: opt.hashtag,
          target_bucket: opt.bucket,
          title: d.raw_text.slice(0, 200),
          party_name: e.party.trim() || null,
          amount_inr: e.amount.trim() ? Number(e.amount) : null,
        }),
      });
      const json = (await res.json()) as { filedRef?: string; error?: string };
      if (!res.ok) {
        pushToast(logAndFormatError('file-draft', json.error), 'error');
        return;
      }
      setDrafts((prev) => prev.filter((item) => item.id !== d.id));
      pushToast(`Filed ${d.draft_ref} → ${opt.hashtag}${json.filedRef ? ` (${json.filedRef})` : ''}.`, 'success');
      triggerImmediatePulse();
      await loadDrafts(true);
    } finally {
      setActingId(null);
    }
  };

  const handleDiscard = async (d: DeskRoughDraft) => {
    setActingId(d.id);
    try {
      const res = await fetch(`/api/rough-drafts/${d.id}/discard`, { method: 'POST' });
      if (res.ok) {
        setDrafts((prev) => prev.filter((item) => item.id !== d.id));
        pushToast(`Discarded ${d.draft_ref}.`, 'info');
        triggerImmediatePulse();
        await loadDrafts(true);
      }
    } finally {
      setActingId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E6ECE9] bg-white p-5">
        <div>
          <h3 className="text-base font-bold text-[#0F1F1B]">
            Rough Drafts ({drafts.length})
          </h3>
          <p className="mt-0.5 text-sm text-[#5B6E68]">
            Unclear or incomplete WhatsApp notes are caught here safely so nothing is ever lost.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadDrafts()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6ECE9] bg-white px-3.5 py-2 text-xs font-semibold text-[#5B6E68] hover:bg-[#F2F6F4]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {migrationPending && (
        <div className="rounded-xl border border-[#F6D57A] bg-[#FFFBEB] p-4 text-sm text-[#92400E]">
          Run <code>016_update12b_smart_followup_rough_drafts.sql</code> in Supabase SQL Editor to turn on Rough Drafts.
        </div>
      )}

      {drafts.length === 0 ? (
        <EmptyState
          icon={<FileQuestion className="h-5 w-5" />}
          title="All rough drafts are filed"
          description="Any unclear message, missing ₹ amount, or blurry photo lands here automatically."
        />
      ) : (
        <div className="space-y-3">
          {drafts.map((d) => {
            const edit = getEdit(d);
            const busy = actingId === d.id;
            return (
              <div
                key={d.id}
                className="rounded-2xl border border-[#F6D57A] bg-[#FFFBEB]/60 p-5 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-[#92400E]">
                      {d.draft_ref}
                    </span>
                    <StatusBadge tone="warn">
                      Rough: {d.rough_category.replace(/_/g, ' ')}
                    </StatusBadge>
                    <StatusBadge tone="neutral">{d.input_modality.replace('_', ' ')}</StatusBadge>
                    {d.sender_name && (
                      <span className="text-xs text-[#5B6E68]">from {d.sender_name}</span>
                    )}
                  </div>
                  <span className="text-xs text-[#849690] tabular-nums">
                    {formatIST(d.created_at)}
                  </span>
                </div>

                <div className="rounded-xl bg-white p-3 text-sm text-[#0F1F1B] ring-1 ring-[#FDE68A]">
                  {d.raw_text}
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
                  <select
                    value={edit.choice}
                    onChange={(e) =>
                      setEdits((prev) => ({
                        ...prev,
                        [d.id]: { ...edit, choice: e.target.value },
                      }))
                    }
                    className="rounded-xl border border-[#E6ECE9] bg-white px-3 py-2 text-xs sm:col-span-2"
                  >
                    {FILE_OPTIONS.map((opt) => (
                      <option key={opt.hashtag} value={opt.hashtag}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    value={edit.amount}
                    onChange={(e) =>
                      setEdits((prev) => ({
                        ...prev,
                        [d.id]: { ...edit, amount: e.target.value },
                      }))
                    }
                    placeholder="Amount ₹"
                    className="rounded-xl border border-[#E6ECE9] bg-white px-3 py-2 text-xs tabular-nums"
                  />
                  <input
                    type="text"
                    value={edit.party}
                    onChange={(e) =>
                      setEdits((prev) => ({
                        ...prev,
                        [d.id]: { ...edit, party: e.target.value },
                      }))
                    }
                    placeholder="Vendor / Name"
                    className="rounded-xl border border-[#E6ECE9] bg-white px-3 py-2 text-xs"
                  />
                </div>

                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDiscard(d)}
                    className="inline-flex items-center gap-1 rounded-xl border border-[#E6ECE9] bg-white px-3.5 py-2 text-xs font-semibold text-[#5B6E68] hover:bg-[#FEE2E2] hover:text-[#B91C1C]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Discard
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleFile(d)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#0D8A5B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    {busy ? 'Filing...' : 'File Now'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
