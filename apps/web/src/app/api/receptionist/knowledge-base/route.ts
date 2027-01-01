import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const ServiceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  price_inr: z.number().nonnegative().max(1000000),
  duration_mins: z.number().int().positive().max(600),
  description: z.string().trim().max(500),
});

const FaqSchema = z.object({
  q: z.string().trim().min(1).max(300),
  a: z.string().trim().min(1).max(1000),
});

const PatchKnowledgeBaseSchema = z.object({
  clinic_name: z.string().trim().min(1).max(160),
  address: z.string().trim().min(1).max(400),
  timings: z.string().trim().min(1).max(200),
  booking_mode: z.enum(['request_slot', 'auto_book']),
  languages: z.array(z.string().trim().min(1)).min(1).max(10),
  services: z.array(ServiceSchema).max(50),
  faqs: z.array(FaqSchema).max(50),
  policies: z.string().max(2000),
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
    .from('clinic_knowledge_base')
    .select('*')
    .eq('org_id', orgId)
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ knowledgeBase: data ?? null }, { status: 200 });
}

export async function PATCH(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const rawBody = await request.json();
    const parsed = PatchKnowledgeBaseSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? 'Invalid knowledge base payload',
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();

    const { data, error } = await supabase
      .from('clinic_knowledge_base')
      .upsert(
        {
          org_id: orgId,
          ...parsed.data,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'org_id' }
      )
      .select('*')
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ knowledgeBase: data }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
