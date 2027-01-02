'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { OrganizationModules } from '@rasayani/shared/types';
import type { SelfCheckSeverity } from '@rasayani/shared/uxHelpers';
import {
  Activity,
  BarChart3,
  Bot,
  Copy,
  KeyRound,
  RefreshCw,
  Shield,
  ShieldCheck,
  Users,
} from 'lucide-react';
import ConnectionsPanel from '../ConnectionsPanel';
import WhatsAppQrCard from './WhatsAppQrCard';
import SystemHealthCard from '../ui/SystemHealthCard';
import {
  EmptyState,
  SectionHeader,
  StatusBadge,
  SubTabBar,
} from '../ui/Primitives';
import { useToast } from '../ui/ToastProvider';
import { useUiMode } from '../ui/UiModeProvider';
import { logAndFormatError } from '@/lib/friendlyError';

export type SettingsSubTab =
  | 'health'
  | 'connections'
  | 'team'
  | 'reports'
  | 'advanced';

interface StaffRow {
  id: string;
  display_name: string;
  role: string;
  is_online: boolean;
  shift_start_ist: string;
  shift_end_ist: string;
  allowed_labels: string[];
  last_seen_at?: string | null;
}

interface McpDiscovery {
  endpoint: string;
  tools: Array<{ name: string; description: string }>;
  claudeDesktopConfig: Record<string, unknown>;
}

interface SettingsHubProps {
  initialSubTab?: SettingsSubTab;
  orgName: string;
  modules: OrganizationModules;
  togglingModule: string | null;
  onToggleModule: (
    key:
      | 'ai_brain'
      | 'ai_receptionist'
      | 'digests'
      | 'cross_group'
      | 'erp_bus'
      | 'reminders'
      | 'super_assistant'
  ) => Promise<void>;
  onConnectedCountChange: (connected: number, total: number) => void;
  onHealthStatusChange?: (status: SelfCheckSeverity, headline: string) => void;
  reportsSlot?: React.ReactNode;
  dlqIssueCount: number;
  lowStockCount: number;
  reviewQueueCount: number;
  activeWebhooksCount: number;
}

const MODULE_META: Array<{
  key:
    | 'ai_brain'
    | 'ai_receptionist'
    | 'digests'
    | 'cross_group'
    | 'reminders'
    | 'super_assistant'
    | 'erp_bus';
  title: string;
  desc: string;
}> = [
  {
    key: 'ai_brain',
    title: 'Smart Hinglish & Voice Reader',
    desc: 'Reads free-form text, short voice notes, and payment screenshots.',
  },
  {
    key: 'digests',
    title: 'Daily Summaries & Recall',
    desc: 'Morning roster, dues recall, and 9 PM owner summary.',
  },
  {
    key: 'cross_group',
    title: 'Team Alerts & Stock Deduction',
    desc: 'Therapy checklists, auto stock updates, and waiting alerts.',
  },
  {
    key: 'ai_receptionist',
    title: 'Patient AI Receptionist',
    desc: 'Answers patient WhatsApp questions and collects booking requests.',
  },
  {
    key: 'reminders',
    title: 'Reminders & Voice Notes',
    desc: 'Scheduled India-time alerts, quiet hours, and repeat follow-ups.',
  },
  {
    key: 'super_assistant',
    title: 'Clinic Tools (25 Tasks)',
    desc: 'Notes, checklists, bills, attendance, leave requests, and guides.',
  },
  {
    key: 'erp_bus',
    title: 'Developer & Accounting Links (ERP)',
    desc: 'API keys, external links, CSV and Tally XML exports.',
  },
];

export default function SettingsHub({
  initialSubTab = 'health',
  orgName,
  modules,
  togglingModule,
  onToggleModule,
  onConnectedCountChange,
  onHealthStatusChange,
  reportsSlot,
  dlqIssueCount,
  lowStockCount,
  reviewQueueCount,
  activeWebhooksCount,
}: SettingsHubProps) {
  const { pushToast } = useToast();
  const { isAdmin, toggleMode } = useUiMode();
  const [subTab, setSubTab] = useState<SettingsSubTab>(initialSubTab);

  // Team
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [staffLoading, setStaffLoading] = useState(false);

  // MCP Discovery (Admin Mode)
  const [mcpInfo, setMcpInfo] = useState<McpDiscovery | null>(null);
  const [mcpLoading, setMcpLoading] = useState(false);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  // Keep Simple Mode out of Admin-only tabs when toggled off
  useEffect(() => {
    if (!isAdmin && (subTab === 'reports' || subTab === 'advanced')) {
      setSubTab('health');
    }
  }, [isAdmin, subTab]);

  const loadStaff = useCallback(async () => {
    setStaffLoading(true);
    try {
      const res = await fetch('/api/inbox?status=all', { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as { staff?: StaffRow[] };
      setStaff(json.staff ?? []);
    } catch (err) {
      pushToast(logAndFormatError('load-team', err), 'error');
    } finally {
      setStaffLoading(false);
    }
  }, [pushToast]);

  const loadMcp = useCallback(async () => {
    setMcpLoading(true);
    try {
      const res = await fetch('/api/mcp', { cache: 'no-store' });
      if (!res.ok) return;
      setMcpInfo((await res.json()) as McpDiscovery);
    } catch (err) {
      pushToast(logAndFormatError('load-mcp', err), 'error');
    } finally {
      setMcpLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    if (subTab === 'team') void loadStaff();
    if (subTab === 'advanced' && isAdmin) void loadMcp();
  }, [subTab, isAdmin, loadStaff, loadMcp]);

  const toggleStaffOnline = async (agent: StaffRow) => {
    try {
      const res = await fetch(`/api/inbox/staff/${agent.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_online: !agent.is_online }),
      });
      if (!res.ok) {
        pushToast(logAndFormatError('toggle-shift', 'Could not update shift status.'), 'error');
        return;
      }
      pushToast(
        `${agent.display_name} is now ${!agent.is_online ? 'Online' : 'Offline'}.`,
        'success'
      );
      await loadStaff();
    } catch (err) {
      pushToast(logAndFormatError('toggle-shift', err), 'error');
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-7xl space-y-5">
        <SectionHeader
          title="Setup"
          subtitle="Check that everything is working, connect WhatsApp and AI, and manage your clinic team."
          actions={
            <button
              type="button"
              onClick={toggleMode}
              className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                isAdmin
                  ? 'border-[#D4A74A] bg-[#FFFBEB] text-[#92400E] hover:bg-[#FEF3C7]'
                  : 'border-[#D1DDD8] bg-white text-[#0F3D33] hover:bg-[#EDF7F2]'
              }`}
            >
              <Shield className="h-3.5 w-3.5" />
              {isAdmin ? 'Admin / Developer Mode: ON' : 'Switch to Admin / Developer Mode'}
            </button>
          }
        />

        <SubTabBar<SettingsSubTab>
          active={subTab}
          onChange={setSubTab}
          items={[
            {
              id: 'health',
              label: 'Check System Health',
              icon: <ShieldCheck className="h-3.5 w-3.5" />,
            },
            {
              id: 'connections',
              label: 'Connect WhatsApp & AI',
              icon: <KeyRound className="h-3.5 w-3.5" />,
            },
            {
              id: 'team',
              label: 'Team',
              icon: <Users className="h-3.5 w-3.5" />,
            },
            ...(isAdmin
              ? [
                  {
                    id: 'reports' as const,
                    label: 'Summary & Broadcasts',
                    icon: <BarChart3 className="h-3.5 w-3.5" />,
                  },
                  {
                    id: 'advanced' as const,
                    label: 'Advanced',
                    icon: <Activity className="h-3.5 w-3.5" />,
                    badge: dlqIssueCount,
                    badgeTone: 'rose' as const,
                  },
                ]
              : []),
          ]}
        />

        {subTab === 'health' && (
          <SystemHealthCard
            onStatusChange={onHealthStatusChange}
            onOpenConnections={() => setSubTab('connections')}
          />
        )}

        {subTab === 'connections' && (
          <div className="space-y-5">
            <WhatsAppQrCard />
            <ConnectionsPanel onConnectedCountChange={onConnectedCountChange} />
          </div>
        )}

        {subTab === 'team' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between rounded-2xl border border-[#E6ECE9] bg-white p-5">
              <div>
                <h3 className="text-base font-bold text-[#0F1F1B]">
                  Clinic Team &amp; Shifts
                </h3>
                <p className="text-sm text-[#5B6E68]">
                  Mark who is on duty so new patient messages go to the right person.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadStaff()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6ECE9] px-3.5 py-2 text-xs font-semibold text-[#5B6E68] hover:bg-[#F2F6F4]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${staffLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            {staff.length === 0 ? (
              <EmptyState
                icon={<Users className="h-5 w-5" />}
                title="No team members loaded yet"
                description="Run Check System Health to make sure the clinic database tables are set up."
              />
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {staff.map((agent) => (
                  <div
                    key={agent.id}
                    className="flex items-center justify-between gap-3 rounded-2xl border border-[#E6ECE9] bg-white p-4"
                  >
                    <div>
                      <div className="text-sm font-bold text-[#0F1F1B]">
                        {agent.display_name}
                      </div>
                      <div className="mt-0.5 text-xs capitalize text-[#5B6E68]">
                        {agent.role} ·{' '}
                        <span className="tabular-nums">
                          {agent.shift_start_ist}–{agent.shift_end_ist} IST
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void toggleStaffOnline(agent)}
                      className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                        agent.is_online
                          ? 'bg-[#E7F5EE] text-[#146C43]'
                          : 'bg-[#F1F5F9] text-[#475569]'
                      }`}
                    >
                      {agent.is_online
                        ? 'Online'
                        : agent.last_seen_at
                          ? `Last seen ${new Intl.DateTimeFormat('en-IN', {
                              hour: '2-digit',
                              minute: '2-digit',
                              day: 'numeric',
                              month: 'short',
                              timeZone: 'Asia/Kolkata',
                            }).format(new Date(agent.last_seen_at))}`
                          : 'Offline'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {subTab === 'reports' && isAdmin && reportsSlot}

        {subTab === 'advanced' && isAdmin && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <div className="rounded-2xl border border-[#E6ECE9] bg-white p-5">
                <h3 className="text-sm font-bold text-[#0F1F1B]">Feature Switches</h3>
                <p className="mt-0.5 text-xs text-[#5B6E68]">
                  Turn modules ON or OFF for {orgName}.
                </p>

                <div className="mt-4 divide-y divide-[#E6ECE9]">
                  <div className="flex items-center justify-between gap-3 py-3">
                    <div>
                      <div className="text-xs font-bold text-[#0F1F1B]">
                        Core WhatsApp Desk
                      </div>
                      <div className="text-[11px] text-[#5B6E68]">
                        Slash commands, hashtags, reactions, retries &amp; activity log.
                      </div>
                    </div>
                    <StatusBadge tone="ok">Always ON</StatusBadge>
                  </div>

                  {MODULE_META.map((mod) => {
                    const enabled = Boolean(modules[mod.key]);
                    const busy = togglingModule === mod.key;
                    return (
                      <div
                        key={mod.key}
                        className="flex items-center justify-between gap-3 py-3"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-[#0F1F1B]">
                            {mod.title}
                          </div>
                          <div className="text-[11px] text-[#5B6E68]">{mod.desc}</div>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onToggleModule(mod.key)}
                          className={`shrink-0 rounded-xl px-3.5 py-1.5 text-[11px] font-semibold transition disabled:opacity-50 ${
                            enabled
                              ? 'bg-[#0D8A5B] text-white hover:bg-[#0A734B]'
                              : 'border border-[#D1DDD8] bg-white text-[#5B6E68] hover:bg-[#F2F6F4]'
                          }`}
                        >
                          {busy ? 'Saving...' : enabled ? 'ON' : 'OFF'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-2xl border border-[#E6ECE9] bg-white p-5">
                <h3 className="text-sm font-bold text-[#0F1F1B]">
                  Technical Counts
                </h3>
                <dl className="mt-4 divide-y divide-[#E6ECE9] text-xs">
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#5B6E68]">Timezone</dt>
                    <dd className="font-mono font-semibold text-[#0F1F1B]">
                      Asia/Kolkata (+05:30)
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#5B6E68]">Unsure AI Entries</dt>
                    <dd className="font-bold text-[#0F1F1B] tabular-nums">
                      {reviewQueueCount}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#5B6E68]">Low Stock Items</dt>
                    <dd
                      className={`font-bold tabular-nums ${
                        lowStockCount > 0 ? 'text-[#B91C1C]' : 'text-[#0D8A5B]'
                      }`}
                    >
                      {lowStockCount}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#5B6E68]">Active Auto-Connect Links</dt>
                    <dd className="font-bold text-[#0F1F1B] tabular-nums">
                      {activeWebhooksCount}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#5B6E68]">Unsent Messages (Retry)</dt>
                    <dd
                      className={`font-bold tabular-nums ${
                        dlqIssueCount > 0 ? 'text-[#B91C1C]' : 'text-[#0D8A5B]'
                      }`}
                    >
                      {dlqIssueCount}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>

            {/* Built-in MCP Server (Admin Only) */}
            <div className="space-y-4 rounded-2xl border border-[#E6ECE9] bg-white p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="flex items-center gap-2 text-sm font-bold text-[#0F1F1B]">
                    <Bot className="h-4 w-4 text-[#0F3D33]" />
                    WhatsApp MCP Server (Developer Tool)
                  </h3>
                  <p className="mt-0.5 text-xs text-[#5B6E68]">
                    Endpoint:{' '}
                    <code className="rounded bg-[#F2F6F4] px-1.5 py-0.5 font-mono text-[#0F3D33]">
                      {mcpInfo?.endpoint ?? '/api/mcp'}
                    </code>
                  </p>
                </div>
                {mcpInfo && (
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(
                        JSON.stringify(mcpInfo.claudeDesktopConfig, null, 2)
                      );
                      pushToast('Copied MCP JSON config snippet.', 'success');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#0F3D33] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1C574A]"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Copy Cursor / Claude Config
                  </button>
                )}
              </div>

              {mcpLoading ? (
                <p className="py-6 text-center text-xs text-[#5B6E68]">
                  Loading MCP tools...
                </p>
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {(mcpInfo?.tools ?? []).map((tool) => (
                      <div
                        key={tool.name}
                        className="rounded-xl border border-[#E6ECE9] bg-[#F6F8F7] p-3 text-xs"
                      >
                        <div className="font-mono font-bold text-[#0D8A5B]">
                          {tool.name}
                        </div>
                        <div className="mt-1 text-[#5B6E68]">{tool.description}</div>
                      </div>
                    ))}
                  </div>
                  {mcpInfo && (
                    <pre className="overflow-x-auto rounded-xl bg-[#0F1F1B] p-4 font-mono text-[11px] text-[#C7DFD7]">
                      {JSON.stringify(mcpInfo.claudeDesktopConfig, null, 2)}
                    </pre>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
