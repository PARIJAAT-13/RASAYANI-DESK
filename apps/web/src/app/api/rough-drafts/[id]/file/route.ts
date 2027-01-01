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

const FileDraftSchema = z.object({
  hashtag: z.string().trim().min(2).max(40),
  target_bucket: z.enum(
    VALID_TARGET_BUCKETS as unknown as [HashtagTargetBucket, ...HashtagTargetBucket[]]
  ),
  title: z.string().trim().min(1).max(240),
  party_name: z.string().trim().max(120).optional().nullable(),
  amount_inr: z.number().nonnegative().max(10_000_000).optional().nullable(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Database not connected' }, { status: 503 });
  }
  const { id } = await context.params;
  const raw = await request.json();
  const parsed = FileDraftSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid filing details.' },
      { status: 400 }
    );
  }

  const normTag = normalizeHashtag(parsed.data.hashtag);
  if (!normTag) {
    return NextResponse.json({ error: 'Please pick a valid hashtag.' }, { status: 400 });
  }

  const supabase = createServerSupabaseClient();
  const orgId = getOrgId();

  const { data: draft, error: draftErr } = await supabase
    .from('desk_rough_drafts')
    .select('*')
    .eq('org_id', orgId)
    .eq('id', id)
    .maybeSingle();

  if (draftErr || !draft) {
    return NextResponse.json({ error: 'Rough draft not found.' }, { status: 404 });
  }

  const bucket = parsed.data.target_bucket;
  const isFin = isFinancialBucket(bucket);
  let refCode = '';
  let linkedRecordId: string | null = null;

  if (isFin) {
    const recordType = bucket === 'income' || bucket === 'finance' ? 'payment' : 'expense';
    const { data: rec, error: recErr } = await supabase
      .from('ledger_records')
      .insert({
        org_id: orgId,
        record_type: recordType,
        status: recordType === 'payment' ? 'paid' : 'open',
        amount_inr: parsed.data.amount_inr ?? null,
        currency: 'INR',
        party_name: parsed.data.party_name ?? null,
        description: parsed.data.title,
        category: normTag.slice(1),
        source_channel: 'web_dashboard',
        metadata: { from_draft_ref: draft.draft_ref, hashtag: normTag, target_bucket: bucket },
      })
      .select('id, short_code')
      .single();

    if (recErr || !rec) {
      return NextResponse.json(
        { error: recErr?.message ?? 'Could not save financial entry.' },
        { status: 500 }
      );
    }
    linkedRecordId = rec.id;
    refCode = rec.short_code;
  }

  if (bucket === 'notes') {
    await supabase.from('assistant_notes').insert({
      org_id: orgId,
      topic_key: `draft_${Date.now()}`,
      category: 'memory',
      title: parsed.data.title.slice(0, 120),
      content: draft.raw_text,
      tags: [normTag.slice(1)],
    });
  }

  const { data: catLog } = await supabase
    .from('desk_category_logs')
    .insert({
      org_id: orgId,
      hashtag: normTag,
      target_bucket: bucket,
      category: normTag.slice(1),
      title: parsed.data.title,
      party_name: parsed.data.party_name ?? null,
      amount_inr: parsed.data.amount_inr ?? null,
      raw_message: draft.raw_text,
      metadata: { from_draft_ref: draft.draft_ref },
      linked_record_id: linkedRecordId,
      source_wa_msg_id: draft.source_wa_msg_id ?? null,
    })
    .select('log_ref')
    .single();

  if (!refCode && catLog?.log_ref) refCode = catLog.log_ref;

  await supabase
    .from('desk_rough_drafts')
    .update({
      status: 'filed',
      filed_target_bucket: bucket,
      filed_record_ref: refCode || null,
      updated_at: new Date().toISOString(),
    })
    .eq('org_id', orgId)
    .eq('id', id);

  return NextResponse.json(
    { ok: true, filedRef: refCode, targetBucket: bucket },
    { status: 200 }
  );
}
