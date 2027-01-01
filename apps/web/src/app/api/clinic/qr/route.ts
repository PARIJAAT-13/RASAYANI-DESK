import { NextResponse } from 'next/server';
import { z } from 'zod';
import { buildWaMeQrLink } from '@rasayani/shared/clinicSuite';
import type { LeadQrCampaign } from '@rasayani/shared/types';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const CreateQrSchema = z.object({
  title: z.string().trim().min(1).max(120),
  treatment_tag: z.string().trim().min(1).max(80),
  prefill_message: z.string().trim().min(1).max(300),
});

function makeSlug(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'clinic-qr'
  );
}

export async function GET(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const url = new URL(request.url);
    const orgId = url.searchParams.get('orgId')?.trim() || getOrgId();
    const businessPhone =
      url.searchParams.get('phone')?.trim() ||
      process.env.CLINIC_WHATSAPP_NUMBER ||
      '919701137948';
    const supabase = createServerSupabaseClient();

    const { data, error } = await supabase
      .from('lead_qr_campaigns')
      .select('*')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false });

    if (error) {
      const missing = error.code === '42P01' || /lead_qr_campaigns/i.test(error.message);
      if (missing) {
        return NextResponse.json(
          { campaigns: [], businessPhone, migrationPending: true },
          { status: 200 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const campaigns = ((data ?? []) as LeadQrCampaign[]).map((c) => ({
      ...c,
      wa_link: buildWaMeQrLink({ businessPhone, prefillMessage: c.prefill_message }),
    }));

    return NextResponse.json(
      { campaigns, businessPhone, migrationPending: false },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const raw = await request.json();
    const parsed = CreateQrSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid QR campaign payload' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const slug = makeSlug(parsed.data.title);
    const supabase = createServerSupabaseClient();

    const { data: campaign, error } = await supabase
      .from('lead_qr_campaigns')
      .upsert(
        {
          org_id: orgId,
          title: parsed.data.title,
          slug,
          treatment_tag: parsed.data.treatment_tag,
          prefill_message: parsed.data.prefill_message,
        },
        { onConflict: 'org_id,slug' }
      )
      .select('*')
      .single();

    if (error || !campaign) {
      return NextResponse.json(
        { error: error?.message ?? 'Failed to save QR campaign' },
        { status: 500 }
      );
    }

    const businessPhone = process.env.CLINIC_WHATSAPP_NUMBER || '919701137948';
    return NextResponse.json(
      {
        ok: true,
        campaign: {
          ...campaign,
          wa_link: buildWaMeQrLink({
            businessPhone,
            prefillMessage: campaign.prefill_message,
          }),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
