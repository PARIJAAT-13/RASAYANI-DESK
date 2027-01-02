import type { Logger } from 'pino';
import type { SupabaseClient } from '@supabase/supabase-js';
import { formatINR } from '@rasayani/shared/parser';
import {
  extractHashtagsFromText,
  extractStructuredLogFields,
  isFinancialBucket,
  matchHashtagRoute,
  parseTagAdminCommand,
} from '@rasayani/shared/hashtagRouter';
import type {
  DeskCategoryLog,
  HashtagRoute,
  HashtagTargetBucket,
  Organization,
  RecordStatus,
  RecordType,
  StaffMember,
} from '@rasayani/shared/types';
import { sanitizeForStaffGroup } from '@rasayani/shared/privacy';
import type { ReminderEngine } from '../reminders/reminderEngine.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import { HashtagRouteCache } from './hashtagRouteCache.js';

export interface DeskLogStore {
  listActiveRoutes(orgId: string): Promise<HashtagRoute[]>;
  upsertRoute(input: {
    org_id: string;
    hashtag: string;
    display_label: string;
    target_bucket: HashtagTargetBucket;
    default_category: string;
    requires_amount: boolean;
    requires_party: boolean;
    requires_approval: boolean;
    created_by_staff_id: string | null;
  }): Promise<HashtagRoute>;
  disableRoute(orgId: string, hashtag: string): Promise<{ ok: boolean; isSystem?: boolean }>;
  insertLedgerRecord(input: {
    org_id: string;
    record_type: RecordType;
    status: RecordStatus;
    amount_inr: number | null;
    party_name: string | null;
    description: string;
    category: string;
    source_chat_jid: string;
    source_wa_message_id: string;
    created_by_phone: string | null;
    created_by_role: StaffMember['role'];
    metadata: Record<string, unknown>;
  }): Promise<{ id: string; short_code: string }>;
  insertDeskCategoryLog(input: {
    org_id: string;
    hashtag: string;
    target_bucket: string;
    category: string;
    title: string;
    party_name: string | null;
    amount_inr: number | null;
    raw_message: string;
    metadata: Record<string, unknown>;
    linked_record_id: string | null;
    created_by_staff_id: string | null;
    source_wa_msg_id: string | null;
  }): Promise<DeskCategoryLog>;
  insertAssistantNote(input: {
    org_id: string;
    title: string;
    content: string;
    tags: string[];
    created_by_staff_id: string | null;
  }): Promise<{ id: string }>;
}

export class SupabaseDeskLogStore implements DeskLogStore {
  constructor(private readonly client: SupabaseClient) {}

  async listActiveRoutes(orgId: string): Promise<HashtagRoute[]> {
    const { data, error } = await this.client
      .from('hashtag_routes')
      .select('*')
      .eq('org_id', orgId)
      .eq('is_active', true)
      .order('hashtag', { ascending: true });
    if (error || !data) return [];
    return data as HashtagRoute[];
  }

  async upsertRoute(input: {
    org_id: string;
    hashtag: string;
    display_label: string;
    target_bucket: HashtagTargetBucket;
    default_category: string;
    requires_amount: boolean;
    requires_party: boolean;
    requires_approval: boolean;
    created_by_staff_id: string | null;
  }): Promise<HashtagRoute> {
    const { data, error } = await this.client
      .from('hashtag_routes')
      .upsert(
        {
          org_id: input.org_id,
          hashtag: input.hashtag,
          display_label: input.display_label,
          target_bucket: input.target_bucket,
          default_category: input.default_category,
          requires_amount: input.requires_amount,
          requires_party: input.requires_party,
          requires_approval: input.requires_approval,
          is_active: true,
          created_by_staff_id: input.created_by_staff_id,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'org_id,hashtag' }
      )
      .select('*')
      .single();
    if (error || !data) {
      throw new Error(`Failed to save hashtag route: ${error?.message ?? 'unknown'}`);
    }
    return data as HashtagRoute;
  }

  async disableRoute(
    orgId: string,
    hashtag: string
  ): Promise<{ ok: boolean; isSystem?: boolean }> {
    const { data: existing } = await this.client
      .from('hashtag_routes')
      .select('id, is_system')
      .eq('org_id', orgId)
      .eq('hashtag', hashtag)
      .maybeSingle();
    if (!existing) return { ok: false };
    await this.client
      .from('hashtag_routes')
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq('id', existing.id);
    return { ok: true, isSystem: Boolean(existing.is_system) };
  }

  async insertLedgerRecord(input: {
    org_id: string;
    record_type: RecordType;
    status: RecordStatus;
    amount_inr: number | null;
    party_name: string | null;
    description: string;
    category: string;
    source_chat_jid: string;
    source_wa_message_id: string;
    created_by_phone: string | null;
    created_by_role: StaffMember['role'];
    metadata: Record<string, unknown>;
  }): Promise<{ id: string; short_code: string }> {
    // Bug #1: Strict 1-to-1 idempotency by (org_id, source_wa_message_id)
    if (input.source_wa_message_id) {
      const { data: existing } = await this.client
        .from('ledger_records')
        .select('id, short_code')
        .eq('org_id', input.org_id)
        .eq('source_wa_message_id', input.source_wa_message_id)
        .neq('status', 'void')
        .limit(1)
        .maybeSingle();
      if (existing) {
        return existing as { id: string; short_code: string };
      }
    }

    const { data, error } = await this.client
      .from('ledger_records')
      .insert({
        org_id: input.org_id,
        record_type: input.record_type,
        status: input.status,
        amount_inr: input.amount_inr,
        currency: 'INR',
        party_name: input.party_name,
        description: input.description,
        category: input.category,
        source_channel: 'hashtag',
        source_chat_jid: input.source_chat_jid,
        source_wa_message_id: input.source_wa_message_id,
        created_by_phone: input.created_by_phone,
        created_by_role: input.created_by_role,
        metadata: input.metadata,
      })
      .select('id, short_code')
      .single();
    if (error || !data) {
      throw new Error(`Failed to insert ledger record: ${error?.message ?? 'unknown'}`);
    }
    return data as { id: string; short_code: string };
  }

  async insertDeskCategoryLog(input: {
    org_id: string;
    hashtag: string;
    target_bucket: string;
    category: string;
    title: string;
    party_name: string | null;
    amount_inr: number | null;
    raw_message: string;
    metadata: Record<string, unknown>;
    linked_record_id: string | null;
    created_by_staff_id: string | null;
    source_wa_msg_id: string | null;
  }): Promise<DeskCategoryLog> {
    if (input.source_wa_msg_id) {
      const { data: existing } = await this.client
        .from('desk_category_logs')
        .select('*')
        .eq('org_id', input.org_id)
        .eq('source_wa_msg_id', input.source_wa_msg_id)
        .limit(1)
        .maybeSingle();
      if (existing) {
        return existing as DeskCategoryLog;
      }
    }

    const { data, error } = await this.client
      .from('desk_category_logs')
      .insert(input)
      .select('*')
      .single();
    if (error || !data) {
      throw new Error(`Failed to insert desk category log: ${error?.message ?? 'unknown'}`);
    }
    return data as DeskCategoryLog;
  }

  async insertAssistantNote(input: {
    org_id: string;
    title: string;
    content: string;
    tags: string[];
    created_by_staff_id: string | null;
  }): Promise<{ id: string }> {
    const topicKey = `note_${Date.now()}`;
    const { data, error } = await this.client
      .from('assistant_notes')
      .insert({
        org_id: input.org_id,
        topic_key: topicKey,
        category: 'memory',
        title: input.title,
        content: input.content,
        tags: input.tags,
        created_by_staff_id: input.created_by_staff_id,
      })
      .select('id')
      .single();
    if (error || !data) {
      throw new Error(`Failed to insert assistant note: ${error?.message ?? 'unknown'}`);
    }
    return data as { id: string };
  }
}

export interface DispatchEntryResult {
  refCode: string;
  targetBucket: HashtagTargetBucket;
  displayLabel: string;
  pendingApproval: boolean;
  linkedRecordId: string | null;
  confirmationText: string;
}

export class DeskLogDispatcher {
  readonly routeCache: HashtagRouteCache;

  constructor(
    private readonly deps: {
      store: DeskLogStore;
      outboundQueue: OutboundQueue;
      botReplyPrefix: string;
      reminderEngine?: ReminderEngine;
      logger: Logger;
      cacheTtlMs?: number;
    }
  ) {
    this.routeCache = new HashtagRouteCache(deps.store, deps.cacheTtlMs);
  }

  invalidateCache(orgId?: string): void {
    this.routeCache.invalidate(orgId);
  }

  async getActiveRoutes(orgId: string): Promise<HashtagRoute[]> {
    return this.routeCache.getActiveRoutes(orgId);
  }

  async tryHandleTagAdminCommand(ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
  }): Promise<boolean> {
    const cmd = parseTagAdminCommand(ctx.event.bodyText);
    if (!cmd) return false;
    const { org, staff, event } = ctx;

    if (cmd.action === 'invalid') {
      this.deps.outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${this.deps.botReplyPrefix} ⚠️ ${cmd.usage}`,
        quotedWaMessageId: event.waMessageId,
      });
      return true;
    }

    if (cmd.action === 'list') {
      const routes = await this.routeCache.getActiveRoutes(org.id, true);
      if (routes.length === 0) {
        this.deps.outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${this.deps.botReplyPrefix} No hashtag routes configured yet.`,
          quotedWaMessageId: event.waMessageId,
        });
        return true;
      }
      const lines = routes.map(
        (r) =>
          `• *${r.hashtag}* → ${r.display_label}${r.aliases.length ? ` (${r.aliases.join(', ')})` : ''}`
      );
      this.deps.outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${this.deps.botReplyPrefix} *Active Desk Hashtags:*\n${lines.join('\n')}`,
        quotedWaMessageId: event.waMessageId,
      });
      return true;
    }

    // add / remove require owner or manager
    if (!staff || (staff.role !== 'owner' && staff.role !== 'manager')) {
      this.deps.outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${this.deps.botReplyPrefix} ⚠️ Only Owner/Manager can add or remove hashtag rules.`,
        quotedWaMessageId: event.waMessageId,
      });
      return true;
    }

    if (cmd.action === 'add') {
      try {
        const saved = await this.deps.store.upsertRoute({
          org_id: org.id,
          hashtag: cmd.hashtag,
          display_label: cmd.displayLabel,
          target_bucket: cmd.targetBucket,
          default_category: cmd.hashtag.slice(1),
          requires_amount: cmd.requiresAmount,
          requires_party: cmd.requiresParty,
          requires_approval: cmd.requiresApproval,
          created_by_staff_id: staff.id,
        });
        this.routeCache.invalidate(org.id);
        this.deps.outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${this.deps.botReplyPrefix} ✅ Added ${saved.hashtag} → ${saved.display_label} (${saved.target_bucket})`,
          quotedWaMessageId: event.waMessageId,
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'Database save failed';
        this.deps.logger.error({ err: reason, hashtag: cmd.hashtag }, 'Failed to save hashtag route');
        this.deps.outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${this.deps.botReplyPrefix} ⚠️ Could not add ${cmd.hashtag}: ${reason}`,
          quotedWaMessageId: event.waMessageId,
        });
      }
      return true;
    }

    const res = await this.deps.store.disableRoute(org.id, cmd.hashtag);
    this.routeCache.invalidate(org.id);
    this.deps.outboundQueue.enqueue({
      orgId: org.id,
      chatJid: event.chatJid,
      text: res.ok
        ? `${this.deps.botReplyPrefix} ✅ Disabled hashtag *${cmd.hashtag}*${res.isSystem ? ' (core tag kept safe so it can be re-enabled anytime)' : ''}.`
        : `${this.deps.botReplyPrefix} ⚠️ No active rule found for *${cmd.hashtag}*.`,
      quotedWaMessageId: event.waMessageId,
    });
    return true;
  }

  /**
   * Dispatches a complete entry directly into its target bucket.
   */
  async dispatchEntry(input: {
    org: Organization;
    staff: StaffMember | null;
    route: HashtagRoute;
    rawMessage: string;
    title: string;
    partyName: string | null;
    amountInr: number | null;
    chatJid: string;
    waMessageId: string;
    metadata?: Record<string, unknown>;
    silent?: boolean;
  }): Promise<DispatchEntryResult> {
    const { org, staff, route, rawMessage, title, partyName, amountInr } = input;
    const isFin = isFinancialBucket(route.target_bucket);
    const pendingApproval =
      isFin && route.requires_approval && staff?.role !== 'owner';

    let refCode = '';
    let linkedRecordId: string | null = null;

    if (isFin) {
      const recordType: RecordType =
        route.target_bucket === 'income'
          ? 'payment'
          : route.target_bucket === 'expense' || route.target_bucket === 'vendor_payment'
            ? 'expense'
            : 'payment';
      const status: RecordStatus = pendingApproval
        ? 'draft_pending_approval'
        : recordType === 'payment'
          ? 'paid'
          : 'open';

      const rec = await this.deps.store.insertLedgerRecord({
        org_id: org.id,
        record_type: recordType,
        status,
        amount_inr: amountInr,
        party_name: partyName,
        description: title,
        category: route.default_category,
        source_chat_jid: input.chatJid,
        source_wa_message_id: input.waMessageId,
        created_by_phone: staff?.phone_e164 ?? null,
        created_by_role: staff?.role ?? 'staff',
        metadata: {
          hashtag: route.hashtag,
          target_bucket: route.target_bucket,
          ...(input.metadata ?? {}),
        },
      });
      linkedRecordId = rec.id;
      refCode = rec.short_code;

      if (route.target_bucket === 'vendor_payment') {
        const log = await this.deps.store.insertDeskCategoryLog({
          org_id: org.id,
          hashtag: route.hashtag,
          target_bucket: route.target_bucket,
          category: route.default_category,
          title,
          party_name: partyName,
          amount_inr: amountInr,
          raw_message: rawMessage,
          metadata: { ...(input.metadata ?? {}), ledger_ref: rec.short_code },
          linked_record_id: rec.id,
          created_by_staff_id: staff?.id ?? null,
          source_wa_msg_id: input.waMessageId,
        });
        refCode = log.log_ref;
      }
    } else if (route.target_bucket === 'notes') {
      await this.deps.store.insertAssistantNote({
        org_id: org.id,
        title: partyName ? `${partyName} — ${title}`.slice(0, 120) : title.slice(0, 120),
        content: rawMessage,
        tags: [route.hashtag.slice(1)],
        created_by_staff_id: staff?.id ?? null,
      });
      const log = await this.deps.store.insertDeskCategoryLog({
        org_id: org.id,
        hashtag: route.hashtag,
        target_bucket: route.target_bucket,
        category: route.default_category,
        title,
        party_name: partyName,
        amount_inr: null,
        raw_message: rawMessage,
        metadata: input.metadata ?? {},
        linked_record_id: null,
        created_by_staff_id: staff?.id ?? null,
        source_wa_msg_id: input.waMessageId,
      });
      refCode = log.log_ref;
    } else if (route.target_bucket === 'reminders') {
      if (this.deps.reminderEngine) {
        await this.deps.reminderEngine.tryHandleNaturalLanguage({
          org,
          staff,
          event: {
            waMessageId: input.waMessageId,
            chatJid: input.chatJid,
            senderJid: staff?.jid ?? input.chatJid,
            senderPhone: staff?.phone_e164 ?? null,
            isGroup: input.chatJid.endsWith('@g.us'),
            fromMe: false,
            messageType: 'text',
            bodyText: `remind me ${title}`,
            quotedWaMessageId: null,
            quotedText: null,
            reactionEmoji: null,
            targetWaMessageId: null,
            rawPayload: {},
          },
        });
      }
      const log = await this.deps.store.insertDeskCategoryLog({
        org_id: org.id,
        hashtag: route.hashtag,
        target_bucket: route.target_bucket,
        category: route.default_category,
        title,
        party_name: partyName,
        amount_inr: null,
        raw_message: rawMessage,
        metadata: input.metadata ?? {},
        linked_record_id: null,
        created_by_staff_id: staff?.id ?? null,
        source_wa_msg_id: input.waMessageId,
      });
      refCode = log.log_ref;
    } else {
      const log = await this.deps.store.insertDeskCategoryLog({
        org_id: org.id,
        hashtag: route.hashtag,
        target_bucket: route.target_bucket,
        category: route.default_category,
        title,
        party_name: partyName,
        amount_inr: amountInr,
        raw_message: rawMessage,
        metadata: input.metadata ?? {},
        linked_record_id: null,
        created_by_staff_id: staff?.id ?? null,
        source_wa_msg_id: input.waMessageId,
      });
      refCode = log.log_ref;
    }

    const parts = [
      `✅ Saved to ${route.display_label} (${refCode})`,
      partyName ? partyName : null,
      amountInr !== null ? formatINR(amountInr) : null,
      pendingApproval ? 'Pending Owner Approval' : null,
    ].filter(Boolean);

    const confirmationText = sanitizeForStaffGroup(
      `${this.deps.botReplyPrefix} ${parts.join(' · ')}`
    );

    if (!input.silent) {
      this.deps.outboundQueue.enqueue({
        orgId: org.id,
        chatJid: input.chatJid,
        text: confirmationText,
        quotedWaMessageId: input.waMessageId,
      });
    }

    return {
      refCode,
      targetBucket: route.target_bucket,
      displayLabel: route.display_label,
      pendingApproval,
      linkedRecordId,
      confirmationText,
    };
  }

  /**
   * Attempts dynamic hashtag routing for an inbound internal desk message.
   * Returns `'dispatched'`, `'incomplete'` (with matchedRoute + missingFields),
   * `'unknown_hashtag'`, or `'no_hashtag'`.
   */
  async inspectAndMaybeDispatch(ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
  }): Promise<
    | { status: 'dispatched'; result: DispatchEntryResult }
    | {
        status: 'incomplete';
        route: HashtagRoute;
        hashtags: string[];
        cleanText: string;
        amountInr: number | null;
        partyName: string | null;
        missingFields: Array<'amount' | 'party'>;
      }
    | { status: 'unknown_hashtag'; hashtags: string[]; cleanText: string }
    | { status: 'no_hashtag' }
  > {
    const { hashtags, cleanText } = extractHashtagsFromText(ctx.event.bodyText);
    if (hashtags.length === 0) return { status: 'no_hashtag' };

    const routes = await this.routeCache.getActiveRoutes(ctx.org.id);
    const matched = matchHashtagRoute(hashtags, routes);
    if (!matched) {
      return { status: 'unknown_hashtag', hashtags, cleanText };
    }

    const fields = extractStructuredLogFields(cleanText, matched);
    if (fields.missingFields.length > 0) {
      return {
        status: 'incomplete',
        route: matched,
        hashtags,
        cleanText,
        amountInr: fields.amountInr,
        partyName: fields.partyName,
        missingFields: fields.missingFields,
      };
    }

    const result = await this.dispatchEntry({
      org: ctx.org,
      staff: ctx.staff,
      route: matched,
      rawMessage: ctx.event.bodyText ?? '',
      title: fields.title,
      partyName: fields.partyName,
      amountInr: fields.amountInr,
      chatJid: ctx.event.chatJid,
      waMessageId: ctx.event.waMessageId,
    });

    return { status: 'dispatched', result };
  }
}
