import { NextResponse } from 'next/server';
import { z } from 'zod';
import type { LedgerRecord } from '@rasayani/shared/types';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const CreateRecordSchema = z.object({
  record_type: z.enum(['payment', 'due', 'expense']).default('payment'),
  amount_inr: z.number().positive().max(10_000_000),
  party_name: z.string().trim().max(120).optional().nullable(),
  description: z.string().trim().min(1).max(300),
  category: z.string().trim().max(80).optional().nullable(),
  payment_mode: z.enum(['UPI', 'CASH', 'CARD', 'BANK']).optional().nullable(),
  actorName: z.string().trim().max(120).optional(),
});

export async function GET() {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ records: [] }, { status: 200 });
  }
  try {
    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();
    const { data, error } = await supabase
      .from('ledger_records')
      .select('*')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json(
      { records: (data ?? []) as LedgerRecord[] },
      { status: 200, headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unable to load records.' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'The clinic database is not connected yet.' },
      { status: 503 }
    );
  }

  try {
    const raw = await request.json();
    const parsed = CreateRecordSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Please check the amount and description.' },
        { status: 400 }
      );
    }

    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();
    const d = parsed.data;
    const status = d.record_type === 'payment' ? 'paid' : 'open';

    const { data: created, error } = await supabase
      .from('ledger_records')
      .insert({
        org_id: orgId,
        record_type: d.record_type,
        status,
        amount_inr: d.amount_inr,
        currency: 'INR',
        party_name: d.party_name || null,
        description: d.description,
        category: d.category || (d.record_type === 'expense' ? 'clinic_expense' : 'consultation'),
        payment_mode: d.payment_mode || null,
        source_channel: 'web_dashboard',
        created_by_role: 'staff',
        metadata: { via: 'today_quick_action' },
      })
      .select('*')
      .single();

    if (error || !created) {
      return NextResponse.json(
        { error: error?.message ?? 'Could not save this entry.' },
        { status: 500 }
      );
    }

    await supabase.from('audit_logs').insert({
      org_id: orgId,
      record_id: created.id,
      action: 'create',
      actor_type: 'web_user',
      actor_identifier: d.actorName?.trim() || 'Clinic Desk',
      actor_role: 'web_dashboard',
      new_state: created,
      reason: `Logged ${d.record_type} from Today home quick action`,
    });

    const normalized: LedgerRecord = {
      ...(created as LedgerRecord),
      amount_inr:
        created.amount_inr === null || created.amount_inr === undefined
          ? null
          : Number(created.amount_inr),
      ai_confidence:
        created.ai_confidence === null || created.ai_confidence === undefined
          ? null
          : Number(created.ai_confidence),
    };

    return NextResponse.json({ ok: true, record: normalized }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
