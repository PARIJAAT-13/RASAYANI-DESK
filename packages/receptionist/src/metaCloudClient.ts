export interface MetaCloudSendResult {
  ok: boolean;
  waMessageId: string | null;
  skipped?: boolean;
  error?: string;
}

export interface MetaCloudSender {
  sendTextMessage(toPhoneE164: string, bodyText: string): Promise<MetaCloudSendResult>;
}

export interface MetaCloudClientConfig {
  phoneNumberId?: string;
  accessToken?: string;
  graphApiVersion?: string;
  fetchFn?: typeof fetch;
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

  async sendTextMessage(
    toPhoneE164: string,
    bodyText: string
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
          type: 'text',
          text: {
            preview_url: false,
            body: bodyText,
          },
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
}
