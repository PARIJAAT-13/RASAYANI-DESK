import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getMetaCloudClientAsync } from '@/lib/receptionist';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const ActionBodySchema = z.object({
  action: z.enum(['confirm', 'decline']),
  staffNote: z.string().max(500).optional(),
  confirmedBy: z.string().max(120).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const { id } = await context.params;
    const rawBody = await request.json();
    const parsed = ActionBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid payload', issues: parsed.error.issues },
        { status: 400 }
      );
    }

    const { action, staffNote, confirmedBy } = parsed.data;
    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();

    const { data: booking, error: fetchErr } = await supabase
      .from('booking_requests')
      .select('*')
      .eq('org_id', orgId)
      .eq('id', id)
      .maybeSingle();

    if (fetchErr || !booking) {
      return NextResponse.json(
        { error: fetchErr?.message ?? 'Booking request not found' },
        { status: 404 }
      );
    }

    const { data: conv } = await supabase
      .from('receptionist_conversations')
      .select('id, phone_e164, lead_code')
      .eq('org_id', orgId)
      .eq('id', booking.conversation_id)
      .maybeSingle();

    const { data: kb } = await supabase
      .from('clinic_knowledge_base')
      .select('clinic_name, address')
      .eq('org_id', orgId)
      .maybeSingle();

    const clinicName = kb?.clinic_name ?? 'Rasayani Ayurveda, Hyderabad';
    const address = kb?.address ?? '';
    const metaClient = await getMetaCloudClientAsync(orgId);

    if (action === 'confirm') {
      const nowIso = new Date().toISOString();
      const { data: ledgerRec, error: ledgerErr } = await supabase
        .from('ledger_records')
        .insert({
          org_id: orgId,
          record_type: 'booking',
          status: 'open',
          party_name: booking.patient_first_name,
          description: `${booking.service_requested} · ${booking.preferred_date} at ${booking.preferred_time} (${booking.lead_code})`,
          source_channel: 'web_dashboard',
          is_patient_sensitive: true,
          metadata: {
            lead_code: booking.lead_code,
            booking_request_id: booking.id,
            source: 'ai_receptionist_confirm',
          },
        })
        .select('id')
        .single();

      if (ledgerErr || !ledgerRec) {
        return NextResponse.json(
          { error: ledgerErr?.message ?? 'Failed to create ledger booking' },
          { status: 500 }
        );
      }

      const { data: updatedBooking, error: updErr } = await supabase
        .from('booking_requests')
        .update({
          status: 'confirmed',
          confirmed_by: confirmedBy?.trim() || 'dashboard_staff',
          confirmed_at: nowIso,
          staff_note: staffNote?.trim() || null,
          ledger_record_id: ledgerRec.id,
          updated_at: nowIso,
        })
        .eq('org_id', orgId)
        .eq('id', booking.id)
        .select('*')
        .single();

      if (updErr) {
        return NextResponse.json({ error: updErr.message }, { status: 500 });
      }

      await supabase
        .from('receptionist_conversations')
        .update({ status: 'booked', updated_at: nowIso })
        .eq('org_id', orgId)
        .eq('id', booking.conversation_id);

      await supabase.from('audit_logs').insert({
        org_id: orgId,
        record_id: ledgerRec.id,
        action: 'booking_confirmed',
        actor_type: 'web_user',
        actor_identifier: confirmedBy?.trim() || 'dashboard_staff',
        previous_state: { status: booking.status },
        new_state: { status: 'confirmed', lead_code: booking.lead_code },
        reason: staffNote?.trim() || '1-Tap Confirm from AI Receptionist',
      });

      const waText = `Namaste ${booking.patient_first_name}! Your appointment for ${booking.service_requested} on ${booking.preferred_date} at ${booking.preferred_time} is confirmed at ${clinicName}${address ? ` (${address})` : ''}.${staffNote ? ` Note: ${staffNote}` : ''} See you soon!`;

      let deliveryStatus: 'sent' | 'simulated_no_meta_creds' | 'failed' =
        'simulated_no_meta_creds';
      let waMessageId: string | null = null;

      if (conv?.phone_e164) {
        if (metaClient.isConfigured()) {
          const sendRes = await metaClient.sendTextMessage(conv.phone_e164, waText);
          deliveryStatus = sendRes.ok ? 'sent' : 'failed';
          waMessageId = sendRes.waMessageId;
        }
        await supabase.from('receptionist_messages').insert({
          org_id: orgId,
          conversation_id: booking.conversation_id,
          wa_message_id: waMessageId,
          direction: 'outbound_human',
          body_text: waText,
        });
      }

      return NextResponse.json(
        {
          ok: true,
          booking: updatedBooking,
          ledgerRecordId: ledgerRec.id,
          deliveryStatus,
        },
        { status: 200 }
      );
    }

    // action === 'decline'
    const nowIso = new Date().toISOString();
    const { data: updatedBooking, error: updErr } = await supabase
      .from('booking_requests')
      .update({
        status: 'declined',
        staff_note: staffNote?.trim() || null,
        updated_at: nowIso,
      })
      .eq('org_id', orgId)
      .eq('id', booking.id)
      .select('*')
      .single();

    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 500 });
    }

    await supabase.from('audit_logs').insert({
      org_id: orgId,
      record_id: booking.ledger_record_id ?? null,
      action: 'booking_declined',
      actor_type: 'web_user',
      actor_identifier: confirmedBy?.trim() || 'dashboard_staff',
      previous_state: { status: booking.status },
      new_state: { status: 'declined', lead_code: booking.lead_code },
      reason: staffNote?.trim() || 'Slot declined / reschedule requested',
    });

    const waText = `Namaste ${booking.patient_first_name}, thank you for contacting ${clinicName}. Unfortunately ${booking.preferred_date} at ${booking.preferred_time} for ${booking.service_requested} is unavailable.${staffNote ? ` ${staffNote}` : ' Please share another preferred date and time so we can accommodate you.'}`;

    let deliveryStatus: 'sent' | 'simulated_no_meta_creds' | 'failed' =
      'simulated_no_meta_creds';
    let waMessageId: string | null = null;

    if (conv?.phone_e164) {
      if (metaClient.isConfigured()) {
        const sendRes = await metaClient.sendTextMessage(conv.phone_e164, waText);
        deliveryStatus = sendRes.ok ? 'sent' : 'failed';
        waMessageId = sendRes.waMessageId;
      }
      await supabase.from('receptionist_messages').insert({
        org_id: orgId,
        conversation_id: booking.conversation_id,
        wa_message_id: waMessageId,
        direction: 'outbound_human',
        body_text: waText,
      });
    }

    return NextResponse.json(
      { ok: true, booking: updatedBooking, deliveryStatus },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
