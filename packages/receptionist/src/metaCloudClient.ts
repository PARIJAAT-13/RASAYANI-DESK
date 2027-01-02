export interface MetaCloudSendResult {
  ok: boolean;
  waMessageId: string | null;
  skipped?: boolean;
  error?: string;
}

export interface MetaInteractiveButton {
  id: string;
  title: string;
}

export interface MetaInteractiveButtonsPayload {
  bodyText: string;
  headerText?: string;
  footerText?: string;
  buttons: MetaInteractiveButton[];
}

export interface MetaCloudSender {
  sendTextMessage(toPhoneE164: string, bodyText: string): Promise<MetaCloudSendResult>;
  sendInteractiveButtons?(
    toPhoneE164: string,
    payload: MetaInteractiveButtonsPayload
  ): Promise<MetaCloudSendResult>;
}

export interface MetaCloudClientConfig {
  phoneNumberId?: string;
  accessToken?: string;
  graphApiVersion?: string;
  fetchFn?: typeof fetch;
}

const META_MAX_INTERACTIVE_BUTTONS = 3;
const META_MAX_BUTTON_TITLE_CHARS = 20;
const META_MAX_HEADER_CHARS = 60;
const META_MAX_FOOTER_CHARS = 60;
const META_MAX_BODY_CHARS = 1024;

function clampCodePoints(value: string, maxChars: number): string {
  const trimmed = value.trim();
  const codePoints = Array.from(trimmed);
  if (codePoints.length <= maxChars) return trimmed;
  return codePoints.slice(0, maxChars).join('').trimEnd();
}

/**
 * Outbound sender for the Official Meta WhatsApp Business Cloud API.
 * Gracefully degrades (no-op returning { ok: false, skipped: true }) when
 * credentials are unset in local/dev environments.
 */
export class MetaCloudClient implements MetaCloudSender {
  private readonly phoneNumberId: string;
  private readonly accessToken: string;
  private readonly graphApiVersion: string;
  private readonly fetchFn: typeof fetch;

  constructor(config: MetaCloudClientConfig = {}) {
    this.phoneNumberId = (config.phoneNumberId ?? '').trim();
    this.accessToken = (config.accessToken ?? '').trim();
    this.graphApiVersion = (config.graphApiVersion ?? 'v21.0').trim() || 'v21.0';
    this.fetchFn = config.fetchFn ?? fetch;
  }

  isConfigured(): boolean {
    return Boolean(this.phoneNumberId && this.accessToken);
  }

  private async postMessage(
    toPhoneE164: string,
    messageBody: Record<string, unknown>
  ): Promise<MetaCloudSendResult> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        waMessageId: null,
        skipped: true,
        error: 'META_WA_PHONE_NUMBER_ID or META_WA_ACCESS_TOKEN not configured',
      };
    }

    const toDigits = toPhoneE164.replace(/\D/g, '');
    if (!toDigits) {
      return {
        ok: false,
        waMessageId: null,
        error: 'Invalid recipient phone number',
      };
    }

    const url = `https://graph.facebook.com/${this.graphApiVersion}/${encodeURIComponent(this.phoneNumberId)}/messages`;

    try {
      const response = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: toDigits,
          ...messageBody,
        }),
      });

      const raw = (await response.json().catch(() => ({}))) as {
        messages?: Array<{ id?: string }>;
        error?: { message?: string };
      };

      if (!response.ok) {
        return {
          ok: false,
          waMessageId: null,
          error:
            raw.error?.message ??
            `Meta Graph API responded with HTTP ${response.status}`,
        };
      }

      const waMessageId = raw.messages?.[0]?.id ?? null;
      return { ok: true, waMessageId };
    } catch (err) {
      return {
        ok: false,
        waMessageId: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async sendTextMessage(
    toPhoneE164: string,
    bodyText: string
  ): Promise<MetaCloudSendResult> {
    return this.postMessage(toPhoneE164, {
      type: 'text',
      text: {
        preview_url: false,
        body: bodyText,
      },
    });
  }

  /**
   * Sends Official Meta Cloud API reply buttons (max 3 buttons, max 20-char titles).
   */
  async sendInteractiveButtons(
    toPhoneE164: string,
    payload: MetaInteractiveButtonsPayload
  ): Promise<MetaCloudSendResult> {
    const validButtons = payload.buttons
      .map((btn) => ({
        id: btn.id.trim(),
        title: clampCodePoints(btn.title, META_MAX_BUTTON_TITLE_CHARS),
      }))
      .filter((btn) => btn.id.length > 0 && btn.title.length > 0)
      .slice(0, META_MAX_INTERACTIVE_BUTTONS);

    if (validButtons.length === 0) {
      return {
        ok: false,
        waMessageId: null,
        error: 'At least one interactive button is required',
      };
    }

    const interactive: {
      type: 'button';
      header?: { type: 'text'; text: string };
      body: { text: string };
      footer?: { text: string };
      action: {
        buttons: Array<{
          type: 'reply';
          reply: { id: string; title: string };
        }>;
      };
    } = {
      type: 'button',
      body: { text: clampCodePoints(payload.bodyText, META_MAX_BODY_CHARS) },
      action: {
        buttons: validButtons.map((btn) => ({
          type: 'reply',
          reply: {
            id: btn.id,
            title: btn.title,
          },
        })),
      },
    };

    if (payload.headerText?.trim()) {
      interactive.header = {
        type: 'text',
        text: clampCodePoints(payload.headerText, META_MAX_HEADER_CHARS),
      };
    }

    if (payload.footerText?.trim()) {
      interactive.footer = {
        text: clampCodePoints(payload.footerText, META_MAX_FOOTER_CHARS),
      };
    }

    return this.postMessage(toPhoneE164, {
      type: 'interactive',
      interactive,
    });
  }
}
