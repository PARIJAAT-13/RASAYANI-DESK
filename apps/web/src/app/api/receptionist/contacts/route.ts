import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const CONTACT_TAGS = [
  'unknown',
  'family',
  'friend',
  'vendor',
  'staff',
  'existing_patient',
  'active_lead',
  'spam',
] as const;

const CreateContactSchema = z.object({
  phone_e164: z
    .string()
    .trim()
    .regex(/^\+?[1-9]\d{7,14}$/, 'Enter a valid E.164 phone number (e.g. +919876543210)'),
  display_name: z.string().trim().max(120).optional().nullable(),
  tag: z.enum(CONTACT_TAGS).default('family'),
  notes: z.string().trim().max(300).optional().nullable(),
});

export async function GET() {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  const orgId = getOrgId();
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase
    .from('receptionist_contacts')
    .select('*')
    .eq('org_id', orgId)
    .order('updated_at', { ascending: false })
    .limit(500);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ contacts: data ?? [] }, { status: 200 });
}

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const body = await request.json();
    const parsed = CreateContactSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid contact payload' },
        { status: 400 }
      );
    }

    const phoneNormalized = parsed.data.phone_e164.startsWith('+')
      ? parsed.data.phone_e164
      : `+${parsed.data.phone_e164}`;

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();

    const { data, error } = await supabase
      .from('receptionist_contacts')
      .upsert(
        {
          org_id: orgId,
          phone_e164: phoneNormalized,
          display_name: parsed.data.display_name || null,
          tag: parsed.data.tag,
          notes: parsed.data.notes || null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'org_id,phone_e164' }
      )
      .select('*')
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ contact: data }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
