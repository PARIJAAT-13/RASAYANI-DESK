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
      const [{ data: rawMsgs }, { data: staffRows }, { data: lidRows }] =
        await Promise.all([
          supabase
            .from('raw_messages')
            .select('id, sender_phone, sender_jid, body_text, raw_payload, created_at')
            .eq('org_id', orgId)
            .eq('chat_jid', thread.external_chat_id)
            .not('body_text', 'is', null)
            .order('created_at', { ascending: true })
            .limit(120),
          supabase
            .from('staff_members')
            .select('display_name, phone_e164, jid, lid')
            .eq('org_id', orgId),
          supabase.from('jid_lid_map').select('lid, phone_e164'),
        ]);

      // Bug #10: Build name lookup maps (staff_members + jid_lid_map) so raw phones/@lid show real names
      const lidToPhone = new Map<string, string>();
      for (const l of lidRows ?? []) {
        if (l.lid && l.phone_e164) lidToPhone.set(String(l.lid), String(l.phone_e164));
      }

      const nameByKey = new Map<string, string>();
      for (const s of staffRows ?? []) {
        const name = String(s.display_name ?? '').trim();
        if (!name) continue;
        if (s.phone_e164) nameByKey.set(String(s.phone_e164).replace(/\D/g, ''), name);
        if (s.jid) nameByKey.set(String(s.jid), name);
        if (s.lid) nameByKey.set(String(s.lid), name);
      }

      const resolveAuthor = (phone: unknown, jid: unknown, payload: unknown): string => {
        const p = (payload ?? {}) as Record<string, unknown>;
        if (typeof p.sender_name === 'string' && p.sender_name.trim()) {
          return p.sender_name.trim();
        }
        const jidStr = typeof jid === 'string' ? jid : '';
        if (jidStr === 'bot@rasayani.local' || p.fromMe === true || p.direction === 'outbound_ai') {
          return 'Rasayani Bot';
        }
        const directPhone = typeof phone === 'string' ? phone.replace(/\D/g, '') : '';
        if (directPhone && nameByKey.has(directPhone)) return nameByKey.get(directPhone)!;
        if (jidStr && nameByKey.has(jidStr)) return nameByKey.get(jidStr)!;
        const mappedPhone = jidStr ? lidToPhone.get(jidStr)?.replace(/\D/g, '') : '';
        if (mappedPhone && nameByKey.has(mappedPhone)) return nameByKey.get(mappedPhone)!;
        if (directPhone) return `+${directPhone.slice(0, 2)} ${directPhone.slice(-4)}`;
        return 'Staff Member';
      };

      for (const m of rawMsgs ?? []) {
        const payload = (m.raw_payload ?? {}) as Record<string, unknown>;
        const isOutbound =
          m.sender_jid === 'bot@rasayani.local' ||
          payload.fromMe === true ||
          payload.direction === 'outbound_ai' ||
          payload.direction === 'outbound_human';

        timeline.push({
          id: String(m.id),
          kind: 'message',
          direction: isOutbound ? 'outbound_ai' : 'inbound',
          author: resolveAuthor(m.sender_phone, m.sender_jid, m.raw_payload),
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
