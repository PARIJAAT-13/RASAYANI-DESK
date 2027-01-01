import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getISTDayBounds } from '@rasayani/shared/parser';
import {
  detectConflicts,
  parseIstDateTimeInput,
} from '@rasayani/shared/reminders';
import {
  evaluateVoiceQuietHoursIst,
  parseVoiceReminderModifiers,
} from '@rasayani/shared/voiceReminder';
import type {
  ReminderDeliveryMode,
  ReminderPrefs,
  ReminderRecord,
  VoiceLocale,
} from '@rasayani/shared/types';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const CreateReminderSchema = z.object({
  orgId: z.string().trim().min(1).optional(),
  naturalText: z.string().trim().min(1).max(400).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(500).optional().nullable(),
  party_name: z.string().trim().max(120).optional().nullable(),
  reminder_type: z
    .enum([
      'reminder',
      'meeting',
      'followup',
      'callback',
      'payment_chase',
      'birthday_wish',
      'custom',
    ])
    .default('reminder'),
  due_at: z.string().trim().optional(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  recurrence_rule: z
    .enum([
      'none',
      'daily',
      'weekdays',
      'weekly',
      'biweekly',
      'monthly',
      'custom_days',
    ])
    .default('none'),
  recurrence_interval_days: z.number().int().positive().nullable().optional(),
  pre_alert_minutes: z.number().int().min(0).max(240).default(15),
  target_chat_jid: z.string().trim().optional(),
  delivery_mode: z.enum(['text', 'voice', 'urgent_voice']).optional(),
  voice_profile_id: z.string().uuid().nullable().optional(),
  voice_locale: z.enum(['auto', 'en-IN', 'hi-IN', 'te-IN']).optional(),
  escalation_enabled: z.boolean().optional(),
});

const DEFAULT_PREFS = (orgId: string): ReminderPrefs => ({
  org_id: orgId,
  quiet_hours_enabled: true,
  quiet_start_ist: '22:00',
  quiet_end_ist: '07:30',
  default_pre_alert_minutes: 15,
  high_priority_nudge_minutes: 30,
  auto_due_followup_days: 3,
  auto_due_followup_enabled: true,
  auto_booking_prep_minutes: 60,
  auto_booking_checkin_enabled: true,
  default_delivery_mode: 'text',
  default_voice_profile_id: null,
  default_voice_locale: 'auto',
  urgent_override_quiet_hours: false,
  updated_at: new Date().toISOString(),
});

export async function GET(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const url = new URL(request.url);
    const orgId = url.searchParams.get('orgId')?.trim() || getOrgId();
    const supabase = createServerSupabaseClient();

    const [remRes, prefsRes] = await Promise.all([
      supabase
        .from('reminders')
        .select('*')
        .eq('org_id', orgId)
        .order('due_at', { ascending: true })
        .limit(300),
      supabase
        .from('reminder_prefs')
        .select('*')
        .eq('org_id', orgId)
        .maybeSingle(),
    ]);

    if (remRes.error) {
      return NextResponse.json(
        { error: remRes.error.message },
        { status: remRes.error.code === '42P01' ? 503 : 500 }
      );
    }

    const rows = (remRes.data ?? []) as ReminderRecord[];
    const now = new Date();
    const nowMs = now.getTime();
    const { startIso, endIso } = getISTDayBounds(now);
    const startMs = new Date(startIso).getTime();
    const endMs = new Date(endIso).getTime();
    const sevenDaysMs = nowMs + 7 * 24 * 60 * 60_000;

    const overdue: ReminderRecord[] = [];
    const today: ReminderRecord[] = [];
    const upcoming: ReminderRecord[] = [];
    const recurring: ReminderRecord[] = [];
    const completed: ReminderRecord[] = [];

    for (const r of rows) {
      if (r.status === 'done' || r.status === 'cancelled') {
        completed.push(r);
        continue;
      }
      if (r.recurrence_rule !== 'none') {
        recurring.push(r);
      }
      const dueMs = new Date(r.due_at).getTime();
      if (r.status === 'fired' || dueMs < nowMs) {
        overdue.push(r);
      } else if (dueMs >= startMs && dueMs <= endMs) {
        today.push(r);
      } else if (dueMs <= sevenDaysMs) {
        upcoming.push(r);
      }
    }

    return NextResponse.json(
      {
        overdue,
        today,
        upcoming,
        recurring,
        completed: completed.slice(0, 40),
        summary: {
          overdueCount: overdue.length,
          todayCount: today.length,
          upcomingCount: upcoming.length,
          recurringCount: recurring.length,
        },
        prefs: prefsRes.data
          ? { ...DEFAULT_PREFS(orgId), ...(prefsRes.data as ReminderPrefs) }
          : DEFAULT_PREFS(orgId),
      },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const rawBody = await request.json();
    const parsed = CreateReminderSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid reminder payload' },
        { status: 400 }
      );
    }

    const body = parsed.data;
    const orgId = body.orgId || getOrgId();
    const supabase = createServerSupabaseClient();

    let title = body.title?.trim() ?? '';
    let dueAt: Date | null = null;
    let recurrence = body.recurrence_rule;
    let recurrenceIntervalDays = body.recurrence_interval_days ?? null;
    let nlVoiceMods: ReturnType<typeof parseVoiceReminderModifiers> | null = null;

    if (body.naturalText) {
      nlVoiceMods = parseVoiceReminderModifiers(body.naturalText);
      const nl = parseIstDateTimeInput(nlVoiceMods.cleanedText);
      if (!nl.dueAt) {
        return NextResponse.json(
          {
            error: `Could not detect a date/time in "${body.naturalText}". Try "tomorrow 4pm call Ramesh".`,
          },
          { status: 400 }
        );
      }
      dueAt = nl.dueAt;
      title = title || nl.remainderText || nlVoiceMods.cleanedText;
      if (recurrence === 'none' && nl.recurrence !== 'none') {
        recurrence = nl.recurrence;
        recurrenceIntervalDays = nl.recurrenceIntervalDays;
      }
    } else if (body.due_at) {
      const d = new Date(body.due_at);
      if (Number.isNaN(d.getTime())) {
        return NextResponse.json(
          { error: 'Invalid due_at timestamp.' },
          { status: 400 }
        );
      }
      dueAt = d;
    } else {
      return NextResponse.json(
        { error: 'Provide either naturalText or due_at.' },
        { status: 400 }
      );
    }

    if (!title) {
      return NextResponse.json(
        { error: 'Title is required.' },
        { status: 400 }
      );
    }

    const [orgRes, prefsRes, existingRes] = await Promise.all([
      supabase
        .from('organizations')
        .select('ops_group_jids, owner_group_jid')
        .eq('id', orgId)
        .maybeSingle(),
      supabase
        .from('reminder_prefs')
        .select('*')
        .eq('org_id', orgId)
        .maybeSingle(),
      supabase
        .from('reminders')
        .select('short_code, title, due_at, status')
        .eq('org_id', orgId)
        .in('status', ['scheduled', 'snoozed', 'fired']),
    ]);

    const prefs = prefsRes.data
      ? { ...DEFAULT_PREFS(orgId), ...(prefsRes.data as ReminderPrefs) }
      : DEFAULT_PREFS(orgId);

    const deliveryMode: ReminderDeliveryMode =
      body.delivery_mode ??
      (nlVoiceMods?.hasExplicitVoiceModifier ? nlVoiceMods.deliveryMode : undefined) ??
      prefs.default_delivery_mode ??
      'text';

    const escalationEnabled =
      body.escalation_enabled ??
      (nlVoiceMods?.escalationEnabled || deliveryMode === 'urgent_voice');

    const voiceLocale: VoiceLocale =
      body.voice_locale ??
      (nlVoiceMods && nlVoiceMods.voiceLocale !== 'auto'
        ? nlVoiceMods.voiceLocale
        : prefs.default_voice_locale ?? 'auto');

    let voiceProfileId: string | null = body.voice_profile_id ?? null;
    if (!voiceProfileId && deliveryMode !== 'text') {
      if (nlVoiceMods?.voiceProfileSlug) {
        const { data: bySlug } = await supabase
          .from('voice_profiles')
          .select('id')
          .eq('org_id', orgId)
          .eq('slug', nlVoiceMods.voiceProfileSlug)
          .maybeSingle();
        if (bySlug?.id) voiceProfileId = String(bySlug.id);
      }
      if (!voiceProfileId && prefs.default_voice_profile_id) {
        voiceProfileId = prefs.default_voice_profile_id;
      }
    }

    const effectivePriority =
      deliveryMode === 'urgent_voice' ? 'urgent' : body.priority;

    const quiet = evaluateVoiceQuietHoursIst(
      dueAt,
      deliveryMode,
      effectivePriority,
      prefs
    );

    const opsJids = Array.isArray(orgRes.data?.ops_group_jids)
      ? (orgRes.data!.ops_group_jids as string[]).filter(Boolean)
      : [];
    const targetChatJid =
      body.target_chat_jid ||
      opsJids[0] ||
      orgRes.data?.owner_group_jid ||
      'unassigned@g.us';

    const conflicts = detectConflicts(
      quiet.fireAt,
      ((existingRes.data ?? []) as Array<{
        short_code: string;
        title: string;
        due_at: string;
        status: string;
      }>).map((r) => ({
        shortCode: r.short_code,
        title: r.title,
        dueAt: r.due_at,
        status: r.status,
      })),
      30
    );

    const baseInsert: Record<string, unknown> = {
      org_id: orgId,
      reminder_type: body.reminder_type,
      title,
      description: body.description ?? null,
      party_name: body.party_name ?? null,
      target_chat_jid: targetChatJid,
      due_at: quiet.fireAt.toISOString(),
      timezone: 'Asia/Kolkata',
      recurrence_rule: recurrence,
      recurrence_interval_days: recurrenceIntervalDays,
      priority: effectivePriority,
      status: 'scheduled',
      pre_alert_minutes: body.pre_alert_minutes,
      created_via: 'dashboard',
    };

    const hasVoiceCols =
      deliveryMode !== 'text' ||
      Boolean(voiceProfileId) ||
      Boolean(escalationEnabled) ||
      voiceLocale !== 'auto';

    const fullInsert = hasVoiceCols
      ? {
          ...baseInsert,
          delivery_mode: deliveryMode,
          voice_profile_id: voiceProfileId,
          voice_locale: voiceLocale,
          escalation_enabled: escalationEnabled,
        }
      : baseInsert;

    let { data: created, error } = await supabase
      .from('reminders')
      .insert(fullInsert)
      .select('*')
      .single();

    if (error && hasVoiceCols && error.code === '42703') {
      const retry = await supabase
        .from('reminders')
        .insert(baseInsert)
        .select('*')
        .single();
      created = retry.data;
      error = retry.error;
    }

    if (error || !created) {
      return NextResponse.json(
        { error: error?.message ?? 'Failed to create reminder' },
        { status: 500 }
      );
    }

    await supabase.from('audit_logs').insert({
      org_id: orgId,
      record_id: null,
      action: 'reminder_created',
      actor_type: 'web_user',
      actor_identifier: 'dashboard_operator',
      new_state: {
        short_code: created.short_code,
        due_at: created.due_at,
        delivery_mode: deliveryMode,
      },
      reason: `Created via dashboard (${title})`,
    });

    return NextResponse.json(
      {
        reminder: created,
        deferredByQuietHours: quiet.deferredByQuietHours,
        conflicts,
      },
      { status: 201 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
