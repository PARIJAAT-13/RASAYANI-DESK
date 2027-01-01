import { NextResponse } from 'next/server';
import type { GroupRoutingRule } from '@rasayani/shared/types';
import { createServerSupabaseClient, getOrgId } from '@/lib/supabase';

export async function PATCH(request: Request) {
  try {
    const body = (await request.json()) as {
      id?: string;
      target_group_jid?: string | null;
      is_active?: boolean;
      sla_minutes?: number;
      config?: Record<string, unknown>;
    };

    if (!body.id) {
      return NextResponse.json(
        { error: 'Routing rule id is required.' },
        { status: 400 }
      );
    }

    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const { data: existing, error: fetchError } = await supabase
      .from('group_routing_rules')
      .select('*')
      .eq('id', body.id)
      .eq('org_id', orgId)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json({ error: fetchError.message }, { status: 500 });
    }
    if (!existing) {
      return NextResponse.json(
        { error: `Routing rule ${body.id} not found.` },
        { status: 404 }
      );
    }

    const existingConfig = (existing.config ?? {}) as Record<string, unknown>;
    const nextConfig: Record<string, unknown> = {
      ...existingConfig,
      ...(body.config ?? {}),
    };

    if (typeof body.sla_minutes === 'number' && Number.isFinite(body.sla_minutes)) {
      if (body.sla_minutes < 1 || body.sla_minutes > 1440) {
        return NextResponse.json(
          { error: 'sla_minutes must be between 1 and 1440.' },
          { status: 400 }
        );
      }
      nextConfig.sla_minutes = Math.floor(body.sla_minutes);
    }

    const patch: Record<string, unknown> = { config: nextConfig };
    if (body.target_group_jid !== undefined) {
      patch.target_group_jid = body.target_group_jid?.trim() || null;
    }
    if (typeof body.is_active === 'boolean') {
      patch.is_active = body.is_active;
    }

    const { data: updated, error: updateError } = await supabase
      .from('group_routing_rules')
      .update(patch)
      .eq('id', body.id)
      .eq('org_id', orgId)
      .select('*')
      .single();

    if (updateError || !updated) {
      return NextResponse.json(
        { error: updateError?.message ?? 'Failed to update routing rule.' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { rule: updated as GroupRoutingRule },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
