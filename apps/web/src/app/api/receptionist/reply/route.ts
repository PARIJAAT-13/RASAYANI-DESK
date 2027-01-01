import { NextResponse } from 'next/server';
import { getReceptionistOrchestratorAsync } from '@/lib/receptionist';
import { getOrgId, isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

/**
 * Sends a manual staff reply to a receptionist conversation and activates
 * the 24-Hour Staff Override (ai_paused_until = now() + 24h).
 */
export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const body = (await request.json()) as {
      conversation_id?: string;
      text?: string;
    };

    const conversationId = body.conversation_id?.trim();
    const text = body.text?.trim();

    if (!conversationId || !text) {
      return NextResponse.json(
        { error: 'conversation_id and text are required.' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const orchestrator = await getReceptionistOrchestratorAsync(orgId);
    const result = await orchestrator.recordHumanStaffReply(
      orgId,
      conversationId,
      text
    );

    return NextResponse.json(
      {
        ok: true,
        sent: result.sent,
        send_error: result.sendError ?? null,
        ai_paused_until: result.conversation.ai_paused_until,
        message: result.message,
        conversation: result.conversation,
      },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    const status = message.includes('not found') ? 404 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
