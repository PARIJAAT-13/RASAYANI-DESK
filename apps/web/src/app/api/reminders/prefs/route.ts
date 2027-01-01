import { NextResponse } from 'next/server';
import { z } from 'zod';
import type { ReminderPrefs } from '@rasayani/shared/types';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const PrefsSchema = z.object({
  quiet_hours_enabled: z.boolean().optional(),
  quiet_start_ist: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  quiet_end_ist: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  default_pre_alert_minutes: z.number().int().min(0).max(240).optional(),
  high_priority_nudge_minutes: z.number().int().min(5).max(240).optional(),
  auto_due_followup_days: z.number().int().min(1).max(30).optional(),
  auto_due_followup_enabled: z.boolean().optional(),
  auto_booking_prep_minutes: z.number().int().min(0).max(240).optional(),
  auto_booking_checkin_enabled: z.boolean().optional(),
  default_delivery_mode: z.enum(['text', 'voice', 'urgent_voice']).optional(),
  default_voice_profile_id: z.string().uuid().nullable().optional(),
  default_voice_locale: z.enum(['auto', 'en-IN', 'hi-IN', 'te-IN']).optional(),
  urgent_override_quiet_hours: z.boolean().optional(),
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

export async function GET() {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  const orgId = getOrgId();
  const supabase = createServerSupabaseClient();
  const { data } = await supabase
    .from('reminder_prefs')
    .select('*')
    .eq('org_id', orgId)
    .maybeSingle();

  return NextResponse.json(
    {
      prefs: data
        ? { ...DEFAULT_PREFS(orgId), ...(data as ReminderPrefs) }
        : DEFAULT_PREFS(orgId),
    },
    { status: 200 }
  );
}

export async function PATCH(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const raw = await request.json();
    const parsed = PrefsSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid prefs payload' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();
    const { data, error } = await supabase
      .from('reminder_prefs')
      .upsert(
        {
          org_id: orgId,
          ...parsed.data,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'org_id' }
      )
      .select('*')
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ prefs: data }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
