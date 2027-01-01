import { NextResponse } from 'next/server';
import type { OrganizationModules } from '@rasayani/shared/types';
import { createServerSupabaseClient, getOrgId } from '@/lib/supabase';

const ALLOWED_MODULE_KEYS = new Set([
  'ai_brain',
  'ai_receptionist',
  'digests',
  'cross_group',
  'erp_bus',
  'reminders',
  'super_assistant',
]);

export async function PATCH(request: Request) {
  try {
    const body = (await request.json()) as {
      module?: string;
      enabled?: boolean;
      modules?: Partial<OrganizationModules>;
    };

    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const { data: orgRow, error: fetchError } = await supabase
      .from('organizations')
      .select('id, modules')
      .eq('id', orgId)
      .single();

    if (fetchError || !orgRow) {
      return NextResponse.json(
        { error: fetchError?.message ?? `Organization ${orgId} not found.` },
        { status: 404 }
      );
    }

    const currentModules = (orgRow.modules ?? {}) as OrganizationModules;
    const nextModules: OrganizationModules = { ...currentModules };

    if (body.module !== undefined) {
      if (!ALLOWED_MODULE_KEYS.has(body.module) || typeof body.enabled !== 'boolean') {
        return NextResponse.json(
          { error: 'Invalid module toggle payload. Expected { module: "ai_brain" | "ai_receptionist" | "digests" | "cross_group" | "erp_bus" | "reminders", enabled: boolean }.' },
          { status: 400 }
        );
      }
      nextModules[body.module] = body.enabled;
    } else if (body.modules) {
      if (typeof body.modules.ai_brain === 'boolean') {
        nextModules.ai_brain = body.modules.ai_brain;
      }
      if (typeof body.modules.ai_receptionist === 'boolean') {
        nextModules.ai_receptionist = body.modules.ai_receptionist;
      }
      if (typeof body.modules.digests === 'boolean') {
        nextModules.digests = body.modules.digests;
      }
      if (typeof body.modules.cross_group === 'boolean') {
        nextModules.cross_group = body.modules.cross_group;
      }
      if (typeof body.modules.erp_bus === 'boolean') {
        nextModules.erp_bus = body.modules.erp_bus;
      }
      if (typeof body.modules.reminders === 'boolean') {
        nextModules.reminders = body.modules.reminders;
      }
      if (typeof body.modules.super_assistant === 'boolean') {
        nextModules.super_assistant = body.modules.super_assistant;
      }
    } else {
      return NextResponse.json(
        { error: 'Provide { module: "ai_brain" | "ai_receptionist" | "digests" | "cross_group" | "erp_bus" | "reminders", enabled: boolean }.' },
        { status: 400 }
      );
    }

    const { data: updated, error: updateError } = await supabase
      .from('organizations')
      .update({ modules: nextModules })
      .eq('id', orgId)
      .select('id, modules')
      .single();

    if (updateError || !updated) {
      return NextResponse.json(
        { error: updateError?.message ?? 'Failed to update module flags.' },
        { status: 500 }
      );
    }

    return NextResponse.json({ modules: updated.modules }, { status: 200 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
