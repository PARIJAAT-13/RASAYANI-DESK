import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const ActionSchema = z.object({
  action: z.enum(['approve', 'dismiss']),
  editedQuestion: z.string().trim().min(1).max(300).optional(),
  editedAnswer: z.string().trim().min(1).max(1000).optional(),
  reviewedBy: z.string().trim().max(120).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const { id } = await context.params;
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
    const { data: suggestion, error: fetchErr } = await supabase
      .from('kb_training_suggestions')
      .select('*')
      .eq('org_id', orgId)
      .eq('id', id)
      .maybeSingle();

    if (fetchErr || !suggestion) {
      return NextResponse.json(
        { error: fetchErr?.message ?? 'Suggestion not found' },
        { status: 404 }
      );
    }

    const nowIso = new Date().toISOString();
    const reviewer = parsed.data.reviewedBy?.trim() || 'dashboard_operator';

    if (parsed.data.action === 'approve') {
      const q = parsed.data.editedQuestion ?? String(suggestion.suggested_question);
      const a = parsed.data.editedAnswer ?? String(suggestion.suggested_answer);

      const { data: kb } = await supabase
        .from('clinic_knowledge_base')
        .select('faqs')
        .eq('org_id', orgId)
        .maybeSingle();

      if (kb) {
        const currentFaqs = Array.isArray(kb.faqs)
          ? (kb.faqs as Array<{ q: string; a: string }>)
          : [];
        await supabase
          .from('clinic_knowledge_base')
          .update({
            faqs: [...currentFaqs, { q, a }],
            updated_at: nowIso,
          })
          .eq('org_id', orgId);
      }

      const { data: updated } = await supabase
        .from('kb_training_suggestions')
        .update({
          suggested_question: q,
          suggested_answer: a,
          status: 'approved',
          reviewed_by: reviewer,
          reviewed_at: nowIso,
        })
        .eq('id', id)
        .select('*')
        .single();

      await supabase.from('audit_logs').insert({
        org_id: orgId,
        record_id: null,
        action: 'kb_training_approved',
        actor_type: 'web_user',
        actor_identifier: reviewer,
        new_state: { suggestion_id: id, question: q },
        reason: 'Approved AI FAQ suggestion into clinic_knowledge_base',
      });

      return NextResponse.json({ ok: true, suggestion: updated }, { status: 200 });
    }

    const { data: updated } = await supabase
      .from('kb_training_suggestions')
      .update({
        status: 'dismissed',
        reviewed_by: reviewer,
        reviewed_at: nowIso,
      })
      .eq('id', id)
      .select('*')
      .single();

    return NextResponse.json({ ok: true, suggestion: updated }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
