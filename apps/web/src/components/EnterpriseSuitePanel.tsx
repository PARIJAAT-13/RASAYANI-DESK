'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { InboxAnalyticsSummary } from '@rasayani/shared/enterpriseSuite';
import type {
  BroadcastCampaign,
  InboxLabel,
  InboxThread,
  KbTrainingSuggestion,
} from '@rasayani/shared/types';
import {
  BarChart3,
  Bot,
  CheckCircle2,
  Copy,
  Download,
  Inbox,
  Lock,
  Megaphone,
  MessageSquare,
  Pause,
  Play,
  RefreshCw,
  Send,
  Sparkles,
  Ticket,
  XCircle,
} from 'lucide-react';

type SubTab = 'inbox' | 'broadcasts' | 'analytics' | 'training' | 'mcp';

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
  direction?: string;
  author: string;
  body: string;
  mentions?: string[];
  created_at: string;
}

interface McpDiscovery {
  endpoint: string;
  tools: Array<{ name: string; description: string }>;
  claudeDesktopConfig: Record<string, unknown>;
}

export default function EnterpriseSuitePanel({
  onUnansweredCountChange,
}: {
  onUnansweredCountChange?: (count: number) => void;
}) {
  const [subTab, setSubTab] = useState<SubTab>('inbox');
  const [toast, setToast] = useState<string | null>(null);

  // Inbox state
  const [threads, setThreads] = useState<EnrichedThread[]>([]);
  const [labels, setLabels] = useState<InboxLabel[]>([]);
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [analytics, setAnalytics] = useState<InboxAnalyticsSummary | null>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const [composerMode, setComposerMode] = useState<'reply' | 'note'>('note');
  const [composerText, setComposerText] = useState('');
  const [ticketTitle, setTicketTitle] = useState('');

  // Broadcasts state
  const [campaigns, setCampaigns] = useState<BroadcastCampaign[]>([]);
  const [campDraft, setCampDraft] = useState({
    name: '',
    channel: 'meta_cloud' as 'meta_cloud' | 'baileys_dm',
    segment_tag: 'existing_patient',
    message_template: 'Namaste {first_name}! Wellness check-in from {clinic_name}.',
    daily_cap: 50,
    respect_quiet_hours: true,
  });

  // AI Training state
  const [suggestions, setSuggestions] = useState<KbTrainingSuggestion[]>([]);
  const [mining, setMining] = useState(false);

  // MCP state
  const [mcpInfo, setMcpInfo] = useState<McpDiscovery | null>(null);

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const loadInbox = useCallback(async () => {
    const res = await fetch(`/api/inbox?status=${statusFilter}`, { cache: 'no-store' });
    if (!res.ok) return;
    const json = (await res.json()) as {
      threads: EnrichedThread[];
      labels: InboxLabel[];
      staff: StaffRow[];
      analytics: InboxAnalyticsSummary;
    };
    setThreads(json.threads);
    setLabels(json.labels);
    setStaff(json.staff);
    setAnalytics(json.analytics);
    onUnansweredCountChange?.(json.threads.filter((t) => t.is_unanswered).length);
    if (!selectedThreadId && json.threads.length > 0) {
      setSelectedThreadId(json.threads[0].id);
    }
  }, [statusFilter, selectedThreadId, onUnansweredCountChange]);

  const loadThreadDetail = useCallback(async (tid: string) => {
    const res = await fetch(`/api/inbox/${tid}`, { cache: 'no-store' });
    if (!res.ok) return;
    const json = (await res.json()) as { timeline: TimelineEntry[] };
    setTimeline(json.timeline ?? []);
  }, []);

  const loadBroadcasts = useCallback(async () => {
    const res = await fetch('/api/broadcasts', { cache: 'no-store' });
    if (!res.ok) return;
    const json = (await res.json()) as { campaigns: BroadcastCampaign[] };
    setCampaigns(json.campaigns ?? []);
  }, []);

  const loadTraining = useCallback(async () => {
    const res = await fetch('/api/kb-training', { cache: 'no-store' });
    if (!res.ok) return;
    const json = (await res.json()) as { suggestions: KbTrainingSuggestion[] };
    setSuggestions(json.suggestions ?? []);
  }, []);

  const loadMcp = useCallback(async () => {
    const res = await fetch('/api/mcp', { cache: 'no-store' });
    if (!res.ok) return;
    setMcpInfo((await res.json()) as McpDiscovery);
  }, []);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  useEffect(() => {
    if (selectedThreadId) void loadThreadDetail(selectedThreadId);
  }, [selectedThreadId, loadThreadDetail]);

  useEffect(() => {
    if (subTab === 'broadcasts') void loadBroadcasts();
    if (subTab === 'training') void loadTraining();
    if (subTab === 'mcp') void loadMcp();
  }, [subTab, loadBroadcasts, loadTraining, loadMcp]);

  const selectedThread = threads.find((t) => t.id === selectedThreadId) ?? null;

  const handleComposerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedThreadId || !composerText.trim()) return;
    const payload =
      composerMode === 'note'
        ? { action: 'add_note', noteBody: composerText.trim() }
        : { action: 'reply', text: composerText.trim() };

    const res = await fetch(`/api/inbox/${selectedThreadId}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      setComposerText('');
      flash(
        composerMode === 'note'
          ? 'Private internal note saved (NOT sent to WhatsApp).'
          : 'Reply dispatched & response time recorded.'
      );
      await loadThreadDetail(selectedThreadId);
      await loadInbox();
    }
  };

  const handleThreadAction = async (payload: Record<string, unknown>, msg: string) => {
    if (!selectedThreadId) return;
    const res = await fetch(`/api/inbox/${selectedThreadId}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      flash(msg);
      await loadInbox();
      await loadThreadDetail(selectedThreadId);
    }
  };

  const handleToggleAgentOnline = async (agent: StaffRow) => {
    const res = await fetch(`/api/inbox/staff/${agent.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_online: !agent.is_online }),
    });
    if (res.ok) {
      flash(`${agent.display_name} is now ${!agent.is_online ? 'ONLINE' : 'OFFLINE'}.`);
      await loadInbox();
    }
  };

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!campDraft.name.trim()) return;
    const res = await fetch('/api/broadcasts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(campDraft),
    });
    if (res.ok) {
      setCampDraft({ ...campDraft, name: '' });
      flash('Safe broadcast campaign created as draft.');
      await loadBroadcasts();
    }
  };

  const handleCampaignAction = async (id: string, action: 'launch' | 'pause' | 'cancel') => {
    const res = await fetch(`/api/broadcasts/${id}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    if (res.ok) {
      flash(`Campaign ${action}ed.`);
      await loadBroadcasts();
    }
  };

  const handleMineFaqs = async () => {
    setMining(true);
    try {
      const res = await fetch('/api/kb-training/mine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const json = (await res.json()) as { createdCount: number; suggestions: KbTrainingSuggestion[] };
        setSuggestions(json.suggestions ?? []);
        flash(`Mined ${json.createdCount} new FAQ suggestion(s).`);
      }
    } finally {
      setMining(false);
    }
  };

  const handleSuggestionAction = async (id: string, action: 'approve' | 'dismiss') => {
    const res = await fetch(`/api/kb-training/${id}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    if (res.ok) {
      flash(
        action === 'approve'
          ? 'Approved & added to clinic Knowledge Base!'
          : 'Suggestion dismissed.'
      );
      await loadTraining();
    }
  };

  return (
    <div className="space-y-6">
      {toast && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-800">
          {toast}
        </div>
      )}

      {/* Sub-Tabs */}
      <div className="flex flex-wrap gap-2">
        {(
          [
            ['inbox', 'Unified Team Inbox', Inbox],
            ['broadcasts', 'Safe Broadcasts', Megaphone],
            ['analytics', 'Agent & SLA Analytics', BarChart3],
            ['training', 'AI Self-Training', Sparkles],
            ['mcp', 'WhatsApp MCP Server', Bot],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => setSubTab(key)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
              subTab === key
                ? 'bg-slate-900 text-white'
                : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50'
            }`}
          >
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </div>

      {/* Sub-Tab 1: Unified Team Inbox (3-Pane) */}
      {subTab === 'inbox' && (
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Thread List */}
          <div className="rounded-xl border border-slate-200 bg-white shadow-sm lg:col-span-4">
            <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 p-3">
              {(['all', 'open', 'unanswered', 'resolved'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${
                    statusFilter === st
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {st}
                </button>
              ))}
              <button
                type="button"
                onClick={() => void loadInbox()}
                className="ml-auto rounded p-1 text-slate-400 hover:text-slate-700"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="max-h-[520px] divide-y divide-slate-100 overflow-y-auto">
              {threads.length === 0 ? (
                <p className="p-6 text-center text-xs text-slate-500">
                  No threads synced yet. Inbound WhatsApp messages appear here automatically.
                </p>
              ) : (
                threads.map((t) => {
                  const overdue15 =
                    t.is_unanswered &&
                    t.last_inbound_at &&
                    Date.now() - new Date(t.last_inbound_at).getTime() > 15 * 60_000;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSelectedThreadId(t.id)}
                      className={`block w-full p-3.5 text-left transition ${
                        selectedThreadId === t.id ? 'bg-emerald-50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900 truncate">
                          {t.display_title}
                        </span>
                        {overdue15 && (
                          <span className="rounded-full bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                            &gt;15m
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                          {t.channel}
                        </span>
                        {t.labels.map((l) => (
                          <span
                            key={l}
                            className="rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-teal-800"
                          >
                            {l}
                          </span>
                        ))}
                      </div>
                      {t.last_message_preview && (
                        <p className="mt-1 line-clamp-1 text-xs text-slate-500">
                          {t.last_message_preview}
                        </p>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Center: Unified Stream + Private Note / Reply Composer */}
          <div className="flex flex-col rounded-xl border border-slate-200 bg-white shadow-sm lg:col-span-5">
            {!selectedThread ? (
              <div className="flex min-h-[420px] items-center justify-center p-6 text-xs text-slate-500">
                Select a thread to view messages &amp; private internal notes.
              </div>
            ) : (
              <>
                <div className="border-b border-slate-100 px-4 py-3">
                  <h3 className="text-sm font-bold text-slate-900">
                    {selectedThread.display_title}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {selectedThread.channel} · {selectedThread.assigned_staff_name ?? 'Unassigned'}
                  </p>
                </div>

                <div className="flex-1 space-y-2.5 overflow-y-auto p-4" style={{ maxHeight: 360 }}>
                  {timeline.map((entry) =>
                    entry.kind === 'internal_note' ? (
                      <div
                        key={entry.id}
                        className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"
                      >
                        <div className="mb-1 flex items-center gap-1 font-bold text-amber-800">
                          <Lock className="h-3 w-3" />
                          Private Internal Note · {entry.author} (NOT sent to WhatsApp)
                        </div>
                        <p className="whitespace-pre-wrap">{entry.body}</p>
                      </div>
                    ) : (
                      <div
                        key={entry.id}
                        className={`flex ${entry.direction === 'inbound' ? 'justify-start' : 'justify-end'}`}
                      >
                        <div
                          className={`max-w-[85%] rounded-xl px-3 py-2 text-xs ${
                            entry.direction === 'inbound'
                              ? 'border border-slate-200 bg-slate-50 text-slate-900'
                              : 'bg-emerald-700 text-white'
                          }`}
                        >
                          <div className="text-[10px] font-semibold opacity-70">{entry.author}</div>
                          <p className="whitespace-pre-wrap">{entry.body}</p>
                        </div>
                      </div>
                    )
                  )}
                </div>

                <form onSubmit={(e) => void handleComposerSubmit(e)} className="border-t border-slate-100 p-3 space-y-2">
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setComposerMode('note')}
                      className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold ${
                        composerMode === 'note'
                          ? 'bg-amber-200 text-amber-950'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      <Lock className="h-3 w-3" />
                      Private Internal Note
                    </button>
                    <button
                      type="button"
                      onClick={() => setComposerMode('reply')}
                      className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold ${
                        composerMode === 'reply'
                          ? 'bg-emerald-700 text-white'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      <MessageSquare className="h-3 w-3" />
                      Reply to WhatsApp
                    </button>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={composerText}
                      onChange={(e) => setComposerText(e.target.value)}
                      placeholder={
                        composerMode === 'note'
                          ? 'Add private team note (@mentions supported, hidden from customer)...'
                          : 'Type WhatsApp reply...'
                      }
                      className={`flex-1 rounded-lg border px-3 py-2 text-xs ${
                        composerMode === 'note'
                          ? 'border-amber-300 bg-amber-50'
                          : 'border-slate-200 bg-white'
                      }`}
                    />
                    <button
                      type="submit"
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {composerMode === 'note' ? 'Save Note' : 'Send'}
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>

          {/* Right: Controls, Tickets & Agent Shift Switcher */}
          <div className="space-y-4 lg:col-span-3">
            {selectedThread && (
              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3 text-xs">
                <div>
                  <label className="font-semibold text-slate-600">Assignee</label>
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
                        'Assignee updated.'
                      );
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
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
                  <label className="font-semibold text-slate-600">Labels</label>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {labels.map((lbl) => {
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
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${
                            active
                              ? 'bg-teal-700 text-white ring-teal-700'
                              : 'bg-white text-slate-600 ring-slate-200'
                          }`}
                        >
                          {lbl.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="font-semibold text-slate-600">Convert to TK-xxxx Ticket</label>
                  <div className="mt-1 flex gap-1.5">
                    <input
                      type="text"
                      value={ticketTitle}
                      onChange={(e) => setTicketTitle(e.target.value)}
                      placeholder="Issue summary"
                      className="flex-1 rounded border border-slate-200 px-2 py-1"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!ticketTitle.trim()) return;
                        void handleThreadAction(
                          { action: 'create_ticket', title: ticketTitle.trim(), priority: 'normal' },
                          'Ticket created!'
                        );
                        setTicketTitle('');
                      }}
                      className="inline-flex items-center gap-1 rounded bg-emerald-700 px-2.5 py-1 font-semibold text-white"
                    >
                      <Ticket className="h-3 w-3" />
                      Add
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    void handleThreadAction(
                      {
                        action: 'set_status',
                        status: selectedThread.status === 'resolved' ? 'open' : 'resolved',
                      },
                      'Thread status updated.'
                    )
                  }
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 font-semibold text-slate-700 hover:bg-slate-100"
                >
                  {selectedThread.status === 'resolved' ? 'Reopen Thread' : 'Mark Resolved'}
                </button>
              </div>
            )}

            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm text-xs">
              <h4 className="font-bold text-slate-900">Agent Shifts &amp; Online</h4>
              <div className="mt-2 space-y-2">
                {staff.map((a) => (
                  <div key={a.id} className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900">{a.display_name}</div>
                      <div className="text-[10px] text-slate-500">
                        {a.shift_start_ist}–{a.shift_end_ist} IST
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleToggleAgentOnline(a)}
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                        a.is_online ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {a.is_online ? 'Online' : 'Offline'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Sub-Tab 2: Safe Broadcasts */}
      {subTab === 'broadcasts' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <form
            onSubmit={(e) => void handleCreateCampaign(e)}
            className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-5"
          >
            <h3 className="text-sm font-bold text-slate-900">New Safe Broadcast</h3>
            <p className="text-[11px] text-slate-500">
              Anti-ban defaults: 4–8s jitter, daily cap, quiet hours (22:00–07:30 IST), automatic STOP opt-out footer.
            </p>
            <input
              type="text"
              required
              placeholder="Campaign name"
              value={campDraft.name}
              onChange={(e) => setCampDraft({ ...campDraft, name: e.target.value })}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={campDraft.channel}
                onChange={(e) =>
                  setCampDraft({ ...campDraft, channel: e.target.value as 'meta_cloud' | 'baileys_dm' })
                }
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
              >
                <option value="meta_cloud">Meta Cloud API</option>
                <option value="baileys_dm">Baileys DM</option>
              </select>
              <select
                value={campDraft.segment_tag}
                onChange={(e) => setCampDraft({ ...campDraft, segment_tag: e.target.value })}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
              >
                <option value="existing_patient">Existing Patients</option>
                <option value="active_lead">Active Leads</option>
                <option value="all">All Non-Opted-Out</option>
              </select>
            </div>
            <textarea
              rows={3}
              value={campDraft.message_template}
              onChange={(e) => setCampDraft({ ...campDraft, message_template: e.target.value })}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
            />
            <button
              type="submit"
              className="w-full rounded-lg bg-emerald-700 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
            >
              Create Draft Campaign
            </button>
          </form>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-7">
            <h3 className="text-sm font-bold text-slate-900">Campaigns ({campaigns.length})</h3>
            <div className="mt-3 space-y-3">
              {campaigns.map((c) => {
                const donePct =
                  c.total_recipients > 0
                    ? Math.round(
                        ((c.sent_count + c.failed_count + c.opted_out_skipped) /
                          c.total_recipients) *
                          100
                      )
                    : 0;
                return (
                  <div key={c.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-slate-900">{c.name}</span>{' '}
                        <span className="rounded bg-white px-1.5 py-0.5 text-[10px] uppercase ring-1 ring-slate-200">
                          {c.status}
                        </span>
                      </div>
                      <div className="flex gap-1">
                        {(c.status === 'draft' || c.status === 'paused') && (
                          <button
                            type="button"
                            onClick={() => void handleCampaignAction(c.id, 'launch')}
                            className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[10px] font-semibold text-white"
                          >
                            <Play className="h-3 w-3" />
                            Launch
                          </button>
                        )}
                        {c.status === 'running' && (
                          <button
                            type="button"
                            onClick={() => void handleCampaignAction(c.id, 'pause')}
                            className="inline-flex items-center gap-1 rounded bg-amber-500 px-2 py-1 text-[10px] font-semibold text-white"
                          >
                            <Pause className="h-3 w-3" />
                            Pause
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                      <div className="h-full bg-emerald-600" style={{ width: `${donePct}%` }} />
                    </div>
                    <p className="mt-1 text-slate-600">
                      Total: {c.total_recipients} · Sent: {c.sent_count} · Opted-Out Skipped:{' '}
                      {c.opted_out_skipped} · Failed: {c.failed_count}
                    </p>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}

      {/* Sub-Tab 3: Agent & SLA Analytics */}
      {subTab === 'analytics' && analytics && (
        <section className="space-y-4">
          <div className="flex justify-end">
            <a
              href="/api/analytics/inbox?format=csv"
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV (Google Sheets Ready)
            </a>
          </div>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Avg First Response</div>
              <div className="mt-1 text-2xl font-bold text-slate-900">
                {analytics.avgFirstResponseSeconds}s
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Unanswered &gt;15m</div>
              <div className="mt-1 text-2xl font-bold text-rose-600">
                {analytics.unansweredOver15m}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Open Threads</div>
              <div className="mt-1 text-2xl font-bold text-slate-900">
                {analytics.totalOpen}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Resolved Threads</div>
              <div className="mt-1 text-2xl font-bold text-emerald-700">
                {analytics.totalResolved}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="text-sm font-bold text-slate-900">Agent Leaderboard</h3>
            <table className="mt-3 min-w-full divide-y divide-slate-100 text-xs">
              <thead className="text-left uppercase text-slate-500">
                <tr>
                  <th className="py-2">Agent</th>
                  <th className="py-2 text-right">Assigned</th>
                  <th className="py-2 text-right">Resolved</th>
                  <th className="py-2 text-right">Avg FRT</th>
                  <th className="py-2 text-right">Tickets Closed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {analytics.agentLeaderboard.map((a) => (
                  <tr key={a.staffName}>
                    <td className="py-2 font-semibold text-slate-900">{a.staffName}</td>
                    <td className="py-2 text-right">{a.assignedCount}</td>
                    <td className="py-2 text-right text-emerald-700">{a.resolvedCount}</td>
                    <td className="py-2 text-right">{a.avgFirstResponseSeconds}s</td>
                    <td className="py-2 text-right">{a.ticketsClosed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Sub-Tab 4: AI Self-Training FAQ Miner */}
      {subTab === 'training' && (
        <section className="space-y-4">
          <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div>
              <h3 className="text-sm font-bold text-slate-900">AI Self-Training FAQ Miner</h3>
              <p className="text-xs text-slate-500">
                Scans resolved human replies to propose verified FAQs for your Knowledge Base.
              </p>
            </div>
            <button
              type="button"
              disabled={mining}
              onClick={() => void handleMineFaqs()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-700 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-800 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {mining ? 'Mining...' : 'Mine Recent Chats for FAQs'}
            </button>
          </div>

          <div className="space-y-3">
            {suggestions.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
                No suggestions yet. Click &quot;Mine Recent Chats for FAQs&quot; above.
              </div>
            ) : (
              suggestions.map((s) => (
                <div key={s.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm text-xs">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="font-bold text-slate-900">Q: {s.suggested_question}</div>
                      <div className="text-slate-600">A: {s.suggested_answer}</div>
                      <div className="text-[10px] text-slate-400">
                        Seen {s.occurrence_count}x · Confidence {Math.round(Number(s.confidence) * 100)}% · Status: {s.status}
                      </div>
                    </div>
                    {s.status === 'pending' && (
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleSuggestionAction(s.id, 'approve')}
                          className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 font-semibold text-white"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          Approve → KB
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSuggestionAction(s.id, 'dismiss')}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 font-semibold text-slate-600"
                        >
                          <XCircle className="h-3 w-3" />
                          Dismiss
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {/* Sub-Tab 5: WhatsApp MCP Server */}
      {subTab === 'mcp' && (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Built-In WhatsApp MCP Server (JSON-RPC 2.0)
              </h3>
              <p className="text-xs text-slate-500">
                Endpoint: <code>{mcpInfo?.endpoint ?? '/api/mcp'}</code>
              </p>
            </div>
            {mcpInfo && (
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(
                    JSON.stringify(mcpInfo.claudeDesktopConfig, null, 2)
                  );
                  flash('Copied MCP config snippet!');
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy Cursor / Claude MCP Config
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(mcpInfo?.tools ?? []).map((tool) => (
              <div key={tool.name} className="rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs">
                <div className="font-mono font-bold text-emerald-700">{tool.name}</div>
                <div className="mt-0.5 text-slate-600">{tool.description}</div>
              </div>
            ))}
          </div>

          {mcpInfo && (
            <pre className="overflow-x-auto rounded-lg bg-slate-900 p-4 text-[11px] text-emerald-300">
              {JSON.stringify(mcpInfo.claudeDesktopConfig, null, 2)}
            </pre>
          )}
        </section>
      )}
    </div>
  );
}
