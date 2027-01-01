import { getISTHHMM } from './parser.js';
import { extractFirstName } from './privacy.js';
import type {
  InboxChannel,
  InboxThread,
  StaffMember,
  StaffTask,
} from './types.js';

export type RoutableAgent = Pick<
  StaffMember,
  | 'id'
  | 'display_name'
  | 'role'
  | 'is_active'
  | 'is_online'
  | 'shift_start_ist'
  | 'shift_end_ist'
  | 'allowed_labels'
>;

function hhmmToMins(hhmm: string): number {
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

function isWithinShift(
  nowHHMM: string,
  shiftStart: string,
  shiftEnd: string
): boolean {
  const cur = hhmmToMins(nowHHMM);
  const start = hhmmToMins(shiftStart);
  const end = hhmmToMins(shiftEnd);
  if (start === end) return true;
  if (start < end) {
    return cur >= start && cur < end;
  }
  // Overnight shift wrap
  return cur >= start || cur < end;
}

/**
 * Selects the next eligible agent on shift (online + active + inside IST shift)
 * using deterministic round-robin order after `lastAssignedStaffId`.
 */
export function selectAutoRouteAgent(
  agents: RoutableAgent[],
  nowIstDate: Date = new Date(),
  lastAssignedStaffId?: string | null
): RoutableAgent | null {
  const nowHHMM = getISTHHMM(nowIstDate);

  const eligible = agents.filter((a) => {
    if (!a.is_active) return false;
    if (a.is_online === false) return false;
    const start = a.shift_start_ist ?? '09:00';
    const end = a.shift_end_ist ?? '20:00';
    return isWithinShift(nowHHMM, start, end);
  });

  if (eligible.length === 0) return null;
  if (!lastAssignedStaffId) return eligible[0];

  const idx = eligible.findIndex((a) => a.id === lastAssignedStaffId);
  if (idx === -1) return eligible[0];
  return eligible[(idx + 1) % eligible.length];
}

/**
 * Enforces label-scoped visibility:
 * - owner & manager see all threads.
 * - staff sees all threads if `allowed_labels` is empty; otherwise only overlapping labels.
 */
export function canAgentViewThread(
  agent: Pick<StaffMember, 'role' | 'allowed_labels'>,
  threadLabels: string[]
): boolean {
  if (agent.role === 'owner' || agent.role === 'manager') {
    return true;
  }
  const allowed = agent.allowed_labels ?? [];
  if (allowed.length === 0) {
    return true;
  }
  const allowedSet = new Set(allowed.map((l) => l.toLowerCase()));
  return threadLabels.some((l) => allowedSet.has(l.toLowerCase()));
}

const OPT_OUT_FOOTER = '\n\nReply STOP to opt out.';

/**
 * Safely renders a broadcast template using first name only (no surnames/phones)
 * and guarantees an opt-out footer is appended.
 */
export function renderBroadcastMessage(
  template: string,
  params: { firstName?: string | null; clinicName?: string }
): string {
  const rawName = params.firstName?.trim();
  const safeFirst = rawName ? extractFirstName(rawName) : 'Guest';
  const clinic = params.clinicName?.trim() || 'Rasayani Ayurveda, Hyderabad';

  let rendered = template
    .replace(/\{first_name\}/gi, safeFirst)
    .replace(/\{clinic_name\}/gi, clinic)
    .trim();

  if (!/\bstop\b.*opt\s*out/i.test(rendered)) {
    rendered += OPT_OUT_FOOTER;
  }
  return rendered;
}

const STOP_OPT_OUT_RE =
  /^(?:stop(?:\s+messages|\s+all)?|unsubscribe|opt[\s-]?out|band\s*karo|don'?t\s+message(?:\s+me)?|no\s+more\s+messages?)\.?$/i;

export function isStopOptOutMessage(text: string | null | undefined): boolean {
  if (!text) return false;
  return STOP_OPT_OUT_RE.test(text.trim());
}

export interface AgentLeaderboardRow {
  staffName: string;
  assignedCount: number;
  resolvedCount: number;
  avgFirstResponseSeconds: number;
  ticketsClosed: number;
}

export interface InboxAnalyticsSummary {
  totalOpen: number;
  totalResolved: number;
  unansweredOver15m: number;
  avgFirstResponseSeconds: number;
  avgResolutionSeconds: number;
  byChannel: Record<InboxChannel, number>;
  agentLeaderboard: AgentLeaderboardRow[];
}

export function computeInboxAnalytics(
  threads: Pick<
    InboxThread,
    | 'channel'
    | 'status'
    | 'assigned_staff_name'
    | 'is_unanswered'
    | 'last_inbound_at'
    | 'first_response_seconds'
    | 'created_at'
    | 'resolved_at'
  >[],
  tasks: Pick<StaffTask, 'assignee_name' | 'status'>[] = [],
  now: Date = new Date()
): InboxAnalyticsSummary {
  let totalOpen = 0;
  let totalResolved = 0;
  let unansweredOver15m = 0;
  const frtValues: number[] = [];
  const resValues: number[] = [];

  const byChannel: Record<InboxChannel, number> = {
    meta_cloud: 0,
    baileys_group: 0,
    baileys_dm: 0,
  };

  const agentMap = new Map<
    string,
    {
      assignedCount: number;
      resolvedCount: number;
      frtList: number[];
      ticketsClosed: number;
    }
  >();

  const ensureAgent = (name: string) => {
    let row = agentMap.get(name);
    if (!row) {
      row = {
        assignedCount: 0,
        resolvedCount: 0,
        frtList: [],
        ticketsClosed: 0,
      };
      agentMap.set(name, row);
    }
    return row;
  };

  const nowMs = now.getTime();
  for (const t of threads) {
    byChannel[t.channel] = (byChannel[t.channel] ?? 0) + 1;

    if (t.status === 'resolved') {
      totalResolved += 1;
      if (t.resolved_at) {
        const secs = Math.max(
          0,
          Math.round(
            (new Date(t.resolved_at).getTime() -
              new Date(t.created_at).getTime()) /
              1000
          )
        );
        if (Number.isFinite(secs)) resValues.push(secs);
      }
    } else {
      totalOpen += 1;
    }

    if (t.is_unanswered && t.last_inbound_at && t.status !== 'resolved') {
      const ageMs = nowMs - new Date(t.last_inbound_at).getTime();
      if (ageMs >= 15 * 60_000) unansweredOver15m += 1;
    }

    if (
      typeof t.first_response_seconds === 'number' &&
      Number.isFinite(t.first_response_seconds) &&
      t.first_response_seconds >= 0
    ) {
      frtValues.push(t.first_response_seconds);
    }

    if (t.assigned_staff_name) {
      const a = ensureAgent(t.assigned_staff_name);
      a.assignedCount += 1;
      if (t.status === 'resolved') a.resolvedCount += 1;
      if (typeof t.first_response_seconds === 'number' && t.first_response_seconds >= 0) {
        a.frtList.push(t.first_response_seconds);
      }
    }
  }

  for (const task of tasks) {
    if (task.status === 'done' && task.assignee_name) {
      ensureAgent(task.assignee_name).ticketsClosed += 1;
    }
  }

  const avg = (list: number[]) =>
    list.length === 0
      ? 0
      : Math.round(list.reduce((s, n) => s + n, 0) / list.length);

  const agentLeaderboard: AgentLeaderboardRow[] = Array.from(agentMap.entries())
    .map(([staffName, stats]) => ({
      staffName,
      assignedCount: stats.assignedCount,
      resolvedCount: stats.resolvedCount,
      avgFirstResponseSeconds: avg(stats.frtList),
      ticketsClosed: stats.ticketsClosed,
    }))
    .sort((a, b) => b.resolvedCount - a.resolvedCount || b.assignedCount - a.assignedCount);

  return {
    totalOpen,
    totalResolved,
    unansweredOver15m,
    avgFirstResponseSeconds: avg(frtValues),
    avgResolutionSeconds: avg(resValues),
    byChannel,
    agentLeaderboard,
  };
}

/**
 * Escapes CSV cell safely (RFC 4180 + neutralizes spreadsheet formula injection `=`, `+`, `-`, `@`).
 */
export function escapeCsvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function exportAnalyticsToCsv(analytics: InboxAnalyticsSummary): string {
  const rows: string[][] = [
    ['Metric', 'Value'],
    ['Total Open Threads', String(analytics.totalOpen)],
    ['Total Resolved Threads', String(analytics.totalResolved)],
    ['Unanswered > 15m', String(analytics.unansweredOver15m)],
    ['Avg First Response (seconds)', String(analytics.avgFirstResponseSeconds)],
    ['Avg Resolution (seconds)', String(analytics.avgResolutionSeconds)],
    ['Channel: meta_cloud', String(analytics.byChannel.meta_cloud)],
    ['Channel: baileys_group', String(analytics.byChannel.baileys_group)],
    ['Channel: baileys_dm', String(analytics.byChannel.baileys_dm)],
    [],
    [
      'Agent',
      'Assigned',
      'Resolved',
      'Avg First Response (s)',
      'Tickets Closed',
    ],
    ...analytics.agentLeaderboard.map((a) => [
      a.staffName,
      String(a.assignedCount),
      String(a.resolvedCount),
      String(a.avgFirstResponseSeconds),
      String(a.ticketsClosed),
    ]),
  ];

  return rows.map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
}

export function exportThreadsToCsv(
  threads: Pick<
    InboxThread,
    | 'display_title'
    | 'channel'
    | 'status'
    | 'assigned_staff_name'
    | 'labels'
    | 'first_response_seconds'
    | 'is_unanswered'
    | 'updated_at'
  >[]
): string {
  const header = [
    'Thread',
    'Channel',
    'Status',
    'Assigned To',
    'Labels',
    'First Response (s)',
    'Unanswered',
    'Updated At',
  ];
  const lines = [
    header.map(escapeCsvCell).join(','),
    ...threads.map((t) =>
      [
        t.display_title,
        t.channel,
        t.status,
        t.assigned_staff_name ?? 'Unassigned',
        t.labels.join('; '),
        t.first_response_seconds ?? '',
        t.is_unanswered ? 'yes' : 'no',
        t.updated_at,
      ]
        .map(escapeCsvCell)
        .join(',')
    ),
  ];
  return lines.join('\r\n');
}

export interface QaPair {
  question: string;
  answer: string;
}

export interface FaqCandidate {
  suggested_question: string;
  suggested_answer: string;
  source_excerpt: string;
  occurrence_count: number;
  confidence: number;
}

function normalizeQuestionKey(q: string): string {
  return q
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(hi|hello|please|sir|madam|can|you|tell|me|the|is|are|what|how|much|do|we)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Deterministic offline clusterer for resolved human Q&A pairs.
 * Groups recurring questions and keeps the clearest answer for review.
 */
export function extractFaqCandidatesHeuristic(qaPairs: QaPair[]): FaqCandidate[] {
  const clusters = new Map<
    string,
    { question: string; answer: string; excerpt: string; count: number }
  >();

  for (const pair of qaPairs) {
    const q = pair.question.trim();
    const a = pair.answer.trim();
    if (q.length < 6 || a.length < 6) continue;
    const key = normalizeQuestionKey(q);
    if (!key || key.length < 3) continue;

    const existing = clusters.get(key);
    if (existing) {
      existing.count += 1;
      if (a.length > existing.answer.length && a.length <= 400) {
        existing.answer = a;
      }
    } else {
      clusters.set(key, {
        question: q.endsWith('?') ? q : `${q}?`,
        answer: a.slice(0, 500),
        excerpt: `Q: ${q.slice(0, 120)}`,
        count: 1,
      });
    }
  }

  return Array.from(clusters.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 10)
    .map((c) => ({
      suggested_question: c.question,
      suggested_answer: c.answer,
      source_excerpt: c.excerpt,
      occurrence_count: c.count,
      confidence: Math.min(0.96, 0.72 + c.count * 0.08),
    }));
}
