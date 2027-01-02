import type { SupabaseClient } from '@supabase/supabase-js';
import type { Logger } from 'pino';
import {
  isStopOptOutMessage,
  selectAutoRouteAgent,
  type RoutableAgent,
} from '@rasayani/shared/enterpriseSuite';
import type { InboxChannel, InboxThread } from '@rasayani/shared/types';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';

export interface InboxSyncStore {
  getThreadByChat(
    orgId: string,
    channel: InboxChannel,
    externalChatId: string
  ): Promise<InboxThread | null>;
  upsertThread(input: {
    org_id: string;
    channel: InboxChannel;
    external_chat_id: string;
    display_title: string;
    last_message_preview: string;
    last_inbound_at: string;
    unread_count: number;
    is_unanswered: boolean;
    assigned_staff_id: string | null;
    assigned_staff_name: string | null;
  }): Promise<InboxThread>;
  listAgents(orgId: string): Promise<RoutableAgent[]>;
  markContactOptedOut(orgId: string, phoneE164: string, nowIso: string): Promise<void>;
}

export class SupabaseInboxSyncStore implements InboxSyncStore {
  constructor(private readonly client: SupabaseClient) {}

  async getThreadByChat(
    orgId: string,
    channel: InboxChannel,
    externalChatId: string
  ): Promise<InboxThread | null> {
    const { data, error } = await this.client
      .from('inbox_threads')
      .select('*')
      .eq('org_id', orgId)
      .eq('channel', channel)
      .eq('external_chat_id', externalChatId)
      .maybeSingle();

    if (error || !data) return null;
    return data as InboxThread;
  }

  async upsertThread(input: {
    org_id: string;
    channel: InboxChannel;
    external_chat_id: string;
    display_title: string;
    last_message_preview: string;
    last_inbound_at: string;
    unread_count: number;
    is_unanswered: boolean;
    assigned_staff_id: string | null;
    assigned_staff_name: string | null;
  }): Promise<InboxThread> {
    const { data, error } = await this.client
      .from('inbox_threads')
      .upsert(
        {
          ...input,
          status: 'open',
          updated_at: input.last_inbound_at,
        },
        { onConflict: 'org_id,channel,external_chat_id' }
      )
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(`upsertThread failed: ${error?.message ?? 'unknown'}`);
    }
    return data as InboxThread;
  }

  async listAgents(orgId: string): Promise<RoutableAgent[]> {
    const { data, error } = await this.client
      .from('staff_members')
      .select(
        'id, display_name, role, is_active, is_online, shift_start_ist, shift_end_ist, allowed_labels'
      )
      .eq('org_id', orgId)
      .eq('is_active', true);

    if (error || !data) return [];
    return data as RoutableAgent[];
  }

  async markContactOptedOut(
    orgId: string,
    phoneE164: string,
    nowIso: string
  ): Promise<void> {
    const digits = phoneE164.replace(/\D/g, '');
    const withPlus = digits ? `+${digits}` : phoneE164;
    await this.client
      .from('receptionist_contacts')
      .update({
        opted_out_broadcast: true,
        opted_out_at: nowIso,
        updated_at: nowIso,
      })
      .eq('org_id', orgId)
      .or(`phone_e164.eq.${withPlus},phone_e164.eq.${digits}`);
  }
}

export class InboxSync {
  private lastAssignedByOrg = new Map<string, string>();

  constructor(
    private readonly store: InboxSyncStore,
    private readonly logger: Logger,
    private readonly nowFn: () => Date = () => new Date(),
    private readonly allowlistCheck?: (
      event: ExtractedWhatsAppEvent
    ) => boolean | Promise<boolean>
  ) {}

  async syncInboundMessage(
    orgId: string,
    event: ExtractedWhatsAppEvent
  ): Promise<{ optedOut: boolean; assignedStaffId: string | null; dropped?: boolean }> {
    const now = this.nowFn();
    const nowIso = now.toISOString();
    let optedOut = false;

    try {
      if (this.allowlistCheck) {
        const allowed = await this.allowlistCheck(event);
        if (!allowed) {
          this.logger.debug(
            { orgId, chatJid: event.chatJid, isGroup: event.isGroup },
            'InboxSync dropped message blocked by clinic privacy allowlist'
          );
          return { optedOut: false, assignedStaffId: null, dropped: true };
        }
      }
      // Check STOP opt-out on inbound DMs
      if (!event.isGroup && isStopOptOutMessage(event.bodyText) && event.senderPhone) {
        await this.store.markContactOptedOut(orgId, event.senderPhone, nowIso);
        optedOut = true;
        this.logger.info(
          { orgId, senderPhone: event.senderPhone },
          'Contact opted out of broadcasts via STOP keyword'
        );
      }

      const channel: InboxChannel = event.isGroup ? 'baileys_group' : 'baileys_dm';
      const existing = await this.store.getThreadByChat(
        orgId,
        channel,
        event.chatJid
      );

      let assignedStaffId = existing?.assigned_staff_id ?? null;
      let assignedStaffName = existing?.assigned_staff_name ?? null;

      if (!assignedStaffId) {
        const agents = await this.store.listAgents(orgId);
        const picked = selectAutoRouteAgent(
          agents,
          now,
          this.lastAssignedByOrg.get(orgId)
        );
        if (picked) {
          assignedStaffId = picked.id;
          assignedStaffName = picked.display_name;
          this.lastAssignedByOrg.set(orgId, picked.id);
        }
      }

      const preview = (event.bodyText ?? event.reactionEmoji ?? `[${event.messageType}]`)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140);

      const displayTitle =
        existing?.display_title ??
        (event.isGroup
          ? `Clinic Group (${event.chatJid.split('@')[0].slice(-6)})`
          : event.senderPhone ?? event.senderJid.split('@')[0]);

      await this.store.upsertThread({
        org_id: orgId,
        channel,
        external_chat_id: event.chatJid,
        display_title: displayTitle,
        last_message_preview: preview,
        last_inbound_at: nowIso,
        unread_count: (existing?.unread_count ?? 0) + 1,
        is_unanswered: true,
        assigned_staff_id: assignedStaffId,
        assigned_staff_name: assignedStaffName,
      });

      return { optedOut, assignedStaffId };
    } catch (err) {
      this.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'InboxSync skipped (table may not be migrated yet)'
      );
      return { optedOut, assignedStaffId: null };
    }
  }
}
