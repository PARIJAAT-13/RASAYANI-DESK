import { NextResponse } from 'next/server';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

interface TimelineEntry {
  id: string;
  kind: 'message' | 'internal_note';
  direction?: 'inbound' | 'outbound_ai' | 'outbound_human';
  author: string;
  body: string;
  mentions?: string[];
  created_at: string;
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ threadId: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const { threadId } = await context.params;
    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();

    const { data: thread, error: threadErr } = await supabase
      .from('inbox_threads')
      .select('*')
      .eq('org_id', orgId)
      .eq('id', threadId)
      .maybeSingle();

    if (threadErr || !thread) {
      return NextResponse.json(
        { error: threadErr?.message ?? 'Thread not found' },
        { status: 404 }
      );
    }

    const { data: notes } = await supabase
      .from('inbox_internal_notes')
      .select('*')
      .eq('org_id', orgId)
      .eq('thread_id', threadId)
      .order('created_at', { ascending: true });

    const timeline: TimelineEntry[] = [];

    if (thread.channel === 'meta_cloud' && thread.linked_conversation_id) {
      const { data: msgs } = await supabase
        .from('receptionist_messages')
        .select('*')
        .eq('org_id', orgId)
        .eq('conversation_id', thread.linked_conversation_id)
        .order('created_at', { ascending: true })
        .limit(100);

      for (const m of msgs ?? []) {
        timeline.push({
          id: String(m.id),
          kind: 'message',
          direction: m.direction,
          author:
            m.direction === 'inbound'
              ? 'Patient'
              : m.direction === 'outbound_ai'
                ? 'AI Receptionist'
                : 'Staff',
          body: String(m.body_text),
          created_at: String(m.created_at),
        });
      }
    } else {
      const { data: rawMsgs } = await supabase
        .from('raw_messages')
        .select('id, sender_phone, sender_jid, body_text, created_at')
        .eq('org_id', orgId)
        .eq('chat_jid', thread.external_chat_id)
        .not('body_text', 'is', null)
        .order('created_at', { ascending: true })
        .limit(100);

      for (const m of rawMsgs ?? []) {
        timeline.push({
          id: String(m.id),
          kind: 'message',
          direction: 'inbound',
          author: String(m.sender_phone ?? m.sender_jid ?? 'WhatsApp User'),
          body: String(m.body_text),
          created_at: String(m.created_at),
        });
      }
    }

    for (const n of notes ?? []) {
      timeline.push({
        id: String(n.id),
        kind: 'internal_note',
        author: String(n.author_name),
        body: String(n.note_body),
        mentions: (n.mentions ?? []) as string[],
        created_at: String(n.created_at),
      });
    }

    timeline.sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );

    return NextResponse.json({ thread, timeline }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
