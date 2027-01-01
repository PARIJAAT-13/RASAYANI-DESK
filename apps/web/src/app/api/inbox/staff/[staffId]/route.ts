import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const PatchStaffSchema = z.object({
  is_online: z.boolean().optional(),
  shift_start_ist: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  shift_end_ist: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  allowed_labels: z.array(z.string().trim().min(1).max(40)).optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ staffId: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const { staffId } = await context.params;
    const raw = await request.json();
    const parsed = PatchStaffSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid staff shift payload' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();
    const { data, error } = await supabase
      .from('staff_members')
      .update({
        ...parsed.data,
        updated_at: new Date().toISOString(),
      })
      .eq('org_id', orgId)
      .eq('id', staffId)
      .select('id, display_name, role, is_online, shift_start_ist, shift_end_ist, allowed_labels')
      .maybeSingle();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: 'Staff member not found' }, { status: 404 });

    return NextResponse.json({ ok: true, staff: data }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
