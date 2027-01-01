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

    const [
      { data: conv, error: convErr },
      { data: messages, error: msgErr },
      { data: bookings, error: bookErr },
    ] = await Promise.all([
      supabase
        .from('receptionist_conversations')
        .select('id, lead_code, status, ai_paused_until, handoff_reason, language_detected, phone_e164')
        .eq('org_id', orgId)
        .eq('id', id)
        .maybeSingle(),
      supabase
        .from('receptionist_messages')
        .select('*')
        .eq('org_id', orgId)
        .eq('conversation_id', id)
        .order('created_at', { ascending: true }),
      supabase
        .from('booking_requests')
        .select('*')
        .eq('org_id', orgId)
        .eq('conversation_id', id)
        .order('created_at', { ascending: false }),
    ]);

    if (convErr || msgErr || bookErr) {
      return NextResponse.json(
        {
          error:
            convErr?.message ??
            msgErr?.message ??
            bookErr?.message ??
            'Failed to load conversation thread',
        },
        { status: 500 }
      );
    }

    if (!conv) {
      return NextResponse.json(
        { error: 'Conversation not found' },
        { status: 404 }
      );
    }

    return NextResponse.json(
      {
        conversation: conv,
        messages: messages ?? [],
        bookings: bookings ?? [],
      },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
