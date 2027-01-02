import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type Contact,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';
import type { Logger } from 'pino';
import { computeReconnectBackoffMs } from '@rasayani/shared/prodSecurity';
import {
  QR_EXPIRY_TTL_MS,
  type GatewayConnectionState,
  type GatewayControlCommand,
} from '@rasayani/shared/liveSync';
import type { GatewayConfig } from '../config.js';
import type { SupabaseRepo } from '../db/supabase.js';
import type { WaGatewayLiveState } from '../health/heartbeat.js';
import type { PollVotePayload, SentPollResult } from '../touch/touchMenuService.js';
import { extractPhoneFromJid, type LidResolver } from './extractor.js';
import type { OutboundQueue } from './outboundQueue.js';

export interface WhatsAppClientDeps {
  config: GatewayConfig;
  repo: SupabaseRepo;
  outboundQueue: OutboundQueue;
  logger: Logger;
  onMessage: (msg: WAMessage) => Promise<void>;
  onPollVote?: (vote: PollVotePayload) => Promise<void>;
  onReaction?: (reaction: {
    chatJid: string;
    targetWaMessageId: string;
    reactionEmoji: string | null;
    senderJid: string;
    senderPhone: string | null;
  }) => Promise<void>;
  getAdminAlertJid: () => Promise<string | null>;
  onStateChange?: (state: WaGatewayLiveState) => void;
}

export class WhatsAppClient implements LidResolver {
  private socket: WASocket | null = null;
  private readonly lidCache = new Map<string, string>();
  private disconnectStartedAt: number | null = null;
  private disconnectAlertTimer: NodeJS.Timeout | null = null;
  private pendingOutageSummary: string | null = null;
  private shuttingDown = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private waConnected = false;
  private waConnecting = false;
  private connectionState: GatewayConnectionState = 'offline';
  private botPhone: string | null = null;
  private lastError: string | null = null;
  private qrCode: string | null = null;
  private qrGeneratedAt: string | null = null;
  private qrExpiresAt: string | null = null;

  constructor(private readonly deps: WhatsAppClientDeps) {}

  getConnectionState(): WaGatewayLiveState {
    return {
      connected: this.waConnected,
      connecting: this.waConnecting,
      connectionState: this.connectionState,
      botPhone: this.botPhone,
      lastError: this.lastError,
      qrCode: this.qrCode,
      qrGeneratedAt: this.qrGeneratedAt,
      qrExpiresAt: this.qrExpiresAt,
    };
  }

  private emitStateChange(): void {
    this.deps.onStateChange?.(this.getConnectionState());
  }

  private clearQrState(): void {
    this.qrCode = null;
    this.qrGeneratedAt = null;
    this.qrExpiresAt = null;
  }

  private closeCurrentSocketSilently(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      try {
        this.socket.ev.removeAllListeners('connection.update');
        this.socket.ev.removeAllListeners('messages.upsert');
        this.socket.ev.removeAllListeners('creds.update');
        this.socket.ev.removeAllListeners('contacts.upsert');
        this.socket.ev.removeAllListeners('contacts.update');
        this.socket.end(undefined);
      } catch {
        // Ignore close errors while resetting socket
      }
      this.socket = null;
    }
  }

  private wipeAuthDirectory(): void {
    const resolved = path.resolve(this.deps.config.waAuthDir);
    const rootDir = path.parse(resolved).root;
    if (!resolved || resolved === rootDir || resolved === process.cwd()) {
      this.deps.logger.error({ resolved }, 'Refusing to wipe unsafe auth directory path');
      return;
    }
    fs.rmSync(resolved, { recursive: true, force: true });
    this.deps.logger.info({ waAuthDir: resolved }, 'Cleared Baileys auth directory');
  }

  async executeControlCommand(command: GatewayControlCommand): Promise<void> {
    if (command === 'reconnect') {
      this.deps.logger.info('Remote control: reconnecting WhatsApp socket');
      this.closeCurrentSocketSilently();
      this.clearQrState();
      this.waConnected = false;
      this.waConnecting = true;
      this.connectionState = 'connecting';
      this.reconnectAttempts = 0;
      this.emitStateChange();
      await this.connect();
      return;
    }

    if (command === 'reset_session') {
      this.deps.logger.warn('Remote control: wiping auth session and requesting fresh QR');
      this.closeCurrentSocketSilently();
      this.clearQrState();
      this.waConnected = false;
      this.waConnecting = true;
      this.connectionState = 'connecting';
      this.botPhone = null;
      this.lastError = null;
      this.reconnectAttempts = 0;
      this.wipeAuthDirectory();
      this.emitStateChange();
      await this.connect();
      return;
    }

    if (command === 'logout') {
      this.deps.logger.warn('Remote control: logging out WhatsApp session');
      if (this.socket) {
        try {
          await this.socket.logout();
        } catch {
          // Proceed with local cleanup even if remote logout fails
        }
      }
      this.closeCurrentSocketSilently();
      this.clearQrState();
      this.waConnected = false;
      this.waConnecting = false;
      this.connectionState = 'logged_out';
      this.botPhone = null;
      this.lastError = 'Logged out from dashboard';
      this.wipeAuthDirectory();
      this.emitStateChange();
    }
  }

  async start(): Promise<void> {
    this.shuttingDown = false;
    await this.connect();
  }

  async stop(): Promise<void> {
    this.shuttingDown = true;
    if (this.disconnectAlertTimer) {
      clearTimeout(this.disconnectAlertTimer);
      this.disconnectAlertTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      try {
        this.socket.end(undefined);
      } catch {
        // Ignore close errors during shutdown
      }
      this.socket = null;
    }
  }

  getCachedPhoneJid(lid: string): string | undefined {
    return this.lidCache.get(lid);
  }

  async resolveLidFromDb(
    lid: string
  ): Promise<{ phone_jid: string; phone_e164: string } | null> {
    return this.deps.repo.resolveLidFromDb(lid);
  }

  async persistLidMapping(
    lid: string,
    phoneJid: string,
    phoneE164: string
  ): Promise<void> {
    this.lidCache.set(lid, phoneJid);
    await this.deps.repo.upsertLidMapping(lid, phoneJid, phoneE164);
  }

  getBotJid(): string | null {
    return this.socket?.user?.id ?? null;
  }

  async sendPoll(
    chatJid: string,
    name: string,
    values: string[],
    selectableCount = 1
  ): Promise<SentPollResult | null> {
    if (!this.socket) {
      throw new Error('WhatsApp socket is not connected');
    }
    const res = await this.socket.sendMessage(chatJid, {
      poll: {
        name,
        values,
        selectableCount,
      },
    });
    const messageId = res?.key?.id;
    const secret = res?.message?.messageContextInfo?.messageSecret;
    if (!messageId || !secret) {
      this.deps.logger.warn(
        { chatJid, hasId: Boolean(messageId), hasSecret: Boolean(secret) },
        'Sent poll missing id or messageSecret'
      );
      return null;
    }
    return {
      messageId,
      messageSecretB64: Buffer.from(secret).toString('base64'),
    };
  }

  async sendText(
    chatJid: string,
    text: string,
    quotedWaMessageId?: string
  ): Promise<string | null> {
    if (!this.socket) {
      throw new Error('WhatsApp socket is not connected');
    }
    const res = await this.socket.sendMessage(
      chatJid,
      { text },
      quotedWaMessageId
        ? {
            quoted: {
              key: { remoteJid: chatJid, id: quotedWaMessageId },
              message: { conversation: '' },
            },
          }
        : undefined
    );
    return res?.key?.id ?? null;
  }

  async sendVoiceNote(
    chatJid: string,
    audioBuffer: Buffer,
    mimetype = 'audio/ogg; codecs=opus',
    quotedWaMessageId?: string
  ): Promise<string | null> {
    if (!this.socket) {
      throw new Error('WhatsApp socket is not connected');
    }
    const res = await this.socket.sendMessage(
      chatJid,
      {
        audio: audioBuffer,
        mimetype,
        ptt: true,
      },
      quotedWaMessageId
        ? {
            quoted: {
              key: { remoteJid: chatJid, id: quotedWaMessageId },
              message: { conversation: '' },
            },
          }
        : undefined
    );
    return res?.key?.id ?? null;
  }

  private async connect(): Promise<void> {
    this.waConnecting = true;
    this.connectionState = 'connecting';
    this.emitStateChange();
    const { config, logger } = this.deps;
    const { state, saveCreds } = await useMultiFileAuthState(config.waAuthDir);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
      version,
      auth: state,
      logger: logger.child({ module: 'baileys' }) as unknown as Parameters<
        typeof makeWASocket
      >[0]['logger'],
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldIgnoreJid: (jid) =>
        Boolean(jid?.endsWith('@newsletter') || jid === 'status@broadcast'),
    });

    this.socket = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('contacts.upsert', (contacts) => {
      void this.ingestContacts(contacts);
    });
    sock.ev.on('contacts.update', (contacts) => {
      void this.ingestContacts(contacts);
    });

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        const now = Date.now();
        this.waConnected = false;
        this.waConnecting = false;
        this.connectionState = 'awaiting_qr';
        this.qrCode = qr;
        this.qrGeneratedAt = new Date(now).toISOString();
        this.qrExpiresAt = new Date(now + QR_EXPIRY_TTL_MS).toISOString();
        this.lastError = null;
        this.emitStateChange();
        logger.info('Scan the QR code below (or inside Setup → Connect WhatsApp & AI):');
        qrcode.generate(qr, { small: true });
      }

      if (connection === 'connecting') {
        this.waConnecting = true;
        if (this.connectionState !== 'awaiting_qr') {
          this.connectionState = 'connecting';
        }
        this.emitStateChange();
      }

      if (connection === 'open') {
        void this.handleConnected();
      } else if (connection === 'close') {
        const statusCode = (
          lastDisconnect?.error as { output?: { statusCode?: number } } | undefined
        )?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        this.handleDisconnected(statusCode, loggedOut);
      }
    });

    sock.ev.on('messages.upsert', (upsert) => {
      if (upsert.type !== 'notify' && upsert.type !== 'append') return;
      for (const msg of upsert.messages) {
        // Also intercept pollUpdateMessage inside messages.upsert (some WA versions emit here)
        const pollUpdate = msg.message?.pollUpdateMessage;
        if (pollUpdate?.pollCreationMessageKey?.id && pollUpdate.vote?.encPayload && pollUpdate.vote.encIv && this.deps.onPollVote) {
          const chatJid = msg.key?.remoteJid ?? pollUpdate.pollCreationMessageKey.remoteJid ?? '';
          const voterJid =
            (chatJid.endsWith('@g.us') ? msg.key?.participant : chatJid) ||
            msg.key?.participant ||
            chatJid;
          const creatorJid =
            pollUpdate.pollCreationMessageKey.participant ||
            this.socket?.user?.id ||
            '';
          void this.deps.onPollVote({
            pollMsgId: pollUpdate.pollCreationMessageKey.id,
            chatJid,
            pollCreatorJid: creatorJid,
            voterJid,
            voterPhone: extractPhoneFromJid(voterJid),
            voteTimestampMs: pollUpdate.senderTimestampMs ? Number(pollUpdate.senderTimestampMs) : undefined,
            encPayload: pollUpdate.vote.encPayload,
            encIv: pollUpdate.vote.encIv,
          }).catch((err) => {
            logger.warn({ err }, 'Error handling pollUpdateMessage in upsert');
          });
          continue;
        }

        void this.deps.onMessage(msg).catch((err) => {
          logger.error(
            { err, waMessageId: msg.key?.id },
            'Unhandled error in messages.upsert listener'
          );
        });
      }
    });

    sock.ev.on('messages.update', (updates) => {
      if (!this.deps.onPollVote) return;
      for (const upd of updates) {
        const pollUpdates = upd.update?.pollUpdates;
        if (!pollUpdates || pollUpdates.length === 0) continue;
        const chatJid = upd.key?.remoteJid ?? '';
        for (const pu of pollUpdates) {
          const pollMsgId =
            pu.pollUpdateMessageKey?.id ?? upd.key?.id ?? '';
          const rawVote = pu.vote as
            | { encPayload?: Uint8Array | null; encIv?: Uint8Array | null }
            | null
            | undefined;
          if (!pollMsgId || !rawVote?.encPayload || !rawVote.encIv) continue;
          const voterJid =
            pu.pollUpdateMessageKey?.participant ||
            upd.key?.participant ||
            chatJid;
          const creatorJid = this.socket?.user?.id ?? '';
          void this.deps.onPollVote({
            pollMsgId,
            chatJid,
            pollCreatorJid: creatorJid,
            voterJid,
            voterPhone: extractPhoneFromJid(voterJid),
            voteTimestampMs: pu.senderTimestampMs ? Number(pu.senderTimestampMs) : undefined,
            encPayload: rawVote.encPayload,
            encIv: rawVote.encIv,
          }).catch((err) => {
            logger.warn({ err }, 'Error handling pollUpdates in messages.update');
          });
        }
      }
    });

    sock.ev.on('messages.reaction', (reactions) => {
      if (!this.deps.onReaction) return;
      for (const item of reactions) {
        const chatJid = item.key?.remoteJid ?? '';
        const targetWaMessageId = item.key?.id ?? '';
        if (!chatJid || !targetWaMessageId) continue;
        const senderJid =
          item.reaction?.key?.participant ||
          item.reaction?.key?.remoteJid ||
          item.key?.participant ||
          chatJid;
        void this.deps.onReaction({
          chatJid,
          targetWaMessageId,
          reactionEmoji: item.reaction?.text ?? null,
          senderJid,
          senderPhone: extractPhoneFromJid(senderJid),
        }).catch((err) => {
          logger.warn({ err }, 'Error handling messages.reaction event');
        });
      }
    });
  }

  private async ingestContacts(contacts: Partial<Contact>[]): Promise<void> {
    for (const c of contacts) {
      const maybeLid = (c as { lid?: string }).lid;
      const jid = c.id;
      if (maybeLid && maybeLid.endsWith('@lid') && jid) {
        const phone = extractPhoneFromJid(jid);
        if (phone) {
          this.lidCache.set(maybeLid, jid);
          await this.deps.repo
            .upsertLidMapping(maybeLid, jid, phone)
            .catch(() => {});
        }
      }
    }
  }

  private async handleConnected(): Promise<void> {
    const { logger } = this.deps;
    this.waConnected = true;
    this.waConnecting = false;
    this.connectionState = 'connected';
    this.clearQrState();
    this.reconnectAttempts = 0;
    this.lastError = null;
    this.botPhone = this.socket?.user?.id?.split(':')[0]?.split('@')[0] ?? null;
    this.emitStateChange();
    logger.info('WhatsApp connection established');

    if (this.disconnectAlertTimer) {
      clearTimeout(this.disconnectAlertTimer);
      this.disconnectAlertTimer = null;
    }

    const downDurationSec =
      this.disconnectStartedAt !== null
        ? Math.round((Date.now() - this.disconnectStartedAt) / 1000)
        : 0;
    this.disconnectStartedAt = null;

    if (this.pendingOutageSummary) {
      const adminJid = await this.deps.getAdminAlertJid().catch(() => null);
      if (adminJid) {
        this.deps.outboundQueue.enqueue({
          orgId: this.deps.config.orgId,
          chatJid: adminJid,
          text: `${this.deps.config.botReplyPrefix} ⚠️ Gateway Alert: WhatsApp was disconnected for ${downDurationSec}s (>60s threshold) and has now reconnected.`,
        });
      }
      this.pendingOutageSummary = null;
    }
  }

  private handleDisconnected(statusCode: number | undefined, loggedOut: boolean): void {
    const { config, logger } = this.deps;
    this.waConnected = false;
    this.waConnecting = false;
    if (loggedOut) {
      this.clearQrState();
      this.connectionState = 'logged_out';
    } else if (this.connectionState !== 'awaiting_qr') {
      this.connectionState = 'connecting';
    }
    this.lastError = loggedOut
      ? 'WhatsApp session logged out (401)'
      : statusCode
        ? `Disconnected (code ${statusCode})`
        : 'Disconnected';
    this.emitStateChange();

    if (this.disconnectStartedAt === null) {
      this.disconnectStartedAt = Date.now();
      this.disconnectAlertTimer = setTimeout(() => {
        void this.triggerDisconnectAlert();
      }, config.disconnectAlertMs);
    }

    if (this.shuttingDown) return;

    if (loggedOut) {
      logger.error(
        { statusCode },
        'WhatsApp session logged out. Delete auth dir and re-scan QR.'
      );
      void this.triggerDisconnectAlert('WhatsApp session logged out (401)');
      return;
    }

    const delayMs = computeReconnectBackoffMs(this.reconnectAttempts);
    this.reconnectAttempts += 1;
    logger.warn(
      { statusCode, delayMs, attempt: this.reconnectAttempts },
      `WhatsApp disconnected; scheduling reconnect in ${delayMs}ms`
    );
    this.reconnectTimer = setTimeout(() => {
      void this.connect().catch((err) => {
        logger.error({ err }, 'Reconnect attempt failed');
      });
    }, delayMs);
  }

  private async triggerDisconnectAlert(customReason?: string): Promise<void> {
    const { config, logger } = this.deps;
    const elapsedSec = this.disconnectStartedAt
      ? Math.round((Date.now() - this.disconnectStartedAt) / 1000)
      : Math.round(config.disconnectAlertMs / 1000);

    const message =
      customReason ??
      `Rasayani Desk WhatsApp Gateway disconnected for ${elapsedSec}s`;

    this.pendingOutageSummary = message;
    logger.error({ elapsedSec, customReason }, `ADMIN ALERT: ${message}`);

    if (config.adminAlertWebhookUrl) {
      try {
        await fetch(config.adminAlertWebhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            orgId: config.orgId,
            alert: message,
            elapsedSec,
            timestamp: new Date().toISOString(),
          }),
        });
      } catch (err) {
        logger.error({ err }, 'Failed to deliver admin alert webhook');
      }
    }
  }
}
