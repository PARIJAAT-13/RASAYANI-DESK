import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type {
  BroadcastCampaign,
  BroadcastRecipient,
  InboxThread,
} from '@rasayani/shared/types';
import {
  BroadcastWorker,
  type BroadcastWorkerStore,
} from '../broadcast/broadcastWorker.js';
import { InboxSync, type InboxSyncStore } from '../inbox/inboxSync.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import { OutboundQueue } from '../whatsapp/outboundQueue.js';

const silentLogger = pino({ level: 'silent' });
const ORG_ID = 'org_rasayani_hyd';

function makeDmEvent(text: string, phone = '919876543210'): ExtractedWhatsAppEvent {
  return {
    waMessageId: `WA-${Math.random().toString(36).slice(2, 8)}`,
    chatJid: `${phone}@s.whatsapp.net`,
    senderJid: `${phone}@s.whatsapp.net`,
    senderPhone: phone,
    isGroup: false,
    fromMe: false,
    messageType: 'text',
    bodyText: text,
    quotedWaMessageId: null,
    quotedText: null,
    reactionEmoji: null,
    targetWaMessageId: null,
    rawPayload: {},
  };
}

describe('Update 7 — InboxSync (Auto-Route + STOP Opt-Out)', () => {
  it('auto-assigns unassigned inbound threads round-robin and flags STOP opt-outs', async () => {
    const threads: InboxThread[] = [];
    const optedOutPhones: string[] = [];

    const store: InboxSyncStore = {
      async getThreadByChat(_org, channel, chatId) {
        return threads.find((t) => t.channel === channel && t.external_chat_id === chatId) ?? null;
      },
      async upsertThread(input) {
        const existing = threads.find((t) => t.external_chat_id === input.external_chat_id);
        const row: InboxThread = {
          id: existing?.id ?? `th-${threads.length + 1}`,
          ...input,
          linked_conversation_id: null,
          status: 'open',
          labels: [],
          first_response_at: null,
          first_response_seconds: null,
          resolved_at: null,
          created_at: new Date().toISOString(),
          updated_at: input.last_inbound_at,
        };
        if (existing) Object.assign(existing, row);
        else threads.push(row);
        return row;
      },
      async listAgents() {
        return [
          { id: 'a1', display_name: 'Priya', role: 'staff', is_active: true, is_online: true, shift_start_ist: '09:00', shift_end_ist: '20:00', allowed_labels: [] },
          { id: 'a2', display_name: 'Anil', role: 'staff', is_active: true, is_online: true, shift_start_ist: '09:00', shift_end_ist: '20:00', allowed_labels: [] },
        ];
      },
      async markContactOptedOut(_org, phone) {
        optedOutPhones.push(phone);
      },
    };

    const sync = new InboxSync(
      store,
      silentLogger,
      () => new Date('2026-12-30T06:00:00.000Z') // 11:30 IST
    );

    const r1 = await sync.syncInboundMessage(ORG_ID, makeDmEvent('Hi clinic!', '919111111111'));
    const r2 = await sync.syncInboundMessage(ORG_ID, makeDmEvent('STOP', '919222222222'));

    expect(r1.assignedStaffId).toBe('a1');
    expect(r2.assignedStaffId).toBe('a2');
    expect(r2.optedOut).toBe(true);
    expect(optedOutPhones).toEqual(['919222222222']);
  });
});

describe('Update 7 — BroadcastWorker (Quiet Hours, Daily Cap, Opt-Out Skip)', () => {
  it('defers sends during quiet hours (23:00 IST)', async () => {
    const campaign: BroadcastCampaign = {
      id: 'camp-q',
      org_id: ORG_ID,
      name: 'Quiet Test',
      channel: 'meta_cloud',
      segment_tag: 'all',
      message_template: 'Hello {first_name}',
      status: 'running',
      daily_cap: 10,
      min_jitter_ms: 0,
      max_jitter_ms: 0,
      respect_quiet_hours: true,
      total_recipients: 1,
      sent_count: 0,
      failed_count: 0,
      opted_out_skipped: 0,
      scheduled_at: null,
      started_at: null,
      completed_at: null,
      created_at: '2026-12-30T00:00:00.000Z',
    };

    const store: BroadcastWorkerStore = {
      getRunningCampaigns: async () => [campaign],
      getQueuedRecipients: vi.fn(),
      isContactOptedOut: vi.fn(),
      countSentToday: vi.fn(),
      markRecipientStatus: vi.fn(),
      updateCampaignCounters: vi.fn(),
      hasQueuedRecipients: async () => true,
    };

    const outboundQueue = new OutboundQueue({
      minJitterMs: 0,
      maxJitterMs: 0,
      sleepFn: async () => {},
      sendFn: async () => 'OK',
      logger: silentLogger,
    });

    const worker = new BroadcastWorker({
      store,
      outboundQueue,
      orgId: ORG_ID,
      logger: silentLogger,
      nowFn: () => new Date('2026-12-30T17:30:00.000Z'), // 23:00 IST
    });

    const res = await worker.tick();
    expect(res.deferredQuietHours).toBe(true);
    expect(res.sent).toBe(0);
    expect(store.getQueuedRecipients).not.toHaveBeenCalled();
  });

  it('enforces daily_cap, skips opted_out_broadcast recipients, and completes campaign', async () => {
    const campaign: BroadcastCampaign = {
      id: 'camp-1',
      org_id: ORG_ID,
      name: 'Wellness Check',
      channel: 'meta_cloud',
      segment_tag: 'existing_patient',
      message_template: 'Hi {first_name}!',
      status: 'running',
      daily_cap: 2,
      min_jitter_ms: 0,
      max_jitter_ms: 0,
      respect_quiet_hours: true,
      total_recipients: 2,
      sent_count: 0,
      failed_count: 0,
      opted_out_skipped: 0,
      scheduled_at: null,
      started_at: null,
      completed_at: null,
      created_at: '2026-12-30T00:00:00.000Z',
    };

    const recipients: BroadcastRecipient[] = [
      {
        id: 'r1',
        campaign_id: 'camp-1',
        org_id: ORG_ID,
        phone_e164: '+919111111111',
        first_name: 'Asha',
        rendered_message: 'Hi Asha!\n\nReply STOP to opt out.',
        status: 'queued',
        error_message: null,
        sent_at: null,
        created_at: '2026-12-30T00:00:00.000Z',
      },
      {
        id: 'r2',
        campaign_id: 'camp-1',
        org_id: ORG_ID,
        phone_e164: '+919222222222',
        first_name: 'Bala',
        rendered_message: 'Hi Bala!\n\nReply STOP to opt out.',
        status: 'queued',
        error_message: null,
        sent_at: null,
        created_at: '2026-12-30T00:00:00.000Z',
      },
    ];

    const sendMetaFn = vi.fn().mockResolvedValue({ ok: true });
    const store: BroadcastWorkerStore = {
      getRunningCampaigns: async () => [campaign],
      getQueuedRecipients: async () => recipients.filter((r) => r.status === 'queued'),
      isContactOptedOut: async (_org, phone) => phone === '+919222222222',
      countSentToday: async () => 0,
      markRecipientStatus: async (id, status) => {
        const rec = recipients.find((r) => r.id === id);
        if (rec) rec.status = status;
      },
      updateCampaignCounters: async (_id, patch) => {
        Object.assign(campaign, patch);
      },
      hasQueuedRecipients: async () => recipients.some((r) => r.status === 'queued'),
    };

    const outboundQueue = new OutboundQueue({
      minJitterMs: 0,
      maxJitterMs: 0,
      sleepFn: async () => {},
      sendFn: async () => 'OK',
      logger: silentLogger,
    });

    const worker = new BroadcastWorker({
      store,
      outboundQueue,
      orgId: ORG_ID,
      logger: silentLogger,
      nowFn: () => new Date('2026-12-30T06:00:00.000Z'), // 11:30 IST
      sendMetaFn,
    });

    const res = await worker.tick();
    expect(res).toEqual({
      sent: 1,
      skippedOptOut: 1,
      failed: 0,
      deferredQuietHours: false,
    });
    expect(sendMetaFn).toHaveBeenCalledTimes(1);
    expect(campaign.status).toBe('completed');
    expect(campaign.sent_count).toBe(1);
    expect(campaign.opted_out_skipped).toBe(1);
  });
});

describe('Update 7 — MCP Server & Private Notes Invariant', () => {
  it('supports MCP JSON-RPC 2.0 initialize, tools/list (8 tools), and tools/call', async () => {
    const { handleMcpJsonRpc, MCP_TOOLS } = await import(
      '@rasayani/shared/mcpServer'
    );

    const init = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      async () => ({})
    );
    expect((init.result as { protocolVersion: string }).protocolVersion).toBe('2024-11-05');

    const list = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      async () => ({})
    );
    expect((list.result as { tools: unknown[] }).tools).toHaveLength(8);
    expect(MCP_TOOLS.map((t) => t.name)).toContain('send_whatsapp_message');

    const call = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_open_tickets', arguments: {} } },
      async (name) => ({ tool: name, tickets: [] })
    );
    expect(call.error).toBeUndefined();
    expect(JSON.stringify(call.result)).toContain('list_open_tickets');

    const unknown = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nonexistent_tool' } },
      async () => ({})
    );
    expect(unknown.error?.code).toBe(-32601);
  });

  it('keeps Private Internal Notes strictly out of outbound WhatsApp queues', async () => {
    // Structural check on apps/web/src/app/api/inbox/[threadId]/action/route.ts
    const fs = await import('node:fs');
    const path = await import('node:path');
    const routeSrc = fs.readFileSync(
      path.resolve(process.cwd(), '../web/src/app/api/inbox/[threadId]/action/route.ts'),
      'utf8'
    );
    const addNoteBlock = routeSrc.split("if (body.action === 'add_note')")[1]?.split("if (body.action === 'reply')")[0] ?? '';
    expect(addNoteBlock).toContain('inbox_internal_notes');
    expect(addNoteBlock).not.toContain('outbound_api_requests');
    expect(addNoteBlock).not.toContain('sendTextMessage');
    expect(addNoteBlock).toContain('sentToWhatsApp: false');
  });
});
