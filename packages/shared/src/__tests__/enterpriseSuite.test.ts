import { describe, expect, it } from 'vitest';
import {
  canAgentViewThread,
  computeInboxAnalytics,
  escapeCsvCell,
  exportAnalyticsToCsv,
  extractFaqCandidatesHeuristic,
  isStopOptOutMessage,
  renderBroadcastMessage,
  selectAutoRouteAgent,
  type RoutableAgent,
} from '../enterpriseSuite.js';

describe('selectAutoRouteAgent & canAgentViewThread', () => {
  const agents: RoutableAgent[] = [
    {
      id: 'a1',
      display_name: 'Priya',
      role: 'staff',
      is_active: true,
      is_online: true,
      shift_start_ist: '09:00',
      shift_end_ist: '18:00',
      allowed_labels: ['New Lead'],
    },
    {
      id: 'a2',
      display_name: 'Kiran',
      role: 'staff',
      is_active: true,
      is_online: false, // Offline!
      shift_start_ist: '09:00',
      shift_end_ist: '18:00',
      allowed_labels: [],
    },
    {
      id: 'a3',
      display_name: 'Anil',
      role: 'staff',
      is_active: true,
      is_online: true,
      shift_start_ist: '09:00',
      shift_end_ist: '18:00',
      allowed_labels: [],
    },
    {
      id: 'a4',
      display_name: 'NightDesk',
      role: 'staff',
      is_active: true,
      is_online: true,
      shift_start_ist: '20:00',
      shift_end_ist: '23:00',
      allowed_labels: [],
    },
  ];

  it('routes round-robin across active, online, on-shift agents only', () => {
    // 11:00 IST = 05:30 UTC
    const morning = new Date('2026-12-30T05:30:00.000Z');
    const first = selectAutoRouteAgent(agents, morning, null);
    expect(first?.id).toBe('a1');

    const second = selectAutoRouteAgent(agents, morning, first!.id);
    expect(second?.id).toBe('a3'); // skips offline a2 & off-shift a4

    const third = selectAutoRouteAgent(agents, morning, second!.id);
    expect(third?.id).toBe('a1');

    // 21:00 IST = 15:30 UTC -> only NightDesk on shift
    const night = new Date('2026-12-30T15:30:00.000Z');
    expect(selectAutoRouteAgent(agents, night, null)?.id).toBe('a4');
  });

  it('enforces label-scoped visibility for staff while allowing owner/manager full access', () => {
    expect(canAgentViewThread({ role: 'owner', allowed_labels: ['Billing'] }, ['VIP Patient'])).toBe(true);
    expect(canAgentViewThread({ role: 'manager', allowed_labels: ['Billing'] }, ['VIP Patient'])).toBe(true);
    expect(canAgentViewThread({ role: 'staff', allowed_labels: [] }, ['VIP Patient'])).toBe(true);
    expect(canAgentViewThread({ role: 'staff', allowed_labels: ['New Lead'] }, ['New Lead', 'Urgent'])).toBe(true);
    expect(canAgentViewThread({ role: 'staff', allowed_labels: ['New Lead'] }, ['Billing'])).toBe(false);
  });
});

describe('Broadcast rendering & STOP opt-out', () => {
  it('substitutes first name only and guarantees STOP opt-out footer', () => {
    const rendered = renderBroadcastMessage('Hi {first_name}, welcome to {clinic_name}!', {
      firstName: 'Preeti Sharma',
      clinicName: 'Rasayani Ayurveda',
    });
    expect(rendered).toContain('Hi Preeti, welcome to Rasayani Ayurveda!');
    expect(rendered).not.toContain('Sharma');
    expect(rendered).toContain('Reply STOP to opt out.');
  });

  it('detects STOP opt-out variants cleanly', () => {
    expect(isStopOptOutMessage('STOP')).toBe(true);
    expect(isStopOptOutMessage('unsubscribe')).toBe(true);
    expect(isStopOptOutMessage('band karo')).toBe(true);
    expect(isStopOptOutMessage('Can I stop by at 4 PM?')).toBe(false);
  });
});

describe('Analytics, formula-safe CSV & FAQ mining', () => {
  it('computes FRT, unanswered >15m, leaderboard, and neutralizes CSV formula injection', () => {
    const now = new Date('2026-12-30T10:00:00.000Z');
    const summary = computeInboxAnalytics(
      [
        {
          channel: 'meta_cloud',
          status: 'open',
          assigned_staff_name: 'Priya',
          is_unanswered: true,
          last_inbound_at: '2026-12-30T09:30:00.000Z', // 30m ago
          first_response_seconds: null,
          created_at: '2026-12-30T09:30:00.000Z',
          resolved_at: null,
        },
        {
          channel: 'baileys_group',
          status: 'resolved',
          assigned_staff_name: '=MALICIOUS()',
          is_unanswered: false,
          last_inbound_at: '2026-12-30T08:00:00.000Z',
          first_response_seconds: 120,
          created_at: '2026-12-30T08:00:00.000Z',
          resolved_at: '2026-12-30T08:10:00.000Z',
        },
      ],
      [{ assignee_name: 'Priya', status: 'done' }],
      now
    );

    expect(summary.totalOpen).toBe(1);
    expect(summary.totalResolved).toBe(1);
    expect(summary.unansweredOver15m).toBe(1);
    expect(summary.avgFirstResponseSeconds).toBe(120);
    expect(summary.avgResolutionSeconds).toBe(600);

    expect(escapeCsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    const csv = exportAnalyticsToCsv(summary);
    expect(csv).toContain("'=MALICIOUS()");
  });

  it('clusters recurring human Q&A pairs heuristically', () => {
    const candidates = extractFaqCandidatesHeuristic([
      { question: 'What are Sunday timings?', answer: 'Clinic is closed on Sundays.' },
      { question: 'Sunday timings please', answer: 'We are closed on Sundays, open Mon-Sat 9:30 AM to 7:30 PM.' },
      { question: 'Do you accept cards?', answer: 'Yes, UPI, Cash, and Cards.' },
    ]);
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    expect(candidates[0].occurrence_count).toBe(2);
    expect(candidates[0].suggested_answer).toContain('Mon-Sat');
  });
});
