"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MCP_TOOLS = void 0;
exports.handleMcpJsonRpc = handleMcpJsonRpc;
exports.MCP_TOOLS = [
    {
        name: 'search_chats',
        description: 'Search unified inbox threads and receptionist conversations by keyword or status.',
        inputSchema: {
            type: 'object',
            properties: {
                query: { type: 'string' },
                status: { type: 'string', enum: ['open', 'pending', 'resolved', 'snoozed'] },
            },
        },
    },
    {
        name: 'get_thread_messages',
        description: 'Read chronological WhatsApp messages and private internal notes for a thread ID.',
        inputSchema: {
            type: 'object',
            properties: { threadId: { type: 'string' } },
            required: ['threadId'],
        },
    },
    {
        name: 'list_open_tickets',
        description: 'List open delegated staff tickets (TK-xxxx).',
        inputSchema: {
            type: 'object',
            properties: { assignee: { type: 'string' } },
        },
    },
    {
        name: 'create_ticket',
        description: 'Create a tracked TK-xxxx ticket in staff_tasks.',
        inputSchema: {
            type: 'object',
            properties: {
                title: { type: 'string' },
                assigneeName: { type: 'string' },
                priority: { type: 'string', enum: ['low', 'normal', 'high', 'urgent'] },
            },
            required: ['title'],
        },
    },
    {
        name: 'search_ledger',
        description: 'Query confirmed or draft ledger_records by keyword, type, or status.',
        inputSchema: {
            type: 'object',
            properties: {
                query: { type: 'string' },
                recordType: { type: 'string' },
                status: { type: 'string' },
            },
        },
    },
    {
        name: 'list_reminders',
        description: 'List scheduled, snoozed, or overdue RM-xxxx reminders.',
        inputSchema: {
            type: 'object',
            properties: { status: { type: 'string' } },
        },
    },
    {
        name: 'query_knowledge_base',
        description: 'Read verified clinic_knowledge_base services, timings, policies, and FAQs.',
        inputSchema: { type: 'object', properties: {} },
    },
    {
        name: 'send_whatsapp_message',
        description: 'Enqueue a WhatsApp message via Baileys outbound queue or Meta Cloud API.',
        inputSchema: {
            type: 'object',
            properties: {
                targetJidOrPhone: { type: 'string' },
                text: { type: 'string' },
                channel: { type: 'string', enum: ['baileys', 'meta_cloud'] },
            },
            required: ['targetJidOrPhone', 'text'],
        },
    },
];
async function handleMcpJsonRpc(req, executeTool) {
    const id = req.id ?? null;
    if (req.method === 'initialize') {
        return {
            jsonrpc: '2.0',
            id,
            result: {
                protocolVersion: '2024-11-05',
                serverInfo: {
                    name: 'rasayani-desk-whatsapp-mcp',
                    version: '1.0.0',
                },
                capabilities: {
                    tools: {},
                },
            },
        };
    }
    if (req.method === 'tools/list') {
        return {
            jsonrpc: '2.0',
            id,
            result: { tools: exports.MCP_TOOLS },
        };
    }
    if (req.method === 'tools/call') {
        const toolName = String(req.params?.name ?? '');
        const args = (req.params?.arguments ?? {});
        if (!exports.MCP_TOOLS.some((t) => t.name === toolName)) {
            return {
                jsonrpc: '2.0',
                id,
                error: { code: -32601, message: `Unknown MCP tool: ${toolName}` },
            };
        }
        try {
            const data = await executeTool(toolName, args);
            return {
                jsonrpc: '2.0',
                id,
                result: {
                    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
                },
            };
        }
        catch (err) {
            return {
                jsonrpc: '2.0',
                id,
                error: {
                    code: -32000,
                    message: err instanceof Error ? err.message : String(err),
                },
            };
        }
    }
    return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${req.method}` },
    };
}
//# sourceMappingURL=mcpServer.js.map