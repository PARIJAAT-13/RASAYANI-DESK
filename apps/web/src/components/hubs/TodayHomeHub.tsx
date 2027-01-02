'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  computeFinancialTotals,
  formatINR,
  getISTDateString,
  isExpenseRecord,
} from '@rasayani/shared/parser';
import { getNextOpenClinicDateIst } from '@rasayani/shared/clinicSuite';
import {
  findDuplicateLedgerRecord,
  getIstGreeting,
  type SelfCheckSeverity,
} from '@rasayani/shared/uxHelpers';
import type {
  ClinicResource,
  InboxThread,
  LedgerRecord,
  PatientCallTask,
  QueueVisitType,
} from '@rasayani/shared/types';
import {
  AlertTriangle,
  AlarmClock,
  CalendarPlus,
  CheckCircle2,
  IndianRupee,
  MessageSquare,
  PhoneCall,
  RefreshCw,
  Ticket,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { DrawerModal, StatCard } from '../ui/Primitives';
import WhatsAppTouchRemote from './WhatsAppTouchRemote';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useToast } from '../ui/ToastProvider';
import { logAndFormatError } from '@/lib/friendlyError';

interface PendingBookingItem {
  id: string;
  lead_code: string;
  patient_first_name: string;
  service_requested: string;
  preferred_date: string;
  preferred_time: string;
}

interface TodayHomeHubProps {
  todayLabel: string;
  records: LedgerRecord[];
  healthStatus: SelfCheckSeverity | null;
  healthHeadline: string | null;
  onOpenHealth: () => void;
  onOpenMessages: () => void;
  onOpenPatients: (subTab?: string) => void;
  onOpenSchedule: (subTab?: string) => void;
  onOpenMoney: (subTab?: string) => void;
  onOpenDrafts?: () => void;
  onApproveDraft: (recordId: string) => Promise<void>;
  onRecordCreated: (record: LedgerRecord) => void;
}

export default function TodayHomeHub({
  todayLabel,
  records,
  healthStatus,
  healthHeadline,
  onOpenHealth,
  onOpenMessages,
  onOpenPatients,
  onOpenSchedule,
  onOpenMoney,
  onOpenDrafts,
  onApproveDraft,
  onRecordCreated,
}: TodayHomeHubProps) {
  const { pushToast } = useToast();
  const { subscribe, triggerImmediatePulse } = useLiveSync();
  const [loading, setLoading] = useState(true);
  const [threads, setThreads] = useState<InboxThread[]>([]);
  const [pendingBookings, setPendingBookings] = useState<PendingBookingItem[]>([]);
  const [callTasks, setCallTasks] = useState<PatientCallTask[]>([]);
  const [appointmentsCount, setAppointmentsCount] = useState(0);
  const [resources, setResources] = useState<ClinicResource[]>([]);
  const [dueRemindersCount, setDueRemindersCount] = useState(0);
  const [roughDraftsCount, setRoughDraftsCount] = useState(0);
  const [actingId, setActingId] = useState<string | null>(null);

  // Quick-Action Modal state
  const [modal, setModal] = useState<
    null | 'walkin' | 'booking' | 'reminder' | 'money'
  >(null);
  const [saving, setSaving] = useState(false);

  const [walkInDraft, setWalkInDraft] = useState({
    patient_name: '',
    patient_phone: '',
    visit_type: 'walk_in' as QueueVisitType,
  });
  const [bookingDraft, setBookingDraft] = useState({
    resource_id: '',
    patient_name: '',
    patient_phone: '',
    date: getNextOpenClinicDateIst(getISTDateString()),
    time: '10:00',
    treatment_label: 'Ayurvedic Consultation',
  });
  const [reminderDraft, setReminderDraft] = useState({
    text: '',
    delivery_mode: 'text' as 'text' | 'voice',
  });
  const [moneyDraft, setMoneyDraft] = useState({
    record_type: 'payment' as 'payment' | 'expense',
    amount: '',
    party_name: '',
    description: '',
    payment_mode: 'UPI' as 'UPI' | 'CASH' | 'CARD' | 'BANK',
  });

  const loadTodayData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const todayStr = getISTDateString();
      const [inboxRes, recRes, callsRes, calRes, remRes, roughRes] = await Promise.allSettled([
        fetch('/api/inbox?status=all', { cache: 'no-store' }),
        fetch('/api/receptionist/overview', { cache: 'no-store' }),
        fetch('/api/clinic/calls', { cache: 'no-store' }),
        fetch(`/api/clinic/calendar?date=${encodeURIComponent(todayStr)}`, { cache: 'no-store' }),
        fetch('/api/reminders', { cache: 'no-store' }),
        fetch('/api/rough-drafts', { cache: 'no-store' }),
      ]);

      if (inboxRes.status === 'fulfilled' && inboxRes.value.ok) {
        const json = (await inboxRes.value.json()) as { threads?: InboxThread[] };
        setThreads(json.threads ?? []);
      }
      if (recRes.status === 'fulfilled' && recRes.value.ok) {
        const json = (await recRes.value.json()) as {
          pendingBookings?: PendingBookingItem[];
        };
        setPendingBookings(json.pendingBookings ?? []);
      }
      if (callsRes.status === 'fulfilled' && callsRes.value.ok) {
        const json = (await callsRes.value.json()) as { tasks?: PatientCallTask[] };
        setCallTasks(json.tasks ?? []);
      }
      if (calRes.status === 'fulfilled' && calRes.value.ok) {
        const json = (await calRes.value.json()) as {
          appointments?: unknown[];
          resources?: ClinicResource[];
        };
        setAppointmentsCount((json.appointments ?? []).length);
        const list = json.resources ?? [];
        setResources(list);
        if (list.length > 0) {
          setBookingDraft((prev) =>
            prev.resource_id ? prev : { ...prev, resource_id: list[0].id }
          );
        }
      }
      if (remRes.status === 'fulfilled' && remRes.value.ok) {
        const json = (await remRes.value.json()) as {
          summary?: { overdueCount?: number; todayCount?: number };
        };
        setDueRemindersCount(
          (json.summary?.overdueCount ?? 0) + (json.summary?.todayCount ?? 0)
        );
      }
      if (roughRes.status === 'fulfilled' && roughRes.value.ok) {
        const json = (await roughRes.value.json()) as { count?: number };
        setRoughDraftsCount(json.count ?? 0);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTodayData(false);
  }, [loadTodayData]);

  // Polling Fix #3: Reload ONLY the specific domain that changed (never reload all 6 on a gateway heartbeat!)
  useEffect(() => {
    const unsubInbox = subscribe(['inbox'], () => {
      fetch('/api/inbox?status=all', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { threads?: InboxThread[] } | null) => {
          if (j?.threads) setThreads(j.threads);
        })
        .catch(() => undefined);
    });
    const unsubCal = subscribe(['calendar'], () => {
      const todayStr = getISTDateString();
      fetch(`/api/clinic/calendar?date=${encodeURIComponent(todayStr)}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { appointments?: unknown[] } | null) => {
          if (j?.appointments) setAppointmentsCount(j.appointments.length);
        })
        .catch(() => undefined);
      fetch('/api/receptionist/overview', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { pendingBookings?: PendingBookingItem[] } | null) => {
          if (j?.pendingBookings) setPendingBookings(j.pendingBookings);
        })
        .catch(() => undefined);
    });
    const unsubCalls = subscribe(['calls'], () => {
      fetch('/api/clinic/calls', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { tasks?: PatientCallTask[] } | null) => {
          if (j?.tasks) setCallTasks(j.tasks);
        })
        .catch(() => undefined);
    });
    const unsubRem = subscribe(['reminders'], () => {
      fetch('/api/reminders', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { summary?: { overdueCount?: number; todayCount?: number } } | null) => {
          if (j?.summary) {
            setDueRemindersCount((j.summary.overdueCount ?? 0) + (j.summary.todayCount ?? 0));
          }
        })
        .catch(() => undefined);
    });
    const unsubDrafts = subscribe(['drafts'], () => {
      fetch('/api/rough-drafts', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { count?: number } | null) => {
          if (typeof j?.count === 'number') setRoughDraftsCount(j.count);
        })
        .catch(() => undefined);
    });
    return () => {
      unsubInbox();
      unsubCal();
      unsubCalls();
      unsubRem();
      unsubDrafts();
    };
  }, [subscribe]);

  const waitingThreads = useMemo(
    () =>
      threads.filter(
        (t) =>
          t.is_unanswered &&
          t.last_inbound_at &&
          Date.now() - new Date(t.last_inbound_at).getTime() > 15 * 60_000
      ),
    [threads]
  );

  const unreadCount = useMemo(
    () => threads.filter((t) => t.is_unanswered || t.unread_count > 0).length,
    [threads]
  );

  const pendingApprovals = useMemo(
    () => records.filter((r) => r.status === 'draft_pending_approval'),
    [records]
  );

  const pendingCalls = useMemo(
    () => callTasks.filter((c) => c.status === 'pending'),
    [callTasks]
  );

  const todayFinancials = useMemo(() => {
    return computeFinancialTotals(records, {
      onlyDateIst: getISTDateString(),
    });
  }, [records]);

  const totalActionItems =
    pendingBookings.length +
    pendingApprovals.length +
    waitingThreads.length +
    pendingCalls.length +
    roughDraftsCount;

  const handleBookingDecision = async (bookingId: string, action: 'confirm' | 'decline') => {
    setActingId(bookingId);
    try {
      const res = await fetch(`/api/receptionist/bookings/${bookingId}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        pushToast(logAndFormatError('booking-action', json.error), 'error');
        return;
      }
      setPendingBookings((prev) => prev.filter((b) => b.id !== bookingId));
      triggerImmediatePulse();
      pushToast(
        action === 'confirm'
          ? 'Appointment confirmed and patient notified.'
          : 'Appointment request declined.',
        'success'
      );
    } catch (err) {
      pushToast(logAndFormatError('booking-action', err), 'error');
    } finally {
      setActingId(null);
    }
  };

  const submitWalkIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!walkInDraft.patient_name.trim()) return;
    setSaving(true);
    try {
      const res = await fetch('/api/clinic/queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patient_name: walkInDraft.patient_name.trim(),
          patient_phone: walkInDraft.patient_phone.trim() || null,
          visit_type: walkInDraft.visit_type,
        }),
      });
      const json = (await res.json()) as {
        token?: { token_number: number };
        error?: string;
      };
      if (!res.ok || !json.token) {
        pushToast(logAndFormatError('walk-in', json.error), 'error');
        return;
      }
      const code = `#${String(json.token.token_number).padStart(2, '0')}`;
      pushToast(`Token ${code} issued for ${walkInDraft.patient_name.trim()}.`, 'success');
      setWalkInDraft({ patient_name: '', patient_phone: '', visit_type: 'walk_in' });
      setModal(null);
      onOpenPatients('queue');
    } catch (err) {
      pushToast(logAndFormatError('walk-in', err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const submitBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bookingDraft.patient_name.trim() || !bookingDraft.resource_id) return;
    setSaving(true);
    try {
      const slotStart = new Date(`${bookingDraft.date}T${bookingDraft.time}:00+05:30`);
      const res = await fetch('/api/clinic/calendar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resource_id: bookingDraft.resource_id,
          patient_name: bookingDraft.patient_name.trim(),
          patient_phone: bookingDraft.patient_phone.trim() || null,
          treatment_label: bookingDraft.treatment_label.trim() || 'Ayurvedic Consultation',
          slot_start_at: slotStart.toISOString(),
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        pushToast(logAndFormatError('book-appt', json.error), 'error');
        return;
      }
      pushToast(`Appointment booked for ${bookingDraft.patient_name.trim()}.`, 'success');
      setBookingDraft((prev) => ({ ...prev, patient_name: '', patient_phone: '' }));
      setModal(null);
      await loadTodayData();
    } catch (err) {
      pushToast(logAndFormatError('book-appt', err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const submitReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reminderDraft.text.trim()) return;
    setSaving(true);
    try {
      const res = await fetch('/api/reminders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          naturalText: reminderDraft.text.trim(),
          delivery_mode: reminderDraft.delivery_mode,
        }),
      });
      const json = (await res.json()) as {
        reminder?: { short_code?: string };
        error?: string;
      };
      if (!res.ok) {
        pushToast(logAndFormatError('quick-reminder', json.error), 'error');
        return;
      }
      pushToast(
        `Reminder saved${json.reminder?.short_code ? ` (${json.reminder.short_code})` : ''}.`,
        'success'
      );
      setReminderDraft({ text: '', delivery_mode: 'text' });
      setModal(null);
      await loadTodayData();
    } catch (err) {
      pushToast(logAndFormatError('quick-reminder', err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const submitMoney = async (e: React.FormEvent) => {
    e.preventDefault();
    const amount = Number(moneyDraft.amount);
    if (!Number.isFinite(amount) || amount <= 0 || !moneyDraft.description.trim()) {
      pushToast('Please enter a valid amount and a short note.', 'warning');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/records', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          record_type: moneyDraft.record_type,
          amount_inr: amount,
          party_name: moneyDraft.party_name.trim() || null,
          description: moneyDraft.description.trim(),
          payment_mode: moneyDraft.payment_mode,
        }),
      });
      const json = (await res.json()) as { record?: LedgerRecord; error?: string };
      if (!res.ok || !json.record) {
        pushToast(logAndFormatError('log-money', json.error), 'error');
        return;
      }
      onRecordCreated(json.record);
      pushToast(
        `${moneyDraft.record_type === 'payment' ? 'Payment' : 'Expense'} saved (${formatINR(amount)}).`,
        'success'
      );
      setMoneyDraft({
        record_type: 'payment',
        amount: '',
        party_name: '',
        description: '',
        payment_mode: 'UPI',
      });
      setModal(null);
    } catch (err) {
      pushToast(logAndFormatError('log-money', err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const greeting = getIstGreeting();
  const isHealthy = !healthStatus || healthStatus === 'ok';

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6 lg:p-8">
      <div className="mx-auto max-w-6xl space-y-6">
        {/* Warm IST Greeting + Status Pill */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-[#0F1F1B]">
              {greeting}, Rasayani Desk
            </h1>
            <p className="mt-1 text-sm text-[#5B6E68]">
              Everything waiting for your clinic desk today ({todayLabel}).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onOpenHealth}
              className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-2 text-xs font-semibold transition ${
                isHealthy
                  ? 'border-[#BFE6D0] bg-[#E7F5EE] text-[#146C43] hover:bg-[#DCFCE7]'
                  : 'border-[#F6D57A] bg-[#FEF3C7] text-[#92400E] hover:bg-[#FDE68A]'
              }`}
            >
              {isHealthy ? (
                <CheckCircle2 className="h-4 w-4 text-[#0D8A5B]" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-[#D97706]" />
              )}
              {healthHeadline ?? (isHealthy ? 'All Systems Working' : 'Needs Setup')}
            </button>
            <button
              type="button"
              onClick={() => void loadTodayData()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6ECE9] bg-white px-3 py-2 text-xs font-semibold text-[#5B6E68] hover:bg-[#F2F6F4]"
              aria-label="Refresh Today view"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* 4 Big 1-Tap Quick Action Buttons — TOP of Home Page */}
        <section className="rounded-2xl border border-[#E6ECE9] bg-white p-5">
          <h2 className="text-base font-bold text-[#0F1F1B]">Quick Desk Actions</h2>
          <p className="mt-0.5 text-sm text-[#5B6E68]">
            Tap once to add a patient, book a visit, set a reminder, or log money.
          </p>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <button
              type="button"
              onClick={() => setModal('walkin')}
              className="flex items-center gap-3 rounded-2xl border border-[#BFE6D0] bg-[#EDF7F2] px-4 py-4 text-left transition hover:bg-[#DCFCE7]"
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0D8A5B] text-white">
                <UserPlus className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-bold text-[#0F3D33]">+ Walk-In Patient</div>
                <div className="text-xs text-[#5B6E68]">Give token #01, #02...</div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setModal('booking')}
              className="flex items-center gap-3 rounded-2xl border border-[#E6ECE9] bg-[#F6F8F7] px-4 py-4 text-left transition hover:border-[#0D8A5B]/40 hover:bg-[#EDF7F2]"
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0F766E] text-white">
                <CalendarPlus className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-bold text-[#0F1F1B]">+ Book Appointment</div>
                <div className="text-xs text-[#5B6E68]">Pick doctor &amp; time slot</div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setModal('reminder')}
              className="flex items-center gap-3 rounded-2xl border border-[#E6ECE9] bg-[#F6F8F7] px-4 py-4 text-left transition hover:border-[#0D8A5B]/40 hover:bg-[#EDF7F2]"
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0F3D33] text-white">
                <AlarmClock className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-bold text-[#0F1F1B]">+ Set Reminder</div>
                <div className="text-xs text-[#5B6E68]">Text or voice alert</div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setModal('money')}
              className="flex items-center gap-3 rounded-2xl border border-[#E6ECE9] bg-[#F6F8F7] px-4 py-4 text-left transition hover:border-[#0D8A5B]/40 hover:bg-[#EDF7F2]"
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#B45309] text-white">
                <IndianRupee className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-bold text-[#0F1F1B]">
                  + Record Payment / Expense
                </div>
                <div className="text-xs text-[#5B6E68]">Save in ₹ right away</div>
              </div>
            </button>
          </div>
        </section>

        {/* 4 Simple Today Numbers */}
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatCard
            label="Unread Messages"
            value={unreadCount}
            sublabel="Open clinic WhatsApp chats"
            icon={<MessageSquare className="h-4 w-4 text-[#0D8A5B]" />}
            tone={unreadCount > 0 ? 'emerald' : 'default'}
            onClick={onOpenMessages}
          />
          <StatCard
            label="Today's Appointments"
            value={appointmentsCount}
            sublabel="Booked doctor & therapy slots"
            icon={<CalendarPlus className="h-4 w-4 text-[#0F766E]" />}
            tone="teal"
            onClick={() => onOpenSchedule('calendar')}
          />
          <StatCard
            label="Today's Collection"
            value={formatINR(todayFinancials.collectionTotal)}
            sublabel={`Expenses: ${formatINR(todayFinancials.expenseTotal)} · Net: ${formatINR(todayFinancials.netTotal)}`}
            icon={<IndianRupee className="h-4 w-4 text-[#0D8A5B]" />}
            tone={todayFinancials.netTotal < 0 ? 'amber' : 'emerald'}
            onClick={() => onOpenMoney('cashflow')}
          />
          <StatCard
            label="Pending Follow-Ups"
            value={dueRemindersCount + pendingCalls.length}
            sublabel="Reminders & calls to make"
            icon={<AlarmClock className="h-4 w-4 text-[#92400E]" />}
            tone={dueRemindersCount + pendingCalls.length > 0 ? 'amber' : 'default'}
            onClick={() => onOpenSchedule('calls')}
          />
        </div>

        {/* Needs Your Tap Right Now */}
        <section className="space-y-3">
          <div>
            <h2 className="text-base font-bold text-[#0F1F1B]">
              Needs Your Tap Right Now
            </h2>
            <p className="text-sm text-[#5B6E68]">
              Confirm bookings, approve payments, reply to waiting patients, and make pending calls.
            </p>
          </div>

          {totalActionItems === 0 ? (
            <div className="flex items-center gap-3 rounded-2xl border border-[#BFE6D0] bg-[#E7F5EE] p-6 text-sm font-semibold text-[#146C43]">
              <CheckCircle2 className="h-6 w-6 shrink-0 text-[#0D8A5B]" />
              <span>
                All caught up! No pending approvals or waiting patients right now.
              </span>
            </div>
          ) : (
            <div className="space-y-3">
              {roughDraftsCount > 0 && onOpenDrafts && (
                <div className="flex flex-col gap-3 rounded-2xl border border-[#F6D57A] bg-[#FFFBEB] p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wide text-[#92400E]">
                      Rough Drafts ({roughDraftsCount})
                    </div>
                    <div className="mt-0.5 text-sm font-bold text-[#0F1F1B]">
                      {roughDraftsCount} unclear WhatsApp note{roughDraftsCount === 1 ? '' : 's'} saved safely
                    </div>
                    <div className="text-xs text-[#5B6E68]">
                      Tap to pick a #hashtag and file them in 1 click.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenDrafts}
                    className="inline-flex shrink-0 items-center justify-center rounded-xl bg-[#B45309] px-4 py-2 text-xs font-semibold text-white hover:bg-[#92400E]"
                  >
                    Open Rough Drafts
                  </button>
                </div>
              )}

              {pendingBookings.map((b) => (
                <div
                  key={b.id}
                  className="flex flex-col gap-3 rounded-2xl border border-[#E6ECE9] bg-white p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wide text-[#0F766E]">
                      Appointment Request · {b.lead_code}
                    </div>
                    <div className="mt-0.5 text-sm font-bold text-[#0F1F1B]">
                      {b.patient_first_name} — {b.service_requested}
                    </div>
                    <div className="text-xs text-[#5B6E68]">
                      Requested for {b.preferred_date} at {b.preferred_time}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      disabled={actingId === b.id}
                      onClick={() => void handleBookingDecision(b.id, 'confirm')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#0D8A5B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      Confirm
                    </button>
                    <button
                      type="button"
                      disabled={actingId === b.id}
                      onClick={() => void handleBookingDecision(b.id, 'decline')}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#FECACA] bg-white px-4 py-2 text-xs font-semibold text-[#B91C1C] hover:bg-[#FEE2E2] disabled:opacity-50"
                    >
                      <XCircle className="h-4 w-4" />
                      Decline
                    </button>
                  </div>
                </div>
              ))}

              {pendingApprovals.map((rec) => {
                const isOut = isExpenseRecord(rec);
                const dup = findDuplicateLedgerRecord(rec, records);
                const amtText = rec.amount_inr ? formatINR(rec.amount_inr) : 'Entry';
                const partyText = rec.party_name
                  ? ` ${isOut ? 'to' : 'from'} ${rec.party_name}`
                  : '';
                return (
                  <div
                    key={rec.id}
                    className={`flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between ${
                      isOut
                        ? 'border-[#FECACA] bg-[#FFF8F6]'
                        : 'border-[#BFE6D0] bg-[#F4FBF7]'
                    }`}
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                            isOut
                              ? 'bg-[#FEE2E2] text-[#B91C1C]'
                              : 'bg-[#E7F5EE] text-[#146C43]'
                          }`}
                        >
                          {isOut ? `Money out: ${amtText}${partyText}` : `Money in: ${amtText}${partyText}`}
                        </span>
                        <span className="font-mono text-xs font-semibold text-[#5B6E68]">
                          {rec.short_code}
                        </span>
                        {dup && (
                          <span className="inline-flex rounded-full border border-[#F6D57A] bg-[#FEF3C7] px-2 py-0.5 text-[10px] font-bold text-[#92400E]">
                            Possible duplicate of {dup.short_code}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-sm font-bold text-[#0F1F1B]">
                        {rec.description}
                      </div>
                      <div className="text-xs text-[#5B6E68]">
                        Please confirm before adding to totals.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void onApproveDraft(rec.id)}
                      className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#0D8A5B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0A734B] tabular-nums"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      Approve {amtText}
                    </button>
                  </div>
                );
              })}

              {waitingThreads.map((t) => (
                <div
                  key={t.id}
                  className="flex flex-col gap-3 rounded-2xl border border-[#FECACA] bg-white p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wide text-[#B91C1C]">
                      Waiting &gt;15 min
                    </div>
                    <div className="mt-0.5 text-sm font-bold text-[#0F1F1B]">
                      {t.display_title}
                    </div>
                    <div className="truncate text-xs text-[#5B6E68]">
                      {t.last_message_preview || 'Waiting for a reply from the clinic.'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenMessages}
                    className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#0D8A5B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0A734B]"
                  >
                    <MessageSquare className="h-4 w-4" />
                    Open Chat
                  </button>
                </div>
              ))}

              {pendingCalls.slice(0, 5).map((call) => (
                <div
                  key={call.id}
                  className="flex flex-col gap-3 rounded-2xl border border-[#E6ECE9] bg-white p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wide text-[#0F766E]">
                      Call to Make Today
                    </div>
                    <div className="mt-0.5 text-sm font-bold text-[#0F1F1B]">
                      {call.patient_name}
                    </div>
                    <div className="text-xs text-[#5B6E68]">
                      {call.reason.replace(/_/g, ' ')}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <a
                      href={`tel:${call.patient_phone}`}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#0D8A5B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0A734B]"
                    >
                      <PhoneCall className="h-4 w-4" />
                      Call Now
                    </a>
                    <button
                      type="button"
                      onClick={() => onOpenSchedule('calls')}
                      className="rounded-xl border border-[#E6ECE9] bg-white px-3 py-2 text-xs font-semibold text-[#5B6E68] hover:bg-[#F2F6F4]"
                    >
                      Log Result
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* One-Click WhatsApp Menu Remote — BOTTOM of Home Page */}
        <WhatsAppTouchRemote />
      </div>

      {/* Modal: + Walk-In Patient */}
      <DrawerModal
        open={modal === 'walkin'}
        onClose={() => setModal(null)}
        title="Add Walk-In Patient"
        subtitle="Creates the next queue token (#01, #02...) right away."
        maxWidthClass="max-w-md"
      >
        <form onSubmit={(e) => void submitWalkIn(e)} className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-[#0F1F1B]">
              Patient Name
            </label>
            <input
              type="text"
              required
              value={walkInDraft.patient_name}
              onChange={(e) =>
                setWalkInDraft({ ...walkInDraft, patient_name: e.target.value })
              }
              placeholder="e.g. Lakshmi Devi"
              className="mt-1 w-full rounded-xl border border-[#E6ECE9] px-3.5 py-2.5 text-sm focus:border-[#0D8A5B] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-sm font-semibold text-[#0F1F1B]">
              Phone Number (optional, for WhatsApp token update)
            </label>
            <input
              type="tel"
              value={walkInDraft.patient_phone}
              onChange={(e) =>
                setWalkInDraft({ ...walkInDraft, patient_phone: e.target.value })
              }
              placeholder="e.g. 9876543210"
              className="mt-1 w-full rounded-xl border border-[#E6ECE9] px-3.5 py-2.5 text-sm focus:border-[#0D8A5B] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-sm font-semibold text-[#0F1F1B]">
              Visit Type
            </label>
            <select
              value={walkInDraft.visit_type}
              onChange={(e) =>
                setWalkInDraft({
                  ...walkInDraft,
                  visit_type: e.target.value as QueueVisitType,
                })
              }
              className="mt-1 w-full rounded-xl border border-[#E6ECE9] bg-white px-3.5 py-2.5 text-sm"
            >
              <option value="walk_in">Walk-In</option>
              <option value="consultation">Doctor Consultation</option>
              <option value="panchakarma">Panchakarma Therapy</option>
              <option value="followup">Follow-Up Visit</option>
            </select>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#0D8A5B] py-3 text-sm font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
          >
            <Ticket className="h-4 w-4" />
            {saving ? 'Issuing Token...' : 'Issue Token Now'}
          </button>
        </form>
      </DrawerModal>

      {/* Modal: + Book Appointment */}
      <DrawerModal
        open={modal === 'booking'}
        onClose={() => setModal(null)}
        title="Book an Appointment"
        subtitle="Automatically checks for time clashes so slots are never double-booked."
        maxWidthClass="max-w-md"
      >
        {resources.length === 0 ? (
          <div className="space-y-3 text-sm text-[#5B6E68]">
            <p>
              Doctor and therapy-room slots are not set up yet. Open{' '}
              <strong>Setup → Check System Health</strong> to finish setting up the calendar.
            </p>
            <button
              type="button"
              onClick={() => {
                setModal(null);
                onOpenHealth();
              }}
              className="w-full rounded-xl bg-[#0D8A5B] py-2.5 text-sm font-semibold text-white"
            >
              Check System Health
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void submitBooking(e)} className="space-y-4">
            <div>
              <label className="block text-sm font-semibold text-[#0F1F1B]">
                Doctor or Therapy Room
              </label>
              <select
                value={bookingDraft.resource_id}
                onChange={(e) =>
                  setBookingDraft({ ...bookingDraft, resource_id: e.target.value })
                }
                className="mt-1 w-full rounded-xl border border-[#E6ECE9] bg-white px-3.5 py-2.5 text-sm"
              >
                {resources.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-semibold text-[#0F1F1B]">Date</label>
                <input
                  type="date"
                  required
                  value={bookingDraft.date}
                  onChange={(e) =>
                    setBookingDraft({ ...bookingDraft, date: e.target.value })
                  }
                  className="mt-1 w-full rounded-xl border border-[#E6ECE9] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-[#0F1F1B]">Time</label>
                <input
                  type="time"
                  required
                  value={bookingDraft.time}
                  onChange={(e) =>
                    setBookingDraft({ ...bookingDraft, time: e.target.value })
                  }
                  className="mt-1 w-full rounded-xl border border-[#E6ECE9] px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-sm font-semibold text-[#0F1F1B]">
                Patient Name
              </label>
              <input
                type="text"
                required
                value={bookingDraft.patient_name}
                onChange={(e) =>
                  setBookingDraft({ ...bookingDraft, patient_name: e.target.value })
                }
                placeholder="e.g. Srinivas Rao"
                className="mt-1 w-full rounded-xl border border-[#E6ECE9] px-3.5 py-2.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-[#0F1F1B]">
                Phone Number (optional)
              </label>
              <input
                type="tel"
                value={bookingDraft.patient_phone}
                onChange={(e) =>
                  setBookingDraft({ ...bookingDraft, patient_phone: e.target.value })
                }
                placeholder="e.g. 9876543210"
                className="mt-1 w-full rounded-xl border border-[#E6ECE9] px-3.5 py-2.5 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="w-full rounded-xl bg-[#0D8A5B] py-3 text-sm font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
            >
              {saving ? 'Booking...' : 'Confirm Appointment'}
            </button>
          </form>
        )}
      </DrawerModal>

      {/* Modal: + Set Reminder */}
      <DrawerModal
        open={modal === 'reminder'}
        onClose={() => setModal(null)}
        title="Set a Reminder"
        subtitle="Write naturally — for example: 'Tomorrow 10am call Ramesh'."
        maxWidthClass="max-w-md"
      >
        <form onSubmit={(e) => void submitReminder(e)} className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-[#0F1F1B]">
              What should we remind you about, and when?
            </label>
            <input
              type="text"
              required
              value={reminderDraft.text}
              onChange={(e) =>
                setReminderDraft({ ...reminderDraft, text: e.target.value })
              }
              placeholder="e.g. kal 10am call Ramesh for follow-up"
              className="mt-1 w-full rounded-xl border border-[#E6ECE9] px-3.5 py-2.5 text-sm focus:border-[#0D8A5B] focus:outline-none"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setReminderDraft({ ...reminderDraft, delivery_mode: 'text' })}
              className={`rounded-xl border py-2.5 text-sm font-semibold ${
                reminderDraft.delivery_mode === 'text'
                  ? 'border-[#0D8A5B] bg-[#EDF7F2] text-[#0F3D33]'
                  : 'border-[#E6ECE9] bg-white text-[#5B6E68]'
              }`}
            >
              Text Message
            </button>
            <button
              type="button"
              onClick={() => setReminderDraft({ ...reminderDraft, delivery_mode: 'voice' })}
              className={`rounded-xl border py-2.5 text-sm font-semibold ${
                reminderDraft.delivery_mode === 'voice'
                  ? 'border-[#0D8A5B] bg-[#EDF7F2] text-[#0F3D33]'
                  : 'border-[#E6ECE9] bg-white text-[#5B6E68]'
              }`}
            >
              Voice Note
            </button>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="w-full rounded-xl bg-[#0D8A5B] py-3 text-sm font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Reminder'}
          </button>
        </form>
      </DrawerModal>

      {/* Modal: + Record Payment / Expense */}
      <DrawerModal
        open={modal === 'money'}
        onClose={() => setModal(null)}
        title="Record Payment or Expense"
        subtitle="Saved straight to your clinic money book in ₹."
        maxWidthClass="max-w-md"
      >
        <form onSubmit={(e) => void submitMoney(e)} className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setMoneyDraft({ ...moneyDraft, record_type: 'payment' })}
              className={`rounded-xl border py-2.5 text-sm font-semibold ${
                moneyDraft.record_type === 'payment'
                  ? 'border-[#0D8A5B] bg-[#EDF7F2] text-[#146C43]'
                  : 'border-[#E6ECE9] bg-white text-[#5B6E68]'
              }`}
            >
              Payment Received
            </button>
            <button
              type="button"
              onClick={() => setMoneyDraft({ ...moneyDraft, record_type: 'expense' })}
              className={`rounded-xl border py-2.5 text-sm font-semibold ${
                moneyDraft.record_type === 'expense'
                  ? 'border-[#F6D57A] bg-[#FEF3C7] text-[#92400E]'
                  : 'border-[#E6ECE9] bg-white text-[#5B6E68]'
              }`}
            >
              Clinic Expense
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-semibold text-[#0F1F1B]">
                Amount (₹)
              </label>
              <input
                type="number"
                required
                min={1}
                step="0.01"
                value={moneyDraft.amount}
                onChange={(e) => setMoneyDraft({ ...moneyDraft, amount: e.target.value })}
                placeholder="1500"
                className="mt-1 w-full rounded-xl border border-[#E6ECE9] px-3.5 py-2.5 text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-[#0F1F1B]">
                Paid By
              </label>
              <select
                value={moneyDraft.payment_mode}
                onChange={(e) =>
                  setMoneyDraft({
                    ...moneyDraft,
                    payment_mode: e.target.value as 'UPI' | 'CASH' | 'CARD' | 'BANK',
                  })
                }
                className="mt-1 w-full rounded-xl border border-[#E6ECE9] bg-white px-3 py-2.5 text-sm"
              >
                <option value="UPI">UPI</option>
                <option value="CASH">Cash</option>
                <option value="CARD">Card</option>
                <option value="BANK">Bank Transfer</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-sm font-semibold text-[#0F1F1B]">
              Patient / Vendor Name (optional)
            </label>
            <input
              type="text"
              value={moneyDraft.party_name}
              onChange={(e) =>
                setMoneyDraft({ ...moneyDraft, party_name: e.target.value })
              }
              placeholder="e.g. Ramesh"
              className="mt-1 w-full rounded-xl border border-[#E6ECE9] px-3.5 py-2.5 text-sm"
            />
          </div>
          <div>
            <label className="block text-sm font-semibold text-[#0F1F1B]">
              Short Note
            </label>
            <input
              type="text"
              required
              value={moneyDraft.description}
              onChange={(e) =>
                setMoneyDraft({ ...moneyDraft, description: e.target.value })
              }
              placeholder={
                moneyDraft.record_type === 'payment'
                  ? 'e.g. Abhyanga session'
                  : 'e.g. Sesame oil purchase'
              }
              className="mt-1 w-full rounded-xl border border-[#E6ECE9] px-3.5 py-2.5 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="w-full rounded-xl bg-[#0D8A5B] py-3 text-sm font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Entry'}
          </button>
        </form>
      </DrawerModal>
    </div>
  );
}
