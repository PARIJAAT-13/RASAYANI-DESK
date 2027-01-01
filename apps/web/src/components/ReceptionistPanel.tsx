'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AdAttributionRow,
  BookingMode,
  BookingRequest,
  ClinicFaq,
  ClinicKnowledgeBase,
  ClinicService,
  ReceptionistContact,
  ReceptionistContactTag,
  ReceptionistConversation,
  ReceptionistMessage,
  RoiFunnelMetrics,
} from '@rasayani/receptionist';
import {
  BookOpen,
  CheckCircle2,
  Clock,
  MessageSquare,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  TrendingUp,
  UserPlus,
  Users,
  XCircle,
} from 'lucide-react';

type SubTab = 'inbox' | 'contacts' | 'kb';
type InboxFilter = 'all' | 'pending_confirm' | 'handed_off' | 'booked' | 'paused';

interface EnrichedConversation extends ReceptionistConversation {
  display_name: string | null;
  contact_tag: ReceptionistContactTag;
  ad_source: string | null;
  ad_headline: string | null;
  latest_message: string;
  has_pending_booking: boolean;
}

interface OverviewPayload {
  orgId: string;
  funnel: RoiFunnelMetrics;
  adAttribution: AdAttributionRow[];
  pendingBookings: BookingRequest[];
  conversations: EnrichedConversation[];
  contacts: ReceptionistContact[];
  knowledgeBase: ClinicKnowledgeBase | null;
}

const CONTACT_TAGS: ReceptionistContactTag[] = [
  'unknown',
  'family',
  'friend',
  'vendor',
  'staff',
  'existing_patient',
  'active_lead',
  'spam',
];

const TAG_BADGE: Record<ReceptionistContactTag, string> = {
  active_lead: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  existing_patient: 'bg-sky-100 text-sky-800 border-sky-200',
  family: 'bg-violet-100 text-violet-800 border-violet-200',
  friend: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  vendor: 'bg-amber-100 text-amber-800 border-amber-200',
  staff: 'bg-teal-100 text-teal-800 border-teal-200',
  spam: 'bg-rose-100 text-rose-800 border-rose-200',
  unknown: 'bg-slate-100 text-slate-600 border-slate-200',
};

const CONV_STATUS_BADGE: Record<string, string> = {
  active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  handed_off: 'bg-amber-50 text-amber-700 border-amber-200',
  booked: 'bg-sky-50 text-sky-700 border-sky-200',
  closed: 'bg-slate-100 text-slate-600 border-slate-200',
};

function formatPauseCountdown(pausedUntil: string | null): string | null {
  if (!pausedUntil) return null;
  const diffMs = new Date(pausedUntil).getTime() - Date.now();
  if (diffMs <= 0) return null;
  const hours = Math.floor(diffMs / 3_600_000);
  const mins = Math.floor((diffMs % 3_600_000) / 60_000);
  if (hours > 0) return `AI paused ${hours}h ${mins}m`;
  return `AI paused ${mins}m`;
}

import { useUiMode } from './ui/UiModeProvider';
import { logAndFormatError } from '@/lib/friendlyError';

export default function ReceptionistPanel({
  initialTab = 'inbox',
}: {
  initialTab?: SubTab;
} = {}) {
  const { isAdmin } = useUiMode();
  const [subTab, setSubTab] = useState<SubTab>(initialTab);
  useEffect(() => {
    setSubTab(initialTab);
  }, [initialTab]);
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Inbox state
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>('all');
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [threadMessages, setThreadMessages] = useState<ReceptionistMessage[]>([]);
  const [threadBookings, setThreadBookings] = useState<BookingRequest[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [sendingReply, setSendingReply] = useState(false);
  const [bookingNote, setBookingNote] = useState('');
  const [actingBookingId, setActingBookingId] = useState<string | null>(null);
  const [resumingAi, setResumingAi] = useState(false);

  // Contact Gatekeeper state
  const [contactSearch, setContactSearch] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newName, setNewName] = useState('');
  const [newTag, setNewTag] = useState<ReceptionistContactTag>('family');
  const [addingContact, setAddingContact] = useState(false);

  // KB editor state
  const [kbDraft, setKbDraft] = useState<{
    clinic_name: string;
    address: string;
    timings: string;
    booking_mode: BookingMode;
    languages: string[];
    services: ClinicService[];
    faqs: ClinicFaq[];
    policies: string;
  } | null>(null);
  const [savingKb, setSavingKb] = useState(false);

  const showToast = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    setTimeout(() => setToast(null), 5000);
  };

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/receptionist/overview', { cache: 'no-store' });
      const data = (await res.json()) as OverviewPayload & { error?: string };
      if (!res.ok) {
        showToast('err', logAndFormatError('receptionist-overview', data.error));
        return;
      }
      setOverview(data);
      if (data.knowledgeBase) {
        setKbDraft({
          clinic_name: data.knowledgeBase.clinic_name,
          address: data.knowledgeBase.address,
          timings: data.knowledgeBase.timings,
          booking_mode: data.knowledgeBase.booking_mode,
          languages: data.knowledgeBase.languages ?? ['English', 'Hindi', 'Telugu', 'Hinglish'],
          services: data.knowledgeBase.services ?? [],
          faqs: data.knowledgeBase.faqs ?? [],
          policies: data.knowledgeBase.policies ?? '',
        });
      }
      if (!selectedConvId && data.conversations.length > 0) {
        setSelectedConvId(data.conversations[0].id);
      }
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Network error');
    } finally {
      setLoading(false);
    }
  }, [selectedConvId]);

  const loadThread = useCallback(async (convId: string) => {
    setThreadLoading(true);
    try {
      const res = await fetch(`/api/receptionist/conversations/${convId}/messages`, {
        cache: 'no-store',
      });
      const data = (await res.json()) as {
        messages?: ReceptionistMessage[];
        bookings?: BookingRequest[];
        error?: string;
      };
      if (!res.ok) {
        showToast('err', data.error ?? 'Failed to load conversation messages.');
        return;
      }
      setThreadMessages(data.messages ?? []);
      setThreadBookings(data.bookings ?? []);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Network error');
    } finally {
      setThreadLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (selectedConvId) {
      void loadThread(selectedConvId);
    }
  }, [selectedConvId, loadThread]);

  const filteredConversations = useMemo(() => {
    const list = overview?.conversations ?? [];
    return list.filter((c) => {
      if (inboxFilter === 'pending_confirm') return c.has_pending_booking;
      if (inboxFilter === 'handed_off') return c.status === 'handed_off';
      if (inboxFilter === 'booked') return c.status === 'booked';
      if (inboxFilter === 'paused') return Boolean(formatPauseCountdown(c.ai_paused_until));
      return true;
    });
  }, [overview?.conversations, inboxFilter]);

  const selectedConv = useMemo(
    () => (overview?.conversations ?? []).find((c) => c.id === selectedConvId) ?? null,
    [overview?.conversations, selectedConvId]
  );

  const activePendingBooking = useMemo(
    () => threadBookings.find((b) => b.status === 'pending_staff_confirm') ?? null,
    [threadBookings]
  );

  const filteredContacts = useMemo(() => {
    const list = overview?.contacts ?? [];
    const q = contactSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (c) =>
        c.phone_e164.toLowerCase().includes(q) ||
        (c.display_name ?? '').toLowerCase().includes(q) ||
        c.tag.toLowerCase().includes(q)
    );
  }, [overview?.contacts, contactSearch]);

  const handleBookingAction = async (bookingId: string, action: 'confirm' | 'decline') => {
    setActingBookingId(bookingId);
    try {
      const res = await fetch(`/api/receptionist/bookings/${bookingId}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          staffNote: bookingNote.trim() || undefined,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        deliveryStatus?: string;
      };
      if (!res.ok) {
        showToast('err', data.error ?? 'Failed to update booking.');
        return;
      }
      setBookingNote('');
      showToast(
        'ok',
        action === 'confirm'
          ? `Booking confirmed & logged to ledger (${data.deliveryStatus ?? 'ok'}).`
          : `Booking declined (${data.deliveryStatus ?? 'ok'}).`
      );
      await loadOverview();
      if (selectedConvId) await loadThread(selectedConvId);
    } finally {
      setActingBookingId(null);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedConvId || !replyText.trim()) return;
    setSendingReply(true);
    try {
      const res = await fetch('/api/receptionist/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversation_id: selectedConvId,
          text: replyText.trim(),
        }),
      });
      const data = (await res.json()) as { error?: string; sent?: boolean };
      if (!res.ok) {
        showToast('err', data.error ?? 'Failed to send reply.');
        return;
      }
      setReplyText('');
      showToast(
        'ok',
        data.sent
          ? 'Manual reply sent! AI paused for 24h.'
          : 'Reply logged & AI paused for 24h (Meta creds not set).'
      );
      await loadOverview();
      await loadThread(selectedConvId);
    } finally {
      setSendingReply(false);
    }
  };

  const handleResumeAi = async (convId: string) => {
    setResumingAi(true);
    try {
      const res = await fetch(`/api/receptionist/conversations/${convId}/resume`, {
        method: 'POST',
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        showToast('err', data.error ?? 'Failed to resume AI.');
        return;
      }
      showToast('ok', 'AI Receptionist resumed for this conversation.');
      await loadOverview();
    } finally {
      setResumingAi(false);
    }
  };

  const handleUpdateContactTag = async (contactId: string, tag: ReceptionistContactTag) => {
    const res = await fetch(`/api/receptionist/contacts/${contactId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag }),
    });
    const data = (await res.json()) as { error?: string; contact?: ReceptionistContact };
    if (!res.ok) {
      showToast('err', data.error ?? 'Failed to update contact tag.');
      return;
    }
    setOverview((prev) =>
      prev
        ? {
            ...prev,
            contacts: prev.contacts.map((c) => (c.id === contactId ? data.contact! : c)),
          }
        : prev
    );
    showToast('ok', `Contact tag updated to "${tag}".`);
  };

  const handleAddContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPhone.trim()) return;
    setAddingContact(true);
    try {
      const res = await fetch('/api/receptionist/contacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone_e164: newPhone.trim(),
          display_name: newName.trim() || null,
          tag: newTag,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        showToast('err', data.error ?? 'Failed to save contact.');
        return;
      }
      setNewPhone('');
      setNewName('');
      showToast('ok', 'Contact saved to Gatekeeper.');
      await loadOverview();
    } finally {
      setAddingContact(false);
    }
  };

  const handleDeleteContact = async (contactId: string) => {
    const res = await fetch(`/api/receptionist/contacts/${contactId}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      showToast('err', 'Failed to delete contact.');
      return;
    }
    setOverview((prev) =>
      prev
        ? { ...prev, contacts: prev.contacts.filter((c) => c.id !== contactId) }
        : prev
    );
    showToast('ok', 'Contact removed.');
  };

  const handleSaveKb = async () => {
    if (!kbDraft) return;
    setSavingKb(true);
    try {
      const res = await fetch('/api/receptionist/knowledge-base', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(kbDraft),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        showToast('err', data.error ?? 'Failed to save knowledge base.');
        return;
      }
      showToast('ok', 'Clinic Knowledge Base saved!');
      await loadOverview();
    } finally {
      setSavingKb(false);
    }
  };

  const funnel = overview?.funnel ?? {
    inquiriesCaught: 0,
    qualifiedLeads: 0,
    bookingRequests: 0,
    confirmedBookings: 0,
    leadToBookingRate: 0,
    bookingConfirmRate: 0,
  };

  return (
    <div className="space-y-6">
      {toast && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-sm font-medium ${
            toast.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* ROI Funnel KPI Header (Admin Mode only to keep Simple Mode calm) */}
      {isAdmin && (
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500">
            <span>Inquiries Caught</span>
            <MessageSquare className="h-4 w-4 text-slate-400" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {funnel.inquiriesCaught}
          </p>
          <p className="mt-1 text-xs text-slate-500">Total WhatsApp Cloud threads</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500">
            <span>Qualified Leads</span>
            <Users className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {funnel.qualifiedLeads}
          </p>
          <p className="mt-1 text-xs text-slate-500">Active leads &amp; patients</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500">
            <span>Booking Requests</span>
            <Clock className="h-4 w-4 text-amber-600" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <p className="text-2xl font-bold text-slate-900">
              {funnel.bookingRequests}
            </p>
            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700 ring-1 ring-amber-200">
              {funnel.leadToBookingRate}% of leads
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500">Captured by AI Receptionist</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500">
            <span>Confirmed Bookings</span>
            <TrendingUp className="h-4 w-4 text-sky-600" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <p className="text-2xl font-bold text-slate-900">
              {funnel.confirmedBookings}
            </p>
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200">
              {funnel.bookingConfirmRate}% confirmed
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500">Confirmed + auto-booked</p>
        </div>
      </section>
      )}

      {/* Meta CTWA Ad Attribution (Admin Mode) */}
      {isAdmin && (overview?.adAttribution?.length ?? 0) > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="text-sm font-semibold text-slate-900">
            Meta Click-to-WhatsApp (CTWA) Ad Attribution
          </h3>
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-sm">
              <thead>
                <tr className="text-left text-xs font-semibold uppercase text-slate-500">
                  <th className="py-2 pr-4">Ad Source</th>
                  <th className="py-2 pr-4">Headline</th>
                  <th className="py-2 pr-4 text-right">Inquiries</th>
                  <th className="py-2 text-right">Confirmed Bookings</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {overview!.adAttribution.map((row, idx) => (
                  <tr key={`${row.adSource}-${idx}`}>
                    <td className="py-2 pr-4">
                      <span className="rounded-full bg-sky-50 px-2 py-0.5 text-xs font-semibold text-sky-700 ring-1 ring-sky-200">
                        {row.adSource}
                      </span>
                    </td>
                    <td className="py-2 pr-4 font-medium text-slate-900">
                      {row.adHeadline}
                    </td>
                    <td className="py-2 pr-4 text-right text-slate-700">
                      {row.inquiries}
                    </td>
                    <td className="py-2 text-right font-semibold text-emerald-700">
                      {row.confirmedBookings}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setSubTab('inbox')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition ${
              subTab === 'inbox'
                ? 'bg-[#0D8A5B] text-white'
                : 'bg-white text-[#5B6E68] ring-1 ring-[#E6ECE9] hover:bg-[#F2F6F4]'
            }`}
          >
            <MessageSquare className="h-4 w-4" />
            Patient Inquiries &amp; Bookings
          </button>
          <button
            type="button"
            onClick={() => setSubTab('contacts')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition ${
              subTab === 'contacts'
                ? 'bg-[#0D8A5B] text-white'
                : 'bg-white text-[#5B6E68] ring-1 ring-[#E6ECE9] hover:bg-[#F2F6F4]'
            }`}
          >
            <ShieldCheck className="h-4 w-4" />
            Who AI Replies To ({overview?.contacts.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('kb')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition ${
              subTab === 'kb'
                ? 'bg-[#0D8A5B] text-white'
                : 'bg-white text-[#5B6E68] ring-1 ring-[#E6ECE9] hover:bg-[#F2F6F4]'
            }`}
          >
            <BookOpen className="h-4 w-4" />
            Clinic Answers
          </button>
        </div>

        <button
          type="button"
          onClick={() => void loadOverview()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Reload
        </button>
      </div>

      {/* Sub-Tab 1: Live Inbox & 1-Tap Booking Queue */}
      {subTab === 'inbox' && (
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left Column: Conversation List */}
          <div className="rounded-xl border border-slate-200 bg-white shadow-sm lg:col-span-5">
            <div className="flex flex-wrap gap-1.5 border-b border-slate-100 p-3">
              {(
                [
                  ['all', 'All'],
                  ['pending_confirm', 'Pending Confirm'],
                  ['handed_off', 'Handed Off'],
                  ['booked', 'Booked'],
                  ['paused', 'AI Paused'],
                ] as Array<[InboxFilter, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setInboxFilter(key)}
                  className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                    inboxFilter === key
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="max-h-[560px] divide-y divide-slate-100 overflow-y-auto">
              {filteredConversations.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  No conversations match this filter yet.
                </div>
              ) : (
                filteredConversations.map((conv) => {
                  const pauseLabel = formatPauseCountdown(conv.ai_paused_until);
                  const isSelected = conv.id === selectedConvId;
                  return (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => setSelectedConvId(conv.id)}
                      className={`block w-full p-4 text-left transition ${
                        isSelected ? 'bg-emerald-50/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold text-slate-700">
                            {conv.lead_code}
                          </span>
                          <span className="text-sm font-semibold text-slate-900">
                            {conv.display_name || 'Guest'}
                          </span>
                        </div>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                            CONV_STATUS_BADGE[conv.status] ?? CONV_STATUS_BADGE.active
                          }`}
                        >
                          {conv.status.replace('_', ' ')}
                        </span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            TAG_BADGE[conv.contact_tag]
                          }`}
                        >
                          {conv.contact_tag.replace('_', ' ')}
                        </span>
                        {conv.ad_source && (
                          <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold text-sky-800">
                            CTWA Ad
                          </span>
                        )}
                        {conv.has_pending_booking && (
                          <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                            Confirm Slot
                          </span>
                        )}
                        {pauseLabel && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                            <PauseCircle className="h-3 w-3" />
                            {pauseLabel}
                          </span>
                        )}
                      </div>

                      {conv.latest_message && (
                        <p className="mt-1.5 line-clamp-1 text-xs text-slate-500">
                          {conv.latest_message}
                        </p>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Column: Thread + 1-Tap Booking Banner + Manual Reply */}
          <div className="flex flex-col rounded-xl border border-slate-200 bg-white shadow-sm lg:col-span-7">
            {!selectedConv ? (
              <div className="flex h-full min-h-[420px] items-center justify-center p-8 text-sm text-slate-500">
                Select a conversation to view messages and confirm slots.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-bold text-emerald-700">
                        {selectedConv.lead_code}
                      </span>
                      <span className="text-base font-semibold text-slate-900">
                        {selectedConv.display_name || 'Guest'}
                      </span>
                      <span className="font-mono text-xs text-slate-500">
                        {selectedConv.phone_e164}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500">
                      Language: {selectedConv.language_detected}
                      {selectedConv.handoff_reason
                        ? ` · Handoff: ${selectedConv.handoff_reason}`
                        : ''}
                    </p>
                  </div>

                  {formatPauseCountdown(selectedConv.ai_paused_until) && (
                    <button
                      type="button"
                      disabled={resumingAi}
                      onClick={() => void handleResumeAi(selectedConv.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <PlayCircle className="h-4 w-4" />
                      Resume AI Now
                    </button>
                  )}
                </div>

                {/* Inline 1-Tap Confirm Slot Banner */}
                {activePendingBooking && (
                  <div className="border-b border-amber-200 bg-amber-50 p-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <p className="text-sm font-bold text-amber-900">
                          Booking Request: {activePendingBooking.service_requested}
                        </p>
                        <p className="text-xs text-amber-800">
                          {activePendingBooking.patient_first_name} ·{' '}
                          {activePendingBooking.preferred_date} at{' '}
                          {activePendingBooking.preferred_time}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={bookingNote}
                          onChange={(e) => setBookingNote(e.target.value)}
                          placeholder="Optional note (e.g. Room 2)"
                          className="rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-400"
                        />
                        <button
                          type="button"
                          disabled={actingBookingId === activePendingBooking.id}
                          onClick={() =>
                            void handleBookingAction(activePendingBooking.id, 'confirm')
                          }
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          1-Tap Confirm Slot
                        </button>
                        <button
                          type="button"
                          disabled={actingBookingId === activePendingBooking.id}
                          onClick={() =>
                            void handleBookingAction(activePendingBooking.id, 'decline')
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Decline
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Messages */}
                <div className="flex-1 space-y-3 overflow-y-auto p-4" style={{ maxHeight: 380 }}>
                  {threadLoading ? (
                    <div className="py-10 text-center text-xs text-slate-400">
                      Loading messages...
                    </div>
                  ) : threadMessages.length === 0 ? (
                    <div className="py-10 text-center text-xs text-slate-400">
                      No messages in this thread yet.
                    </div>
                  ) : (
                    threadMessages.map((msg) => {
                      const isInbound = msg.direction === 'inbound';
                      const isHuman = msg.direction === 'outbound_human';
                      return (
                        <div
                          key={msg.id}
                          className={`flex ${isInbound ? 'justify-start' : 'justify-end'}`}
                        >
                          <div
                            className={`max-w-[80%] rounded-xl px-3.5 py-2 text-sm shadow-sm ${
                              isInbound
                                ? 'border border-slate-200 bg-slate-50 text-slate-900'
                                : isHuman
                                  ? 'bg-emerald-700 text-white'
                                  : 'bg-sky-600 text-white'
                            }`}
                          >
                            <div
                              className={`mb-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                                isInbound ? 'text-slate-400' : 'text-white/80'
                              }`}
                            >
                              {isInbound
                                ? 'Patient'
                                : isHuman
                                  ? 'Human Staff'
                                  : 'AI Receptionist'}
                              {msg.safety_flag ? ` · ${msg.safety_flag}` : ''}
                            </div>
                            <p className="whitespace-pre-wrap">{msg.body_text}</p>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Manual Staff Reply */}
                <form
                  onSubmit={(e) => void handleSendReply(e)}
                  className="border-t border-slate-100 p-3"
                >
                  <p className="mb-1.5 text-[11px] text-slate-500">
                    Sending a manual staff reply automatically pauses AI for 24 hours.
                  </p>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      placeholder="Write a reply to the patient..."
                      className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <button
                      type="submit"
                      disabled={sendingReply || !replyText.trim()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      <Send className="h-4 w-4" />
                      Send
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>
        </section>
      )}

      {/* Sub-Tab 2: Contact Gatekeeper */}
      {subTab === 'contacts' && (
        <section className="space-y-4">
          <form
            onSubmit={(e) => void handleAddContact(e)}
            className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
          >
            <div>
              <label className="block text-xs font-semibold text-slate-600">
                Phone (E.164)
              </label>
              <input
                type="text"
                required
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                placeholder="+919876543210"
                className="mt-1 w-48 rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600">
                Display Name
              </label>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Mom / Vendor"
                className="mt-1 w-48 rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600">
                Gatekeeper Tag
              </label>
              <select
                value={newTag}
                onChange={(e) => setNewTag(e.target.value as ReceptionistContactTag)}
                className="mt-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm"
              >
                {CONTACT_TAGS.map((t) => (
                  <option key={t} value={t}>
                    {t.replace('_', ' ')}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              disabled={addingContact}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              <UserPlus className="h-4 w-4" />
              Add Contact
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="flex items-center gap-2 border-b border-slate-100 p-4">
              <Search className="h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={contactSearch}
                onChange={(e) => setContactSearch(e.target.value)}
                placeholder="Search contacts by name, phone, or tag..."
                className="w-full text-sm text-slate-900 focus:outline-none"
              />
            </div>

            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-100 text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Name</th>
                    <th className="px-4 py-3">Phone</th>
                    <th className="px-4 py-3">Ad Source</th>
                    <th className="px-4 py-3">Tag (Auto-Saves)</th>
                    <th className="px-4 py-3 text-right">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredContacts.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                        No contacts found.
                      </td>
                    </tr>
                  ) : (
                    filteredContacts.map((c) => (
                      <tr key={c.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3 font-medium text-slate-900">
                          {c.display_name || '—'}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-600">
                          {c.phone_e164}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-500">
                          {c.ad_source ?? 'direct'}
                        </td>
                        <td className="px-4 py-3">
                          <select
                            value={c.tag}
                            onChange={(e) =>
                              void handleUpdateContactTag(
                                c.id,
                                e.target.value as ReceptionistContactTag
                              )
                            }
                            className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${
                              TAG_BADGE[c.tag]
                            }`}
                          >
                            {CONTACT_TAGS.map((t) => (
                              <option key={t} value={t}>
                                {t.replace('_', ' ')}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => void handleDeleteContact(c.id)}
                            className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            title="Delete contact"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* Sub-Tab 3: Clinic Knowledge Base Editor */}
      {subTab === 'kb' && (
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          {!kbDraft ? (
            <p className="text-sm text-slate-500">
              No knowledge base row found yet. Apply migration 007 in Supabase to seed it.
            </p>
          ) : (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    Clinic Knowledge Base &amp; Booking Mode
                  </h3>
                  <p className="text-xs text-slate-500">
                    The AI Receptionist only answers facts verified here.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={savingKb}
                  onClick={() => void handleSaveKb()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  <Save className="h-4 w-4" />
                  {savingKb ? 'Saving...' : 'Save Changes'}
                </button>
              </div>

              {/* Prominent Booking Mode Toggle */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setKbDraft({ ...kbDraft, booking_mode: 'request_slot' })}
                  className={`rounded-xl border p-4 text-left transition ${
                    kbDraft.booking_mode === 'request_slot'
                      ? 'border-emerald-600 bg-emerald-50 ring-1 ring-emerald-600'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="text-sm font-bold text-slate-900">
                    Request Slot — Staff Confirms
                  </div>
                  <div className="mt-1 text-xs text-slate-600">
                    AI collects details and queues a 1-Tap Confirm alert for staff.
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setKbDraft({ ...kbDraft, booking_mode: 'auto_book' })}
                  className={`rounded-xl border p-4 text-left transition ${
                    kbDraft.booking_mode === 'auto_book'
                      ? 'border-sky-600 bg-sky-50 ring-1 ring-sky-600'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="text-sm font-bold text-slate-900">
                    Auto-Book — Instant Confirm
                  </div>
                  <div className="mt-1 text-xs text-slate-600">
                    AI confirms immediately and logs the booking in the internal ledger.
                  </div>
                </button>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    Clinic Name
                  </label>
                  <input
                    type="text"
                    value={kbDraft.clinic_name}
                    onChange={(e) => setKbDraft({ ...kbDraft, clinic_name: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    Timings
                  </label>
                  <input
                    type="text"
                    value={kbDraft.timings}
                    onChange={(e) => setKbDraft({ ...kbDraft, timings: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-xs font-semibold text-slate-600">
                    Address
                  </label>
                  <input
                    type="text"
                    value={kbDraft.address}
                    onChange={(e) => setKbDraft({ ...kbDraft, address: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-xs font-semibold text-slate-600">
                    Policies (discounts, cancellation, medical escalation)
                  </label>
                  <textarea
                    rows={3}
                    value={kbDraft.policies}
                    onChange={(e) => setKbDraft({ ...kbDraft, policies: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              {/* Services Editor */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <h4 className="text-sm font-semibold text-slate-900">
                    Services &amp; Verified Pricing
                  </h4>
                  <button
                    type="button"
                    onClick={() =>
                      setKbDraft({
                        ...kbDraft,
                        services: [
                          ...kbDraft.services,
                          { name: '', price_inr: 0, duration_mins: 30, description: '' },
                        ],
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Service
                  </button>
                </div>
                <div className="space-y-2">
                  {kbDraft.services.map((svc, idx) => (
                    <div
                      key={idx}
                      className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 md:grid-cols-12"
                    >
                      <input
                        type="text"
                        placeholder="Service name"
                        value={svc.name}
                        onChange={(e) => {
                          const next = [...kbDraft.services];
                          next[idx] = { ...svc, name: e.target.value };
                          setKbDraft({ ...kbDraft, services: next });
                        }}
                        className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs md:col-span-3"
                      />
                      <input
                        type="number"
                        placeholder="₹ Price"
                        value={svc.price_inr}
                        onChange={(e) => {
                          const next = [...kbDraft.services];
                          next[idx] = { ...svc, price_inr: Number(e.target.value) || 0 };
                          setKbDraft({ ...kbDraft, services: next });
                        }}
                        className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs md:col-span-2"
                      />
                      <input
                        type="number"
                        placeholder="Mins"
                        value={svc.duration_mins}
                        onChange={(e) => {
                          const next = [...kbDraft.services];
                          next[idx] = {
                            ...svc,
                            duration_mins: Number(e.target.value) || 30,
                          };
                          setKbDraft({ ...kbDraft, services: next });
                        }}
                        className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs md:col-span-2"
                      />
                      <input
                        type="text"
                        placeholder="Description"
                        value={svc.description}
                        onChange={(e) => {
                          const next = [...kbDraft.services];
                          next[idx] = { ...svc, description: e.target.value };
                          setKbDraft({ ...kbDraft, services: next });
                        }}
                        className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs md:col-span-4"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setKbDraft({
                            ...kbDraft,
                            services: kbDraft.services.filter((_, i) => i !== idx),
                          })
                        }
                        className="flex items-center justify-center rounded text-slate-400 hover:bg-rose-50 hover:text-rose-600 md:col-span-1"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* FAQs Editor */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <h4 className="text-sm font-semibold text-slate-900">FAQs</h4>
                  <button
                    type="button"
                    onClick={() =>
                      setKbDraft({
                        ...kbDraft,
                        faqs: [...kbDraft.faqs, { q: '', a: '' }],
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add FAQ
                  </button>
                </div>
                <div className="space-y-2">
                  {kbDraft.faqs.map((faq, idx) => (
                    <div
                      key={idx}
                      className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 md:grid-cols-12"
                    >
                      <input
                        type="text"
                        placeholder="Question"
                        value={faq.q}
                        onChange={(e) => {
                          const next = [...kbDraft.faqs];
                          next[idx] = { ...faq, q: e.target.value };
                          setKbDraft({ ...kbDraft, faqs: next });
                        }}
                        className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs md:col-span-4"
                      />
                      <input
                        type="text"
                        placeholder="Verified answer"
                        value={faq.a}
                        onChange={(e) => {
                          const next = [...kbDraft.faqs];
                          next[idx] = { ...faq, a: e.target.value };
                          setKbDraft({ ...kbDraft, faqs: next });
                        }}
                        className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs md:col-span-7"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setKbDraft({
                            ...kbDraft,
                            faqs: kbDraft.faqs.filter((_, i) => i !== idx),
                          })
                        }
                        className="flex items-center justify-center rounded text-slate-400 hover:bg-rose-50 hover:text-rose-600 md:col-span-1"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
