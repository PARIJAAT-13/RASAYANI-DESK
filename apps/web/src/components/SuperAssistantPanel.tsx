'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { formatINR } from '@rasayani/shared/parser';
import { renderProgressBar } from '@rasayani/shared/superAssistant';
import type {
  AssistantChecklistItem,
  AssistantGoal,
  AssistantHabit,
  AssistantNote,
  AssistantPoll,
  FocusSession,
  RecurringBill,
  StaffAttendance,
  StaffLeaveRequest,
  StaffTask,
} from '@rasayani/shared/types';
import {
  BookOpen,
  CheckCircle2,
  ClipboardList,
  Flame,
  Receipt,
  RefreshCw,
  Sparkles,
  Target,
  Users,
  XCircle,
} from 'lucide-react';

interface OverviewResponse {
  todayIst: string;
  currentMonthIst: string;
  notes: AssistantNote[];
  checklists: AssistantChecklistItem[];
  bills: RecurringBill[];
  tasks: StaffTask[];
  attendanceToday: StaffAttendance[];
  leaves: StaffLeaveRequest[];
  habits: AssistantHabit[];
  activeFocus: FocusSession | null;
  polls: AssistantPoll[];
  goals: AssistantGoal[];
}

type SubTab = 'brain' | 'team' | 'finance' | 'cheatsheet';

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

export default function SuperAssistantPanel() {
  const [subTab, setSubTab] = useState<SubTab>('brain');
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/assistant/overview', { cache: 'no-store' });
      if (res.ok) {
        setData((await res.json()) as OverviewResponse);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (payload: Record<string, unknown>, label: string) => {
    const res = await fetch('/api/assistant/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      setToast(label);
      setTimeout(() => setToast(null), 3500);
      await load();
    }
  };

  return (
    <div className="space-y-6">
      {toast && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-800">
          {toast}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {(
            [
              ['brain', 'Second Brain & Checklists', BookOpen],
              ['team', 'Tasks, Attendance & Leave', Users],
              ['finance', 'Bills, Habits & Goals', Receipt],
              ['cheatsheet', 'All 25 WhatsApp Commands', Sparkles],
            ] as const
          ).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSubTab(key)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
                subTab === key
                  ? 'bg-emerald-700 text-white'
                  : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50'
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Reload
        </button>
      </div>

      {data?.activeFocus && (
        <div className="rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-sm text-violet-900">
          🎯 <strong>Active Focus Sprint:</strong> {data.activeFocus.task_label} (
          {data.activeFocus.duration_minutes}m)
        </div>
      )}

      {subTab === 'brain' && data && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="text-sm font-bold text-slate-900">
              Notes, SOPs, Templates &amp; Handovers ({data.notes.length})
            </h3>
            <div className="mt-3 space-y-2.5 max-h-[420px] overflow-y-auto">
              {data.notes.length === 0 ? (
                <p className="text-xs text-slate-500">No notes yet.</p>
              ) : (
                data.notes.map((n) => (
                  <div key={n.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900">{n.title}</span>
                      <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-600 ring-1 ring-slate-200">
                        {n.category}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600 whitespace-pre-wrap">{n.content}</p>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
              <ClipboardList className="h-4 w-4 text-emerald-600" />
              Checklists ({data.checklists.length})
            </h3>
            <div className="mt-3 space-y-2 max-h-[420px] overflow-y-auto">
              {data.checklists.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Use <code>/list shopping add herbs</code> in WhatsApp.
                </p>
              ) : (
                data.checklists.map((c) => (
                  <label
                    key={c.id}
                    className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2">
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
                      />
                      <span className={c.is_checked ? 'line-through text-slate-400' : 'text-slate-900'}>
                        {c.item_text}
                      </span>
                    </div>
                    <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 ring-1 ring-slate-200">
                      {c.list_name}
                    </span>
                  </label>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {subTab === 'team' && data && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="text-sm font-bold text-slate-900">
              Delegated Tasks ({data.tasks.filter((t) => t.status !== 'done').length} open)
            </h3>
            <div className="mt-3 space-y-2">
              {data.tasks.length === 0 ? (
                <p className="text-xs text-slate-500">No tasks assigned yet.</p>
              ) : (
                data.tasks.map((t) => (
                  <div key={t.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-bold text-slate-700">{t.short_code}</span>
                      {t.status !== 'done' ? (
                        <button
                          type="button"
                          onClick={() =>
                            void act({ action: 'complete_task', id: t.id }, `${t.short_code} marked done`)
                          }
                          className="rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-700"
                        >
                          Done
                        </button>
                      ) : (
                        <span className="text-emerald-700 font-semibold">Done</span>
                      )}
                    </div>
                    <p className="mt-1 font-medium text-slate-900">{t.title}</p>
                    <p className="text-slate-500">Assignee: {t.assignee_name}</p>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="text-sm font-bold text-slate-900">
              Today&apos;s Attendance ({data.todayIst})
            </h3>
            <div className="mt-3 space-y-2">
              {data.attendanceToday.length === 0 ? (
                <p className="text-xs text-slate-500">No check-ins logged today.</p>
              ) : (
                data.attendanceToday.map((a) => (
                  <div key={a.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs">
                    <div className="font-semibold text-slate-900">{a.staff_name}</div>
                    <div className="text-slate-500">
                      {a.total_minutes
                        ? `Shift: ${Math.floor(a.total_minutes / 60)}h ${a.total_minutes % 60}m`
                        : 'Currently checked in'}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="text-sm font-bold text-slate-900">
              Leave Requests ({data.leaves.filter((l) => l.status === 'pending').length} pending)
            </h3>
            <div className="mt-3 space-y-2">
              {data.leaves.length === 0 ? (
                <p className="text-xs text-slate-500">No leave requests yet.</p>
              ) : (
                data.leaves.map((l) => (
                  <div key={l.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs">
                    <div className="font-semibold text-slate-900">
                      {l.staff_name} · {l.date_range_text}
                    </div>
                    <p className="text-slate-600">{l.reason}</p>
                    {l.status === 'pending' ? (
                      <div className="mt-2 flex gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void act(
                              { action: 'decide_leave', id: l.id, decision: 'approved' },
                              'Leave approved'
                            )
                          }
                          className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white"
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
                          className="inline-flex items-center gap-1 rounded border border-rose-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-rose-700"
                        >
                          <XCircle className="h-3 w-3" />
                          Reject
                        </button>
                      </div>
                    ) : (
                      <span className="mt-1 inline-block text-[10px] font-bold uppercase text-slate-500">
                        {l.status}
                      </span>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {subTab === 'finance' && data && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="text-sm font-bold text-slate-900">
              Monthly Bills ({data.currentMonthIst})
            </h3>
            <div className="mt-3 space-y-2">
              {data.bills.length === 0 ? (
                <p className="text-xs text-slate-500">No recurring bills tracked.</p>
              ) : (
                data.bills.map((b) => {
                  const isPaid = b.last_paid_month === data.currentMonthIst;
                  return (
                    <div key={b.id} className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs">
                      <div>
                        <div className="font-semibold text-slate-900">{b.bill_name}</div>
                        <div className="text-slate-500">
                          {formatINR(b.amount_inr)} · Day {b.due_day_of_month}
                        </div>
                      </div>
                      {isPaid ? (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                          Paid
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            void act({ action: 'mark_bill_paid', id: b.id }, `Marked ${b.bill_name} paid`)
                          }
                          className="rounded bg-slate-900 px-2 py-1 text-[10px] font-semibold text-white"
                        >
                          Mark Paid
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
              <Flame className="h-4 w-4 text-amber-500" />
              Habit Streaks
            </h3>
            <div className="mt-3 space-y-2">
              {data.habits.length === 0 ? (
                <p className="text-xs text-slate-500">No habits tracked yet.</p>
              ) : (
                data.habits.map((h) => (
                  <div key={h.id} className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs">
                    <div>
                      <div className="font-semibold text-slate-900">{h.habit_name}</div>
                      <div className="text-slate-500">
                        🔥 {h.current_streak}d (Best {h.best_streak}d)
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void act({ action: 'complete_habit', id: h.id }, `Habit "${h.habit_name}" logged`)
                      }
                      className="rounded bg-emerald-600 px-2 py-1 text-[10px] font-semibold text-white"
                    >
                      Done Today
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
              <Target className="h-4 w-4 text-sky-600" />
              Goals &amp; Progress
            </h3>
            <div className="mt-3 space-y-2.5">
              {data.goals.length === 0 ? (
                <p className="text-xs text-slate-500">No goals tracked yet.</p>
              ) : (
                data.goals.map((g) => (
                  <div key={g.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-900">
                        [{g.short_code}] {g.title}
                      </span>
                      <span className="text-[10px] uppercase text-slate-500">{g.status}</span>
                    </div>
                    <pre className="mt-1 font-mono text-[11px] text-emerald-700">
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
                          { action: 'update_goal', id: g.id, progressPct: Number(e.target.value) },
                          `Updated ${g.short_code}`
                        )
                      }
                      className="mt-1 w-full accent-emerald-600"
                    />
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {subTab === 'cheatsheet' && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="text-sm font-bold text-slate-900">
            All 25 WhatsApp Super-Assistant Commands
          </h3>
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-xs">
              <thead className="bg-slate-50 text-left font-semibold uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">Pillar</th>
                  <th className="px-3 py-2">Task</th>
                  <th className="px-3 py-2">WhatsApp Command</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ALL_25_COMMANDS.map((row) => (
                  <tr key={row.num} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-bold text-slate-500">{row.num}</td>
                    <td className="px-3 py-2 font-medium text-slate-700">{row.pillar}</td>
                    <td className="px-3 py-2 font-semibold text-slate-900">{row.task}</td>
                    <td className="px-3 py-2 font-mono text-emerald-700">{row.cmd}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
