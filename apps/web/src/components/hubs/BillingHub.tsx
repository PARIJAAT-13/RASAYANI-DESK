'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  formatINR,
  formatIST,
  getISTDateString,
  isExpenseRecord,
  isIncomeRecord,
} from '@rasayani/shared/parser';
import { findDuplicateLedgerRecord } from '@rasayani/shared/uxHelpers';
import type {
  AIReviewQueueItem,
  AuditLog,
  DigestJobType,
  DigestRun,
  DigestRunStatus,
  DigestSchedule,
  LedgerRecord,
  RecordStatus,
  RecurringBill,
} from '@rasayani/shared/types';
import {
  AlertTriangle,
  Ban,
  BellRing,
  Bot,
  CalendarClock,
  CheckCircle2,
  Clock,
  Eye,
  IndianRupee,
  Mic,
  Package,
  Receipt,
  Save,
  Search,
  XCircle,
} from 'lucide-react';
import {
  EmptyState,
  SectionHeader,
  StatCard,
  StatusBadge,
  SubTabBar,
  type BadgeTone,
} from '../ui/Primitives';

import { useLiveSync } from '../ui/LiveSyncProvider';
import { useUiMode } from '../ui/UiModeProvider';

export type BillingSubTab = 'approvals' | 'cashflow' | 'bills' | 'review_queue' | 'digests';

const RECORD_STATUS_TONE: Record<RecordStatus, BadgeTone> = {
  open: 'warn',
  paid: 'ok',
  done: 'teal',
  escalated: 'err',
  void: 'neutral',
  draft_pending_approval: 'note',
};

const DIGEST_RUN_TONE: Record<DigestRunStatus, BadgeTone> = {
  sent: 'ok',
  skipped_empty: 'neutral',
  failed: 'err',
  preview: 'teal',
};

interface BillingHubProps {
  initialSubTab?: BillingSubTab;
  initialSearch?: string;
  records: LedgerRecord[];
  audits: AuditLog[];
  reviewQueue: AIReviewQueueItem[];
  updatingId: string | null;
  onApproveDraft: (id: string) => Promise<void>;
  onStatusChange: (id: string, status: 'paid' | 'done' | 'void') => Promise<void>;
  onReviewAction: (id: string, action: 'approve' | 'dismiss') => Promise<void>;
  schedule: DigestSchedule;
  setSchedule: React.Dispatch<React.SetStateAction<DigestSchedule>>;
  savingSchedule: boolean;
  onSaveSchedule: (e: React.FormEvent) => Promise<void>;
  previewLoading: DigestJobType | null;
  previewResult: { jobType: DigestJobType; itemsCount: number; summaryText: string } | null;
  onPreviewDigest: (jobType: DigestJobType) => Promise<void>;
  digestRuns: DigestRun[];
}

export default function BillingHub({
  initialSubTab = 'approvals',
  initialSearch = '',
  records,
  audits,
  reviewQueue,
  updatingId,
  onApproveDraft,
  onStatusChange,
  onReviewAction,
  schedule,
  setSchedule,
  savingSchedule,
  onSaveSchedule,
  previewLoading,
  previewResult,
  onPreviewDigest,
  digestRuns,
}: BillingHubProps) {
  const { isAdmin } = useUiMode();
  const { subscribe } = useLiveSync();
  const [subTab, setSubTab] = useState<BillingSubTab>(initialSubTab);
  const [statusFilter, setStatusFilter] = useState<'all' | RecordStatus>(
    initialSubTab === 'approvals' ? 'draft_pending_approval' : 'all'
  );
  const [searchQuery, setSearchQuery] = useState(initialSearch);
  const [cashflowPeriod, setCashflowPeriod] = useState<'day' | 'week' | 'month'>('day');
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  // Recurring Bills from Super-Assistant API
  const [bills, setBills] = useState<RecurringBill[]>([]);
  const [currentMonthIst, setCurrentMonthIst] = useState('');
  const [loadingBills, setLoadingBills] = useState(false);

  useEffect(() => {
    setSubTab(initialSubTab);
    if (initialSubTab === 'approvals') setStatusFilter('draft_pending_approval');
    else if (initialSubTab === 'cashflow') setStatusFilter('all');
  }, [initialSubTab]);

  useEffect(() => {
    if (initialSearch) {
      setSearchQuery(initialSearch);
      setSubTab('cashflow');
      setStatusFilter('all');
    }
  }, [initialSearch]);

  const loadBills = useCallback(async () => {
    setLoadingBills(true);
    try {
      const res = await fetch('/api/assistant/overview', { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as {
        bills?: RecurringBill[];
        currentMonthIst?: string;
      };
      setBills(json.bills ?? []);
      setCurrentMonthIst(json.currentMonthIst ?? '');
    } finally {
      setLoadingBills(false);
    }
  }, []);

  useEffect(() => {
    if (subTab === 'bills') void loadBills();
  }, [subTab, loadBills]);

  useEffect(() => {
    return subscribe(['ledger', 'desk_logs'], () => {
      if (subTab === 'bills') void loadBills();
    });
  }, [subscribe, subTab, loadBills]);

  const markBillPaid = async (id: string) => {
    const res = await fetch('/api/assistant/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'mark_bill_paid', id }),
    });
    if (res.ok) await loadBills();
  };

  const stats = useMemo(() => {
    let paidTotal = 0;
    let expenseTotal = 0;
    let openDueTotal = 0;
    let bookingsCount = 0;
    let attentionCount = 0;
    let draftCount = 0;
    let draftTotal = 0;

    for (const r of records) {
      if (r.status === 'void') continue;
      const amt = r.amount_inr ?? 0;
      if (r.status === 'draft_pending_approval') {
        draftCount += 1;
        draftTotal += amt;
        continue;
      }
      if (isExpenseRecord(r)) {
        expenseTotal += amt;
      } else if (isIncomeRecord(r)) {
        paidTotal += amt;
      } else if (r.record_type === 'due' && r.status === 'open') {
        openDueTotal += amt;
      }
      if (r.record_type === 'booking' && r.status === 'open') bookingsCount += 1;
      if (r.status === 'escalated' || (r.record_type === 'stock' && r.status === 'open')) {
        attentionCount += 1;
      }
    }
    return {
      paidTotal,
      expenseTotal,
      netTotal: paidTotal - expenseTotal,
      openDueTotal,
      bookingsCount,
      attentionCount,
      draftCount,
      draftTotal,
    };
  }, [records]);

  const cashflowBuckets = useMemo(() => {
    const map = new Map<
      string,
      { key: string; label: string; moneyIn: number; moneyOut: number; count: number }
    >();

    for (const r of records) {
      if (r.status === 'void' || r.status === 'draft_pending_approval') continue;
      if (!isExpenseRecord(r) && !isIncomeRecord(r)) continue;
      const d = new Date(r.created_at);
      if (Number.isNaN(d.getTime())) continue;
      const dayIst = getISTDateString(d);

      let key = dayIst;
      let label = dayIst;
      if (cashflowPeriod === 'month') {
        key = dayIst.slice(0, 7);
        label = new Intl.DateTimeFormat('en-IN', {
          month: 'short',
          year: 'numeric',
          timeZone: 'Asia/Kolkata',
        }).format(d);
      } else if (cashflowPeriod === 'week') {
        const [yy, mm, dd] = dayIst.split('-').map(Number);
        const tmp = new Date(Date.UTC(yy, mm - 1, dd));
        const dow = tmp.getUTCDay();
        const mondayOffset = dow === 0 ? -6 : 1 - dow;
        tmp.setUTCDate(tmp.getUTCDate() + mondayOffset);
        const wkStart = tmp.toISOString().slice(0, 10);
        key = wkStart;
        label = `Week of ${wkStart}`;
      } else {
        label = new Intl.DateTimeFormat('en-IN', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          timeZone: 'Asia/Kolkata',
        }).format(d);
      }

      const prev = map.get(key) ?? { key, label, moneyIn: 0, moneyOut: 0, count: 0 };
      const amt = r.amount_inr ?? 0;
      if (isExpenseRecord(r)) prev.moneyOut += amt;
      else prev.moneyIn += amt;
      prev.count += 1;
      map.set(key, prev);
    }

    return Array.from(map.values()).sort((a, b) => b.key.localeCompare(a.key));
  }, [records, cashflowPeriod]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return records.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (!q) return true;
      return (
        r.short_code.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q) ||
        (r.party_name?.toLowerCase().includes(q) ?? false) ||
        (r.utr_or_ref?.toLowerCase().includes(q) ?? false) ||
        r.record_type.toLowerCase().includes(q)
      );
    });
  }, [records, statusFilter, searchQuery]);

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-7xl space-y-5">
        <SectionHeader
          title="Money"
          subtitle="Approve payments waiting for your OK, track daily clinic cashflow in ₹, and keep up with monthly bills."
          badge={
            stats.draftCount > 0 ? (
              <StatusBadge tone="warn">
                {stats.draftCount} Needs Your OK
              </StatusBadge>
            ) : (
              <StatusBadge tone="ok">All Approved</StatusBadge>
            )
          }
        />

        <SubTabBar<BillingSubTab>
          active={subTab}
          onChange={(next) => {
            setSubTab(next);
            if (next === 'approvals') setStatusFilter('draft_pending_approval');
            else if (next === 'cashflow') setStatusFilter('all');
          }}
          items={[
            {
              id: 'approvals',
              label: 'Needs Approval',
              icon: <CheckCircle2 className="h-3.5 w-3.5" />,
              badge: stats.draftCount,
              badgeTone: 'amber',
            },
            {
              id: 'cashflow',
              label: 'Cashflow',
              icon: <IndianRupee className="h-3.5 w-3.5" />,
            },
            {
              id: 'bills',
              label: 'Expenses & Bills',
              icon: <Receipt className="h-3.5 w-3.5" />,
            },
            ...(isAdmin
              ? [
                  {
                    id: 'review_queue' as const,
                    label: 'Unsure AI Entries',
                    icon: <Bot className="h-3.5 w-3.5" />,
                    badge: reviewQueue.length,
                    badgeTone: 'amber' as const,
                  },
                  {
                    id: 'digests' as const,
                    label: 'Daily Summary Times',
                    icon: <BellRing className="h-3.5 w-3.5" />,
                  },
                ]
              : []),
          ]}
        />

        {(subTab === 'approvals' || subTab === 'cashflow') && (
          <div className="space-y-5">
            {/* P&L KPI Cards */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard
                label="Collected (Income)"
                value={formatINR(stats.paidTotal)}
                sublabel="Incoming payments only (expenses excluded)"
                icon={<IndianRupee className="h-4 w-4 text-[#0D8A5B]" />}
                tone="emerald"
              />
              <StatCard
                label="Expenses (Paid Out)"
                value={formatINR(stats.expenseTotal)}
                sublabel={`Net Cashflow: ${formatINR(stats.netTotal)}`}
                icon={<IndianRupee className="h-4 w-4 text-[#B91C1C]" />}
                tone={stats.expenseTotal > 0 ? 'rose' : 'default'}
              />
              <StatCard
                label="Open Dues"
                value={formatINR(stats.openDueTotal)}
                sublabel="Pending patient & vendor dues"
                icon={<Clock className="h-4 w-4 text-[#92400E]" />}
                tone="amber"
              />
              <StatCard
                label="Net Today / Total"
                value={formatINR(stats.netTotal)}
                sublabel="Collection minus Expenses"
                icon={<IndianRupee className="h-4 w-4 text-[#0F766E]" />}
                tone={stats.netTotal < 0 ? 'rose' : 'teal'}
              />
            </div>

            {/* Needs Approval Strip */}
            {stats.draftCount > 0 && (
              <div className="flex flex-col gap-3 rounded-xl border-[1.5px] border-[#E8C55A] bg-[#FFF8D6] px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-[#92600A]">
                    Needs Owner / Manager Approval
                  </div>
                  <div className="mt-0.5 text-sm font-bold text-[#3F2E05] tabular-nums">
                    {stats.draftCount} AI financial draft{stats.draftCount === 1 ? '' : 's'} totaling{' '}
                    {formatINR(stats.draftTotal)} excluded from confirmed totals until approved.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setStatusFilter('draft_pending_approval')}
                  className="shrink-0 rounded-xl bg-[#B45309] px-4 py-2 text-xs font-semibold text-white hover:bg-[#92400E]"
                >
                  Review Drafts ({stats.draftCount})
                </button>
              </div>
            )}

            {/* Bug #7: Real Day / Week / Month Cashflow Breakdown (IST) */}
            {subTab === 'cashflow' && (
              <div className="overflow-hidden rounded-xl border border-[#E6ECE9] bg-white">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E6ECE9] px-5 py-3.5">
                  <div>
                    <h3 className="text-sm font-bold text-[#0F1F1B]">
                      Cashflow Breakdown (IST)
                    </h3>
                    <p className="text-xs text-[#5B6E68]">
                      Confirmed money in, money out, and net profit grouped by period.
                    </p>
                  </div>
                  <div className="inline-flex rounded-xl border border-[#E6ECE9] bg-[#F2F6F4] p-1">
                    {(['day', 'week', 'month'] as const).map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setCashflowPeriod(p)}
                        className={`rounded-lg px-3 py-1 text-xs font-semibold capitalize transition ${
                          cashflowPeriod === p
                            ? 'bg-[#0F3D33] text-white'
                            : 'text-[#5B6E68] hover:text-[#0F1F1B]'
                        }`}
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-[#E6ECE9] text-xs">
                    <thead className="bg-[#F2F6F4] text-left text-[11px] font-semibold uppercase tracking-wider text-[#5B6E68]">
                      <tr>
                        <th className="px-4 py-2.5">Period</th>
                        <th className="px-4 py-2.5 text-right">Money In</th>
                        <th className="px-4 py-2.5 text-right">Money Out</th>
                        <th className="px-4 py-2.5 text-right">Net</th>
                        <th className="px-4 py-2.5 text-right">Entries</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E6ECE9]">
                      {cashflowBuckets.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-8 text-center text-[#5B6E68]">
                            No confirmed income or expense entries yet.
                          </td>
                        </tr>
                      ) : (
                        cashflowBuckets.map((b) => {
                          const net = b.moneyIn - b.moneyOut;
                          return (
                            <tr key={b.key} className="hover:bg-[#F6F8F7]">
                              <td className="px-4 py-2.5 font-semibold text-[#0F1F1B]">
                                {b.label}
                              </td>
                              <td className="px-4 py-2.5 text-right font-semibold text-[#146C43] tabular-nums">
                                {formatINR(b.moneyIn)}
                              </td>
                              <td className="px-4 py-2.5 text-right font-semibold text-[#B91C1C] tabular-nums">
                                {formatINR(b.moneyOut)}
                              </td>
                              <td
                                className={`px-4 py-2.5 text-right font-bold tabular-nums ${
                                  net < 0 ? 'text-[#B91C1C]' : 'text-[#0F3D33]'
                                }`}
                              >
                                {formatINR(net)}
                              </td>
                              <td className="px-4 py-2.5 text-right text-[#5B6E68] tabular-nums">
                                {b.count}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Filters & Search */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    'all',
                    'draft_pending_approval',
                    'open',
                    'paid',
                    'done',
                    'escalated',
                    'void',
                  ] as const
                ).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`rounded-full px-3 py-1.5 text-[11px] font-semibold capitalize transition tabular-nums ${
                      statusFilter === st
                        ? 'bg-[#0F3D33] text-white'
                        : 'border border-[#E6ECE9] bg-white text-[#5B6E68] hover:bg-[#F2F6F4]'
                    }`}
                  >
                    {st === 'draft_pending_approval'
                      ? `Needs Your OK (${stats.draftCount})`
                      : st}
                  </button>
                ))}
              </div>
              <div className="relative w-full sm:w-72">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[#849690]" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search RD-code, UTR, party..."
                  className="w-full rounded-xl border border-[#E6ECE9] bg-white py-2 pl-9 pr-3 text-xs text-[#0F1F1B] placeholder-[#849690] focus:border-[#0D8A5B] focus:outline-none"
                />
              </div>
            </div>

            {/* Table */}
            <div className="overflow-hidden rounded-xl border border-[#E6ECE9] bg-white">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-[#E6ECE9] text-xs">
                  <thead className="bg-[#F2F6F4] text-left text-[11px] font-semibold uppercase tracking-wider text-[#5B6E68]">
                    <tr>
                      <th className="px-4 py-3">Code</th>
                      <th className="px-4 py-3">Type</th>
                      <th className="px-4 py-3">Description / Party</th>
                      <th className="px-4 py-3">Amount</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Source / IST</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E6ECE9]">
                    {filteredRecords.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-10 text-center text-[#5B6E68]">
                          No ledger records match your current filter.
                        </td>
                      </tr>
                    ) : (
                      filteredRecords.map((rec) => {
                        const busy = updatingId === rec.id;
                        const isVoice =
                          rec.source_media_type === 'audio' || Boolean(rec.transcript);
                        const confidencePct =
                          rec.ai_confidence !== null && rec.ai_confidence !== undefined
                            ? Math.round(rec.ai_confidence * 100)
                            : null;
                        const duplicateMatch =
                          rec.status === 'draft_pending_approval'
                            ? findDuplicateLedgerRecord(rec, records)
                            : null;
                        const isOut = isExpenseRecord(rec);
                        return (
                          <tr key={rec.id} className="hover:bg-[#F6F8F7]">
                            <td className="whitespace-nowrap px-4 py-3 font-mono font-semibold text-[#0F3D33] tabular-nums">
                              <div>{rec.short_code}</div>
                              {rec.status === 'draft_pending_approval' && (
                                <div className="mt-1 flex flex-col gap-1 font-sans">
                                  <span
                                    className={`inline-flex w-fit rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                      isOut
                                        ? 'bg-[#FEE2E2] text-[#B91C1C]'
                                        : 'bg-[#E7F5EE] text-[#146C43]'
                                    }`}
                                  >
                                    {isOut ? 'Money out' : 'Money in'}
                                  </span>
                                  {duplicateMatch && (
                                    <span className="inline-flex w-fit rounded-full border border-[#F6D57A] bg-[#FEF3C7] px-2 py-0.5 text-[10px] font-bold text-[#92400E]">
                                      Possible duplicate of {duplicateMatch.short_code}
                                    </span>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 capitalize text-[#5B6E68]">
                              <span className="inline-flex items-center gap-1">
                                {rec.record_type === 'stock' && (
                                  <Package className="h-3.5 w-3.5 text-[#849690]" />
                                )}
                                {rec.record_type}
                              </span>
                            </td>
                            <td className="max-w-md px-4 py-3">
                              <div className="font-semibold text-[#0F1F1B]">
                                {rec.description}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#5B6E68]">
                                {rec.party_name && <span>Party: {rec.party_name}</span>}
                                {rec.due_at && (
                                  <span className="tabular-nums">
                                    Due: {formatIST(rec.due_at)}
                                  </span>
                                )}
                                {isVoice && (
                                  <StatusBadge tone="teal">
                                    <Mic className="h-3 w-3" />
                                    Voice
                                  </StatusBadge>
                                )}
                                {rec.utr_or_ref && (
                                  <span className="inline-flex items-center gap-1 rounded-full border border-[#BFE2DF] bg-[#E6F4F3] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#0F766E]">
                                    <Receipt className="h-3 w-3" />
                                    UTR {rec.utr_or_ref}
                                  </span>
                                )}
                                {confidencePct !== null && (
                                  <StatusBadge tone="neutral">
                                    AI {confidencePct}%
                                  </StatusBadge>
                                )}
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 font-bold text-[#0F1F1B] tabular-nums">
                              {rec.amount_inr !== null ? formatINR(rec.amount_inr) : '—'}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3">
                              <StatusBadge tone={RECORD_STATUS_TONE[rec.status]}>
                                {rec.status === 'draft_pending_approval'
                                  ? 'Needs Your OK'
                                  : rec.status}
                              </StatusBadge>
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-[11px] text-[#5B6E68] tabular-nums">
                              <div className="capitalize">
                                {rec.source_channel.replace(/_/g, ' ')}
                              </div>
                              <div>{formatIST(rec.created_at)}</div>
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-right">
                              {rec.status === 'draft_pending_approval' && (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void onApproveDraft(rec.id)}
                                    className="inline-flex items-center gap-1 rounded-lg bg-[#0D8A5B] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
                                  >
                                    <CheckCircle2 className="h-3 w-3" />
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void onStatusChange(rec.id, 'void')}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[#FECACA] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#B91C1C] hover:bg-[#FEE2E2] disabled:opacity-50"
                                  >
                                    <XCircle className="h-3 w-3" />
                                    Reject
                                  </button>
                                </div>
                              )}
                              {rec.status !== 'void' &&
                                rec.status !== 'draft_pending_approval' && (
                                  <div className="inline-flex items-center gap-1.5">
                                    {rec.status !== 'paid' && (
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void onStatusChange(rec.id, 'paid')}
                                        className="inline-flex items-center gap-1 rounded-lg bg-[#0D8A5B] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
                                      >
                                        <CheckCircle2 className="h-3 w-3" />
                                        Paid
                                      </button>
                                    )}
                                    {rec.status !== 'done' && (
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void onStatusChange(rec.id, 'done')}
                                        className="rounded-lg bg-[#0F766E] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#0D655E] disabled:opacity-50"
                                      >
                                        Done
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void onStatusChange(rec.id, 'void')}
                                      className="inline-flex items-center gap-1 rounded-lg border border-[#E6ECE9] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#5B6E68] hover:bg-[#FEE2E2] hover:text-[#B91C1C] disabled:opacity-50"
                                    >
                                      <Ban className="h-3 w-3" />
                                      Void
                                    </button>
                                  </div>
                                )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Recent Activity History (Admin Mode only for raw audit details) */}
            {isAdmin && (
            <div className="rounded-xl border border-[#E6ECE9] bg-white p-5">
              <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-[#5B6E68]">
                Recent Audit Trail
              </h3>
              {audits.length === 0 ? (
                <p className="text-xs text-[#5B6E68]">No audit events recorded yet.</p>
              ) : (
                <ul className="divide-y divide-[#E6ECE9] text-xs text-[#5B6E68]">
                  {audits.map((log) => (
                    <li
                      key={log.id}
                      className="flex flex-col justify-between gap-1 py-2 sm:flex-row sm:items-center"
                    >
                      <span>
                        <strong className="font-mono font-semibold text-[#0F1F1B]">
                          {log.action}
                        </strong>{' '}
                        by {log.actor_identifier} ({log.actor_type})
                        {log.reason ? ` — ${log.reason}` : ''}
                      </span>
                      <span className="text-[#849690] tabular-nums">
                        {formatIST(log.created_at)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            )}
          </div>
        )}

        {subTab === 'bills' && (
          <div className="space-y-4">
            {loadingBills ? (
              <div className="rounded-xl border border-[#E6ECE9] bg-white p-8 text-center text-xs text-[#5B6E68]">
                Loading recurring monthly bills...
              </div>
            ) : bills.length === 0 ? (
              <EmptyState
                icon={<Receipt className="h-5 w-5" />}
                title="No recurring bills tracked yet"
                description="Add rent, electricity, or vendor bills via WhatsApp with /bill add <name> <amount> <day>."
              />
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {bills.map((b) => {
                  const isPaid = b.last_paid_month === currentMonthIst;
                  return (
                    <div
                      key={b.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-[#E6ECE9] bg-white p-4"
                    >
                      <div>
                        <div className="text-sm font-bold text-[#0F1F1B]">
                          {b.bill_name}
                        </div>
                        <div className="mt-0.5 text-xs text-[#5B6E68] tabular-nums">
                          {formatINR(b.amount_inr)} · Due day {b.due_day_of_month}
                        </div>
                      </div>
                      {isPaid ? (
                        <StatusBadge tone="ok">Paid</StatusBadge>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void markBillPaid(b.id)}
                          className="rounded-lg bg-[#0D8A5B] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0A734B]"
                        >
                          Mark Paid
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {subTab === 'review_queue' && (
          <div className="space-y-4">
            {reviewQueue.length === 0 ? (
              <EmptyState
                icon={<Bot className="h-5 w-5" />}
                title="AI Review Queue is clear"
                description="Low-confidence (<50%) captures land here silently without spamming WhatsApp groups."
              />
            ) : (
              reviewQueue.map((item) => {
                const payload = item.suggested_payload;
                const confPct = Math.round(item.confidence * 100);
                const busy = updatingId === item.id;
                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-[#E6ECE9] bg-white p-5"
                  >
                    <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
                      <div className="space-y-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge tone="warn">Confidence {confPct}%</StatusBadge>
                          <StatusBadge tone="neutral">{item.media_type ?? 'text'}</StatusBadge>
                          <span className="text-[#849690] tabular-nums">
                            {formatIST(item.created_at)}
                          </span>
                        </div>
                        <div className="rounded-lg bg-[#F2F6F4] p-3 text-xs text-[#0F1F1B]">
                          {item.transcript ? (
                            <>
                              <strong className="text-[#0F766E]">Transcript:</strong>{' '}
                              {item.transcript}
                            </>
                          ) : (
                            item.raw_text || 'Media message'
                          )}
                        </div>
                        <div className="flex flex-wrap gap-3 text-[#5B6E68]">
                          <span>
                            <strong>Type:</strong> {payload?.record_type ?? 'none'}
                          </span>
                          <span>
                            <strong>Entity:</strong> {payload?.entity_name ?? '—'}
                          </span>
                          <span className="tabular-nums">
                            <strong>Amount:</strong>{' '}
                            {typeof payload?.amount === 'number'
                              ? formatINR(payload.amount)
                              : '—'}
                          </span>
                        </div>
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onReviewAction(item.id, 'approve')}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#0D8A5B] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Approve &amp; Log
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onReviewAction(item.id, 'dismiss')}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#E6ECE9] bg-white px-3.5 py-2 text-xs font-semibold text-[#5B6E68] hover:bg-[#FEE2E2] hover:text-[#B91C1C] disabled:opacity-50"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Dismiss
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {subTab === 'digests' && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <form
                onSubmit={(e) => void onSaveSchedule(e)}
                className="rounded-xl border border-[#E6ECE9] bg-white p-5"
              >
                <h3 className="text-sm font-bold text-[#0F1F1B]">
                  IST Digest &amp; Recall Schedule
                </h3>
                <p className="mt-0.5 text-xs text-[#5B6E68]">
                  Evaluated in <code>Asia/Kolkata</code> (+05:30).
                </p>

                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {(
                    [
                      ['morning_roster', 'morning_roster_time', 'Morning Roster'],
                      ['dues_recall', 'recall_time', 'Dues & Recall'],
                      ['owner_digest', 'owner_digest_time', 'Owner Digest'],
                    ] as const
                  ).map(([flagKey, timeKey, label]) => (
                    <div key={flagKey}>
                      <label className="block text-[11px] font-semibold text-[#5B6E68]">
                        {label}
                      </label>
                      <input
                        type="text"
                        value={schedule[timeKey]}
                        onChange={(e) =>
                          setSchedule((s) => ({ ...s, [timeKey]: e.target.value }))
                        }
                        className="mt-1 w-full rounded-lg border border-[#E6ECE9] px-3 py-1.5 font-mono text-xs tabular-nums"
                      />
                      <label className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-[#5B6E68]">
                        <input
                          type="checkbox"
                          checked={schedule.enabled_jobs?.[flagKey] ?? true}
                          onChange={(e) =>
                            setSchedule((s) => ({
                              ...s,
                              enabled_jobs: {
                                ...s.enabled_jobs,
                                [flagKey]: e.target.checked,
                              },
                            }))
                          }
                        />
                        Enabled
                      </label>
                    </div>
                  ))}
                </div>

                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#5B6E68]">
                      Ops Group JID
                    </label>
                    <input
                      type="text"
                      value={schedule.ops_group_jid ?? ''}
                      onChange={(e) =>
                        setSchedule((s) => ({
                          ...s,
                          ops_group_jid: e.target.value || null,
                        }))
                      }
                      placeholder="120363...@g.us"
                      className="mt-1 w-full rounded-lg border border-[#E6ECE9] px-3 py-1.5 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#5B6E68]">
                      Owner Group / JID
                    </label>
                    <input
                      type="text"
                      value={schedule.owner_group_jid ?? ''}
                      onChange={(e) =>
                        setSchedule((s) => ({
                          ...s,
                          owner_group_jid: e.target.value || null,
                        }))
                      }
                      placeholder="919...@s.whatsapp.net"
                      className="mt-1 w-full rounded-lg border border-[#E6ECE9] px-3 py-1.5 font-mono text-xs"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={savingSchedule}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-[#0F3D33] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1C574A] disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingSchedule ? 'Saving...' : 'Save Schedule'}
                </button>
              </form>

              <div className="rounded-xl border border-[#E6ECE9] bg-white p-5">
                <h3 className="text-sm font-bold text-[#0F1F1B]">
                  Live WhatsApp Digest Previewer
                </h3>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(
                    [
                      ['owner_digest', 'Owner Digest', 'bg-[#0D8A5B]'],
                      ['morning_roster', 'Morning Roster', 'bg-[#0F766E]'],
                      ['dues_recall', 'Dues Recall', 'bg-[#B45309]'],
                    ] as const
                  ).map(([type, label, cls]) => (
                    <button
                      key={type}
                      type="button"
                      disabled={previewLoading !== null}
                      onClick={() => void onPreviewDigest(type)}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 ${cls}`}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {previewLoading === type ? 'Loading...' : label}
                    </button>
                  ))}
                </div>

                <div className="chat-canvas-bg mt-4 rounded-xl border border-[#E8E4DA] p-4">
                  {previewResult ? (
                    <div className="bubble-out max-w-xl rounded-2xl rounded-tl-sm p-3.5 text-xs text-[#0F1F1B]">
                      <div className="mb-1 flex items-center justify-between text-[10px] font-bold text-[#146C43]">
                        <span>
                          Rasayani Desk · {previewResult.jobType.replace('_', ' ')}
                        </span>
                        <span className="tabular-nums">
                          {previewResult.itemsCount} items
                        </span>
                      </div>
                      <pre className="whitespace-pre-wrap font-sans leading-relaxed">
                        {previewResult.summaryText}
                      </pre>
                    </div>
                  ) : (
                    <p className="py-8 text-center text-xs text-[#5B6E68]">
                      Click a button above to preview the live WhatsApp digest bubble.
                    </p>
                  )}
                </div>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-[#E6ECE9] bg-white">
              <div className="border-b border-[#E6ECE9] px-5 py-3 text-xs font-bold uppercase tracking-wider text-[#5B6E68]">
                Digest Delivery History
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-[#E6ECE9] text-xs">
                  <thead className="bg-[#F2F6F4] text-left text-[11px] font-semibold uppercase text-[#5B6E68]">
                    <tr>
                      <th className="px-4 py-2.5">Job</th>
                      <th className="px-4 py-2.5">IST Date</th>
                      <th className="px-4 py-2.5">Trigger</th>
                      <th className="px-4 py-2.5">Items</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5 text-right">Message</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E6ECE9]">
                    {digestRuns.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-[#5B6E68]">
                          No digest runs recorded yet.
                        </td>
                      </tr>
                    ) : (
                      digestRuns.map((run) => {
                        const expanded = expandedRunId === run.id;
                        return (
                          <React.Fragment key={run.id}>
                            <tr className="hover:bg-[#F6F8F7]">
                              <td className="px-4 py-2.5 font-semibold capitalize text-[#0F1F1B]">
                                {run.job_type.replace('_', ' ')}
                              </td>
                              <td className="px-4 py-2.5 font-mono text-[#5B6E68] tabular-nums">
                                {run.run_date_ist}
                              </td>
                              <td className="px-4 py-2.5 capitalize text-[#5B6E68]">
                                {run.triggered_by.replace('_', ' ')}
                              </td>
                              <td className="px-4 py-2.5 tabular-nums">
                                {run.items_count}
                              </td>
                              <td className="px-4 py-2.5">
                                <StatusBadge tone={DIGEST_RUN_TONE[run.status]}>
                                  {run.status}
                                </StatusBadge>
                              </td>
                              <td className="px-4 py-2.5 text-right">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedRunId(expanded ? null : run.id)
                                  }
                                  className="rounded-lg border border-[#E6ECE9] px-2.5 py-1 text-[11px] font-semibold text-[#0F1F1B] hover:bg-[#F2F6F4]"
                                >
                                  {expanded ? 'Hide' : 'View'}
                                </button>
                              </td>
                            </tr>
                            {expanded && (
                              <tr className="bg-[#F6F8F7]">
                                <td colSpan={6} className="px-4 py-3">
                                  <pre className="whitespace-pre-wrap rounded-lg border border-[#E6ECE9] bg-white p-3 font-sans text-xs text-[#0F1F1B]">
                                    {run.summary_text || run.error_message || '(empty)'}
                                  </pre>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
