'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatINR } from '@rasayani/shared/parser';
import type {
  AssistantNote,
  InboxLabel,
  InboxThread,
  LedgerRecord,
  ReminderDeliveryMode,
  VoiceProfile,
} from '@rasayani/shared/types';
import {
  AlarmClock,
  ArrowLeft,
  BadgeCheck,
  CalendarCheck2,
  Check,
  CheckCircle2,
  Clock,
  IndianRupee,
  Lock,
  MapPin,
  MessageSquare,
  PanelRightClose,
  PanelRightOpen,
  PlayCircle,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Ticket,
  User,
  Users,
  X,
} from 'lucide-react';
import { useToast } from '../ui/ToastProvider';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useUiMode } from '../ui/UiModeProvider';
import { SkeletonRows, StatusBadge } from '../ui/Primitives';
import WhatsAppTouchRemote from '../hubs/WhatsAppTouchRemote';
import { logAndFormatError } from '@/lib/friendlyError';

interface EnrichedThread extends InboxThread {
  notes_count?: number;
}

interface StaffRow {
  id: string;
  display_name: string;
  role: string;
  is_online: boolean;
  shift_start_ist: string;
  shift_end_ist: string;
  allowed_labels: string[];
}

interface TimelineEntry {
  id: string;
  kind: 'message' | 'internal_note';
  direction?: 'inbound' | 'outbound_ai' | 'outbound_human';
  author: string;
  body: string;
  mentions?: string[];
  created_at: string;
}

type FilterPill =
  | 'all'
  | 'unread'
  | 'vip'
  | 'booking'
  | 'staff_group'
  | 'sla_15';

interface QuickTemplateItem {
  id: string;
  label: string;
  text: string;
  isCustom?: boolean;
}

const DEFAULT_TEMPLATES: QuickTemplateItem[] = [
  {
    id: 'slot-confirmed',
    label: 'Slot Confirmed',
    text: 'Namaste! Your appointment at Rasayani Ayurveda, Hyderabad is confirmed. Please arrive 10 minutes prior.',
  },
  {
    id: 'reschedule',
    label: 'Reschedule',
    text: 'Namaste! We would be happy to reschedule your therapy slot. Please share your preferred date and time.',
  },
  {
    id: 'location',
    label: 'Location / Map',
    text: 'Rasayani Ayurveda, Hyderabad - Timings: Mon to Sat, 9:30 AM to 7:30 PM IST. Reply here if you need directions.',
  },
  {
    id: 'prescription',
    label: 'Prescription Link',
    text: 'Namaste! Your post-therapy care instructions and prescription summary have been prepared by our Vaidya desk.',
  },
];

function formatRelativeIST(iso: string | null | undefined): string {
  if (!iso) return '';
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return '';
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return 'Now';
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Kolkata',
  }).format(new Date(ts));
}

function formatTimeIST(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  }).format(new Date(iso));
}

function formatDatePillIST(iso: string): string {
  const dateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
  }).format(new Date(iso));
  const todayStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
  }).format(new Date());
  if (dateStr === todayStr) return 'Today';
  const yesterday = new Date(Date.now() - 86_400_000);
  const yStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
  }).format(yesterday);
  if (dateStr === yStr) return 'Yesterday';
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format(new Date(iso));
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((p) => p[0]?.toUpperCase() ?? '').join('') || 'RD';
}

function isSlaOver15m(t: EnrichedThread): boolean {
  return Boolean(
    t.is_unanswered &&
      t.last_inbound_at &&
      Date.now() - new Date(t.last_inbound_at).getTime() > 15 * 60_000
  );
}

interface WhatsAppSplitWorkspaceProps {
  records: LedgerRecord[];
  onUnansweredCountChange: (count: number) => void;
  onSlaCountChange: (count: number) => void;
  onOpenBillingDrafts: () => void;
  onOpenPatientsBookings: () => void;
  onOpenSchedule: () => void;
}

export default function WhatsAppSplitWorkspace({
  records,
  onUnansweredCountChange,
  onSlaCountChange,
  onOpenBillingDrafts,
  onOpenPatientsBookings,
  onOpenSchedule,
}: WhatsAppSplitWorkspaceProps) {
  const { pushToast } = useToast();
  const { subscribe } = useLiveSync();
  const { isAdmin } = useUiMode();

  // Threads & metadata
  const [loadingList, setLoadingList] = useState(true);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [threads, setThreads] = useState<EnrichedThread[]>([]);
  const [labels, setLabels] = useState<InboxLabel[]>([]);
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [customTemplates, setCustomTemplates] = useState<QuickTemplateItem[]>([]);

  // Selection & Filters
  const [filterPill, setFilterPill] = useState<FilterPill>('all');
  const [listSearch, setListSearch] = useState('');
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(true);

  // Timeline
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const [loadingTimeline, setLoadingTimeline] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState('');
  const timelineEndRef = useRef<HTMLDivElement | null>(null);

  // Composer (STRICT dual-mode visual separation)
  const [composerMode, setComposerMode] = useState<'reply' | 'note'>('reply');
  const [composerText, setComposerText] = useState('');
  const [sending, setSending] = useState(false);
  const [slashPopoverOpen, setSlashPopoverOpen] = useState(false);

  // Action Drawer state
  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [ticketTitle, setTicketTitle] = useState('');
  const [ticketPriority, setTicketPriority] = useState<'normal' | 'high' | 'urgent'>('normal');
  const [reminderPopoverOpen, setReminderPopoverOpen] = useState(false);
  const [reminderText, setReminderText] = useState('');
  const [reminderMode, setReminderMode] = useState<ReminderDeliveryMode>('text');
  const [reminderVoiceId, setReminderVoiceId] = useState<string>('');
  const [drawerVoiceProfiles, setDrawerVoiceProfiles] = useState<VoiceProfile[]>([]);
  const [aiActionBusy, setAiActionBusy] = useState(false);

  const loadInbox = useCallback(async (silent = false) => {
    if (!silent) {
      setLoadingList(true);
      setSetupError(null);
    }
    try {
      const res = await fetch('/api/inbox?status=all', { cache: 'no-store' });
      const json = (await res.json()) as {
        threads?: EnrichedThread[];
        labels?: InboxLabel[];
        staff?: StaffRow[];
        error?: string;
      };
      if (!res.ok) {
        if (!silent) setSetupError(logAndFormatError('inbox', json.error));
        return;
      }
      const nextThreads = json.threads ?? [];
      setThreads(nextThreads);
      setLabels(json.labels ?? []);
      setStaff(json.staff ?? []);
      const unanswered = nextThreads.filter((t) => t.is_unanswered).length;
      const sla = nextThreads.filter(isSlaOver15m).length;
      onUnansweredCountChange(unanswered);
      onSlaCountChange(sla);
      if (!selectedThreadId && nextThreads.length > 0 && typeof window !== 'undefined' && window.innerWidth >= 1024) {
        setSelectedThreadId(nextThreads[0].id);
      }
    } catch (err) {
      if (!silent) {
        setSetupError(err instanceof Error ? err.message : 'Unable to load inbox.');
      }
    } finally {
      if (!silent) setLoadingList(false);
    }
  }, [onUnansweredCountChange, onSlaCountChange, selectedThreadId]);

  const loadTemplates = useCallback(async () => {
    try {
      const [astRes, vpRes] = await Promise.all([
        fetch('/api/assistant/overview', { cache: 'no-store' }),
        fetch('/api/voice-profiles', { cache: 'no-store' }),
      ]);
      if (astRes.ok) {
        const json = (await astRes.json()) as { notes?: AssistantNote[] };
        const tmplNotes = (json.notes ?? []).filter((n) => n.category === 'template');
        setCustomTemplates(
          tmplNotes.map((n) => ({
            id: n.id,
            label: n.title,
            text: n.content,
            isCustom: true,
          }))
        );
      }
      if (vpRes.ok) {
        const vpJson = (await vpRes.json()) as { profiles?: VoiceProfile[] };
        const list = vpJson.profiles ?? [];
        setDrawerVoiceProfiles(list);
        const def = list.find((p) => p.is_default) ?? list[0];
        if (def) setReminderVoiceId(def.id);
      }
    } catch {
      // Optional templates & voice profiles lookup
    }
  }, []);

  const loadThreadDetail = useCallback(async (tid: string, silent = false) => {
    if (!silent) setLoadingTimeline(true);
    try {
      const res = await fetch(`/api/inbox/${tid}`, { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as { timeline?: TimelineEntry[] };
      const nextTimeline = json.timeline ?? [];
      setTimeline((prev) => {
        if (silent && prev.length === nextTimeline.length && prev[prev.length - 1]?.id === nextTimeline[nextTimeline.length - 1]?.id) {
          return prev;
        }
        return nextTimeline;
      });
      if (!silent) {
        setTimeout(() => timelineEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 60);
      }
    } finally {
      if (!silent) setLoadingTimeline(false);
    }
  }, []);

  useEffect(() => {
    void loadInbox(false);
    void loadTemplates();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (selectedThreadId) {
      void loadThreadDetail(selectedThreadId, false);
    }
  }, [selectedThreadId, loadThreadDetail]);

  // Delta-only silent refresh on WhatsApp/ledger/reminder updates (preserves composer & scroll)
  useEffect(() => {
    return subscribe(['inbox', 'ledger', 'reminders'], () => {
      void loadInbox(true);
      if (selectedThreadId) {
        void loadThreadDetail(selectedThreadId, true);
      }
    });
  }, [subscribe, loadInbox, loadThreadDetail, selectedThreadId]);

  const allTemplates = useMemo(
    () => [...DEFAULT_TEMPLATES, ...customTemplates],
    [customTemplates]
  );

  const pendingDrafts = useMemo(
    () => records.filter((r) => r.status === 'draft_pending_approval'),
    [records]
  );
  const pendingDraftTotal = useMemo(
    () => pendingDrafts.reduce((sum, r) => sum + (r.amount_inr ?? 0), 0),
    [pendingDrafts]
  );

  const pillCounts = useMemo(() => {
    return {
      unread: threads.filter((t) => t.is_unanswered || t.unread_count > 0).length,
      sla: threads.filter(isSlaOver15m).length,
    };
  }, [threads]);

  const filteredThreads = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    return threads.filter((t) => {
      if (filterPill === 'unread' && !t.is_unanswered && t.unread_count === 0) return false;
      if (
        filterPill === 'vip' &&
        !t.labels.some((l) => l.toLowerCase().includes('vip'))
      ) {
        return false;
      }
      if (
        filterPill === 'booking' &&
        !t.labels.some((l) => l.toLowerCase().includes('book'))
      ) {
        return false;
      }
      if (filterPill === 'staff_group' && t.channel !== 'baileys_group') return false;
      if (filterPill === 'sla_15' && !isSlaOver15m(t)) return false;

      if (!q) return true;
      return (
        t.display_title.toLowerCase().includes(q) ||
        (t.last_message_preview?.toLowerCase().includes(q) ?? false) ||
        t.labels.some((l) => l.toLowerCase().includes(q)) ||
        t.external_chat_id.toLowerCase().includes(q)
      );
    });
  }, [threads, filterPill, listSearch]);

  const selectedThread = useMemo(
    () => threads.find((t) => t.id === selectedThreadId) ?? null,
    [threads, selectedThreadId]
  );

  const visibleTimeline = useMemo(() => {
    const q = chatSearchQuery.trim().toLowerCase();
    if (!q) return timeline;
    return timeline.filter(
      (entry) =>
        entry.body.toLowerCase().includes(q) ||
        entry.author.toLowerCase().includes(q)
    );
  }, [timeline, chatSearchQuery]);

  const groupedTimeline = useMemo(() => {
    const groups: Array<{ dateLabel: string; entries: TimelineEntry[] }> = [];
    for (const entry of visibleTimeline) {
      const label = formatDatePillIST(entry.created_at);
      const last = groups[groups.length - 1];
      if (!last || last.dateLabel !== label) {
        groups.push({ dateLabel: label, entries: [entry] });
      } else {
        last.entries.push(entry);
      }
    }
    return groups;
  }, [visibleTimeline]);

  const handleComposerChange = (val: string) => {
    setComposerText(val);
    if (composerMode === 'reply' && val === '/') {
      setSlashPopoverOpen(true);
    } else if (slashPopoverOpen && !val.startsWith('/')) {
      setSlashPopoverOpen(false);
    }
  };

  const handleComposerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedThreadId || !composerText.trim() || sending) return;
    setSending(true);
    setSlashPopoverOpen(false);
    try {
      const payload =
        composerMode === 'note'
          ? { action: 'add_note', noteBody: composerText.trim() }
          : { action: 'reply', text: composerText.trim() };

      const res = await fetch(`/api/inbox/${selectedThreadId}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { error?: string; sentToWhatsApp?: boolean };
      if (!res.ok) {
        pushToast(json.error ?? 'Failed to send.', 'error');
        return;
      }
      setComposerText('');
      if (composerMode === 'note') {
        pushToast('Private internal note saved — NOT sent to WhatsApp.', 'warning');
      } else {
        pushToast('WhatsApp reply sent & response time recorded.', 'success');
      }
      await loadThreadDetail(selectedThreadId);
      await loadInbox();
    } finally {
      setSending(false);
    }
  };

  const handleThreadAction = async (
    payload: Record<string, unknown>,
    successMsg: string
  ) => {
    if (!selectedThreadId) return;
    const res = await fetch(`/api/inbox/${selectedThreadId}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = (await res.json()) as { error?: string; ticket?: { short_code?: string } };
    if (!res.ok) {
      pushToast(json.error ?? 'Action failed.', 'error');
      return;
    }
    pushToast(
      json.ticket?.short_code
        ? `${successMsg} (${json.ticket.short_code})`
        : successMsg,
      'success'
    );
    await loadInbox();
    await loadThreadDetail(selectedThreadId);
  };

  const handleResumeAi = async () => {
    if (!selectedThread?.linked_conversation_id) return;
    setAiActionBusy(true);
    try {
      const res = await fetch(
        `/api/receptionist/conversations/${selectedThread.linked_conversation_id}/resume`,
        { method: 'POST' }
      );
      if (!res.ok) {
        pushToast('Could not resume AI Receptionist for this thread.', 'error');
        return;
      }
      pushToast('AI Receptionist resumed for this patient conversation.', 'success');
    } finally {
      setAiActionBusy(false);
    }
  };

  const handleQuickReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reminderText.trim()) return;
    const res = await fetch('/api/reminders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        naturalText: `${reminderText.trim()} (re: ${selectedThread?.display_title ?? 'patient'})`,
        delivery_mode: reminderMode,
        voice_profile_id:
          reminderMode !== 'text' && reminderVoiceId ? reminderVoiceId : null,
        escalation_enabled: reminderMode === 'urgent_voice',
      }),
    });
    const json = (await res.json()) as {
      reminder?: { short_code: string };
      error?: string;
    };
    if (!res.ok) {
      pushToast(json.error ?? 'Failed to schedule reminder.', 'error');
      return;
    }
    pushToast(
      `Reminder scheduled: ${json.reminder?.short_code ?? 'RM-xxxx'} (${reminderMode}).`,
      'success'
    );
    setReminderText('');
    setReminderPopoverOpen(false);
  };

  const handleToggleAgentOnline = async (agent: StaffRow) => {
    const res = await fetch(`/api/inbox/staff/${agent.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_online: !agent.is_online }),
    });
    if (res.ok) {
      pushToast(
        `${agent.display_name} is now ${!agent.is_online ? 'Online' : 'Offline'}.`,
        'info'
      );
      await loadInbox();
    }
  };

  const insertTemplate = (text: string) => {
    setComposerMode('reply');
    setComposerText(text);
    setSlashPopoverOpen(false);
  };

  const channelDotColor = (ch: InboxThread['channel']) =>
    ch === 'meta_cloud'
      ? 'bg-[#0D8A5B]'
      : ch === 'baileys_group'
        ? 'bg-[#0F766E]'
        : 'bg-[#D4A74A]';

  const channelLabel = (ch: InboxThread['channel']) =>
    ch === 'meta_cloud'
      ? 'Patient WhatsApp'
      : ch === 'baileys_group'
        ? 'Staff WhatsApp Group'
        : 'Staff WhatsApp';

  const renderNoteWithMentions = (body: string) => {
    const parts = body.split(/(@[A-Za-z0-9_]+)/g);
    return parts.map((part, idx) =>
      part.startsWith('@') ? (
        <span
          key={idx}
          className="rounded bg-[#FDE68A] px-1 font-semibold text-[#78350F]"
        >
          {part}
        </span>
      ) : (
        <React.Fragment key={idx}>{part}</React.Fragment>
      )
    );
  };

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-white">
      {/* ─── PANE 1: CONVERSATIONS LIST ─── */}
      <aside
        className={`${
          selectedThreadId ? 'hidden lg:flex' : 'flex'
        } w-full shrink-0 flex-col border-r border-[#E6ECE9] bg-white lg:w-[310px]`}
      >
        <div className="border-b border-[#E6ECE9] p-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#0F1F1B]">Conversations</h2>
            <button
              type="button"
              onClick={() => void loadInbox()}
              className="rounded-lg p-1.5 text-[#5B6E68] hover:bg-[#F2F6F4] hover:text-[#0F1F1B]"
              title="Refresh conversations"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#849690]" />
            <input
              type="text"
              value={listSearch}
              onChange={(e) => setListSearch(e.target.value)}
              placeholder="Search name, label, message..."
              className="w-full rounded-lg border border-[#E6ECE9] bg-[#F2F6F4] py-1.5 pl-8 pr-3 text-xs text-[#0F1F1B] placeholder-[#849690] focus:border-[#0D8A5B] focus:bg-white focus:outline-none"
            />
          </div>

          {/* Filter Pills */}
          <div className="flex flex-wrap gap-1">
            {(
              [
                ['all', 'All'],
                ['unread', `Unread (${pillCounts.unread})`],
                ['vip', 'VIP'],
                ['booking', 'Booking'],
                ['staff_group', 'Staff Group'],
                ['sla_15', pillCounts.sla > 0 ? `Waiting >15m (${pillCounts.sla})` : 'Waiting >15m'],
              ] as Array<[FilterPill, string]>
            ).map(([id, label]) => {
              const active = filterPill === id;
              const isSla = id === 'sla_15' && pillCounts.sla > 0;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setFilterPill(id)}
                  className={`rounded-full px-2.5 py-1 text-[10px] font-semibold transition tabular-nums ${
                    active
                      ? isSla
                        ? 'bg-[#B91C1C] text-white'
                        : 'bg-[#0F3D33] text-white'
                      : isSla
                        ? 'bg-[#FEE2E2] text-[#B91C1C] hover:bg-[#FECACA]'
                        : 'bg-[#F2F6F4] text-[#5B6E68] hover:bg-[#E6ECE9]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-[#E6ECE9]">
          {loadingList && threads.length === 0 ? (
            <SkeletonRows rows={6} />
          ) : setupError ? (
            <div className="p-5 text-center">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-[#FEF3C7] text-[#92400E]">
                <MessageSquare className="h-5 w-5" />
              </div>
              <p className="mt-2.5 text-xs font-semibold text-[#0F1F1B]">
                Inbox Setup Needed
              </p>
              <p className="mt-1 text-[11px] text-[#5B6E68] leading-relaxed">
                {setupError}
              </p>
              <p className="mt-2 text-[10px] text-[#849690]">
                Apply Supabase migrations 006–012 to start syncing live WhatsApp threads.
              </p>
            </div>
          ) : filteredThreads.length === 0 ? (
            <div className="p-6 text-center">
              <p className="text-xs font-semibold text-[#0F1F1B]">No conversations match</p>
              <p className="mt-1 text-[11px] text-[#5B6E68]">
                Inbound Meta Cloud API and Baileys messages sync here automatically.
              </p>
            </div>
          ) : (
            filteredThreads.map((t) => {
              const active = t.id === selectedThreadId;
              const slaBreach = isSlaOver15m(t);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelectedThreadId(t.id)}
                  className={`relative flex w-full items-start gap-2.5 px-3 py-3 text-left transition ${
                    active ? 'bg-[#EDF7F2]' : 'hover:bg-[#F6F8F7]'
                  }`}
                >
                  {active && (
                    <span className="absolute bottom-0 left-0 top-0 w-[3px] bg-[#0D8A5B]" />
                  )}

                  {/* Avatar + Channel Dot */}
                  <div className="relative shrink-0">
                    <div
                      className={`flex h-10 w-10 items-center justify-center rounded-full text-xs font-bold ${
                        t.channel === 'baileys_group'
                          ? 'bg-[#0F3D33] text-white'
                          : 'bg-[#E7F5EE] text-[#0F3D33]'
                      }`}
                    >
                      {t.channel === 'baileys_group' ? (
                        <Users className="h-4 w-4" />
                      ) : (
                        getInitials(t.display_title)
                      )}
                    </div>
                    <span
                      title={channelLabel(t.channel)}
                      className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white ${channelDotColor(t.channel)}`}
                    />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-xs font-semibold text-[#0F1F1B]">
                        {t.display_title}
                      </span>
                      <span className="shrink-0 text-[10px] text-[#849690] tabular-nums">
                        {formatRelativeIST(t.last_inbound_at ?? t.updated_at)}
                      </span>
                    </div>

                    <p className="mt-0.5 truncate text-[11px] text-[#5B6E68]">
                      {t.last_message_preview || 'No messages yet'}
                    </p>

                    <div className="mt-1.5 flex flex-wrap items-center gap-1">
                      <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[9px] font-medium text-[#475569]">
                        {channelLabel(t.channel)}
                      </span>
                      {t.labels.slice(0, 2).map((lbl) => (
                        <span
                          key={lbl}
                          className="rounded-full bg-[#DCFCE7] px-1.5 py-0.5 text-[9px] font-semibold text-[#166534]"
                        >
                          {lbl}
                        </span>
                      ))}
                      {slaBreach && (
                        <span className="rounded-full bg-[#FEE2E2] px-1.5 py-0.5 text-[9px] font-bold text-[#B91C1C] tabular-nums">
                          &gt;15m
                        </span>
                      )}
                      {t.unread_count > 0 && (
                        <span className="ml-auto inline-flex min-w-[18px] items-center justify-center rounded-full bg-[#0D8A5B] px-1 text-[9px] font-bold leading-4 text-white tabular-nums">
                          {t.unread_count}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* ─── PANE 2: LIVE CONVERSATION CANVAS ─── */}
      <section
        className={`${
          selectedThreadId ? 'flex' : 'hidden lg:flex'
        } min-h-0 min-w-0 flex-1 flex-col`}
      >
        {!selectedThread ? (
          <div className="chat-canvas-bg flex flex-1 flex-col items-center justify-center p-8 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white shadow-sm ring-1 ring-[#E6ECE9]">
              <MessageSquare className="h-7 w-7 text-[#0D8A5B]" />
            </div>
            <h3 className="mt-4 text-base font-bold text-[#0F1F1B]">
              Rasayani WhatsApp Workspace
            </h3>
            <p className="mt-1 max-w-sm text-xs text-[#5B6E68]">
              Select a patient chat or staff group from the left to reply on WhatsApp,
              drop a butter-yellow Private Internal Note, or trigger bookings &amp; reminders.
            </p>
            <div className="mt-4 w-full max-w-sm">
              <WhatsAppTouchRemote compact />
            </div>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={onOpenPatientsBookings}
                className="rounded-lg bg-[#0D8A5B] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0A734B]"
              >
                Open Booking Queue
              </button>
              <button
                type="button"
                onClick={onOpenBillingDrafts}
                className="rounded-lg border border-[#D1DDD8] bg-white px-3.5 py-2 text-xs font-semibold text-[#0F1F1B] hover:bg-[#F2F6F4]"
              >
                Review Drafts ({pendingDrafts.length})
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Thread Header */}
            <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[#E6ECE9] bg-white px-3 sm:px-4">
              <div className="flex min-w-0 items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setSelectedThreadId(null)}
                  className="rounded-lg p-1.5 text-[#5B6E68] hover:bg-[#F2F6F4] lg:hidden"
                  aria-label="Back to conversations"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#EDF7F2] text-xs font-bold text-[#0F3D33]">
                  {getInitials(selectedThread.display_title)}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-bold text-[#0F1F1B]">
                      {selectedThread.display_title}
                    </span>
                    <BadgeCheck className="h-4 w-4 shrink-0 text-[#0D8A5B]" />
                    <StatusBadge
                      tone={selectedThread.status === 'resolved' ? 'ok' : isSlaOver15m(selectedThread) ? 'err' : 'neutral'}
                    >
                      {selectedThread.status}
                    </StatusBadge>
                  </div>
                  <p className="truncate text-[11px] text-[#5B6E68]">
                    {channelLabel(selectedThread.channel)} · Assigned to{' '}
                    <span className="font-medium text-[#0F1F1B]">
                      {selectedThread.assigned_staff_name ?? 'Unassigned'}
                    </span>
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {selectedThread.linked_conversation_id && (
                  <button
                    type="button"
                    disabled={aiActionBusy}
                    onClick={() => void handleResumeAi()}
                    className="hidden items-center gap-1 rounded-lg border border-[#E6ECE9] bg-[#F2F6F4] px-2.5 py-1.5 text-[11px] font-semibold text-[#0F3D33] hover:bg-[#EDF7F2] sm:inline-flex"
                    title="Resume AI Receptionist after 24h staff override"
                  >
                    <PlayCircle className="h-3.5 w-3.5 text-[#0D8A5B]" />
                    Resume AI
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setTicketModalOpen(true)}
                  className="hidden items-center gap-1 rounded-lg border border-[#E6ECE9] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#0F1F1B] hover:bg-[#F2F6F4] md:inline-flex"
                  title="Convert to TK-xxxx Ticket"
                >
                  <Ticket className="h-3.5 w-3.5 text-[#0F766E]" />
                  Ticket
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setChatSearchOpen((v) => !v);
                    setChatSearchQuery('');
                  }}
                  className={`rounded-lg p-2 transition ${
                    chatSearchOpen
                      ? 'bg-[#EDF7F2] text-[#0D8A5B]'
                      : 'text-[#5B6E68] hover:bg-[#F2F6F4]'
                  }`}
                  title="Search in chat"
                >
                  <Search className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setDrawerOpen((v) => !v)}
                  className="hidden rounded-lg p-2 text-[#5B6E68] hover:bg-[#F2F6F4] xl:inline-flex"
                  title={drawerOpen ? 'Collapse action drawer' : 'Open action drawer'}
                >
                  {drawerOpen ? (
                    <PanelRightClose className="h-4 w-4" />
                  ) : (
                    <PanelRightOpen className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            {chatSearchOpen && (
              <div className="flex items-center gap-2 border-b border-[#E6ECE9] bg-[#F2F6F4] px-4 py-2">
                <Search className="h-3.5 w-3.5 text-[#849690]" />
                <input
                  type="text"
                  value={chatSearchQuery}
                  onChange={(e) => setChatSearchQuery(e.target.value)}
                  placeholder="Filter messages and internal notes in this chat..."
                  className="flex-1 bg-transparent text-xs text-[#0F1F1B] focus:outline-none"
                />
                {chatSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setChatSearchQuery('')}
                    className="text-[#849690] hover:text-[#0F1F1B]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}

            {/* Scrollable Botanical Timeline */}
            <div className="chat-canvas-bg min-h-0 flex-1 overflow-y-auto px-4 py-4">
              {loadingTimeline ? (
                <div className="flex items-center justify-center py-12 text-xs text-[#5B6E68]">
                  Loading messages...
                </div>
              ) : groupedTimeline.length === 0 ? (
                <div className="mx-auto my-12 max-w-xs rounded-xl border border-[#E8E4DA] bg-white/90 p-5 text-center text-xs text-[#5B6E68] shadow-sm">
                  No messages in this conversation yet. Use the composer below to reply
                  or save a Private Internal Note.
                </div>
              ) : (
                <div className="mx-auto max-w-3xl space-y-4">
                  {groupedTimeline.map((group) => (
                    <div key={group.dateLabel} className="space-y-2.5">
                      <div className="flex justify-center">
                        <span className="rounded-full border border-[#E8E4DA] bg-white/90 px-3 py-0.5 text-[10px] font-semibold text-[#5B6E68] shadow-sm">
                          {group.dateLabel}
                        </span>
                      </div>

                      {group.entries.map((entry) => {
                        if (entry.kind === 'internal_note') {
                          return (
                            <div
                              key={entry.id}
                              className="mx-auto max-w-xl rounded-xl p-3 bubble-note"
                            >
                              <div className="mb-1 flex items-center justify-between gap-2 text-[10px] font-bold text-[#92600A]">
                                <span className="inline-flex items-center gap-1">
                                  <Lock className="h-3 w-3" />
                                  STAFF-ONLY NOTE • {entry.author} (Hidden from patient)
                                </span>
                                <span className="tabular-nums font-medium">
                                  {formatTimeIST(entry.created_at)}
                                </span>
                              </div>
                              <p className="whitespace-pre-wrap text-xs leading-relaxed">
                                {renderNoteWithMentions(entry.body)}
                              </p>
                            </div>
                          );
                        }

                        const isInbound = entry.direction === 'inbound';
                        return (
                          <div
                            key={entry.id}
                            className={`flex ${isInbound ? 'justify-start' : 'justify-end'}`}
                          >
                            <div
                              className={`max-w-[78%] rounded-2xl px-3.5 py-2.5 text-xs text-[#0F1F1B] ${
                                isInbound
                                  ? 'rounded-tl-sm bubble-in'
                                  : 'rounded-tr-sm bubble-out'
                              }`}
                            >
                              <div className="mb-0.5 flex items-center gap-1.5 text-[10px] font-semibold text-[#5B6E68]">
                                <span>{entry.author}</span>
                                {entry.direction === 'outbound_ai' && (
                                  <span className="inline-flex items-center gap-0.5 rounded bg-white/80 px-1 text-[9px] text-[#0D8A5B]">
                                    <Sparkles className="h-2.5 w-2.5" />
                                    AI
                                  </span>
                                )}
                              </div>
                              <p className="whitespace-pre-wrap leading-relaxed">
                                {entry.body}
                              </p>
                              <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-[#5B6E68] tabular-nums">
                                <span>{formatTimeIST(entry.created_at)}</span>
                                {!isInbound && (
                                  <Check className="h-3 w-3 text-[#0D8A5B]" />
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                  <div ref={timelineEndRef} />
                </div>
              )}
            </div>

            {/* Dual-Mode Composer */}
            <div className="relative shrink-0 border-t border-[#E6ECE9] bg-white px-3 py-3 sm:px-4">
              {/* Slash Template Popover */}
              {slashPopoverOpen && composerMode === 'reply' && (
                <div className="absolute bottom-full left-4 right-4 z-30 mb-2 max-w-md overflow-hidden rounded-xl border border-[#E6ECE9] bg-white shadow-xl">
                  <div className="flex items-center justify-between border-b border-[#E6ECE9] bg-[#F2F6F4] px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-[#5B6E68]">
                    <span>Quick Templates (click to insert)</span>
                    <button
                      type="button"
                      onClick={() => setSlashPopoverOpen(false)}
                      className="text-[#849690] hover:text-[#0F1F1B]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                  <div className="max-h-52 divide-y divide-[#E6ECE9] overflow-y-auto">
                    {allTemplates.map((tmpl) => (
                      <button
                        key={tmpl.id}
                        type="button"
                        onClick={() => insertTemplate(tmpl.text)}
                        className="block w-full px-3 py-2 text-left hover:bg-[#EDF7F2]"
                      >
                        <div className="text-xs font-semibold text-[#0F1F1B]">
                          {tmpl.label}
                        </div>
                        <div className="truncate text-[11px] text-[#5B6E68]">
                          {tmpl.text}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Mode Switch */}
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-xl border border-[#E6ECE9] bg-[#F2F6F4] p-1">
                  <button
                    type="button"
                    onClick={() => setComposerMode('reply')}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                      composerMode === 'reply'
                        ? 'bg-[#0D8A5B] text-white shadow-sm'
                        : 'text-[#5B6E68] hover:text-[#0F1F1B]'
                    }`}
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                    {selectedThread.channel === 'baileys_group'
                      ? 'Send to Staff Group'
                      : selectedThread.channel === 'baileys_dm'
                        ? 'Send to Staff'
                        : 'Send to Patient (WhatsApp)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setComposerMode('note');
                      setSlashPopoverOpen(false);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                      composerMode === 'note'
                        ? 'bg-[#FFF8D6] text-[#92600A] ring-1 ring-[#E8C55A]'
                        : 'text-[#5B6E68] hover:text-[#0F1F1B]'
                    }`}
                  >
                    <Lock className="h-3.5 w-3.5" />
                    Staff-Only Note (Hidden from Patient)
                  </button>
                </div>

                {composerMode === 'note' ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#FFF8D6] px-2.5 py-0.5 text-[11px] font-bold text-[#92600A] ring-1 ring-[#E8C55A]">
                    <Lock className="h-3 w-3" />
                    Hidden from patient · Never sent on WhatsApp
                  </span>
                ) : (
                  <span className="text-[11px] text-[#849690]">
                    Type <code className="rounded bg-[#F2F6F4] px-1 font-mono">/</code> for quick replies
                  </span>
                )}
              </div>

              <form onSubmit={(e) => void handleComposerSubmit(e)} className="flex items-end gap-2">
                <textarea
                  rows={2}
                  value={composerText}
                  onChange={(e) => handleComposerChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleComposerSubmit(e);
                    }
                  }}
                  placeholder={
                    composerMode === 'note'
                      ? 'Add internal note for your clinic team (@Kavya, @Owner)... never sent to patient.'
                      : 'Reply on WhatsApp (Shift+Enter for new line, / for templates)...'
                  }
                  className={`flex-1 resize-none rounded-xl border px-3.5 py-2 text-xs leading-relaxed transition focus:outline-none ${
                    composerMode === 'note'
                      ? 'border-[#E8C55A] border-[1.5px] bg-[#FFF8D6] text-[#3F2E05] placeholder-[#92600A]/70'
                      : 'border-[#E6ECE9] bg-[#F6F8F7] text-[#0F1F1B] placeholder-[#849690] focus:border-[#0D8A5B] focus:bg-white'
                  }`}
                />
                <button
                  type="submit"
                  disabled={sending || !composerText.trim()}
                  className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl px-4 text-xs font-semibold transition disabled:opacity-50 ${
                    composerMode === 'note'
                      ? 'border border-[#E8C55A] bg-[#B45309] text-white hover:bg-[#92400E]'
                      : 'bg-[#0D8A5B] text-white hover:bg-[#0A734B]'
                  }`}
                >
                  {composerMode === 'note' ? (
                    <>
                      <Lock className="h-3.5 w-3.5" />
                      Save Private Note
                    </>
                  ) : (
                    <>
                      <Send className="h-3.5 w-3.5" />
                      Send Reply
                    </>
                  )}
                </button>
              </form>
            </div>
          </>
        )}
      </section>

      {/* ─── PANE 3: SMART ACTION DRAWER ─── */}
      {selectedThread && drawerOpen && (
        <aside className="hidden w-[330px] shrink-0 flex-col overflow-y-auto border-l border-[#E6ECE9] bg-[#F6F8F7] p-4 space-y-4 xl:flex">
          {/* Identity Card */}
          <div className="rounded-xl border border-[#E6ECE9] bg-white p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#0F3D33] text-sm font-bold text-white">
                {selectedThread.channel === 'baileys_group' ? (
                  <Users className="h-5 w-5" />
                ) : (
                  getInitials(selectedThread.display_title)
                )}
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-sm font-bold text-[#0F1F1B]">
                  {selectedThread.display_title}
                </h3>
                {isAdmin && (
                  <p className="truncate font-mono text-[10px] text-[#849690]">
                    {selectedThread.external_chat_id}
                  </p>
                )}
              </div>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
              <div className="rounded-lg bg-[#F2F6F4] p-2">
                <div className="text-[10px] text-[#849690]">Channel</div>
                <div className="font-semibold text-[#0F1F1B]">
                  {channelLabel(selectedThread.channel)}
                </div>
              </div>
              <div className="rounded-lg bg-[#F2F6F4] p-2">
                <div className="text-[10px] text-[#849690]">First Resp.</div>
                <div className="font-semibold text-[#0F1F1B] tabular-nums">
                  {selectedThread.first_response_seconds !== null &&
                  selectedThread.first_response_seconds !== undefined
                    ? `${selectedThread.first_response_seconds}s`
                    : selectedThread.is_unanswered
                      ? 'Pending'
                      : '—'}
                </div>
              </div>
            </div>
          </div>

          {/* Stacked Smart CTAs */}
          <div className="space-y-2">
            <button
              type="button"
              onClick={() =>
                void handleThreadAction(
                  {
                    action: 'set_status',
                    status: selectedThread.status === 'resolved' ? 'open' : 'resolved',
                  },
                  selectedThread.status === 'resolved'
                    ? 'Thread reopened.'
                    : 'Thread marked resolved.'
                )
              }
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#0D8A5B] px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-[#0A734B]"
            >
              <CheckCircle2 className="h-4 w-4" />
              {selectedThread.status === 'resolved'
                ? 'Reopen Conversation'
                : 'Mark Conversation Resolved'}
            </button>

            <button
              type="button"
              onClick={onOpenBillingDrafts}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#D4A74A] bg-[#0F766E] px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-[#0D655E]"
            >
              <IndianRupee className="h-4 w-4 text-[#FDE68A]" />
              Review Draft Approvals ({pendingDrafts.length})
            </button>

            <button
              type="button"
              onClick={() => setReminderPopoverOpen((v) => !v)}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#D1DDD8] bg-white px-4 py-2 text-xs font-semibold text-[#0F1F1B] transition hover:bg-[#EDF7F2]"
            >
              <AlarmClock className="h-4 w-4 text-[#0D8A5B]" />
              Quick Follow-Up Reminder
            </button>

            {reminderPopoverOpen && (
              <form
                onSubmit={(e) => void handleQuickReminder(e)}
                className="rounded-xl border border-[#E6ECE9] bg-white p-3 space-y-2"
              >
                <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#F2F6F4] p-0.5 text-[10px] font-semibold">
                  {(
                    [
                      ['text', 'Text'],
                      ['voice', '🎙️ Voice'],
                      ['urgent_voice', '🚨 Urgent'],
                    ] as Array<[ReminderDeliveryMode, string]>
                  ).map(([m, lbl]) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setReminderMode(m)}
                      className={`rounded-md py-1 transition ${
                        reminderMode === m
                          ? m === 'urgent_voice'
                            ? 'bg-[#B91C1C] text-white'
                            : 'bg-[#0F3D33] text-white'
                          : 'text-[#5B6E68] hover:text-[#0F1F1B]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                {reminderMode !== 'text' && (
                  <select
                    value={reminderVoiceId}
                    onChange={(e) => setReminderVoiceId(e.target.value)}
                    className="w-full rounded-lg border border-[#E6ECE9] bg-[#F6F8F7] px-2 py-1 text-[11px] text-[#0F1F1B]"
                  >
                    <option value="">Default Voice (Indian English)</option>
                    {drawerVoiceProfiles.map((vp) => (
                      <option key={vp.id} value={vp.id}>
                        {vp.name} ({vp.mode === 'uploaded_clip' ? 'Clip' : 'Clone'})
                      </option>
                    ))}
                  </select>
                )}
                <input
                  type="text"
                  value={reminderText}
                  onChange={(e) => setReminderText(e.target.value)}
                  placeholder='e.g. "kal 10am follow up"'
                  className="w-full rounded-lg border border-[#E6ECE9] bg-[#F6F8F7] px-2.5 py-1.5 text-xs focus:border-[#0D8A5B] focus:bg-white focus:outline-none"
                />
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={onOpenSchedule}
                    className="text-[10px] font-semibold text-[#0F766E] hover:underline"
                  >
                    Manage Voices
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-[#0D8A5B] px-3 py-1 text-[11px] font-semibold text-white"
                  >
                    Schedule
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* 2x2 Quick Templates Grid */}
          <div className="rounded-xl border border-[#E6ECE9] bg-white p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-[#5B6E68]">
                Quick Templates
              </h4>
              <span className="text-[10px] text-[#849690]">{allTemplates.length}</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {DEFAULT_TEMPLATES.map((t, idx) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => insertTemplate(t.text)}
                  className="flex items-center gap-1.5 rounded-lg border border-[#E6ECE9] bg-[#F2F6F4] px-2.5 py-2 text-left text-[11px] font-medium text-[#0F1F1B] transition hover:border-[#0D8A5B]/40 hover:bg-[#EDF7F2]"
                >
                  {idx === 0 ? (
                    <CalendarCheck2 className="h-3.5 w-3.5 shrink-0 text-[#0D8A5B]" />
                  ) : idx === 1 ? (
                    <Clock className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" />
                  ) : idx === 2 ? (
                    <MapPin className="h-3.5 w-3.5 shrink-0 text-[#92400E]" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#0D8A5B]" />
                  )}
                  <span className="truncate">{t.label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Pending Drafts / Billing Card */}
          <div className="rounded-xl border border-[#E6ECE9] bg-white p-3.5">
            <div className="flex items-center justify-between">
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-[#5B6E68]">
                Billing Snapshot
              </h4>
              <button
                type="button"
                onClick={onOpenBillingDrafts}
                className="text-[10px] font-semibold text-[#0D8A5B] hover:underline"
              >
                Open Ledger
              </button>
            </div>
            <div className="mt-2 rounded-lg border border-[#F6D57A] bg-[#FEF3C7]/70 p-2.5 text-xs">
              <div className="font-semibold text-[#92400E]">
                {pendingDrafts.length} Payment{pendingDrafts.length === 1 ? '' : 's'} Need Your OK
              </div>
              <div className="mt-0.5 text-[11px] font-bold text-[#0F1F1B] tabular-nums">
                {formatINR(pendingDraftTotal)} awaiting approval
              </div>
            </div>
          </div>

          {/* Inline Metadata Card */}
          <div className="rounded-xl border border-[#E6ECE9] bg-white p-3.5 space-y-3 text-xs">
            <div>
              <label className="text-[11px] font-bold uppercase tracking-wider text-[#5B6E68]">
                Assignee
              </label>
              <select
                value={selectedThread.assigned_staff_id ?? ''}
                onChange={(e) => {
                  const s = staff.find((x) => x.id === e.target.value);
                  void handleThreadAction(
                    {
                      action: 'assign',
                      staffId: s?.id ?? null,
                      staffName: s?.display_name ?? null,
                    },
                    `Assigned to ${s?.display_name ?? 'Unassigned'}.`
                  );
                }}
                className="mt-1 w-full rounded-lg border border-[#E6ECE9] bg-[#F6F8F7] px-2.5 py-1.5 text-xs text-[#0F1F1B] focus:border-[#0D8A5B] focus:outline-none"
              >
                <option value="">Unassigned</option>
                {staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.display_name} ({s.role})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-bold uppercase tracking-wider text-[#5B6E68]">
                Labels
              </label>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {labels.length === 0 ? (
                  <span className="text-[11px] text-[#849690]">No labels configured</span>
                ) : (
                  labels.map((lbl) => {
                    const active = selectedThread.labels.includes(lbl.name);
                    return (
                      <button
                        key={lbl.id}
                        type="button"
                        onClick={() => {
                          const next = active
                            ? selectedThread.labels.filter((l) => l !== lbl.name)
                            : [...selectedThread.labels, lbl.name];
                          void handleThreadAction(
                            { action: 'set_labels', labels: next },
                            'Labels updated.'
                          );
                        }}
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold transition ${
                          active
                            ? 'bg-[#0F766E] text-white'
                            : 'border border-[#E6ECE9] bg-[#F2F6F4] text-[#5B6E68] hover:border-[#0D8A5B]/40'
                        }`}
                      >
                        {lbl.name}
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Online Shift Quick Toggle */}
            {staff.length > 0 && (
              <div className="border-t border-[#E6ECE9] pt-3">
                <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-[#5B6E68]">
                  Team Shift Status
                </div>
                <div className="space-y-1.5">
                  {staff.slice(0, 5).map((a) => (
                    <div
                      key={a.id}
                      className="flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="flex items-center gap-1.5 truncate text-[#0F1F1B]">
                        <User className="h-3 w-3 text-[#849690]" />
                        <span className="truncate">{a.display_name}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleToggleAgentOnline(a)}
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          a.is_online
                            ? 'bg-[#E7F5EE] text-[#146C43]'
                            : 'bg-[#F1F5F9] text-[#475569]'
                        }`}
                      >
                        {a.is_online ? 'Online' : 'Offline'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Ticket Creation Modal */}
      {ticketModalOpen && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center bg-[#0F1F1B]/40 p-4"
          onClick={() => setTicketModalOpen(false)}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!ticketTitle.trim()) return;
              await handleThreadAction(
                {
                  action: 'create_ticket',
                  title: ticketTitle.trim(),
                  priority: ticketPriority,
                },
                'Ticket created'
              );
              setTicketTitle('');
              setTicketModalOpen(false);
            }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-[#E6ECE9] bg-white p-5 shadow-2xl space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0F1F1B]">
                Convert Thread to TK-xxxx Ticket
              </h3>
              <button
                type="button"
                onClick={() => setTicketModalOpen(false)}
                className="text-[#849690] hover:text-[#0F1F1B]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              type="text"
              required
              value={ticketTitle}
              onChange={(e) => setTicketTitle(e.target.value)}
              placeholder="Summary of issue or follow-up"
              className="w-full rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs focus:border-[#0D8A5B] focus:outline-none"
            />
            <select
              value={ticketPriority}
              onChange={(e) =>
                setTicketPriority(e.target.value as 'normal' | 'high' | 'urgent')
              }
              className="w-full rounded-lg border border-[#E6ECE9] bg-white px-3 py-2 text-xs"
            >
              <option value="normal">Normal Priority</option>
              <option value="high">High Priority</option>
              <option value="urgent">Urgent</option>
            </select>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setTicketModalOpen(false)}
                className="rounded-lg border border-[#E6ECE9] px-3 py-1.5 text-xs font-semibold text-[#5B6E68]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-[#0D8A5B] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#0A734B]"
              >
                Create Ticket
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
