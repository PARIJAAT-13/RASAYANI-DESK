import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  computeNextOccurrenceIst,
  detectConflicts,
  parseIstDateTimeInput,
  parseSnoozeDuration,
} from '@rasayani/shared/reminders';
import type { ReminderRecord } from '@rasayani/shared/types';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const ActionSchema = z.object({
  action: z.enum(['done', 'snooze', 'cancel', 'reschedule', 'acknowledge']),
  duration: z.string().trim().optional(),
  newDueAt: z.string().trim().optional(),
});

export async function POST(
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
    const parsed = ActionSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid action payload' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();
    const { data: existingData, error: fetchErr } = await supabase
      .from('reminders')
      .select('*')
      .eq('org_id', orgId)
      .eq('id', id)
      .maybeSingle();

    if (fetchErr || !existingData) {
      return NextResponse.json(
        { error: fetchErr?.message ?? 'Reminder not found' },
        { status: 404 }
      );
    }

    const existing = existingData as ReminderRecord;
    const nowIso = new Date().toISOString();

    if (parsed.data.action === 'acknowledge') {
      const { data: updated, error } = await supabase
        .from('reminders')
        .update({
          acknowledged_at: nowIso,
          next_escalation_at: null,
          updated_at: nowIso,
        })
        .eq('org_id', orgId)
        .eq('id', id)
        .select('*')
        .single();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      await supabase
        .from('audit_logs')
        .insert({
          org_id: orgId,
          record_id: null,
          action: 'reminder_acknowledged',
          actor_type: 'web_user',
          actor_identifier: 'dashboard_operator',
          new_state: { short_code: existing.short_code },
          reason: `Acknowledged ${existing.short_code} and halted repeat escalation pings`,
        })
        .then(() => undefined, () => undefined);

      return NextResponse.json({ ok: true, reminder: updated }, { status: 200 });
    }

    if (parsed.data.action === 'done') {
      let { data: updated, error } = await supabase
        .from('reminders')
        .update({
          status: 'done',
          completed_at: nowIso,
          acknowledged_at: nowIso,
          next_escalation_at: null,
          updated_at: nowIso,
        })
        .eq('org_id', orgId)
        .eq('id', id)
        .select('*')
        .single();

      if (error && error.code === '42703') {
        const retry = await supabase
          .from('reminders')
          .update({ status: 'done', completed_at: nowIso, updated_at: nowIso })
          .eq('org_id', orgId)
          .eq('id', id)
          .select('*')
          .single();
        updated = retry.data;
        error = retry.error;
      }

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      let nextOccurrence: ReminderRecord | null = null;
      if (existing.recurrence_rule !== 'none') {
        const nextDue = computeNextOccurrenceIst(
          new Date(existing.due_at),
          existing.recurrence_rule,
          existing.recurrence_interval_days
        );
        if (nextDue) {
          const nextInsert: Record<string, unknown> = {
            org_id: existing.org_id,
            reminder_type: existing.reminder_type,
            title: existing.title,
            description: existing.description,
            party_name: existing.party_name,
            target_chat_jid: existing.target_chat_jid,
            due_at: nextDue.toISOString(),
            timezone: 'Asia/Kolkata',
            recurrence_rule: existing.recurrence_rule,
            recurrence_interval_days: existing.recurrence_interval_days,
            priority: existing.priority,
            status: 'scheduled',
            pre_alert_minutes: existing.pre_alert_minutes,
            created_via: existing.created_via,
          };
          if (existing.delivery_mode) nextInsert.delivery_mode = existing.delivery_mode;
          if (existing.voice_profile_id) nextInsert.voice_profile_id = existing.voice_profile_id;
          if (existing.voice_locale) nextInsert.voice_locale = existing.voice_locale;
          if (existing.escalation_enabled !== undefined) {
            nextInsert.escalation_enabled = existing.escalation_enabled;
          }

          const { data: nextRow } = await supabase
            .from('reminders')
            .insert(nextInsert)
            .select('*')
            .single();
          nextOccurrence = (nextRow as ReminderRecord | null) ?? null;
        }
      }

      await supabase.from('audit_logs').insert({
        org_id: orgId,
        record_id: null,
        action: 'reminder_done',
        actor_type: 'web_user',
        actor_identifier: 'dashboard_operator',
        new_state: { short_code: existing.short_code },
        reason: `Marked ${existing.short_code} done via dashboard`,
      });

      return NextResponse.json(
        { ok: true, reminder: updated, nextOccurrence },
        { status: 200 }
      );
    }

    if (parsed.data.action === 'snooze') {
      const targetDue = parseSnoozeDuration(parsed.data.duration ?? '30m');
      if (!targetDue) {
        return NextResponse.json(
          { error: 'Invalid snooze duration.' },
          { status: 400 }
        );
      }

      let { data: updated, error } = await supabase
        .from('reminders')
        .update({
          status: 'snoozed',
          due_at: targetDue.toISOString(),
          fired_at: null,
          pre_alert_sent_at: null,
          escalation_sent_at: null,
          escalation_step: 0,
          next_escalation_at: null,
          acknowledged_at: null,
          snooze_count: (existing.snooze_count ?? 0) + 1,
          updated_at: nowIso,
        })
        .eq('org_id', orgId)
        .eq('id', id)
        .select('*')
        .single();

      if (error && error.code === '42703') {
        const retry = await supabase
          .from('reminders')
          .update({
            status: 'snoozed',
            due_at: targetDue.toISOString(),
            fired_at: null,
            pre_alert_sent_at: null,
            escalation_sent_at: null,
            snooze_count: (existing.snooze_count ?? 0) + 1,
            updated_at: nowIso,
          })
          .eq('org_id', orgId)
          .eq('id', id)
          .select('*')
          .single();
        updated = retry.data;
        error = retry.error;
      }

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      await supabase.from('audit_logs').insert({
        org_id: orgId,
        record_id: null,
        action: 'reminder_snoozed',
        actor_type: 'web_user',
        actor_identifier: 'dashboard_operator',
        new_state: { short_code: existing.short_code, due_at: targetDue.toISOString() },
        reason: `Snoozed ${existing.short_code} via dashboard`,
      });

      return NextResponse.json({ ok: true, reminder: updated }, { status: 200 });
    }

    if (parsed.data.action === 'cancel') {
      let { data: updated, error } = await supabase
        .from('reminders')
        .update({
          status: 'cancelled',
          acknowledged_at: nowIso,
          next_escalation_at: null,
          updated_at: nowIso,
        })
        .eq('org_id', orgId)
        .eq('id', id)
        .select('*')
        .single();

      if (error && error.code === '42703') {
        const retry = await supabase
          .from('reminders')
          .update({ status: 'cancelled', updated_at: nowIso })
          .eq('org_id', orgId)
          .eq('id', id)
          .select('*')
          .single();
        updated = retry.data;
        error = retry.error;
      }

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      await supabase.from('audit_logs').insert({
        org_id: orgId,
        record_id: null,
        action: 'reminder_cancelled',
        actor_type: 'web_user',
        actor_identifier: 'dashboard_operator',
        new_state: { short_code: existing.short_code },
        reason: `Cancelled ${existing.short_code} via dashboard`,
      });

      return NextResponse.json({ ok: true, reminder: updated }, { status: 200 });
    }

    // reschedule
    const rawNew = parsed.data.newDueAt ?? '';
    let newDate = new Date(rawNew);
    if (Number.isNaN(newDate.getTime())) {
      const nl = parseIstDateTimeInput(rawNew);
      if (!nl.dueAt) {
        return NextResponse.json(
          { error: 'Provide a valid newDueAt date or time expression.' },
          { status: 400 }
        );
      }
      newDate = nl.dueAt;
    }

    const { data: others } = await supabase
      .from('reminders')
      .select('short_code, title, due_at, status')
      .eq('org_id', orgId)
      .neq('id', id)
      .in('status', ['scheduled', 'snoozed', 'fired']);

    const conflicts = detectConflicts(
      newDate,
      ((others ?? []) as Array<{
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

    let { data: updated, error } = await supabase
      .from('reminders')
      .update({
        status: 'scheduled',
        due_at: newDate.toISOString(),
        fired_at: null,
        pre_alert_sent_at: null,
        escalation_sent_at: null,
        escalation_step: 0,
        next_escalation_at: null,
        acknowledged_at: null,
        updated_at: nowIso,
      })
      .eq('org_id', orgId)
      .eq('id', id)
      .select('*')
      .single();

    if (error && error.code === '42703') {
      const retry = await supabase
        .from('reminders')
        .update({
          status: 'scheduled',
          due_at: newDate.toISOString(),
          fired_at: null,
          pre_alert_sent_at: null,
          escalation_sent_at: null,
          updated_at: nowIso,
        })
        .eq('org_id', orgId)
        .eq('id', id)
        .select('*')
        .single();
      updated = retry.data;
      error = retry.error;
    }

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    await supabase.from('audit_logs').insert({
      org_id: orgId,
      record_id: null,
      action: 'reminder_rescheduled',
      actor_type: 'web_user',
      actor_identifier: 'dashboard_operator',
      new_state: { short_code: existing.short_code, due_at: newDate.toISOString() },
      reason: `Rescheduled ${existing.short_code} via dashboard`,
    });

    return NextResponse.json(
      { ok: true, reminder: updated, conflicts },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
