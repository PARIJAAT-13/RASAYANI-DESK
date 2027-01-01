import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const PatchReminderSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  party_name: z.string().trim().max(120).nullable().optional(),
  due_at: z.string().trim().optional(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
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
    .optional(),
  pre_alert_minutes: z.number().int().min(0).max(240).optional(),
  delivery_mode: z.enum(['text', 'voice', 'urgent_voice']).optional(),
  voice_profile_id: z.string().uuid().nullable().optional(),
  voice_locale: z.enum(['auto', 'en-IN', 'hi-IN', 'te-IN']).optional(),
  escalation_enabled: z.boolean().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const { id } = await context.params;
    const raw = await request.json();
    const parsed = PatchReminderSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid update payload' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();
    const { data, error } = await supabase
      .from('reminders')
      .update({
        ...parsed.data,
        updated_at: new Date().toISOString(),
      })
      .eq('org_id', orgId)
      .eq('id', id)
      .select('*')
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    if (!data) {
      return NextResponse.json({ error: 'Reminder not found' }, { status: 404 });
    }

    return NextResponse.json({ reminder: data }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  const { id } = await context.params;
  const orgId = getOrgId();
  const supabase = createServerSupabaseClient();

  const { error } = await supabase
    .from('reminders')
    .delete()
    .eq('org_id', orgId)
    .eq('id', id);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true }, { status: 200 });
}
