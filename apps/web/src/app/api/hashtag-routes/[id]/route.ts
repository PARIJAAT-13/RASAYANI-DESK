import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  normalizeHashtag,
  VALID_TARGET_BUCKETS,
} from '@rasayani/shared/hashtagRouter';
import type { HashtagTargetBucket } from '@rasayani/shared/types';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const PatchRouteSchema = z.object({
  display_label: z.string().trim().min(1).max(80).optional(),
  target_bucket: z
    .enum(VALID_TARGET_BUCKETS as unknown as [HashtagTargetBucket, ...HashtagTargetBucket[]])
    .optional(),
  aliases: z.array(z.string().trim()).optional(),
  requires_amount: z.boolean().optional(),
  requires_party: z.boolean().optional(),
  requires_approval: z.boolean().optional(),
  is_active: z.boolean().optional(),
  description: z.string().trim().max(240).optional().nullable(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Database not connected' }, { status: 503 });
  }
  const { id } = await context.params;
  const raw = await request.json();
  const parsed = PatchRouteSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid update payload.' },
      { status: 400 }
    );
  }

  const patch: Record<string, unknown> = {
    ...parsed.data,
    updated_at: new Date().toISOString(),
  };
  if (parsed.data.aliases) {
    patch.aliases = Array.from(
      new Set(
        parsed.data.aliases
          .map((a) => normalizeHashtag(a))
          .filter((a): a is string => Boolean(a))
      )
    );
  }

  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase
    .from('hashtag_routes')
    .update(patch)
    .eq('org_id', getOrgId())
    .eq('id', id)
    .select('*')
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, route: data }, { status: 200 });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Database not connected' }, { status: 503 });
  }
  const { id } = await context.params;
  const supabase = createServerSupabaseClient();
  const orgId = getOrgId();

  const { data: existing } = await supabase
    .from('hashtag_routes')
    .select('id, is_system, hashtag')
    .eq('org_id', orgId)
    .eq('id', id)
    .maybeSingle();

  if (!existing) {
    return NextResponse.json({ error: 'Hashtag rule not found.' }, { status: 404 });
  }
  if (existing.is_system) {
    return NextResponse.json(
      { error: `Core hashtag ${existing.hashtag} cannot be deleted — toggle it OFF instead.` },
      { status: 409 }
    );
  }

  const { error } = await supabase
    .from('hashtag_routes')
    .delete()
    .eq('org_id', orgId)
    .eq('id', id);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, deleted: true }, { status: 200 });
}
