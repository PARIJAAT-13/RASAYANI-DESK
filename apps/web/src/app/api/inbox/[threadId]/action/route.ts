import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getMetaCloudClientAsync } from '@/lib/receptionist';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const ActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('add_note'),
    noteBody: z.string().trim().min(1).max(2000),
    authorName: z.string().trim().min(1).max(120).default('Clinic Operator'),
  }),
  z.object({
    action: z.literal('reply'),
    text: z.string().trim().min(1).max(4000),
    authorName: z.string().trim().min(1).max(120).default('Clinic Operator'),
  }),
  z.object({
    action: z.literal('assign'),
    staffId: z.string().uuid().nullable(),
    staffName: z.string().trim().max(120).nullable(),
  }),
  z.object({
    action: z.literal('set_labels'),
    labels: z.array(z.string().trim().min(1).max(40)).max(15),
  }),
  z.object({
    action: z.literal('set_status'),
    status: z.enum(['open', 'pending', 'resolved', 'snoozed']),
  }),
  z.object({
    action: z.literal('create_ticket'),
    title: z.string().trim().min(1).max(200),
    priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  }),
]);

export async function POST(
  request: Request,
  context: { params: Promise<{ threadId: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const { threadId } = await context.params;
    const raw = await request.json();
    const parsed = ActionSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid action payload' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();
    const { data: thread, error: fetchErr } = await supabase
      .from('inbox_threads')
      .select('*')
      .eq('org_id', orgId)
      .eq('id', threadId)
      .maybeSingle();

    if (fetchErr || !thread) {
      return NextResponse.json(
        { error: fetchErr?.message ?? 'Thread not found' },
        { status: 404 }
      );
    }

    const body = parsed.data;
    const nowIso = new Date().toISOString();

    if (body.action === 'add_note') {
      // STRICT INVARIANT: Private internal notes NEVER touch WhatsApp outbound queues!
      const mentions = Array.from(
        new Set(Array.from(body.noteBody.matchAll(/@([A-Za-z0-9_]+)/g)).map((m) => m[1]))
      );
      const { data: note, error } = await supabase
        .from('inbox_internal_notes')
        .insert({
          org_id: orgId,
          thread_id: threadId,
          author_name: body.authorName,
          note_body: body.noteBody,
          mentions,
        })
        .select('*')
        .single();

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await supabase.from('audit_logs').insert({
        org_id: orgId,
        record_id: null,
        action: 'inbox_note_added',
        actor_type: 'web_user',
        actor_identifier: body.authorName,
        new_state: { thread_id: threadId, mentions },
        reason: 'Private internal note added',
      });

      return NextResponse.json({ ok: true, note, sentToWhatsApp: false }, { status: 201 });
    }

    if (body.action === 'reply') {
      let deliveryStatus = 'queued';
      if (thread.channel === 'meta_cloud') {
        const metaClient = await getMetaCloudClientAsync(orgId);
        const sendRes = await metaClient.sendTextMessage(thread.external_chat_id, body.text);
        deliveryStatus = sendRes.ok ? 'sent' : sendRes.skipped ? 'simulated_no_meta_creds' : 'failed';

        if (thread.linked_conversation_id) {
          await supabase.from('receptionist_messages').insert({
            org_id: orgId,
            conversation_id: thread.linked_conversation_id,
            wa_message_id: sendRes.waMessageId,
            direction: 'outbound_human',
            body_text: body.text,
          });
          // Activate 24h AI pause on linked receptionist conversation
          await supabase
            .from('receptionist_conversations')
            .update({
              ai_paused_until: new Date(Date.now() + 24 * 3600_000).toISOString(),
              updated_at: nowIso,
            })
            .eq('id', thread.linked_conversation_id);
        }
      } else {
        await supabase.from('outbound_api_requests').insert({
          org_id: orgId,
          target_group_jid: thread.external_chat_id,
          message_text: body.text,
          status: 'queued',
        });
      }

      const frtPatch: Record<string, unknown> = {
        is_unanswered: false,
        unread_count: 0,
        updated_at: nowIso,
      };
      if (!thread.first_response_at && thread.last_inbound_at) {
        frtPatch.first_response_at = nowIso;
        frtPatch.first_response_seconds = Math.max(
          0,
          Math.round(
            (Date.now() - new Date(thread.last_inbound_at).getTime()) / 1000
          )
        );
      }

      await supabase.from('inbox_threads').update(frtPatch).eq('id', threadId);
      return NextResponse.json({ ok: true, deliveryStatus }, { status: 200 });
    }

    if (body.action === 'assign') {
      const { data: updated, error } = await supabase
        .from('inbox_threads')
        .update({
          assigned_staff_id: body.staffId,
          assigned_staff_name: body.staffName,
          updated_at: nowIso,
        })
        .eq('id', threadId)
        .select('*')
        .single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await supabase.from('audit_logs').insert({
        org_id: orgId,
        record_id: null,
        action: 'inbox_assigned',
        actor_type: 'web_user',
        actor_identifier: 'dashboard_operator',
        new_state: { thread_id: threadId, assigned_to: body.staffName },
        reason: `Assigned thread to ${body.staffName ?? 'Unassigned'}`,
      });
      return NextResponse.json({ ok: true, thread: updated }, { status: 200 });
    }

    if (body.action === 'set_labels') {
      const { data: updated, error } = await supabase
        .from('inbox_threads')
        .update({ labels: body.labels, updated_at: nowIso })
        .eq('id', threadId)
        .select('*')
        .single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true, thread: updated }, { status: 200 });
    }

    if (body.action === 'set_status') {
      const { data: updated, error } = await supabase
        .from('inbox_threads')
        .update({
          status: body.status,
          resolved_at: body.status === 'resolved' ? nowIso : null,
          updated_at: nowIso,
        })
        .eq('id', threadId)
        .select('*')
        .single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true, thread: updated }, { status: 200 });
    }

    // create_ticket -> TK-xxxx inside staff_tasks
    const { data: ticket, error: ticketErr } = await supabase
      .from('staff_tasks')
      .insert({
        org_id: orgId,
        assignee_name: thread.assigned_staff_name ?? 'Front Desk',
        assignee_staff_id: thread.assigned_staff_id ?? null,
        title: `${body.title} (from ${thread.display_title})`,
        priority: body.priority,
        status: 'open',
      })
      .select('*')
      .single();

    if (ticketErr) return NextResponse.json({ error: ticketErr.message }, { status: 500 });

    await supabase.from('audit_logs').insert({
      org_id: orgId,
      record_id: null,
      action: 'inbox_ticket_created',
      actor_type: 'web_user',
      actor_identifier: 'dashboard_operator',
      new_state: { thread_id: threadId, short_code: ticket.short_code },
      reason: `Converted thread to ticket ${ticket.short_code}`,
    });

    return NextResponse.json({ ok: true, ticket }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
