import { NextResponse } from 'next/server';
import {
  extractFaqCandidatesHeuristic,
  type QaPair,
} from '@rasayani/shared/enterpriseSuite';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as { orgId?: string };
    const orgId = body.orgId?.trim() || getOrgId();
    const supabase = createServerSupabaseClient();

    const [{ data: msgs }, { data: existingSuggestions }] = await Promise.all([
      supabase
        .from('receptionist_messages')
        .select('conversation_id, direction, body_text, created_at')
        .eq('org_id', orgId)
        .order('created_at', { ascending: true })
        .limit(400),
      supabase
        .from('kb_training_suggestions')
        .select('suggested_question')
        .eq('org_id', orgId),
    ]);

    const qaPairs: QaPair[] = [];
    const lastInboundByConv = new Map<string, string>();
    for (const m of msgs ?? []) {
      const convId = String(m.conversation_id);
      const text = String(m.body_text ?? '').trim();
      if (!text) continue;
      if (m.direction === 'inbound') {
        lastInboundByConv.set(convId, text);
      } else if (m.direction === 'outbound_human') {
        const q = lastInboundByConv.get(convId);
        if (q) {
          qaPairs.push({ question: q, answer: text });
          lastInboundByConv.delete(convId);
        }
      }
    }

    const candidates = extractFaqCandidatesHeuristic(qaPairs);
    const existingSet = new Set(
      (existingSuggestions ?? []).map((s) =>
        String(s.suggested_question).toLowerCase().trim()
      )
    );

    const toInsert = candidates
      .filter((c) => !existingSet.has(c.suggested_question.toLowerCase().trim()))
      .map((c) => ({
        org_id: orgId,
        suggested_question: c.suggested_question,
        suggested_answer: c.suggested_answer,
        source_excerpt: c.source_excerpt,
        occurrence_count: c.occurrence_count,
        confidence: c.confidence,
        status: 'pending',
      }));

    if (toInsert.length > 0) {
      const { error } = await supabase.from('kb_training_suggestions').insert(toInsert);
      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
    }

    const { data: all } = await supabase
      .from('kb_training_suggestions')
      .select('*')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(50);

    return NextResponse.json(
      {
        ok: true,
        scannedPairs: qaPairs.length,
        createdCount: toInsert.length,
        suggestions: all ?? [],
      },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
