import { NextResponse } from 'next/server';
import { z } from 'zod';
import { renderBroadcastMessage } from '@rasayani/shared/enterpriseSuite';
import { extractFirstName } from '@rasayani/shared/privacy';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const CreateCampaignSchema = z.object({
  name: z.string().trim().min(1).max(120),
  channel: z.enum(['meta_cloud', 'baileys_dm']).default('meta_cloud'),
  segment_tag: z.string().trim().min(1).max(40).default('existing_patient'),
  message_template: z.string().trim().min(5).max(1500),
  daily_cap: z.number().int().min(1).max(500).default(50),
  respect_quiet_hours: z.boolean().default(true),
  custom_phones: z.array(z.string().trim().min(8).max(18)).optional(),
});

export async function GET(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  const url = new URL(request.url);
  const orgId = url.searchParams.get('orgId')?.trim() || getOrgId();
  const supabase = createServerSupabaseClient();

  const { data, error } = await supabase
    .from('broadcast_campaigns')
    .select('*')
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    return NextResponse.json(
      { error: error.message },
      { status: error.code === '42P01' ? 503 : 500 }
    );
  }

  return NextResponse.json({ campaigns: data ?? [] }, { status: 200 });
}

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const raw = await request.json();
    const parsed = CreateCampaignSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid campaign payload' },
        { status: 400 }
      );
    }

    const body = parsed.data;
    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();

    const { data: orgRow } = await supabase
      .from('organizations')
      .select('name')
      .eq('id', orgId)
      .maybeSingle();
    const clinicName = orgRow?.name ?? 'Rasayani Ayurveda, Hyderabad';

    let recipients: Array<{ phone_e164: string; first_name: string }> = [];
    if (body.custom_phones && body.custom_phones.length > 0) {
      recipients = body.custom_phones.map((p) => ({
        phone_e164: p,
        first_name: 'Guest',
      }));
    } else {
      let query = supabase
        .from('receptionist_contacts')
        .select('phone_e164, display_name, opted_out_broadcast')
        .eq('org_id', orgId)
        .eq('opted_out_broadcast', false);

      if (body.segment_tag !== 'all') {
        query = query.eq('tag', body.segment_tag);
      }

      const { data: contacts } = await query.limit(500);
      recipients = (contacts ?? []).map((c) => ({
        phone_e164: String(c.phone_e164),
        first_name: c.display_name ? extractFirstName(String(c.display_name)) : 'Guest',
      }));
    }

    const { data: campaign, error: campErr } = await supabase
      .from('broadcast_campaigns')
      .insert({
        org_id: orgId,
        name: body.name,
        channel: body.channel,
        segment_tag: body.segment_tag,
        message_template: body.message_template,
        status: 'draft',
        daily_cap: body.daily_cap,
        min_jitter_ms: 4000,
        max_jitter_ms: 8000,
        respect_quiet_hours: body.respect_quiet_hours,
        total_recipients: recipients.length,
      })
      .select('*')
      .single();

    if (campErr || !campaign) {
      return NextResponse.json(
        { error: campErr?.message ?? 'Failed to create campaign' },
        { status: 500 }
      );
    }

    if (recipients.length > 0) {
      const recRows = recipients.map((r) => ({
        campaign_id: campaign.id,
        org_id: orgId,
        phone_e164: r.phone_e164,
        first_name: r.first_name,
        rendered_message: renderBroadcastMessage(body.message_template, {
          firstName: r.first_name,
          clinicName,
        }),
        status: 'queued',
      }));
      await supabase.from('broadcast_recipients').insert(recRows);
    }

    return NextResponse.json({ campaign }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
