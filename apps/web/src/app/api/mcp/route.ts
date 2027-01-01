import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import {
  MCP_TOOLS,
  handleMcpJsonRpc,
  type JsonRpcRequest,
} from '@rasayani/shared/mcpServer';
import { getMetaCloudClientAsync } from '@/lib/receptionist';
import {
  getClientIp,
  rateLimitExceededResponse,
  sharedRateLimiter,
} from '@/lib/rateLimit';
import {
  createServerSupabaseClient,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

async function authenticateBearerApiKey(request: Request): Promise<string | null> {
  const auth = request.headers.get('authorization') ?? '';
  if (!auth.toLowerCase().startsWith('bearer ')) return null;
  const token = auth.slice(7).trim();
  if (!token) return null;

  const keyHash = crypto.createHash('sha256').update(token, 'utf8').digest('hex');
  const supabase = createServerSupabaseClient();
  const { data } = await supabase
    .from('api_keys')
    .select('id, org_id, is_active')
    .eq('key_hash', keyHash)
    .eq('is_active', true)
    .maybeSingle();

  if (!data?.org_id) return null;

  await supabase
    .from('api_keys')
    .update({ last_used_at: new Date().toISOString() })
    .eq('id', data.id);

  return String(data.org_id);
}

/**
 * MCP discovery endpoint & copy-paste client config snippet (zero secrets exposed).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const endpointUrl = `${url.origin}/api/mcp`;

  return NextResponse.json(
    {
      server: 'rasayani-desk-whatsapp-mcp',
      protocolVersion: '2024-11-05',
      endpoint: endpointUrl,
      auth: 'Authorization: Bearer <API_KEY_FROM_DEVELOPER_TAB>',
      tools: MCP_TOOLS,
      claudeDesktopConfig: {
        mcpServers: {
          'rasayani-whatsapp': {
            url: endpointUrl,
            headers: {
              Authorization: 'Bearer YOUR_RASAYANI_API_KEY',
            },
          },
        },
      },
    },
    { status: 200 }
  );
}

/**
 * MCP JSON-RPC 2.0 server endpoint authenticated via SHA-256 Bearer api_keys.
 */
export async function POST(request: Request) {
  const rl = sharedRateLimiter.check(`mcp:${getClientIp(request)}`, 60, 60_000);
  if (!rl.allowed) return rateLimitExceededResponse(rl.retryAfterSec);

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Supabase not configured' } },
      { status: 503 }
    );
  }

  const orgId = await authenticateBearerApiKey(request);
  if (!orgId) {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized: valid Bearer API key required' } },
      { status: 401 }
    );
  }

  let body: JsonRpcRequest;
  try {
    body = (await request.json()) as JsonRpcRequest;
  } catch {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
      { status: 400 }
    );
  }

  const supabase = createServerSupabaseClient();
  const response = await handleMcpJsonRpc(body, async (toolName, args) => {
    await supabase.from('audit_logs').insert({
      org_id: orgId,
      record_id: null,
      action: 'mcp_tool_called',
      actor_type: 'web_user',
      actor_identifier: 'mcp_client',
      new_state: { tool: toolName },
      reason: `MCP tool call: ${toolName}`,
    });

    switch (toolName) {
      case 'search_chats': {
        let q = supabase.from('inbox_threads').select('*').eq('org_id', orgId).limit(20);
        if (typeof args.status === 'string') q = q.eq('status', args.status);
        if (typeof args.query === 'string' && args.query.trim()) {
          q = q.ilike('display_title', `%${args.query.trim()}%`);
        }
        const { data } = await q;
        return { threads: data ?? [] };
      }
      case 'get_thread_messages': {
        const threadId = String(args.threadId ?? '');
        const [{ data: thread }, { data: notes }] = await Promise.all([
          supabase.from('inbox_threads').select('*').eq('org_id', orgId).eq('id', threadId).maybeSingle(),
          supabase.from('inbox_internal_notes').select('*').eq('org_id', orgId).eq('thread_id', threadId),
        ]);
        return { thread, internalNotes: notes ?? [] };
      }
      case 'list_open_tickets': {
        let q = supabase
          .from('staff_tasks')
          .select('*')
          .eq('org_id', orgId)
          .in('status', ['open', 'in_progress'])
          .limit(30);
        if (typeof args.assignee === 'string' && args.assignee.trim()) {
          q = q.ilike('assignee_name', `%${args.assignee.trim()}%`);
        }
        const { data } = await q;
        return { tickets: data ?? [] };
      }
      case 'create_ticket': {
        const { data, error } = await supabase
          .from('staff_tasks')
          .insert({
            org_id: orgId,
            title: String(args.title ?? 'MCP Ticket'),
            assignee_name: String(args.assigneeName ?? 'Front Desk'),
            priority: String(args.priority ?? 'normal'),
            status: 'open',
          })
          .select('*')
          .single();
        if (error) throw new Error(error.message);
        return { ticket: data };
      }
      case 'search_ledger': {
        let q = supabase
          .from('ledger_records')
          .select('id, short_code, record_type, status, amount_inr, party_name, description, created_at')
          .eq('org_id', orgId)
          .neq('status', 'void')
          .order('created_at', { ascending: false })
          .limit(25);
        if (typeof args.recordType === 'string') q = q.eq('record_type', args.recordType);
        if (typeof args.status === 'string') q = q.eq('status', args.status);
        if (typeof args.query === 'string' && args.query.trim()) {
          q = q.ilike('description', `%${args.query.trim()}%`);
        }
        const { data } = await q;
        return { records: data ?? [] };
      }
      case 'list_reminders': {
        let q = supabase
          .from('reminders')
          .select('id, short_code, reminder_type, title, due_at, priority, status')
          .eq('org_id', orgId)
          .order('due_at', { ascending: true })
          .limit(25);
        if (typeof args.status === 'string') q = q.eq('status', args.status);
        const { data } = await q;
        return { reminders: data ?? [] };
      }
      case 'query_knowledge_base': {
        const { data } = await supabase
          .from('clinic_knowledge_base')
          .select('*')
          .eq('org_id', orgId)
          .maybeSingle();
        return { knowledgeBase: data ?? null };
      }
      case 'send_whatsapp_message': {
        const target = String(args.targetJidOrPhone ?? '').trim();
        const text = String(args.text ?? '').trim();
        const channel = String(args.channel ?? 'baileys');

        if (channel === 'meta_cloud') {
          const metaClient = await getMetaCloudClientAsync(orgId);
          const sendRes = await metaClient.sendTextMessage(target, text);
          return { ok: sendRes.ok, waMessageId: sendRes.waMessageId, skipped: sendRes.skipped };
        }

        await supabase.from('outbound_api_requests').insert({
          org_id: orgId,
          target_group_jid: target,
          message_text: text,
          status: 'queued',
        });
        return { ok: true, status: 'queued' };
      }
      default:
        throw new Error(`Unsupported tool: ${toolName}`);
    }
  });

  return NextResponse.json(response, { status: 200 });
}
