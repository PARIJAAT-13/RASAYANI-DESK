'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatINR, formatIST } from '@rasayani/shared/parser';
import type {
  DeskCategoryLog,
  HashtagRoute,
  HashtagTargetBucket,
} from '@rasayani/shared/types';
import {
  Hash,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { DrawerModal, EmptyState, StatusBadge } from '../ui/Primitives';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useToast } from '../ui/ToastProvider';
import { logAndFormatError } from '@/lib/friendlyError';

const BUCKET_OPTIONS: Array<{ value: HashtagTargetBucket; label: string }> = [
  { value: 'income', label: 'Money · Income' },
  { value: 'expense', label: 'Money · Expenses' },
  { value: 'vendor_payment', label: 'Money · Vendor Payments' },
  { value: 'finance', label: 'Money · General Finance' },
  { value: 'therapy', label: 'Therapy Logs' },
  { value: 'notes', label: 'Clinic Notes' },
  { value: 'reminders', label: 'Reminders' },
  { value: 'custom_log', label: 'Custom Log' },
];

const BUCKET_LABEL: Record<string, string> = Object.fromEntries(
  BUCKET_OPTIONS.map((b) => [b.value, b.label])
);

export default function HashtagRulesPanel() {
  const { pushToast } = useToast();
  const { subscribe } = useLiveSync();
  const [routes, setRoutes] = useState<HashtagRoute[]>([]);
  const [logs, setLogs] = useState<DeskCategoryLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [migrationPending, setMigrationPending] = useState(false);
  const [logFilter, setLogFilter] = useState<string>('all');

  const [addOpen, setAddOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState({
    hashtag: '',
    display_label: '',
    target_bucket: 'custom_log' as HashtagTargetBucket,
    aliases: '',
    requires_amount: false,
    requires_party: false,
    requires_approval: false,
  });

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [rRes, lRes] = await Promise.all([
        fetch('/api/hashtag-routes', { cache: 'no-store' }),
        fetch('/api/desk-logs', { cache: 'no-store' }),
      ]);
      const rJson = (await rRes.json()) as {
        routes?: HashtagRoute[];
        migrationPending?: boolean;
      };
      const lJson = (await lRes.json()) as {
        logs?: DeskCategoryLog[];
        migrationPending?: boolean;
      };
      if (rRes.ok) {
        setRoutes(rJson.routes ?? []);
        setMigrationPending(Boolean(rJson.migrationPending || lJson.migrationPending));
      }
      if (lRes.ok) setLogs(lJson.logs ?? []);
    } catch (err) {
      if (!silent) pushToast(logAndFormatError('hashtag-routes', err), 'error');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [pushToast]);

  const loadAllRef = useRef(loadAll);
  loadAllRef.current = loadAll;

  useEffect(() => {
    void loadAll(false);
    // Only fetch once on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return subscribe(['desk_logs'], () => {
      void loadAllRef.current(true);
    });
  }, [subscribe]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.hashtag.trim()) return;
    setSaving(true);
    try {
      const res = await fetch('/api/hashtag-routes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hashtag: draft.hashtag.trim(),
          display_label:
            draft.display_label.trim() ||
            draft.hashtag.replace(/^#+/, '').trim(),
          target_bucket: draft.target_bucket,
          aliases: draft.aliases
            .split(',')
            .map((a) => a.trim())
            .filter(Boolean),
          requires_amount: draft.requires_amount,
          requires_party: draft.requires_party,
          requires_approval: draft.requires_approval,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        pushToast(logAndFormatError('add-hashtag', json.error), 'error');
        return;
      }
      pushToast(`Added hashtag rule ${draft.hashtag.startsWith('#') ? draft.hashtag : `#${draft.hashtag}`}.`, 'success');
      setDraft({
        hashtag: '',
        display_label: '',
        target_bucket: 'custom_log',
        aliases: '',
        requires_amount: false,
        requires_party: false,
        requires_approval: false,
      });
      setAddOpen(false);
      await loadAll();
    } catch (err) {
      pushToast(logAndFormatError('add-hashtag', err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (route: HashtagRoute) => {
    const res = await fetch(`/api/hashtag-routes/${route.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: !route.is_active }),
    });
    if (!res.ok) {
      pushToast('Could not update hashtag status.', 'error');
      return;
    }
    pushToast(`${route.hashtag} turned ${!route.is_active ? 'ON' : 'OFF'}.`, 'success');
    await loadAll();
  };

  const handleDelete = async (route: HashtagRoute) => {
    const res = await fetch(`/api/hashtag-routes/${route.id}`, { method: 'DELETE' });
    const json = (await res.json()) as { error?: string };
    if (!res.ok) {
      pushToast(logAndFormatError('delete-hashtag', json.error), 'warning');
      return;
    }
    pushToast(`Removed ${route.hashtag}.`, 'info');
    await loadAll();
  };

  const filterTags = useMemo(() => {
    const set = new Set<string>(['all', '#finance', '#vendor', '#therapy', '#notes']);
    routes.forEach((r) => set.add(r.hashtag));
    return Array.from(set);
  }, [routes]);

  const visibleLogs = useMemo(
    () => (logFilter === 'all' ? logs : logs.filter((l) => l.hashtag === logFilter)),
    [logs, logFilter]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 rounded-2xl border border-[#E6ECE9] bg-white p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-base font-bold text-[#0F1F1B]">Hashtag Rules</h3>
          <p className="mt-0.5 text-sm text-[#5B6E68]">
            Choose where each WhatsApp <code className="rounded bg-[#F2F6F4] px-1 font-mono">#hashtag</code> saves automatically.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6ECE9] bg-white px-3.5 py-2 text-xs font-semibold text-[#5B6E68] hover:bg-[#F2F6F4]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0D8A5B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0A734B]"
          >
            <Plus className="h-4 w-4" />
            Add New Hashtag
          </button>
        </div>
      </div>

      {migrationPending && (
        <div className="rounded-xl border border-[#F6D57A] bg-[#FFFBEB] p-4 text-sm text-[#92400E]">
          Run <code>015_update12a_custom_hashtag_router.sql</code> in Supabase SQL Editor to turn on custom hashtag rules.
        </div>
      )}

      {routes.length === 0 && !loading ? (
        <EmptyState
          icon={<Hash className="h-5 w-5" />}
          title="No hashtag rules yet"
          description="Click 'Add New Hashtag' to route messages like #herbs, #vendor, or #therapy."
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {routes.map((r) => (
            <div
              key={r.id}
              className="flex flex-col justify-between gap-3 rounded-2xl border border-[#E6ECE9] bg-white p-4"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-base font-bold text-[#0F3D33]">
                    {r.hashtag}
                  </span>
                  <button
                    type="button"
                    onClick={() => void toggleActive(r)}
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold transition ${
                      r.is_active
                        ? 'bg-[#E7F5EE] text-[#146C43]'
                        : 'bg-[#F1F5F9] text-[#475569]'
                    }`}
                  >
                    {r.is_active ? 'ON' : 'OFF'}
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <StatusBadge tone="teal">
                    {BUCKET_LABEL[r.target_bucket] ?? r.target_bucket}
                  </StatusBadge>
                  {r.requires_amount && <StatusBadge tone="warn">Ask ₹ Amount</StatusBadge>}
                  {r.requires_approval && <StatusBadge tone="note">Needs Owner OK</StatusBadge>}
                </div>
                {r.aliases.length > 0 && (
                  <p className="mt-2 text-xs text-[#849690]">
                    Also matches: <span className="font-mono">{r.aliases.join(', ')}</span>
                  </p>
                )}
              </div>
              {!r.is_system && (
                <div className="flex justify-end border-t border-[#E6ECE9] pt-2">
                  <button
                    type="button"
                    onClick={() => void handleDelete(r)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#B91C1C] hover:underline"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Recent Desk Logs */}
      <div className="rounded-2xl border border-[#E6ECE9] bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-bold text-[#0F1F1B]">Recent Desk Logs</h3>
          <div className="flex flex-wrap gap-1.5">
            {filterTags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => setLogFilter(tag)}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  logFilter === tag
                    ? 'bg-[#0F3D33] text-white'
                    : 'bg-[#F2F6F4] text-[#5B6E68] hover:bg-[#E6ECE9]'
                }`}
              >
                {tag === 'all' ? 'All' : tag}
              </button>
            ))}
          </div>
        </div>

        {visibleLogs.length === 0 ? (
          <p className="py-6 text-center text-sm text-[#5B6E68]">
            No entries logged under this filter yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-[#E6ECE9] text-sm">
              <thead className="bg-[#F2F6F4] text-left text-xs font-semibold text-[#5B6E68]">
                <tr>
                  <th className="px-3 py-2.5">Ref</th>
                  <th className="px-3 py-2.5">Tag</th>
                  <th className="px-3 py-2.5">Details</th>
                  <th className="px-3 py-2.5">Amount</th>
                  <th className="px-3 py-2.5">Saved At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E6ECE9]">
                {visibleLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs font-semibold text-[#0F3D33]">
                      {log.log_ref}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <StatusBadge tone="teal">{log.hashtag}</StatusBadge>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-[#0F1F1B]">{log.title}</div>
                      {log.party_name && (
                        <div className="text-xs text-[#5B6E68]">{log.party_name}</div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 font-bold tabular-nums text-[#0F1F1B]">
                      {log.amount_inr !== null ? formatINR(Number(log.amount_inr)) : '—'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs text-[#849690] tabular-nums">
                      {formatIST(log.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <DrawerModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="Add New Hashtag Rule"
        subtitle="Staff can use this #hashtag in WhatsApp right away."
        maxWidthClass="max-w-md"
      >
        <form onSubmit={(e) => void handleAdd(e)} className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-[#0F1F1B]">
              Hashtag Name
            </label>
            <input
              type="text"
              required
              value={draft.hashtag}
              onChange={(e) => setDraft({ ...draft, hashtag: e.target.value })}
              placeholder="e.g. #herbs or #laundry"
              className="mt-1 w-full rounded-xl border border-[#E6ECE9] px-3.5 py-2.5 font-mono text-sm"
            />
          </div>
          <div>
            <label className="block text-sm font-semibold text-[#0F1F1B]">
              Friendly Label
            </label>
            <input
              type="text"
              value={draft.display_label}
              onChange={(e) => setDraft({ ...draft, display_label: e.target.value })}
              placeholder="e.g. Herb Purchases"
              className="mt-1 w-full rounded-xl border border-[#E6ECE9] px-3.5 py-2.5 text-sm"
            />
          </div>
          <div>
            <label className="block text-sm font-semibold text-[#0F1F1B]">
              Where to Save It
            </label>
            <select
              value={draft.target_bucket}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  target_bucket: e.target.value as HashtagTargetBucket,
                })
              }
              className="mt-1 w-full rounded-xl border border-[#E6ECE9] bg-white px-3.5 py-2.5 text-sm"
            >
              {BUCKET_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2 rounded-xl bg-[#F6F8F7] p-3 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={draft.requires_amount}
                onChange={(e) =>
                  setDraft({ ...draft, requires_amount: e.target.checked })
                }
                className="accent-[#0D8A5B]"
              />
              <span>Ask for ₹ amount if missing?</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={draft.requires_approval}
                onChange={(e) =>
                  setDraft({ ...draft, requires_approval: e.target.checked })
                }
                className="accent-[#0D8A5B]"
              />
              <span>Needs Owner OK before confirming?</span>
            </label>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="w-full rounded-xl bg-[#0D8A5B] py-3 text-sm font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Hashtag Rule'}
          </button>
        </form>
      </DrawerModal>
    </div>
  );
}
