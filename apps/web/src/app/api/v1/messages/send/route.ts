import { NextResponse } from 'next/server';
import { authenticateV1Request } from '@/app/api/v1/auth';

export async function POST(request: Request) {
  try {
    const auth = await authenticateV1Request(request, 'messages:send');
    if (!auth.ok) return auth.response;

    const body = (await request.json()) as {
      group_jid?: string;
      message?: string;
      media_url?: string;
    };

    const groupJid = body.group_jid?.trim();
    const message = body.message?.trim();
    const mediaUrl = body.media_url?.trim() || null;

    if (!groupJid || !message) {
      return NextResponse.json(
        { error: 'Both group_jid and message are required.' },
        { status: 400 }
      );
    }

    if (message.length > 4000) {
      return NextResponse.json(
        { error: 'message cannot exceed 4000 characters.' },
        { status: 400 }
      );
    }

    if (mediaUrl && !/^https?:\/\//i.test(mediaUrl)) {
      return NextResponse.json(
        { error: 'media_url must be an http:// or https:// URL.' },
        { status: 400 }
      );
    }

    const { supabase, org, apiKey } = auth;

    // Verify target group_jid belongs strictly to this authenticated org_id
    const authorizedJids = new Set<string>([
      ...(org.ops_group_jids ?? []),
      ...(org.patient_group_jids ?? []),
    ]);
    if (org.owner_group_jid) authorizedJids.add(org.owner_group_jid);
    if (org.admin_alert_jid) authorizedJids.add(org.admin_alert_jid);

    const [{ data: schedule }, { data: rules }] = await Promise.all([
      supabase
        .from('digest_schedules')
        .select('ops_group_jid, owner_group_jid')
        .eq('org_id', org.id)
        .maybeSingle(),
      supabase
        .from('group_routing_rules')
        .select('target_group_jid')
        .eq('org_id', org.id),
    ]);

    if (schedule?.ops_group_jid) authorizedJids.add(schedule.ops_group_jid);
    if (schedule?.owner_group_jid) authorizedJids.add(schedule.owner_group_jid);
    for (const r of rules ?? []) {
      if (typeof r.target_group_jid === 'string' && r.target_group_jid) {
        authorizedJids.add(r.target_group_jid);
      }
    }

    if (!authorizedJids.has(groupJid)) {
      return NextResponse.json(
        {
          error:
            'group_jid is not registered/authorized for this organization.',
        },
        { status: 403 }
      );
    }

    const { data: created, error: insertError } = await supabase
      .from('outbound_api_requests')
      .insert({
        org_id: org.id,
        api_key_id: apiKey.id,
        target_group_jid: groupJid,
        message_text: message,
        media_url: mediaUrl,
        status: 'queued',
      })
      .select('id, status')
      .single();

    if (insertError || !created) {
      return NextResponse.json(
        { error: insertError?.message ?? 'Failed to queue outbound message.' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { request_id: created.id, status: 'queued' },
      { status: 202 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
