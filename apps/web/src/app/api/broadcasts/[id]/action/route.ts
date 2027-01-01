import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const ActionSchema = z.object({
  action: z.enum(['launch', 'pause', 'resume', 'cancel']),
});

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
    const parsed = ActionSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Expected action: launch | pause | resume | cancel' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();
    const nowIso = new Date().toISOString();

    const nextStatus =
      parsed.data.action === 'launch' || parsed.data.action === 'resume'
        ? 'running'
        : parsed.data.action === 'pause'
          ? 'paused'
          : 'cancelled';

    const patch: Record<string, unknown> = { status: nextStatus };
    if (parsed.data.action === 'launch') patch.started_at = nowIso;
    if (parsed.data.action === 'cancel') patch.completed_at = nowIso;

    const { data, error } = await supabase
      .from('broadcast_campaigns')
      .update(patch)
      .eq('org_id', orgId)
      .eq('id', id)
      .select('*')
      .maybeSingle();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: 'Campaign not found' }, { status: 404 });

    if (parsed.data.action === 'launch') {
      await supabase.from('audit_logs').insert({
        org_id: orgId,
        record_id: null,
        action: 'broadcast_launched',
        actor_type: 'web_user',
        actor_identifier: 'dashboard_operator',
        new_state: { campaign_id: id, name: data.name },
        reason: `Launched broadcast campaign ${data.name}`,
      });
    }

    return NextResponse.json({ ok: true, campaign: data }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
