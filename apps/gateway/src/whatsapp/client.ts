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
import type { GatewayConfig } from '../config.js';
import type { SupabaseRepo } from '../db/supabase.js';
import { extractPhoneFromJid, type LidResolver } from './extractor.js';
import type { OutboundQueue } from './outboundQueue.js';

export interface WhatsAppClientDeps {
  config: GatewayConfig;
  repo: SupabaseRepo;
  outboundQueue: OutboundQueue;
  logger: Logger;
  onMessage: (msg: WAMessage) => Promise<void>;
  getAdminAlertJid: () => Promise<string | null>;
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
  private botPhone: string | null = null;
  private lastError: string | null = null;

  constructor(private readonly deps: WhatsAppClientDeps) {}

  getConnectionState() {
    return {
      connected: this.waConnected,
      connecting: this.waConnecting,
      botPhone: this.botPhone,
      lastError: this.lastError,
    };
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
        logger.info('Scan the QR code below with Rasayani Clinic WhatsApp:');
        qrcode.generate(qr, { small: true });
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
        void this.deps.onMessage(msg).catch((err) => {
          logger.error(
            { err, waMessageId: msg.key?.id },
            'Unhandled error in messages.upsert listener'
          );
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
    this.reconnectAttempts = 0;
    this.lastError = null;
    this.botPhone = this.socket?.user?.id?.split(':')[0]?.split('@')[0] ?? null;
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
    this.lastError = loggedOut
      ? 'WhatsApp session logged out (401)'
      : statusCode
        ? `Disconnected (code ${statusCode})`
        : 'Disconnected';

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
