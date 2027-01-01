import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const TestVoiceSchema = z.object({
  orgId: z.string().trim().min(1).optional(),
  voice_profile_id: z.string().uuid().nullable().optional(),
  sample_text: z.string().trim().max(300).optional(),
  target_chat_jid: z.string().trim().max(120).optional(),
});

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const raw = await request.json();
    const parsed = TestVoiceSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid voice test payload' },
        { status: 400 }
      );
    }

    const orgId = parsed.data.orgId || getOrgId();
    const supabase = createServerSupabaseClient();

    const { data: orgRow } = await supabase
      .from('organizations')
      .select('ops_group_jids, owner_group_jid, admin_alert_jid')
      .eq('id', orgId)
      .maybeSingle();

    const opsJids = Array.isArray(orgRow?.ops_group_jids)
      ? (orgRow!.ops_group_jids as string[]).filter(Boolean)
      : [];
    const targetJid =
      parsed.data.target_chat_jid ||
      opsJids[0] ||
      orgRow?.owner_group_jid ||
      orgRow?.admin_alert_jid ||
      null;

    if (!targetJid) {
      return NextResponse.json(
        {
          error:
            'No WhatsApp target group/JID configured yet. Add your Ops Group JID in Settings -> Connections & APIs.',
        },
        { status: 400 }
      );
    }

    const profileRef = parsed.data.voice_profile_id ?? 'default';
    const sampleText =
      parsed.data.sample_text ||
      'check your custom voice reminder setup — everything is working first-class!';

    const { data: queued, error } = await supabase
      .from('outbound_api_requests')
      .insert({
        org_id: orgId,
        target_group_jid: targetJid,
        message_text: sampleText,
        media_url: `voice_test://${profileRef}`,
        status: 'queued',
      })
      .select('id, target_group_jid, status')
      .single();

    if (error || !queued) {
      return NextResponse.json(
        { error: error?.message ?? 'Failed to queue test voice note' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        requestId: queued.id,
        targetChatJid: queued.target_group_jid,
        message:
          'Queued test PTT voice note! Ensure apps/gateway is running to receive it on WhatsApp within ~3 seconds.',
      },
      { status: 202 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
