import type { Logger } from 'pino';
import type { SupabaseClient } from '@supabase/supabase-js';
import { formatINR } from '@rasayani/shared/parser';
import {
  mergeFollowupAnswer,
  type LogCompletenessResult,
} from '@rasayani/shared/roughDrafts';
import type {
  DeskInputModality,
  DeskRoughDraft,
  Organization,
  StaffMember,
} from '@rasayani/shared/types';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import type { DeskLogDispatcher } from './deskLogDispatcher.js';

export interface RoughDraftStore {
  createDraft(input: {
    org_id: string;
    sender_staff_id: string | null;
    sender_name: string | null;
    group_jid: string;
    source_wa_msg_id: string | null;
    raw_text: string;
    input_modality: DeskInputModality;
    rough_category: DeskRoughDraft['rough_category'];
    suggested_hashtag: string | null;
    extracted_json: Record<string, unknown>;
    missing_fields: string[];
    followup_question: string;
    expires_at: string;
  }): Promise<DeskRoughDraft>;
  attachFollowupMessageId(draftId: string, botWaMsgId: string): Promise<void>;
  findPendingDraftForReply(input: {
    orgId: string;
    groupJid: string;
    senderStaffId: string | null;
    quotedMsgId: string | null;
    nowIso: string;
  }): Promise<DeskRoughDraft | null>;
  markFiled(
    draftId: string,
    targetBucket: string,
    recordRef: string,
    mergedJson: Record<string, unknown>
  ): Promise<void>;
  markInDrafts(
    draftId: string,
    mergedJson: Record<string, unknown>,
    missingFields: string[]
  ): Promise<void>;
  listOpenDrafts(orgId: string, limit: number): Promise<DeskRoughDraft[]>;
  findDraftByRef?(orgId: string, draftRef: string): Promise<DeskRoughDraft | null>;
  markDismissed?(draftId: string): Promise<void>;
}

export class SupabaseRoughDraftStore implements RoughDraftStore {
  constructor(private readonly client: SupabaseClient) {}

  async createDraft(input: {
    org_id: string;
    sender_staff_id: string | null;
    sender_name: string | null;
    group_jid: string;
    source_wa_msg_id: string | null;
    raw_text: string;
    input_modality: DeskInputModality;
    rough_category: DeskRoughDraft['rough_category'];
    suggested_hashtag: string | null;
    extracted_json: Record<string, unknown>;
    missing_fields: string[];
    followup_question: string;
    expires_at: string;
  }): Promise<DeskRoughDraft> {
    const { data, error } = await this.client
      .from('desk_rough_drafts')
      .insert({
        ...input,
        followup_attempts: 1,
        status: 'awaiting_reply',
      })
      .select('*')
      .single();
    if (error || !data) {
      throw new Error(`Failed to create rough draft: ${error?.message ?? 'unknown'}`);
    }
    return data as DeskRoughDraft;
  }

  async attachFollowupMessageId(draftId: string, botWaMsgId: string): Promise<void> {
    await this.client
      .from('desk_rough_drafts')
      .update({
        bot_followup_wa_msg_id: botWaMsgId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', draftId);
  }

  async findPendingDraftForReply(input: {
    orgId: string;
    groupJid: string;
    senderStaffId: string | null;
    quotedMsgId: string | null;
    nowIso: string;
  }): Promise<DeskRoughDraft | null> {
    if (input.quotedMsgId) {
      const { data: quoted } = await this.client
        .from('desk_rough_drafts')
        .select('*')
        .eq('org_id', input.orgId)
        .eq('status', 'awaiting_reply')
        .eq('bot_followup_wa_msg_id', input.quotedMsgId)
        .maybeSingle();
      if (quoted) return quoted as DeskRoughDraft;
    }

    // Fallback: most recent awaiting_reply draft by same sender in same group within 10 mins
    let q = this.client
      .from('desk_rough_drafts')
      .select('*')
      .eq('org_id', input.orgId)
      .eq('group_jid', input.groupJid)
      .eq('status', 'awaiting_reply')
      .gte('expires_at', input.nowIso)
      .order('created_at', { ascending: false })
      .limit(1);

    if (input.senderStaffId) {
      q = q.eq('sender_staff_id', input.senderStaffId);
    }

    const { data } = await q.maybeSingle();
    return (data as DeskRoughDraft) ?? null;
  }

  async markFiled(
    draftId: string,
    targetBucket: string,
    recordRef: string,
    mergedJson: Record<string, unknown>
  ): Promise<void> {
    await this.client
      .from('desk_rough_drafts')
      .update({
        status: 'filed',
        filed_target_bucket: targetBucket,
        filed_record_ref: recordRef,
        extracted_json: mergedJson,
        missing_fields: [],
        updated_at: new Date().toISOString(),
      })
      .eq('id', draftId);
  }

  async markInDrafts(
    draftId: string,
    mergedJson: Record<string, unknown>,
    missingFields: string[]
  ): Promise<void> {
    await this.client
      .from('desk_rough_drafts')
      .update({
        status: 'in_drafts',
        extracted_json: mergedJson,
        missing_fields: missingFields,
        updated_at: new Date().toISOString(),
      })
      .eq('id', draftId);
  }

  async listOpenDrafts(orgId: string, limit: number): Promise<DeskRoughDraft[]> {
    const { data } = await this.client
      .from('desk_rough_drafts')
      .select('*')
      .eq('org_id', orgId)
      .in('status', ['awaiting_reply', 'in_drafts'])
      .order('created_at', { ascending: false })
      .limit(limit);
    return (data ?? []) as DeskRoughDraft[];
  }

  async findDraftByRef(orgId: string, draftRef: string): Promise<DeskRoughDraft | null> {
    const { data } = await this.client
      .from('desk_rough_drafts')
      .select('*')
      .eq('org_id', orgId)
      .eq('draft_ref', draftRef)
      .maybeSingle();
    return (data as DeskRoughDraft) ?? null;
  }

  async markDismissed(draftId: string): Promise<void> {
    await this.client
      .from('desk_rough_drafts')
      .update({
        status: 'dismissed',
        updated_at: new Date().toISOString(),
      })
      .eq('id', draftId);
  }
}

export class RoughDraftService {
  constructor(
    private readonly deps: {
      store: RoughDraftStore;
      dispatcher: DeskLogDispatcher;
      outboundQueue: OutboundQueue;
      botReplyPrefix: string;
      logger: Logger;
      nowFn?: () => Date;
      onDraftCaptured?: (
        chatJid: string,
        draftRef: string,
        rawText: string,
        suggestedHashtag?: string | null
      ) => Promise<void>;
      onDraftPromptSent?: (waMessageId: string, chatJid: string, draftRef: string) => Promise<void>;
    }
  ) {}

  private now(): Date {
    return this.deps.nowFn ? this.deps.nowFn() : new Date();
  }

  async captureRoughDraftAndAsk(input: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
    rawText: string;
    modality?: DeskInputModality;
    completeness: LogCompletenessResult;
    extraExtracted?: Record<string, unknown>;
  }): Promise<DeskRoughDraft> {
    const { org, staff, event, rawText, completeness } = input;
    const expiresAt = new Date(this.now().getTime() + 10 * 60_000).toISOString();
    const roughLabel = completeness.roughCategory.replace(/_/g, ' ');
    const amtPart = completeness.amountInr ? ` · ${formatINR(completeness.amountInr)}` : '';
    const question =
      completeness.followupQuestion ||
      'Quick check: which category should I file this under?';

    const draft = await this.deps.store.createDraft({
      org_id: org.id,
      sender_staff_id: staff?.id ?? null,
      sender_name: staff?.display_name ?? null,
      group_jid: event.chatJid,
      source_wa_msg_id: event.waMessageId,
      raw_text: rawText,
      input_modality: input.modality ?? 'text',
      rough_category: completeness.roughCategory,
      suggested_hashtag: completeness.suggestedHashtag,
      extracted_json: {
        amount_inr: completeness.amountInr,
        party_name: completeness.partyName,
        ...(input.extraExtracted ?? {}),
      },
      missing_fields: completeness.missingFields,
      followup_question: question,
      expires_at: expiresAt,
    });

    const replyText = `${this.deps.botReplyPrefix} Saved to Drafts *${draft.draft_ref}* (Rough: ${roughLabel}${amtPart}). Quick check: ${question} Reply to this message to file it automatically.`;

    this.deps.outboundQueue.enqueue({
      orgId: org.id,
      chatJid: event.chatJid,
      text: replyText,
      quotedWaMessageId: event.waMessageId,
      onSent: async (sentId) => {
        if (sentId) {
          await this.deps.store.attachFollowupMessageId(draft.id, sentId);
          await this.deps.onDraftPromptSent?.(sentId, event.chatJid, draft.draft_ref);
        }
      },
    });

    await this.deps.onDraftCaptured?.(
      event.chatJid,
      draft.draft_ref,
      rawText,
      completeness.suggestedHashtag
    );

    return draft;
  }

  async fileOrDismissDraftByRef(input: {
    org: Organization;
    staff: StaffMember | null;
    chatJid: string;
    draftRef: string;
    hashtag: string | null;
    dismiss: boolean;
  }): Promise<boolean> {
    if (!this.deps.store.findDraftByRef) return false;
    const draft = await this.deps.store.findDraftByRef(input.org.id, input.draftRef);
    if (!draft) return false;

    if (input.dismiss) {
      await this.deps.store.markDismissed?.(draft.id);
      this.deps.outboundQueue.enqueue({
        orgId: input.org.id,
        chatJid: input.chatJid,
        text: `${this.deps.botReplyPrefix} 🗑️ Dismissed draft *${draft.draft_ref}*.`,
      });
      return true;
    }

    const routes = await this.deps.dispatcher.getActiveRoutes(input.org.id);
    const desired = (input.hashtag ?? draft.suggested_hashtag ?? '#notes').toLowerCase();
    const matchedRoute = routes.find((r) => r.hashtag.toLowerCase() === desired);
    if (!matchedRoute) return false;

    const amt =
      typeof draft.extracted_json?.amount_inr === 'number'
        ? draft.extracted_json.amount_inr
        : null;
    const party =
      typeof draft.extracted_json?.party_name === 'string'
        ? draft.extracted_json.party_name
        : null;

    const filed = await this.deps.dispatcher.dispatchEntry({
      org: input.org,
      staff: input.staff,
      route: matchedRoute,
      rawMessage: draft.raw_text,
      title: draft.raw_text.slice(0, 120),
      partyName: party,
      amountInr: amt,
      chatJid: input.chatJid,
      waMessageId: draft.source_wa_msg_id ?? draft.draft_ref,
      metadata: { from_draft_ref: draft.draft_ref, via: 'touch_menu_button' },
      silent: true,
    });

    await this.deps.store.markFiled(draft.id, filed.targetBucket, filed.refCode, {
      ...draft.extracted_json,
    });

    const amtPart = amt ? ` · ${formatINR(amt)}` : '';
    const partyPart = party ? ` · ${party}` : '';
    this.deps.outboundQueue.enqueue({
      orgId: input.org.id,
      chatJid: input.chatJid,
      text: `${this.deps.botReplyPrefix} ✅ Filed *${draft.draft_ref}* under *${matchedRoute.hashtag}* → ${matchedRoute.display_label} (${filed.refCode}${amtPart}${partyPart}).`,
    });
    return true;
  }

  async tryResolvePendingFollowup(ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
  }): Promise<boolean> {
    const { org, staff, event } = ctx;
    const text = (event.bodyText ?? '').trim();
    if (!text || text.startsWith('/')) return false;

    const draft = await this.deps.store.findPendingDraftForReply({
      orgId: org.id,
      groupJid: event.chatJid,
      senderStaffId: staff?.id ?? null,
      quotedMsgId: event.quotedWaMessageId,
      nowIso: this.now().toISOString(),
    });
    if (!draft) return false;

    const routes = await this.deps.dispatcher.getActiveRoutes(org.id);
    const merged = mergeFollowupAnswer({
      draft,
      replyText: text,
      availableRoutes: routes,
    });

    if (merged.readyToFile && merged.resolvedRoute) {
      const filed = await this.deps.dispatcher.dispatchEntry({
        org,
        staff,
        route: merged.resolvedRoute,
        rawMessage: `${draft.raw_text}\n[Reply]: ${text}`,
        title: merged.mergedFields.title,
        partyName: merged.mergedFields.party_name,
        amountInr: merged.mergedFields.amount_inr,
        chatJid: event.chatJid,
        waMessageId: event.waMessageId,
        metadata: { from_draft_ref: draft.draft_ref },
        silent: true,
      });

      await this.deps.store.markFiled(draft.id, filed.targetBucket, filed.refCode, {
        ...draft.extracted_json,
        ...merged.mergedFields,
      });

      const amt = merged.mergedFields.amount_inr
        ? ` · ${formatINR(merged.mergedFields.amount_inr)}`
        : '';
      const party = merged.mergedFields.party_name
        ? ` · ${merged.mergedFields.party_name}`
        : '';

      this.deps.outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${this.deps.botReplyPrefix} ✅ Filed *${draft.draft_ref}* under *${merged.resolvedRoute.hashtag}* → ${merged.resolvedRoute.display_label} (${filed.refCode}${amt}${party}).`,
        quotedWaMessageId: event.waMessageId,
      });
      return true;
    }

    // Max 1 follow-up enforced: never nag a second time! Move to in_drafts.
    await this.deps.store.markInDrafts(
      draft.id,
      { ...draft.extracted_json, ...merged.mergedFields },
      merged.missingFields
    );

    this.deps.outboundQueue.enqueue({
      orgId: org.id,
      chatJid: event.chatJid,
      text: `${this.deps.botReplyPrefix} 📝 Updated *${draft.draft_ref}* and kept it in Rough Drafts for quick dashboard review.`,
      quotedWaMessageId: event.waMessageId,
    });
    return true;
  }

  async tryHandleDraftsCommand(ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
  }): Promise<boolean> {
    if (!/^\/drafts\s*$/i.test((ctx.event.bodyText ?? '').trim())) return false;
    const drafts = await this.deps.store.listOpenDrafts(ctx.org.id, 5);
    if (drafts.length === 0) {
      this.deps.outboundQueue.enqueue({
        orgId: ctx.org.id,
        chatJid: ctx.event.chatJid,
        text: `${this.deps.botReplyPrefix} ✅ Zero unfiled rough drafts right now!`,
        quotedWaMessageId: ctx.event.waMessageId,
      });
      return true;
    }
    const lines = drafts.map(
      (d) =>
        `• *${d.draft_ref}* (${d.rough_category.replace(/_/g, ' ')}) — "${d.raw_text.slice(0, 50)}"`
    );
    this.deps.outboundQueue.enqueue({
      orgId: ctx.org.id,
      chatJid: ctx.event.chatJid,
      text: `${this.deps.botReplyPrefix} *Open Rough Drafts:*\n${lines.join('\n')}`,
      quotedWaMessageId: ctx.event.waMessageId,
    });
    return true;
  }
}
