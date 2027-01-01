import { NextResponse } from 'next/server';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Database not connected' }, { status: 503 });
  }
  const url = new URL(request.url);
  const modality = url.searchParams.get('modality')?.trim() || 'all';
  const outcome = url.searchParams.get('routing_outcome')?.trim() || 'all';

  const supabase = createServerSupabaseClient();
  let query = supabase
    .from('desk_media_logs')
    .select(
      'id, org_id, media_ref, sender_name, modality, mime_type, caption_text, ocr_or_transcript, detected_language, detected_hashtag, confidence, extracted_fields, routing_outcome, linked_draft_id, linked_target_bucket, linked_record_ref, created_at'
    )
    .eq('org_id', getOrgId())
    .order('created_at', { ascending: false })
    .limit(100);

  if (modality !== 'all') query = query.eq('modality', modality);
  if (outcome !== 'all') query = query.eq('routing_outcome', outcome);

  const { data, error } = await query;
  if (error) {
    if (error.code === '42P01') {
      return NextResponse.json(
        {
          logs: [],
          migrationPending: true,
          migrationFile: '017_update12c_multimodal_desk_logging.sql',
        },
        { status: 200 }
      );
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ logs: data ?? [], migrationPending: false }, { status: 200 });
}
