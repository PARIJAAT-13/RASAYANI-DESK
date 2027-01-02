'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { renderProgressBar } from '@rasayani/shared/superAssistant';
import type {
  AssistantChecklistItem,
  AssistantGoal,
  AssistantHabit,
  AssistantNote,
  AssistantPoll,
  FocusSession,
  StaffAttendance,
  StaffLeaveRequest,
  StaffTask,
} from '@rasayani/shared/types';
import {
  BookOpen,
  Camera,
  CheckCircle2,
  ClipboardList,
  FileQuestion,
  Flame,
  Hash,
  RefreshCw,
  ScrollText,
  Sparkles,
  Target,
  Users,
  XCircle,
} from 'lucide-react';
import HashtagRulesPanel from './HashtagRulesPanel';
import RoughDraftsPanel from './RoughDraftsPanel';
import DeskMediaLogsPanel from './DeskMediaLogsPanel';
import {
  DrawerModal,
  EmptyState,
  SectionHeader,
  StatusBadge,
  SubTabBar,
} from '../ui/Primitives';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useToast } from '../ui/ToastProvider';

export type AssistantSubTab =
  | 'checklists'
  | 'hashtags'
  | 'drafts'
  | 'media'
  | 'staff'
  | 'guides'
  | 'replies'
  | 'habits';

interface OverviewResponse {
  todayIst: string;
  currentMonthIst: string;
  notes: AssistantNote[];
  checklists: AssistantChecklistItem[];
  tasks: StaffTask[];
  attendanceToday: StaffAttendance[];
  leaves: StaffLeaveRequest[];
  habits: AssistantHabit[];
  activeFocus: FocusSession | null;
  polls: AssistantPoll[];
  goals: AssistantGoal[];
}

const ALL_25_COMMANDS: Array<{ num: number; pillar: string; task: string; cmd: string }> = [
  { num: 1, pillar: 'Second Brain', task: 'Remember Facts', cmd: '/remember <topic> <fact>' },
  { num: 2, pillar: 'Second Brain', task: 'Ask Live Clinic Data', cmd: '/ask <question>' },
  { num: 3, pillar: 'Second Brain', task: 'Interactive Checklists', cmd: '/list <name> add|check|clear <item>' },
  { num: 4, pillar: 'Second Brain', task: 'Privacy-Aware Contacts', cmd: '/contact save <name> <phone> [role]' },
  { num: 5, pillar: 'Second Brain', task: 'Media/PDF OCR Notes', cmd: 'Image/PDF caption: #note or /save' },
  { num: 6, pillar: 'Communication', task: 'Draft WhatsApp Replies', cmd: '/draft <context>' },
  { num: 7, pillar: 'Communication', task: 'Translate EN/HI/TE/Hinglish', cmd: '/translate <lang> <text> (or quote)' },
  { num: 8, pillar: 'Communication', task: 'Summarize Long Text/Voice', cmd: '/summarize [text] (or quote)' },
  { num: 9, pillar: 'Communication', task: 'Group Catch-Up Digest', cmd: '/catchup [hours]' },
  { num: 10, pillar: 'Communication', task: 'Message Templates', cmd: '/template save|use <name> [k=v]' },
  { num: 11, pillar: 'Finance', task: 'Categorized Expense Log', cmd: '/expense <amount> <cat> <note>' },
  { num: 12, pillar: 'Finance', task: 'Recurring Monthly Bills', cmd: '/bill add <name> <amt> <day> · /bills' },
  { num: 13, pillar: 'Finance', task: 'Live P&L Cashflow', cmd: '/pnl [today|week|month]' },
  { num: 14, pillar: 'Finance', task: 'Safe Math & GST', cmd: '/calc <expr> · /gst <amt> [rate%]' },
  { num: 15, pillar: 'Finance', task: 'Payment Receipts', cmd: '/receipt <RD-xxxx>' },
  { num: 16, pillar: 'Team Ops', task: 'Task Delegation (TK-xxxx)', cmd: '/assign <name> <task> [due]' },
  { num: 17, pillar: 'Team Ops', task: 'IST Staff Attendance', cmd: '/checkin · /checkout · /attendance' },
  { num: 18, pillar: 'Team Ops', task: 'Leave Approval (✅/❌)', cmd: '/leave <dates> <reason>' },
  { num: 19, pillar: 'Team Ops', task: 'Clinic SOP Vault', cmd: '/sop save <topic> <steps> · /sops' },
  { num: 20, pillar: 'Team Ops', task: 'Shift Handover Notes', cmd: '/handover [note]' },
  { num: 21, pillar: 'Productivity', task: 'Habit Streaks', cmd: '/habit add|done <name> · /habits' },
  { num: 22, pillar: 'Productivity', task: 'Timed Focus Sprints', cmd: '/focus <mins> [task] · /focus stop' },
  { num: 23, pillar: 'Productivity', task: 'Live Group Polls', cmd: '/poll Q | O1 | O2 · /vote PL-1001 1' },
  { num: 24, pillar: 'Productivity', task: 'Goals & Progress Bars', cmd: '/goal add <title> | <date> · progress' },
  { num: 25, pillar: 'Control', task: 'Help, Status & AI Pause', cmd: '/help · /status · /pause-ai <mins>' },
];

export default function AssistantHub({
  initialSubTab = 'checklists',
}: {
  initialSubTab?: AssistantSubTab;
}) {
  const { pushToast } = useToast();
  const { subscribe } = useLiveSync();
  const [subTab, setSubTab] = useState<AssistantSubTab>(initialSubTab);
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [cheatOpen, setCheatOpen] = useState(false);
  const [draftsCount, setDraftsCount] = useState(0);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/assistant/overview', { cache: 'no-store' });
      if (res.ok) {
        setData((await res.json()) as OverviewResponse);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    return subscribe(['assistant', 'drafts'], () => {
      void load(true);
    });
  }, [subscribe, load]);

  const act = async (payload: Record<string, unknown>, label: string) => {
    const res = await fetch('/api/assistant/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      pushToast('Action failed.', 'error');
      return;
    }
    pushToast(label, 'success');
    await load();
  };

  const memoryNotes = (data?.notes ?? []).filter((n) =>
    ['memory', 'media_note', 'handover'].includes(n.category)
  );
  const sopNotes = (data?.notes ?? []).filter((n) => n.category === 'sop');
  const templateNotes = (data?.notes ?? []).filter((n) => n.category === 'template');
  const pendingLeaves = (data?.leaves ?? []).filter((l) => l.status === 'pending').length;

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-7xl space-y-5">
        <SectionHeader
          title="Clinic Tools"
          subtitle="Shared checklists and notes, staff tasks and leave requests, clinic guides, and saved quick replies."
          badge={<StatusBadge tone="ok">Synced with WhatsApp</StatusBadge>}
          actions={
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCheatOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#D1DDD8] bg-white px-3.5 py-2 text-xs font-semibold text-[#0F3D33] hover:bg-[#EDF7F2]"
              >
                <Sparkles className="h-3.5 w-3.5 text-[#0D8A5B]" />
                All 25 Commands
              </button>
              <button
                type="button"
                onClick={() => void load()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6ECE9] bg-white px-3 py-2 text-xs font-semibold text-[#5B6E68] hover:bg-[#F2F6F4]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>
          }
        />

        {data?.activeFocus && (
          <div className="flex items-center gap-2.5 rounded-xl border border-[#D4A74A] bg-[#FFF8D6] px-4 py-3 text-xs text-[#3F2E05]">
            <Target className="h-4 w-4 text-[#92600A]" />
            <span>
              <strong>Active Focus Sprint:</strong> {data.activeFocus.task_label} (
              {data.activeFocus.duration_minutes}m)
            </span>
          </div>
        )}

        <SubTabBar<AssistantSubTab>
          active={subTab}
          onChange={setSubTab}
          items={[
            {
              id: 'checklists',
              label: 'Checklists & Notes',
              icon: <ClipboardList className="h-3.5 w-3.5" />,
            },
            {
              id: 'drafts',
              label: 'Rough Drafts',
              icon: <FileQuestion className="h-3.5 w-3.5" />,
              badge: draftsCount,
              badgeTone: 'amber',
            },
            {
              id: 'hashtags',
              label: 'Hashtag Rules',
              icon: <Hash className="h-3.5 w-3.5" />,
            },
            {
              id: 'media',
              label: 'Photos & Voice Logs',
              icon: <Camera className="h-3.5 w-3.5" />,
            },
            {
              id: 'staff',
              label: 'Staff & Leave',
              icon: <Users className="h-3.5 w-3.5" />,
              badge: pendingLeaves,
              badgeTone: 'amber',
            },
            {
              id: 'guides',
              label: 'Clinic Guides',
              icon: <ScrollText className="h-3.5 w-3.5" />,
            },
            {
              id: 'replies',
              label: 'Quick Replies',
              icon: <BookOpen className="h-3.5 w-3.5" />,
            },
            {
              id: 'habits',
              label: 'Habits & Goals',
              icon: <Flame className="h-3.5 w-3.5" />,
            },
          ]}
        />

        {subTab === 'checklists' && (
          <div className="space-y-5">
            {(data?.checklists ?? []).length === 0 ? (
              <EmptyState
                icon={<ClipboardList className="h-5 w-5" />}
                title="No checklist items yet"
                description="Use /list shopping add Dhanwantharam Oil in WhatsApp to sync lists live."
              />
            ) : (
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                {(data?.checklists ?? []).map((c) => (
                  <label
                    key={c.id}
                    className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#E6ECE9] bg-white px-4 py-3 text-sm hover:bg-[#F6F8F7]"
                  >
                    <div className="flex items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={c.is_checked}
                        onChange={() =>
                          void act(
                            {
                              action: 'toggle_checklist',
                              id: c.id,
                              isChecked: !c.is_checked,
                            },
                            'Checklist updated'
                          )
                        }
                        className="accent-[#0D8A5B]"
                      />
                      <span
                        className={
                          c.is_checked
                            ? 'line-through text-[#849690]'
                            : 'font-medium text-[#0F1F1B]'
                        }
                      >
                        {c.item_text}
                      </span>
                    </div>
                    <StatusBadge tone="teal">{c.list_name}</StatusBadge>
                  </label>
                ))}
              </div>
            )}

            {memoryNotes.length > 0 && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {memoryNotes.map((n) => (
                  <div
                    key={n.id}
                    className="rounded-xl border border-[#E6ECE9] bg-white p-4 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-[#0F1F1B]">{n.title}</span>
                      <StatusBadge tone="neutral">{n.category}</StatusBadge>
                    </div>
                    <p className="whitespace-pre-wrap text-sm text-[#5B6E68] leading-relaxed">
                      {n.content}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {subTab === 'drafts' && <RoughDraftsPanel onCountChange={setDraftsCount} />}
        {subTab === 'hashtags' && <HashtagRulesPanel />}
        {subTab === 'media' && <DeskMediaLogsPanel />}

        {subTab === 'guides' && (
          sopNotes.length === 0 ? (
            <EmptyState
              icon={<ScrollText className="h-5 w-5" />}
              title="No clinic guides saved yet"
              description="Save step-by-step opening or therapy guides using /sop save opening <steps> in WhatsApp."
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {sopNotes.map((n) => (
                <div
                  key={n.id}
                  className="rounded-xl border border-[#E6ECE9] bg-white p-5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-[#0F1F1B]">{n.title}</span>
                    <StatusBadge tone="teal">Guide</StatusBadge>
                  </div>
                  <p className="whitespace-pre-wrap text-sm text-[#5B6E68] leading-relaxed">
                    {n.content}
                  </p>
                </div>
              ))}
            </div>
          )
        )}

        {subTab === 'replies' && (
          templateNotes.length === 0 ? (
            <EmptyState
              icon={<BookOpen className="h-5 w-5" />}
              title="No quick replies saved yet"
              description="Save reusable WhatsApp replies using /template save welcome <text>."
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {templateNotes.map((n) => (
                <div
                  key={n.id}
                  className="rounded-xl border border-[#E6ECE9] bg-white p-5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-[#0F1F1B]">{n.title}</span>
                    <StatusBadge tone="ok">Quick Reply</StatusBadge>
                  </div>
                  <p className="whitespace-pre-wrap text-sm text-[#5B6E68] leading-relaxed">
                    {n.content}
                  </p>
                </div>
              ))}
            </div>
          )
        )}

        {subTab === 'staff' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <div className="rounded-xl border border-[#E6ECE9] bg-white p-5 space-y-3">
              <h3 className="text-sm font-bold text-[#0F1F1B]">
                Delegated Tasks ({(data?.tasks ?? []).filter((t) => t.status !== 'done').length} open)
              </h3>
              {(data?.tasks ?? []).length === 0 ? (
                <p className="text-xs text-[#5B6E68]">No tasks assigned yet.</p>
              ) : (
                (data?.tasks ?? []).map((t) => (
                  <div
                    key={t.id}
                    className="rounded-xl border border-[#E6ECE9] bg-[#F6F8F7] p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-bold text-[#0F3D33]">
                        {t.short_code}
                      </span>
                      {t.status !== 'done' ? (
                        <button
                          type="button"
                          onClick={() =>
                            void act(
                              { action: 'complete_task', id: t.id },
                              `${t.short_code} marked done`
                            )
                          }
                          className="rounded-lg bg-[#0D8A5B] px-2.5 py-0.5 text-[10px] font-semibold text-white"
                        >
                          Done
                        </button>
                      ) : (
                        <StatusBadge tone="ok">Done</StatusBadge>
                      )}
                    </div>
                    <p className="mt-1 font-medium text-[#0F1F1B]">{t.title}</p>
                    <p className="text-[11px] text-[#5B6E68]">
                      Assignee: {t.assignee_name}
                    </p>
                  </div>
                ))
              )}
            </div>

            <div className="rounded-xl border border-[#E6ECE9] bg-white p-5 space-y-3">
              <h3 className="text-sm font-bold text-[#0F1F1B]">
                Today&apos;s Attendance ({data?.todayIst ?? 'IST'})
              </h3>
              {(data?.attendanceToday ?? []).length === 0 ? (
                <p className="text-xs text-[#5B6E68]">No check-ins logged today.</p>
              ) : (
                (data?.attendanceToday ?? []).map((a) => (
                  <div
                    key={a.id}
                    className="rounded-xl border border-[#E6ECE9] bg-[#F6F8F7] p-3 text-xs"
                  >
                    <div className="font-semibold text-[#0F1F1B]">{a.staff_name}</div>
                    <div className="text-[#5B6E68] tabular-nums">
                      {a.total_minutes
                        ? `Shift: ${Math.floor(a.total_minutes / 60)}h ${a.total_minutes % 60}m`
                        : 'Currently checked in'}
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="rounded-xl border border-[#E6ECE9] bg-white p-5 space-y-3">
              <h3 className="text-sm font-bold text-[#0F1F1B]">
                Leave Requests ({pendingLeaves} pending)
              </h3>
              {(data?.leaves ?? []).length === 0 ? (
                <p className="text-xs text-[#5B6E68]">No leave requests yet.</p>
              ) : (
                (data?.leaves ?? []).map((l) => (
                  <div
                    key={l.id}
                    className="rounded-xl border border-[#E6ECE9] bg-[#F6F8F7] p-3 text-xs space-y-1.5"
                  >
                    <div className="font-semibold text-[#0F1F1B]">
                      {l.staff_name} · {l.date_range_text}
                    </div>
                    <p className="text-[#5B6E68]">{l.reason}</p>
                    {l.status === 'pending' ? (
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void act(
                              { action: 'decide_leave', id: l.id, decision: 'approved' },
                              'Leave approved'
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-lg bg-[#0D8A5B] px-2.5 py-1 text-[10px] font-semibold text-white"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void act(
                              { action: 'decide_leave', id: l.id, decision: 'rejected' },
                              'Leave rejected'
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-[#FECACA] bg-white px-2.5 py-1 text-[10px] font-semibold text-[#B91C1C]"
                        >
                          <XCircle className="h-3 w-3" />
                          Reject
                        </button>
                      </div>
                    ) : (
                      <StatusBadge tone={l.status === 'approved' ? 'ok' : 'err'}>
                        {l.status}
                      </StatusBadge>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {subTab === 'habits' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <div className="rounded-xl border border-[#E6ECE9] bg-white p-5 space-y-3">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#0F1F1B]">
                <Flame className="h-4 w-4 text-[#D97706]" />
                Habit Streaks
              </h3>
              {(data?.habits ?? []).length === 0 ? (
                <p className="text-xs text-[#5B6E68]">No habits tracked yet.</p>
              ) : (
                (data?.habits ?? []).map((h) => (
                  <div
                    key={h.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[#E6ECE9] bg-[#F6F8F7] p-3 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-[#0F1F1B]">{h.habit_name}</div>
                      <div className="text-[#5B6E68] tabular-nums">
                        {h.current_streak}d streak (Best {h.best_streak}d)
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void act(
                          { action: 'complete_habit', id: h.id },
                          `Logged "${h.habit_name}"`
                        )
                      }
                      className="rounded-lg bg-[#0D8A5B] px-2.5 py-1 text-[10px] font-semibold text-white"
                    >
                      Done
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="rounded-xl border border-[#E6ECE9] bg-white p-5 space-y-3">
              <h3 className="text-sm font-bold text-[#0F1F1B]">Active Group Polls</h3>
              {(data?.polls ?? []).length === 0 ? (
                <p className="text-xs text-[#5B6E68]">
                  Start one in WhatsApp with <code>/poll Q | A | B</code>.
                </p>
              ) : (
                (data?.polls ?? []).map((p) => (
                  <div
                    key={p.id}
                    className="rounded-xl border border-[#E6ECE9] bg-[#F6F8F7] p-3 text-xs space-y-1"
                  >
                    <div className="font-mono text-[10px] font-bold text-[#0F3D33]">
                      {p.short_code}
                    </div>
                    <div className="font-semibold text-[#0F1F1B]">{p.question}</div>
                    <div className="text-[11px] text-[#5B6E68]">
                      {(p.options ?? []).length} options ·{' '}
                      {Object.keys(p.votes ?? {}).length} vote(s)
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="rounded-xl border border-[#E6ECE9] bg-white p-5 space-y-3">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#0F1F1B]">
                <Target className="h-4 w-4 text-[#0F766E]" />
                Goals &amp; Progress
              </h3>
              {(data?.goals ?? []).length === 0 ? (
                <p className="text-xs text-[#5B6E68]">No goals tracked yet.</p>
              ) : (
                (data?.goals ?? []).map((g) => (
                  <div
                    key={g.id}
                    className="rounded-xl border border-[#E6ECE9] bg-[#F6F8F7] p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#0F1F1B]">
                        [{g.short_code}] {g.title}
                      </span>
                      <StatusBadge tone="neutral">{g.status}</StatusBadge>
                    </div>
                    <pre className="mt-1 font-mono text-[11px] text-[#0D8A5B] tabular-nums">
                      {renderProgressBar(g.progress_pct)}
                    </pre>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={g.progress_pct}
                      onChange={(e) =>
                        void act(
                          {
                            action: 'update_goal',
                            id: g.id,
                            progressPct: Number(e.target.value),
                          },
                          `Updated ${g.short_code}`
                        )
                      }
                      className="mt-1 w-full accent-[#0D8A5B]"
                    />
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      <DrawerModal
        open={cheatOpen}
        onClose={() => setCheatOpen(false)}
        title="All 25 WhatsApp Super-Assistant Commands"
        subtitle="Use directly in any authorized clinic WhatsApp group"
        maxWidthClass="max-w-3xl"
      >
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-[#E6ECE9] text-xs">
            <thead className="bg-[#F2F6F4] text-left text-[11px] font-semibold uppercase text-[#5B6E68]">
              <tr>
                <th className="px-3 py-2">#</th>
                <th className="px-3 py-2">Pillar</th>
                <th className="px-3 py-2">Task</th>
                <th className="px-3 py-2">Command</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E6ECE9]">
              {ALL_25_COMMANDS.map((row) => (
                <tr key={row.num}>
                  <td className="px-3 py-2 font-bold text-[#849690] tabular-nums">
                    {row.num}
                  </td>
                  <td className="px-3 py-2 text-[#5B6E68]">{row.pillar}</td>
                  <td className="px-3 py-2 font-semibold text-[#0F1F1B]">
                    {row.task}
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-[#0D8A5B]">
                    {row.cmd}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </DrawerModal>
    </div>
  );
}
