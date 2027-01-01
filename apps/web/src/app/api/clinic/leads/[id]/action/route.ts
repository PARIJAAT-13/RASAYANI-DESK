import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  computeInitialLeadDripAt,
  computeNextRetentionState,
} from '@rasayani/shared/clinicSuite';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const LeadActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('move_stage'),
    stage: z.enum([
      'new',
      'contacted',
      'consult_booked',
      'visited',
      'repeat_patient',
      'lost',
    ]),
  }),
  z.object({
    action: z.literal('toggle_drip'),
    drip_status: z.enum(['active', 'paused']),
  }),
  z.object({
    action: z.literal('update_notes'),
    notes: z.string().trim().max(500),
  }),
]);

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const { id } = await context.params;
    const raw = await request.json();
    const parsed = LeadActionSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid lead action' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();
    const now = new Date();
    const nowIso = now.toISOString();

    const patch: Record<string, unknown> = { updated_at: nowIso };

    if (parsed.data.action === 'move_stage') {
      const nextStage = parsed.data.stage;
      patch.stage = nextStage;

      if (nextStage === 'consult_booked') {
        patch.drip_status = 'stopped_booked';
        patch.next_drip_at = null;
      } else if (nextStage === 'visited') {
        // Trigger Post-Visit Day 3 / Day 7 Google Review / Day 25 Refill loop!
        const retention = computeNextRetentionState('none', now);
        patch.visited_at = nowIso;
        patch.drip_status = 'completed';
        patch.next_drip_at = null;
        patch.post_visit_stage = 'none';
        patch.next_retention_at = retention.nextRetentionAt
          ? retention.nextRetentionAt.toISOString()
          : null;
      } else if (nextStage === 'lost') {
        patch.drip_status = 'paused';
        patch.next_drip_at = null;
      }
    } else if (parsed.data.action === 'toggle_drip') {
      patch.drip_status = parsed.data.drip_status;
      patch.next_drip_at =
        parsed.data.drip_status === 'active'
          ? computeInitialLeadDripAt(now).toISOString()
          : null;
    } else {
      patch.notes = parsed.data.notes;
    }

    const { data: lead, error } = await supabase
      .from('clinic_leads')
      .update(patch)
      .eq('org_id', orgId)
      .eq('id', id)
      .select('*')
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    if (!lead) {
      return NextResponse.json({ error: 'Lead not found' }, { status: 404 });
    }

    return NextResponse.json({ ok: true, lead }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
