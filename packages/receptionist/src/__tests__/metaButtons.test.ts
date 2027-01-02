import { describe, expect, it, vi } from 'vitest';
import { MetaCloudClient, type MetaCloudSender } from '../metaCloudClient.js';

describe('Update 17 — MetaCloudClient Interactive Buttons', () => {
  it('gracefully skips when credentials are not configured', async () => {
    const client = new MetaCloudClient({});
    const res = await client.sendInteractiveButtons('+91 98765 43210', {
      bodyText: 'Choose an action',
      buttons: [{ id: 'btn:cat:queue', title: 'Queue' }],
    });
    expect(res).toEqual({
      ok: false,
      waMessageId: null,
      skipped: true,
      error: 'META_WA_PHONE_NUMBER_ID or META_WA_ACCESS_TOKEN not configured',
    });
  });

  it('sends valid Meta Cloud API interactive button payload clamped to 3 buttons and 20 chars', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ messages: [{ id: 'wamid.HBgM123' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const client = new MetaCloudClient({
      phoneNumberId: '1234567890',
      accessToken: 'test-token',
      graphApiVersion: 'v21.0',
      fetchFn: mockFetch,
    });

    const res = await client.sendInteractiveButtons('+91-98765-43210', {
      headerText: 'Rasayani Desk',
      bodyText: 'Tap an option below:',
      footerText: 'Zero typing needed',
      buttons: [
        { id: 'btn:1', title: '➕ Very Long Button Title That Exceeds Limit' },
        { id: 'btn:2', title: '💰 Money & Bills' },
        { id: 'btn:3', title: '📋 Notes' },
        { id: 'btn:4', title: 'Should Be Dropped' },
      ],
    });

    expect(res).toEqual({ ok: true, waMessageId: 'wamid.HBgM123' });
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v21.0/1234567890/messages');
    const parsed = JSON.parse(String(init?.body)) as {
      messaging_product: string;
      to: string;
      type: string;
      interactive: {
        type: string;
        header?: { type: string; text: string };
        body: { text: string };
        footer?: { text: string };
        action: {
          buttons: Array<{ type: string; reply: { id: string; title: string } }>;
        };
      };
    };

    expect(parsed.messaging_product).toBe('whatsapp');
    expect(parsed.to).toBe('919876543210');
    expect(parsed.type).toBe('interactive');
    expect(parsed.interactive.type).toBe('button');
    expect(parsed.interactive.header).toEqual({ type: 'text', text: 'Rasayani Desk' });
    expect(parsed.interactive.body).toEqual({ text: 'Tap an option below:' });
    expect(parsed.interactive.footer).toEqual({ text: 'Zero typing needed' });
    expect(parsed.interactive.action.buttons).toHaveLength(3);

    const firstTitle = parsed.interactive.action.buttons[0].reply.title;
    expect(Array.from(firstTitle).length).toBeLessThanOrEqual(20);
    expect(parsed.interactive.action.buttons[0].type).toBe('reply');
    expect(parsed.interactive.action.buttons[0].reply.id).toBe('btn:1');
    expect(parsed.interactive.action.buttons[2].reply.id).toBe('btn:3');
  });

  it('omits optional header and footer when absent and handles empty buttons safely', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ messages: [{ id: 'wamid.OK' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const client = new MetaCloudClient({
      phoneNumberId: '123',
      accessToken: 'tok',
      fetchFn: mockFetch,
    });

    const emptyRes = await client.sendInteractiveButtons('+919876543210', {
      bodyText: 'Oops',
      buttons: [],
    });
    expect(emptyRes.ok).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();

    await client.sendInteractiveButtons('+919876543210', {
      bodyText: 'Choose one:',
      buttons: [{ id: 'btn:nav:home', title: '🏠 Home' }],
    });
    const parsed = JSON.parse(String(mockFetch.mock.calls[0][1]?.body)) as {
      interactive: Record<string, unknown>;
    };
    expect(parsed.interactive.header).toBeUndefined();
    expect(parsed.interactive.footer).toBeUndefined();
  });

  it('surfaces Graph API errors cleanly without throwing', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'Invalid parameter' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const client = new MetaCloudClient({
      phoneNumberId: '123',
      accessToken: 'tok',
      fetchFn: mockFetch,
    });
    const res = await client.sendInteractiveButtons('+919876543210', {
      bodyText: 'Test',
      buttons: [{ id: 'btn:1', title: 'One' }],
    });
    expect(res).toEqual({
      ok: false,
      waMessageId: null,
      error: 'Invalid parameter',
    });
  });

  it('keeps MetaCloudSender interface compatible with sendTextMessage-only mocks', async () => {
    const legacyMock: MetaCloudSender = {
      async sendTextMessage(_to, _body) {
        return { ok: true, waMessageId: 'wamid.legacy' };
      },
    };
    const res = await legacyMock.sendTextMessage('+919876543210', 'Hi');
    expect(res.ok).toBe(true);
    expect(legacyMock.sendInteractiveButtons).toBeUndefined();
  });
});
