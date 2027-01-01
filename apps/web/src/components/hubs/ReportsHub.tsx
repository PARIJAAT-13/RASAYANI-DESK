'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { formatIST } from '@rasayani/shared/parser';
import type { InboxAnalyticsSummary } from '@rasayani/shared/enterpriseSuite';
import type {
  ApiKeyRecord,
  AuditLog,
  BroadcastCampaign,
  GroupRoutingRule,
  InventoryItem,
  SlaEscalation,
  StateMachineEvent,
  WebhookDelivery,
  WebhookDeliveryStatus,
  WebhookEndpoint,
} from '@rasayani/shared/types';
import {
  Activity,
  BarChart3,
  Code2,
  Download,
  GitBranch,
  KeyRound,
  Megaphone,
  Pause,
  Play,
  Plus,
  Save,
  Send,
  Trash2,
  Webhook,
} from 'lucide-react';
import {
  EmptyState,
  SectionHeader,
  StatCard,
  StatusBadge,
  SubTabBar,
  type BadgeTone,
} from '../ui/Primitives';
import { useToast } from '../ui/ToastProvider';
import { useUiMode } from '../ui/UiModeProvider';
import { logAndFormatError } from '@/lib/friendlyError';

export type ReportsSubTab =
  | 'analytics'
  | 'broadcasts'
  | 'workflows'
  | 'audits'
  | 'developer';

const WEBHOOK_TONE: Record<WebhookDeliveryStatus, BadgeTone> = {
  delivered: 'ok',
  retrying: 'warn',
  failed: 'err',
};

const AVAILABLE_SCOPES = ['records:read', 'messages:send', 'webhooks:write', 'patient:read'];
const AVAILABLE_WEBHOOK_FILTERS = ['payment.*', 'booking.*', 'task.*', 'stock.*'];

interface ReportsHubProps {
  initialSubTab?: ReportsSubTab;
  erpEnabled: boolean;
  audits: AuditLog[];
  dlqIssueCount: number;
  routingRules: GroupRoutingRule[];
  setRoutingRules: React.Dispatch<React.SetStateAction<GroupRoutingRule[]>>;
  inventoryItems: InventoryItem[];
  restockQtyById: Record<string, string>;
  setRestockQtyById: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  savingRuleId: string | null;
  restockingId: string | null;
  onSaveRoutingRule: (rule: GroupRoutingRule) => Promise<void>;
  onRestock: (item: InventoryItem) => Promise<void>;
  stateEvents: StateMachineEvent[];
  slaEscalations: SlaEscalation[];
  // Module 4 Developer & ERP
  apiKeys: ApiKeyRecord[];
  newKeyName: string;
  setNewKeyName: (v: string) => void;
  newKeyScopes: string[];
  setNewKeyScopes: React.Dispatch<React.SetStateAction<string[]>>;
  creatingKey: boolean;
  createdPlaintextKey: string | null;
  onCreateApiKey: (e: React.FormEvent) => Promise<void>;
  onRevokeApiKey: (id: string) => Promise<void>;
  webhookEndpoints: WebhookEndpoint[];
  webhookDeliveries: WebhookDelivery[];
  newWebhookName: string;
  setNewWebhookName: (v: string) => void;
  newWebhookUrl: string;
  setNewWebhookUrl: (v: string) => void;
  newWebhookFilters: string[];
  setNewWebhookFilters: React.Dispatch<React.SetStateAction<string[]>>;
  creatingWebhook: boolean;
  createdSigningSecret: string | null;
  testingWebhookId: string | null;
  onCreateWebhook: (e: React.FormEvent) => Promise<void>;
  onDeleteWebhook: (id: string) => Promise<void>;
  onTestWebhook: (id: string) => Promise<void>;
  updatingId: string | null;
}

export default function ReportsHub({
  initialSubTab = 'analytics',
  erpEnabled,
  audits,
  dlqIssueCount,
  routingRules,
  setRoutingRules,
  inventoryItems,
  restockQtyById,
  setRestockQtyById,
  savingRuleId,
  restockingId,
  onSaveRoutingRule,
  onRestock,
  stateEvents,
  slaEscalations,
  apiKeys,
  newKeyName,
  setNewKeyName,
  newKeyScopes,
  setNewKeyScopes,
  creatingKey,
  createdPlaintextKey,
  onCreateApiKey,
  onRevokeApiKey,
  webhookEndpoints,
  webhookDeliveries,
  newWebhookName,
  setNewWebhookName,
  newWebhookUrl,
  setNewWebhookUrl,
  newWebhookFilters,
  setNewWebhookFilters,
  creatingWebhook,
  createdSigningSecret,
  testingWebhookId,
  onCreateWebhook,
  onDeleteWebhook,
  onTestWebhook,
  updatingId,
}: ReportsHubProps) {
  const { pushToast } = useToast();
  const { isAdmin } = useUiMode();
  const [subTab, setSubTab] = useState<ReportsSubTab>(initialSubTab);

  // Analytics
  const [analytics, setAnalytics] = useState<InboxAnalyticsSummary | null>(null);
  const [analyticsErr, setAnalyticsErr] = useState<string | null>(null);

  // Broadcasts
  const [campaigns, setCampaigns] = useState<BroadcastCampaign[]>([]);
  const [campDraft, setCampDraft] = useState({
    name: '',
    channel: 'meta_cloud' as 'meta_cloud' | 'baileys_dm',
    segment_tag: 'existing_patient',
    message_template: 'Namaste {first_name}! Wellness check-in from {clinic_name}.',
    daily_cap: 50,
    respect_quiet_hours: true,
  });

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const loadAnalytics = useCallback(async () => {
    setAnalyticsErr(null);
    const res = await fetch('/api/analytics/inbox', { cache: 'no-store' });
    const json = (await res.json()) as {
      analytics?: InboxAnalyticsSummary;
      error?: string;
    };
      if (!res.ok) {
        setAnalyticsErr(logAndFormatError('analytics', json.error));
        return;
      }
    setAnalytics(json.analytics ?? (json as unknown as InboxAnalyticsSummary));
  }, []);

  const loadBroadcasts = useCallback(async () => {
    const res = await fetch('/api/broadcasts', { cache: 'no-store' });
    if (!res.ok) return;
    const json = (await res.json()) as { campaigns?: BroadcastCampaign[] };
    setCampaigns(json.campaigns ?? []);
  }, []);

  useEffect(() => {
    if (subTab === 'analytics') void loadAnalytics();
    if (subTab === 'broadcasts') void loadBroadcasts();
  }, [subTab, loadAnalytics, loadBroadcasts]);

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!campDraft.name.trim()) return;
    const res = await fetch('/api/broadcasts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(campDraft),
    });
    if (!res.ok) {
      pushToast('Failed to create broadcast draft.', 'error');
      return;
    }
    setCampDraft({ ...campDraft, name: '' });
    pushToast('Safe broadcast campaign created as draft.', 'success');
    await loadBroadcasts();
  };

  const handleCampaignAction = async (
    id: string,
    action: 'launch' | 'pause' | 'cancel'
  ) => {
    const res = await fetch(`/api/broadcasts/${id}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    if (!res.ok) {
      pushToast(`Could not ${action} campaign.`, 'error');
      return;
    }
    pushToast(`Campaign ${action}ed.`, 'success');
    await loadBroadcasts();
  };

  const lowStockCount = inventoryItems.filter(
    (i) => i.current_stock <= i.low_stock_threshold
  ).length;

  const tabs = [
    {
      id: 'analytics' as const,
      label: 'Team Reply Stats',
      icon: <BarChart3 className="h-3.5 w-3.5" />,
    },
    {
      id: 'broadcasts' as const,
      label: 'Safe Broadcasts',
      icon: <Megaphone className="h-3.5 w-3.5" />,
    },
    ...(isAdmin
      ? [
          {
            id: 'workflows' as const,
            label: 'Rules & Stock',
            icon: <GitBranch className="h-3.5 w-3.5" />,
            badge: lowStockCount,
            badgeTone: 'rose' as const,
          },
          {
            id: 'audits' as const,
            label: 'Unsent Messages (Retry)',
            icon: <Activity className="h-3.5 w-3.5" />,
            badge: dlqIssueCount,
            badgeTone: 'rose' as const,
          },
        ]
      : []),
    ...(erpEnabled && isAdmin
      ? [
          {
            id: 'developer' as const,
            label: 'Developer & ERP',
            icon: <Code2 className="h-3.5 w-3.5" />,
          },
        ]
      : []),
  ];

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-7xl space-y-5">
        <SectionHeader
          title="Reports, Broadcasts & Operations"
          subtitle="Agent response-time analytics, anti-ban WhatsApp campaigns, cross-group workflows, consumables stock, audit logs & ERP bus."
        />

        <SubTabBar<ReportsSubTab> active={subTab} onChange={setSubTab} items={tabs} />

        {subTab === 'analytics' && (
          <div className="space-y-5">
            <div className="flex justify-end">
              <a
                href="/api/analytics/inbox?format=csv"
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#0F3D33] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1C574A]"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV (Google Sheets Ready)
              </a>
            </div>

            {analyticsErr ? (
              <EmptyState
                icon={<BarChart3 className="h-5 w-5" />}
                title="Analytics awaiting inbox data"
                description={analyticsErr}
              />
            ) : !analytics ? (
              <div className="rounded-xl border border-[#E6ECE9] bg-white p-8 text-center text-xs text-[#5B6E68]">
                Loading SLA &amp; agent analytics...
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                  <StatCard
                    label="Avg First Response"
                    value={`${analytics.avgFirstResponseSeconds ?? 0}s`}
                  />
                  <StatCard
                    label="Waiting >15 min"
                    value={analytics.unansweredOver15m ?? 0}
                    tone={(analytics.unansweredOver15m ?? 0) > 0 ? 'rose' : 'emerald'}
                  />
                  <StatCard label="Open Threads" value={analytics.totalOpen ?? 0} />
                  <StatCard
                    label="Resolved Threads"
                    value={analytics.totalResolved ?? 0}
                    tone="emerald"
                  />
                </div>

                <div className="rounded-xl border border-[#E6ECE9] bg-white p-5">
                  <h3 className="text-sm font-bold text-[#0F1F1B]">Agent Leaderboard</h3>
                  <div className="mt-3 overflow-x-auto">
                    <table className="min-w-full divide-y divide-[#E6ECE9] text-xs">
                      <thead className="bg-[#F2F6F4] text-left text-[11px] font-semibold uppercase text-[#5B6E68]">
                        <tr>
                          <th className="px-3 py-2.5">Agent</th>
                          <th className="px-3 py-2.5 text-right">Assigned</th>
                          <th className="px-3 py-2.5 text-right">Resolved</th>
                          <th className="px-3 py-2.5 text-right">Avg FRT</th>
                          <th className="px-3 py-2.5 text-right">Tickets Closed</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E6ECE9]">
                        {(analytics.agentLeaderboard ?? []).length === 0 ? (
                          <tr>
                            <td colSpan={5} className="px-3 py-6 text-center text-[#5B6E68]">
                              No agent activity recorded yet.
                            </td>
                          </tr>
                        ) : (
                          analytics.agentLeaderboard.map((a) => (
                            <tr key={a.staffName}>
                              <td className="px-3 py-2.5 font-semibold text-[#0F1F1B]">
                                {a.staffName}
                              </td>
                              <td className="px-3 py-2.5 text-right tabular-nums">
                                {a.assignedCount}
                              </td>
                              <td className="px-3 py-2.5 text-right font-semibold text-[#0D8A5B] tabular-nums">
                                {a.resolvedCount}
                              </td>
                              <td className="px-3 py-2.5 text-right tabular-nums">
                                {a.avgFirstResponseSeconds}s
                              </td>
                              <td className="px-3 py-2.5 text-right tabular-nums">
                                {a.ticketsClosed}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {subTab === 'broadcasts' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <form
              onSubmit={(e) => void handleCreateCampaign(e)}
              className="space-y-3 rounded-xl border border-[#E6ECE9] bg-white p-5 lg:col-span-5"
            >
              <h3 className="text-sm font-bold text-[#0F1F1B]">New Safe Broadcast</h3>
              <p className="text-[11px] text-[#5B6E68]">
                Anti-ban guardrails: 4–8s jitter, daily cap, quiet hours (22:00–07:30 IST), automatic STOP opt-out.
              </p>
              <input
                type="text"
                required
                placeholder="Campaign name"
                value={campDraft.name}
                onChange={(e) => setCampDraft({ ...campDraft, name: e.target.value })}
                className="w-full rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs"
              />
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={campDraft.channel}
                  onChange={(e) =>
                    setCampDraft({
                      ...campDraft,
                      channel: e.target.value as 'meta_cloud' | 'baileys_dm',
                    })
                  }
                  className="rounded-lg border border-[#E6ECE9] bg-white px-2.5 py-2 text-xs"
                >
                  <option value="meta_cloud">Patient WhatsApp</option>
                  <option value="baileys_dm">Staff WhatsApp</option>
                </select>
                <select
                  value={campDraft.segment_tag}
                  onChange={(e) =>
                    setCampDraft({ ...campDraft, segment_tag: e.target.value })
                  }
                  className="rounded-lg border border-[#E6ECE9] bg-white px-2.5 py-2 text-xs"
                >
                  <option value="existing_patient">Existing Patients</option>
                  <option value="active_lead">Active Leads</option>
                  <option value="all">All Non-Opted-Out</option>
                </select>
              </div>
              <textarea
                rows={3}
                value={campDraft.message_template}
                onChange={(e) =>
                  setCampDraft({ ...campDraft, message_template: e.target.value })
                }
                className="w-full rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs"
              />
              <button
                type="submit"
                className="w-full rounded-xl bg-[#0D8A5B] py-2 text-xs font-semibold text-white hover:bg-[#0A734B]"
              >
                Create Draft Campaign
              </button>
            </form>

            <div className="rounded-xl border border-[#E6ECE9] bg-white p-5 lg:col-span-7">
              <h3 className="text-sm font-bold text-[#0F1F1B]">
                Campaigns ({campaigns.length})
              </h3>
              <div className="mt-3 space-y-3">
                {campaigns.length === 0 ? (
                  <p className="py-6 text-center text-xs text-[#5B6E68]">
                    No broadcast campaigns created yet.
                  </p>
                ) : (
                  campaigns.map((c) => {
                    const donePct =
                      c.total_recipients > 0
                        ? Math.round(
                            ((c.sent_count + c.failed_count + c.opted_out_skipped) /
                              c.total_recipients) *
                              100
                          )
                        : 0;
                    return (
                      <div
                        key={c.id}
                        className="rounded-xl border border-[#E6ECE9] bg-[#F6F8F7] p-3.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-[#0F1F1B]">{c.name}</span>
                            <StatusBadge tone={c.status === 'completed' ? 'ok' : c.status === 'running' ? 'teal' : 'neutral'}>
                              {c.status}
                            </StatusBadge>
                          </div>
                          <div className="flex gap-1.5">
                            {(c.status === 'draft' || c.status === 'paused') && (
                              <button
                                type="button"
                                onClick={() => void handleCampaignAction(c.id, 'launch')}
                                className="inline-flex items-center gap-1 rounded-lg bg-[#0D8A5B] px-2.5 py-1 text-[10px] font-semibold text-white"
                              >
                                <Play className="h-3 w-3" />
                                Launch
                              </button>
                            )}
                            {c.status === 'running' && (
                              <button
                                type="button"
                                onClick={() => void handleCampaignAction(c.id, 'pause')}
                                className="inline-flex items-center gap-1 rounded-lg bg-[#D97706] px-2.5 py-1 text-[10px] font-semibold text-white"
                              >
                                <Pause className="h-3 w-3" />
                                Pause
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#E6ECE9]">
                          <div
                            className="h-full bg-[#0D8A5B] transition-all"
                            style={{ width: `${donePct}%` }}
                          />
                        </div>
                        <p className="mt-1.5 text-[11px] text-[#5B6E68] tabular-nums">
                          Total: {c.total_recipients} · Sent: {c.sent_count} · Opt-out
                          Skipped: {c.opted_out_skipped} · Failed: {c.failed_count}
                        </p>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}

        {subTab === 'workflows' && (
          <div className="space-y-5">
            <div className="overflow-hidden rounded-xl border border-[#E6ECE9] bg-white">
              <div className="border-b border-[#E6ECE9] px-5 py-3.5">
                <h3 className="text-sm font-bold text-[#0F1F1B]">
                  Cross-Group Routing Rules
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-[#E6ECE9] text-xs">
                  <thead className="bg-[#F2F6F4] text-left text-[11px] font-semibold uppercase text-[#5B6E68]">
                    <tr>
                      <th className="px-4 py-2.5">Trigger</th>
                      <th className="px-4 py-2.5">Action</th>
                      <th className="px-4 py-2.5">Target Group JID</th>
                      <th className="px-4 py-2.5">SLA (min)</th>
                      <th className="px-4 py-2.5">Active</th>
                      <th className="px-4 py-2.5 text-right">Save</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E6ECE9]">
                    {routingRules.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-[#5B6E68]">
                          No routing rules found. Apply migration 004.
                        </td>
                      </tr>
                    ) : (
                      routingRules.map((rule) => {
                        const isSla = rule.trigger_event === 'task.sla_breached';
                        const slaMinutes = Number(rule.config?.sla_minutes ?? 30);
                        return (
                          <tr key={rule.id}>
                            <td className="px-4 py-2.5 font-mono font-semibold text-[#0F3D33]">
                              {rule.trigger_event}
                            </td>
                            <td className="px-4 py-2.5 text-[#5B6E68]">
                              {rule.action_type}
                            </td>
                            <td className="px-4 py-2.5">
                              {rule.action_type === 'batch_for_owner_digest' ? (
                                <span className="italic text-[#849690]">
                                  Batched silently for 9 PM Digest
                                </span>
                              ) : (
                                <input
                                  type="text"
                                  value={rule.target_group_jid ?? ''}
                                  onChange={(e) =>
                                    setRoutingRules((prev) =>
                                      prev.map((r) =>
                                        r.id === rule.id
                                          ? { ...r, target_group_jid: e.target.value || null }
                                          : r
                                      )
                                    )
                                  }
                                  placeholder="120363...@g.us"
                                  className="w-52 rounded-lg border border-[#E6ECE9] px-2.5 py-1 font-mono text-xs"
                                />
                              )}
                            </td>
                            <td className="px-4 py-2.5">
                              {isSla ? (
                                <input
                                  type="number"
                                  min={1}
                                  max={1440}
                                  value={slaMinutes}
                                  onChange={(e) =>
                                    setRoutingRules((prev) =>
                                      prev.map((r) =>
                                        r.id === rule.id
                                          ? {
                                              ...r,
                                              config: {
                                                ...r.config,
                                                sla_minutes: Number(e.target.value),
                                              },
                                            }
                                          : r
                                      )
                                    )
                                  }
                                  className="w-20 rounded-lg border border-[#E6ECE9] px-2 py-1 font-mono text-xs tabular-nums"
                                />
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="px-4 py-2.5">
                              <input
                                type="checkbox"
                                checked={rule.is_active}
                                onChange={(e) =>
                                  setRoutingRules((prev) =>
                                    prev.map((r) =>
                                      r.id === rule.id
                                        ? { ...r, is_active: e.target.checked }
                                        : r
                                    )
                                  )
                                }
                              />
                            </td>
                            <td className="px-4 py-2.5 text-right">
                              <button
                                type="button"
                                disabled={savingRuleId === rule.id}
                                onClick={() => void onSaveRoutingRule(rule)}
                                className="inline-flex items-center gap-1 rounded-lg bg-[#0F3D33] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1C574A] disabled:opacity-50"
                              >
                                <Save className="h-3 w-3" />
                                {savingRuleId === rule.id ? 'Saving...' : 'Save'}
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-[#E6ECE9] bg-white p-5">
              <h3 className="text-sm font-bold text-[#0F1F1B]">
                Pharmacy &amp; Consumables Inventory
              </h3>
              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                {inventoryItems.map((item) => {
                  const isLow = item.current_stock <= item.low_stock_threshold;
                  const maxVisual = Math.max(
                    item.low_stock_threshold * 4,
                    item.current_stock,
                    1
                  );
                  const pct = Math.min(100, Math.round((item.current_stock / maxVisual) * 100));
                  return (
                    <div
                      key={item.id}
                      className={`rounded-xl border p-4 ${
                        isLow
                          ? 'border-[#FECACA] bg-[#FEE2E2]/40'
                          : 'border-[#E6ECE9] bg-[#F6F8F7]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] font-semibold text-[#5B6E68]">
                              {item.sku}
                            </span>
                            {isLow && <StatusBadge tone="err">Low Stock</StatusBadge>}
                          </div>
                          <div className="mt-0.5 text-sm font-bold text-[#0F1F1B]">
                            {item.name}
                          </div>
                        </div>
                        <div className="text-right tabular-nums">
                          <div className="text-lg font-bold text-[#0F1F1B]">
                            {item.current_stock} {item.unit}
                          </div>
                          <div className="text-[11px] text-[#5B6E68]">
                            Min: {item.low_stock_threshold} {item.unit}
                          </div>
                        </div>
                      </div>
                      <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-[#E6ECE9]">
                        <div
                          className={`h-full ${isLow ? 'bg-[#B91C1C]' : 'bg-[#0D8A5B]'}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="mt-3 flex items-center gap-2">
                        <input
                          type="number"
                          min={1}
                          value={restockQtyById[item.id] ?? ''}
                          onChange={(e) =>
                            setRestockQtyById((prev) => ({
                              ...prev,
                              [item.id]: e.target.value,
                            }))
                          }
                          placeholder={`+Qty (${item.unit})`}
                          className="w-28 rounded-lg border border-[#E6ECE9] bg-white px-2.5 py-1.5 text-xs tabular-nums"
                        />
                        <button
                          type="button"
                          disabled={restockingId === item.id}
                          onClick={() => void onRestock(item)}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#0D8A5B] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          Restock
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <div className="rounded-xl border border-[#E6ECE9] bg-white p-5">
                <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-[#5B6E68]">
                  State Machine Events
                </h3>
                {stateEvents.length === 0 ? (
                  <p className="text-xs text-[#5B6E68]">No events logged yet.</p>
                ) : (
                  <ul className="divide-y divide-[#E6ECE9] text-xs">
                    {stateEvents.map((ev) => (
                      <li key={ev.id} className="flex justify-between gap-2 py-2">
                        <span>
                          <strong className="font-mono text-[#0F1F1B]">{ev.event_type}</strong>{' '}
                          {ev.short_code ? `(${ev.short_code})` : ''} · {ev.status}
                        </span>
                        <span className="text-[#849690] tabular-nums">
                          {formatIST(ev.created_at)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-xl border border-[#E6ECE9] bg-white p-5">
                <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-[#5B6E68]">
                  SLA Escalations (&gt;30m Watchdog)
                </h3>
                {slaEscalations.length === 0 ? (
                  <p className="text-xs text-[#5B6E68]">No SLA breaches escalated.</p>
                ) : (
                  <ul className="divide-y divide-[#E6ECE9] text-xs">
                    {slaEscalations.map((esc) => (
                      <li key={esc.id} className="flex justify-between gap-2 py-2">
                        <span>
                          <strong className="font-mono text-[#B91C1C]">{esc.short_code}</strong>{' '}
                          open {esc.age_minutes}m
                        </span>
                        <span className="text-[#849690] tabular-nums">
                          {formatIST(esc.escalated_at)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}

        {subTab === 'audits' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <StatCard
                label="Audit Events Shown"
                value={audits.length}
                icon={<Activity className="h-4 w-4 text-[#0F766E]" />}
              />
              <StatCard
                label="Unsent Messages (Retry)"
                value={dlqIssueCount}
                tone={dlqIssueCount > 0 ? 'rose' : 'emerald'}
              />
            </div>
            <div className="rounded-xl border border-[#E6ECE9] bg-white p-5">
              <h3 className="mb-3 text-sm font-bold text-[#0F1F1B]">Audit Trail</h3>
              {audits.length === 0 ? (
                <p className="text-xs text-[#5B6E68]">No audit logs yet.</p>
              ) : (
                <ul className="divide-y divide-[#E6ECE9] text-xs">
                  {audits.map((log) => (
                    <li
                      key={log.id}
                      className="flex flex-col justify-between gap-1 py-2.5 sm:flex-row sm:items-center"
                    >
                      <span>
                        <strong className="font-mono text-[#0F3D33]">{log.action}</strong> by{' '}
                        {log.actor_identifier} ({log.actor_type})
                        {log.reason ? ` — ${log.reason}` : ''}
                      </span>
                      <span className="text-[#849690] tabular-nums">
                        {formatIST(log.created_at)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {subTab === 'developer' && erpEnabled && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <div className="rounded-xl border border-[#E6ECE9] bg-white p-5">
                <h3 className="text-sm font-bold text-[#0F1F1B]">One-Click ERP Exports</h3>
                <div className="mt-4 flex flex-wrap gap-3">
                  <a
                    href="/api/erp/export?format=csv"
                    className="inline-flex items-center gap-2 rounded-xl bg-[#0D8A5B] px-4 py-2 text-xs font-semibold text-white"
                  >
                    <Download className="h-4 w-4" />
                    Google Sheets CSV
                  </a>
                  <a
                    href="/api/erp/export?format=tally_xml"
                    className="inline-flex items-center gap-2 rounded-xl bg-[#0F766E] px-4 py-2 text-xs font-semibold text-white"
                  >
                    <Download className="h-4 w-4" />
                    Tally Prime XML
                  </a>
                </div>
              </div>

              <div className="rounded-xl border border-[#E6ECE9] bg-white p-5">
                <h3 className="text-sm font-bold text-[#0F1F1B]">REST &amp; Webhook Quickstart</h3>
                <pre className="mt-3 overflow-x-auto rounded-lg bg-[#0F1F1B] p-3 font-mono text-[11px] text-[#C7DFD7]">
{`curl -H "Authorization: Bearer rd_live_..." \\
  "http://localhost:3000/api/v1/records?type=payment"`}
                </pre>
              </div>
            </div>

            <div className="rounded-xl border border-[#E6ECE9] bg-white p-5">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-[#0F3D33]" />
                <h3 className="text-sm font-bold text-[#0F1F1B]">Scoped REST API Keys</h3>
              </div>
              {createdPlaintextKey && (
                <div className="mt-3 rounded-lg border border-[#E8C55A] bg-[#FFF8D6] p-3 text-xs">
                  <p className="font-bold text-[#92600A]">Copy now (shown once):</p>
                  <code className="mt-1 block break-all font-mono font-bold text-[#0F1F1B]">
                    {createdPlaintextKey}
                  </code>
                </div>
              )}
              <form
                onSubmit={(e) => void onCreateApiKey(e)}
                className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end"
              >
                <input
                  type="text"
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  placeholder="Key name (e.g. n8n Production)"
                  className="flex-1 rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs"
                />
                <div className="flex flex-wrap gap-2">
                  {AVAILABLE_SCOPES.map((sc) => (
                    <label key={sc} className="inline-flex items-center gap-1 font-mono text-[11px]">
                      <input
                        type="checkbox"
                        checked={newKeyScopes.includes(sc)}
                        onChange={(e) =>
                          setNewKeyScopes((prev) =>
                            e.target.checked ? [...prev, sc] : prev.filter((x) => x !== sc)
                          )
                        }
                      />
                      {sc}
                    </label>
                  ))}
                </div>
                <button
                  type="submit"
                  disabled={creatingKey || !newKeyName.trim()}
                  className="rounded-xl bg-[#0F3D33] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
                >
                  Create Key
                </button>
              </form>
              <div className="mt-4 overflow-x-auto">
                <table className="min-w-full divide-y divide-[#E6ECE9] text-xs">
                  <thead className="bg-[#F2F6F4] text-left text-[11px] uppercase text-[#5B6E68]">
                    <tr>
                      <th className="px-3 py-2">Name</th>
                      <th className="px-3 py-2">Prefix</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E6ECE9]">
                    {apiKeys.map((k) => (
                      <tr key={k.id}>
                        <td className="px-3 py-2 font-semibold">{k.name}</td>
                        <td className="px-3 py-2 font-mono">{k.key_prefix}...</td>
                        <td className="px-3 py-2">
                          <StatusBadge tone={k.is_active ? 'ok' : 'neutral'}>
                            {k.is_active ? 'Active' : 'Revoked'}
                          </StatusBadge>
                        </td>
                        <td className="px-3 py-2 text-right">
                          {k.is_active && (
                            <button
                              type="button"
                              disabled={updatingId === k.id}
                              onClick={() => void onRevokeApiKey(k.id)}
                              className="rounded border border-[#FECACA] px-2 py-0.5 text-[11px] font-semibold text-[#B91C1C]"
                            >
                              Revoke
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-[#E6ECE9] bg-white p-5">
              <div className="flex items-center gap-2">
                <Webhook className="h-4 w-4 text-[#0F3D33]" />
                <h3 className="text-sm font-bold text-[#0F1F1B]">Outbound Webhooks</h3>
              </div>
              {createdSigningSecret && (
                <div className="mt-3 rounded-lg border border-[#BFE2DF] bg-[#E6F4F3] p-3 text-xs">
                  <p className="font-bold text-[#0F766E]">HMAC Signing Secret:</p>
                  <code className="mt-1 block break-all font-mono font-bold">
                    {createdSigningSecret}
                  </code>
                </div>
              )}
              <form
                onSubmit={(e) => void onCreateWebhook(e)}
                className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-12"
              >
                <input
                  type="text"
                  value={newWebhookName}
                  onChange={(e) => setNewWebhookName(e.target.value)}
                  placeholder="Endpoint name"
                  className="rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs sm:col-span-3"
                />
                <input
                  type="text"
                  value={newWebhookUrl}
                  onChange={(e) => setNewWebhookUrl(e.target.value)}
                  placeholder="https://n8n.clinic.in/webhook/..."
                  className="rounded-lg border border-[#E6ECE9] px-3 py-2 font-mono text-xs sm:col-span-5"
                />
                <div className="flex flex-wrap items-center gap-2 sm:col-span-4">
                  {AVAILABLE_WEBHOOK_FILTERS.map((flt) => (
                    <label key={flt} className="inline-flex items-center gap-1 font-mono text-[10px]">
                      <input
                        type="checkbox"
                        checked={newWebhookFilters.includes(flt)}
                        onChange={(e) =>
                          setNewWebhookFilters((prev) =>
                            e.target.checked ? [...prev, flt] : prev.filter((x) => x !== flt)
                          )
                        }
                      />
                      {flt}
                    </label>
                  ))}
                </div>
                <div className="sm:col-span-12">
                  <button
                    type="submit"
                    disabled={creatingWebhook || !newWebhookName.trim() || !newWebhookUrl.trim()}
                    className="rounded-xl bg-[#0F3D33] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    Register Webhook
                  </button>
                </div>
              </form>

              <div className="mt-4 overflow-x-auto">
                <table className="min-w-full divide-y divide-[#E6ECE9] text-xs">
                  <thead className="bg-[#F2F6F4] text-left text-[11px] uppercase text-[#5B6E68]">
                    <tr>
                      <th className="px-3 py-2">Name</th>
                      <th className="px-3 py-2">Target URL</th>
                      <th className="px-3 py-2">Events</th>
                      <th className="px-3 py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E6ECE9]">
                    {webhookEndpoints.map((ep) => (
                      <tr key={ep.id}>
                        <td className="px-3 py-2 font-semibold">{ep.name}</td>
                        <td className="px-3 py-2 font-mono">{ep.target_url}</td>
                        <td className="px-3 py-2 font-mono">{ep.event_filters.join(', ')}</td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex gap-1.5">
                            <button
                              type="button"
                              disabled={testingWebhookId === ep.id}
                              onClick={() => void onTestWebhook(ep.id)}
                              className="inline-flex items-center gap-1 rounded bg-[#0F766E] px-2.5 py-1 text-[10px] font-semibold text-white"
                            >
                              <Send className="h-3 w-3" />
                              Ping
                            </button>
                            <button
                              type="button"
                              disabled={updatingId === ep.id}
                              onClick={() => void onDeleteWebhook(ep.id)}
                              className="rounded border border-[#FECACA] px-2 py-1 text-[#B91C1C]"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {webhookDeliveries.length > 0 && (
                <div className="mt-4 overflow-x-auto">
                  <table className="min-w-full divide-y divide-[#E6ECE9] text-xs">
                    <thead className="bg-[#F2F6F4] text-left text-[11px] uppercase text-[#5B6E68]">
                      <tr>
                        <th className="px-3 py-2">Event</th>
                        <th className="px-3 py-2">HTTP</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E6ECE9]">
                      {webhookDeliveries.map((del) => (
                        <tr key={del.id}>
                          <td className="px-3 py-2 font-mono font-semibold">{del.event_type}</td>
                          <td className="px-3 py-2 font-mono tabular-nums">{del.http_status ?? 'ERR'}</td>
                          <td className="px-3 py-2">
                            <StatusBadge tone={WEBHOOK_TONE[del.status]}>{del.status}</StatusBadge>
                          </td>
                          <td className="px-3 py-2 text-[#849690] tabular-nums">
                            {formatIST(del.created_at)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
