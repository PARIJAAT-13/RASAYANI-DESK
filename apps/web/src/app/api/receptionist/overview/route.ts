import { NextResponse } from 'next/server';
import {
  computeAdAttribution,
  computeRoiFunnel,
  type BookingRequest,
  type ClinicKnowledgeBase,
  type ReceptionistContact,
  type ReceptionistConversation,
  type ReceptionistMessage,
} from '@rasayani/receptionist';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const url = new URL(request.url);
    const orgId = url.searchParams.get('orgId')?.trim() || getOrgId();
    const supabase = createServerSupabaseClient();

    const [
      { data: conversationsData, error: convErr },
      { data: contactsData, error: contactsErr },
      { data: bookingsData, error: bookingsErr },
      { data: kbData },
      { data: messagesData },
    ] = await Promise.all([
      supabase
        .from('receptionist_conversations')
        .select('*')
        .eq('org_id', orgId)
        .order('updated_at', { ascending: false })
        .limit(100),
      supabase
        .from('receptionist_contacts')
        .select('*')
        .eq('org_id', orgId)
        .order('updated_at', { ascending: false })
        .limit(200),
      supabase
        .from('booking_requests')
        .select('*')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false })
        .limit(200),
      supabase
        .from('clinic_knowledge_base')
        .select('*')
        .eq('org_id', orgId)
        .maybeSingle(),
      supabase
        .from('receptionist_messages')
        .select('conversation_id, body_text, direction, created_at')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false })
        .limit(500),
    ]);

    if (convErr || contactsErr || bookingsErr) {
      return NextResponse.json(
        {
          error:
            convErr?.message ??
            contactsErr?.message ??
            bookingsErr?.message ??
            'Failed to load receptionist overview',
        },
        { status: 500 }
      );
    }

    const conversations = (conversationsData ?? []) as ReceptionistConversation[];
    const contacts = (contactsData ?? []) as ReceptionistContact[];
    const bookings = (bookingsData ?? []) as BookingRequest[];
    const messages = (messagesData ?? []) as Array<
      Pick<ReceptionistMessage, 'conversation_id' | 'body_text' | 'direction' | 'created_at'>
    >;

    const contactById = new Map(contacts.map((c) => [c.id, c]));
    const latestMsgByConv = new Map<string, string>();
    for (const m of messages) {
      if (!latestMsgByConv.has(m.conversation_id)) {
        latestMsgByConv.set(m.conversation_id, m.body_text);
      }
    }

    const pendingByConv = new Set(
      bookings
        .filter((b) => b.status === 'pending_staff_confirm')
        .map((b) => b.conversation_id)
    );

    const enrichedConversations = conversations.map((conv) => {
      const contact = conv.contact_id ? contactById.get(conv.contact_id) : undefined;
      return {
        ...conv,
        display_name: contact?.display_name ?? null,
        contact_tag: contact?.tag ?? 'unknown',
        ad_source:
          conv.ad_referral?.source_type === 'ad'
            ? 'meta_ctwa'
            : contact?.ad_source ?? null,
        ad_headline: conv.ad_referral?.headline ?? contact?.ad_headline ?? null,
        latest_message: latestMsgByConv.get(conv.id) ?? '',
        has_pending_booking: pendingByConv.has(conv.id),
      };
    });

    const funnel = computeRoiFunnel(conversations, contacts, bookings);
    const adAttribution = computeAdAttribution(conversations, contacts, bookings);

    return NextResponse.json(
      {
        orgId,
        funnel,
        adAttribution,
        pendingBookings: bookings,
        conversations: enrichedConversations,
        contacts,
        knowledgeBase: (kbData as ClinicKnowledgeBase | null) ?? null,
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
