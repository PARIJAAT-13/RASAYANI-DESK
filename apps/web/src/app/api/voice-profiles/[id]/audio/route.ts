import { NextResponse } from 'next/server';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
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
    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();

    const { data, error } = await supabase
      .from('voice_profiles')
      .select('audio_base64, audio_mime_type, slug')
      .eq('org_id', orgId)
      .eq('id', id)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    if (!data || !data.audio_base64) {
      return NextResponse.json(
        { error: 'Voice profile audio not found' },
        { status: 404 }
      );
    }

    const buf = Buffer.from(String(data.audio_base64), 'base64');
    const mimeType = String(data.audio_mime_type || 'audio/ogg');

    return new Response(buf, {
      status: 200,
      headers: {
        'Content-Type': mimeType,
        'Content-Length': String(buf.byteLength),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=60',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
