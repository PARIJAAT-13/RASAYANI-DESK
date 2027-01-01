import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  isFinancialBucket,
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

const CreateRouteSchema = z.object({
  hashtag: z.string().trim().min(2).max(40),
  display_label: z.string().trim().min(1).max(80),
  target_bucket: z.enum(
    VALID_TARGET_BUCKETS as unknown as [HashtagTargetBucket, ...HashtagTargetBucket[]]
  ),
  aliases: z.array(z.string().trim()).optional().default([]),
  default_category: z.string().trim().max(60).optional(),
  requires_amount: z.boolean().optional(),
  requires_party: z.boolean().optional(),
  requires_approval: z.boolean().optional(),
  description: z.string().trim().max(240).optional().nullable(),
});

export async function GET() {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Database not connected' }, { status: 503 });
  }
  const supabase = createServerSupabaseClient();
  const orgId = getOrgId();

  const { data, error } = await supabase
    .from('hashtag_routes')
    .select('*')
    .eq('org_id', orgId)
    .order('is_system', { ascending: false })
    .order('hashtag', { ascending: true });

  if (error) {
    if (error.code === '42P01') {
      return NextResponse.json(
        { routes: [], migrationPending: true, migrationFile: '015_update12a_custom_hashtag_router.sql' },
        { status: 200 }
      );
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ routes: data ?? [], migrationPending: false }, { status: 200 });
}

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Database not connected' }, { status: 503 });
  }
  try {
    const raw = await request.json();
    const parsed = CreateRouteSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid hashtag details.' },
        { status: 400 }
      );
    }

    const normTag = normalizeHashtag(parsed.data.hashtag);
    if (!normTag) {
      return NextResponse.json(
        { error: 'Hashtag must be 2–32 letters, numbers, or underscores (e.g., #herbs).' },
        { status: 400 }
      );
    }

    const aliases = Array.from(
      new Set(
        parsed.data.aliases
          .map((a) => normalizeHashtag(a))
          .filter((a): a is string => Boolean(a && a !== normTag))
      )
    );

    const isFin = isFinancialBucket(parsed.data.target_bucket);
    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const { data: created, error } = await supabase
      .from('hashtag_routes')
      .insert({
        org_id: orgId,
        hashtag: normTag,
        aliases,
        display_label: parsed.data.display_label,
        target_bucket: parsed.data.target_bucket,
        default_category: parsed.data.default_category?.trim() || normTag.slice(1),
        requires_amount: parsed.data.requires_amount ?? isFin,
        requires_party:
          parsed.data.requires_party ?? parsed.data.target_bucket === 'vendor_payment',
        requires_approval: parsed.data.requires_approval ?? isFin,
        description: parsed.data.description ?? null,
        is_active: true,
        is_system: false,
      })
      .select('*')
      .single();

    if (error) {
      if (error.code === '23505') {
        return NextResponse.json(
          { error: `Hashtag ${normTag} already exists.` },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ ok: true, route: created }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
