'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { SelfCheckSeverity } from '@rasayani/shared/uxHelpers';
import type {
  AIReviewQueueItem,
  ApiKeyRecord,
  AuditLog,
  DigestJobType,
  DigestRun,
  DigestSchedule,
  GroupRoutingRule,
  InventoryItem,
  LedgerRecord,
  OrganizationModules,
  SlaEscalation,
  StateMachineEvent,
  WebhookDelivery,
  WebhookEndpoint,
} from '@rasayani/shared/types';
import AppShell, {
  type NotificationAlert,
  type RailSection,
} from './shell/AppShell';
import CommandPalette from './shell/CommandPalette';
import { LiveSyncProvider, useLiveSync } from './ui/LiveSyncProvider';
import { ToastProvider, useToast } from './ui/ToastProvider';
import { UiModeProvider } from './ui/UiModeProvider';
import type { SyncDomain } from '@rasayani/shared/liveSync';
import { logAndFormatError } from '@/lib/friendlyError';
import TodayHomeHub from './hubs/TodayHomeHub';
import WhatsAppSplitWorkspace from './workspace/WhatsAppSplitWorkspace';
import PatientsHub, { type PatientsSubTab } from './hubs/PatientsHub';
import ScheduleHub, { type ScheduleSubTab } from './hubs/ScheduleHub';
import BillingHub, { type BillingSubTab } from './hubs/BillingHub';
import AssistantHub, { type AssistantSubTab } from './hubs/AssistantHub';
import ReportsHub, { type ReportsSubTab } from './hubs/ReportsHub';
import SettingsHub, { type SettingsSubTab } from './hubs/SettingsHub';

interface Props {
  orgName: string;
  todayLabel: string;
  initialRecords: LedgerRecord[];
  initialAudits: AuditLog[];
  initialReviewQueue: AIReviewQueueItem[];
  initialModules: OrganizationModules;
  dlqIssueCount: number;
  initialDigestSchedule: DigestSchedule;
  initialDigestRuns: DigestRun[];
  initialRoutingRules: GroupRoutingRule[];
  initialInventoryItems: InventoryItem[];
  initialStateEvents: StateMachineEvent[];
  initialSlaEscalations: SlaEscalation[];
  initialApiKeys: ApiKeyRecord[];
  initialWebhookEndpoints: WebhookEndpoint[];
  initialWebhookDeliveries: WebhookDelivery[];
}

function DashboardInner({
  orgName,
  todayLabel,
  initialRecords,
  initialAudits,
  initialReviewQueue,
  initialModules,
  dlqIssueCount,
  initialDigestSchedule,
  initialDigestRuns,
  initialRoutingRules,
  initialInventoryItems,
  initialStateEvents,
  initialSlaEscalations,
  initialApiKeys,
  initialWebhookEndpoints,
  initialWebhookDeliveries,
}: Props) {
  const { pushToast } = useToast();
  const {
    subscribe,
    triggerImmediatePulse,
    setBaseIntervalMs,
    setActiveDomains,
  } = useLiveSync();

  const [activeSection, setActiveSection] = useState<RailSection>('today');

  // Calm 5s pulse on Setup/Settings; snappy 1.5s pulse on active clinic ops tabs
  useEffect(() => {
    setBaseIntervalMs(activeSection === 'settings' ? 5000 : 1500);
    setActiveDomains(getActiveDomainsForSection(activeSection));
  }, [activeSection, setBaseIntervalMs, setActiveDomains]);

  const handleConnectedCountChange = useCallback(
    (connected: number, total: number) => {
      setConnectionsCount((prev) =>
        prev && prev.connected === connected && prev.total === total
          ? prev
          : { connected, total }
      );
    },
    []
  );

  const handleHealthStatusChange = useCallback(
    (status: SelfCheckSeverity, headline: string) => {
      setHealthStatus((prev) => (prev === status ? prev : status));
      setHealthHeadline((prev) => (prev === headline ? prev : headline));
    },
    []
  );
  const [patientsSubTab, setPatientsSubTab] = useState<PatientsSubTab>('queue');
  const [scheduleSubTab, setScheduleSubTab] = useState<ScheduleSubTab>('calendar');
  const [billingSubTab, setBillingSubTab] = useState<BillingSubTab>('approvals');
  const [assistantSubTab, setAssistantSubTab] = useState<AssistantSubTab>('checklists');
  const [billingSearch, setBillingSearch] = useState('');
  const [reportsSubTab] = useState<ReportsSubTab>('analytics');
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>('health');
  const [commandOpen, setCommandOpen] = useState(false);
  const [healthStatus, setHealthStatus] = useState<SelfCheckSeverity | null>(null);
  const [healthHeadline, setHealthHeadline] = useState<string | null>(null);

  // Core state
  const [records, setRecords] = useState<LedgerRecord[]>(initialRecords);
  const [reviewQueue, setReviewQueue] = useState<AIReviewQueueItem[]>(initialReviewQueue);
  const [modules, setModules] = useState<OrganizationModules>(initialModules);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [togglingModule, setTogglingModule] = useState<string | null>(null);

  // Live header / rail badges
  const [unansweredCount, setUnansweredCount] = useState(0);
  const [slaCount, setSlaCount] = useState(0);
  const [pendingBookingsCount, setPendingBookingsCount] = useState(0);
  const [remindersBadgeCount, setRemindersBadgeCount] = useState(0);
  const [connectionsCount, setConnectionsCount] = useState<{
    connected: number;
    total: number;
  } | null>(null);

  // Module 2 Digests state
  const [schedule, setSchedule] = useState<DigestSchedule>(initialDigestSchedule);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [previewLoading, setPreviewLoading] = useState<DigestJobType | null>(null);
  const [previewResult, setPreviewResult] = useState<{
    jobType: DigestJobType;
    itemsCount: number;
    summaryText: string;
  } | null>(null);
  const [digestRuns, setDigestRuns] = useState<DigestRun[]>(initialDigestRuns);

  // Module 3 Workflows & Stock state
  const [routingRules, setRoutingRules] = useState<GroupRoutingRule[]>(initialRoutingRules);
  const [inventoryItems, setInventoryItems] = useState<InventoryItem[]>(initialInventoryItems);
  const [restockQtyById, setRestockQtyById] = useState<Record<string, string>>({});
  const [savingRuleId, setSavingRuleId] = useState<string | null>(null);
  const [restockingId, setRestockingId] = useState<string | null>(null);

  // Module 4 Developer & ERP state
  const [apiKeys, setApiKeys] = useState<ApiKeyRecord[]>(initialApiKeys);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyScopes, setNewKeyScopes] = useState<string[]>([
    'records:read',
    'messages:send',
    'webhooks:write',
  ]);
  const [creatingKey, setCreatingKey] = useState(false);
  const [createdPlaintextKey, setCreatedPlaintextKey] = useState<string | null>(null);

  const [webhookEndpoints, setWebhookEndpoints] = useState<WebhookEndpoint[]>(
    initialWebhookEndpoints
  );
  const [webhookDeliveries, setWebhookDeliveries] = useState<WebhookDelivery[]>(
    initialWebhookDeliveries
  );
  const [newWebhookName, setNewWebhookName] = useState('');
  const [newWebhookUrl, setNewWebhookUrl] = useState('');
  const [newWebhookFilters, setNewWebhookFilters] = useState<string[]>([
    'payment.*',
    'booking.*',
    'task.*',
    'stock.*',
  ]);
  const [creatingWebhook, setCreatingWebhook] = useState(false);
  const [createdSigningSecret, setCreatedSigningSecret] = useState<string | null>(null);
  const [testingWebhookId, setTestingWebhookId] = useState<string | null>(null);

  const draftCount = useMemo(
    () => records.filter((r) => r.status === 'draft_pending_approval').length,
    [records]
  );

  const lowStockCount = useMemo(
    () => inventoryItems.filter((i) => i.current_stock <= i.low_stock_threshold).length,
    [inventoryItems]
  );

  useEffect(() => {
    let active = true;
    fetch('/api/health/self-check', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { overallStatus?: SelfCheckSeverity; headline?: string } | null) => {
        if (!active || !json?.overallStatus) return;
        setHealthStatus(json.overallStatus);
        setHealthHeadline(json.headline ?? null);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  // Silent background refresh of ledger records & health status when watermarks change
  useEffect(() => {
    return subscribe(['ledger'], () => {
      fetch('/api/records', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((json: { records?: LedgerRecord[] } | null) => {
          if (json?.records) setRecords(json.records);
        })
        .catch(() => undefined);
    });
  }, [subscribe]);

  useEffect(() => {
    return subscribe(['gateway'], () => {
      fetch('/api/health/self-check', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((json: { overallStatus?: SelfCheckSeverity; headline?: string } | null) => {
          if (!json?.overallStatus) return;
          setHealthStatus(json.overallStatus);
          setHealthHeadline(json.headline ?? null);
        })
        .catch(() => undefined);
    });
  }, [subscribe]);

  const navigate = (section: RailSection, subTab?: string) => {
    setActiveSection(section);
    if (section === 'patients' && subTab) {
      if (subTab === 'leads') setPatientsSubTab('leads');
      else if (subTab === 'inquiries' || subTab === 'receptionist' || subTab === 'bookings') {
        setPatientsSubTab('inquiries');
      } else if (subTab === 'answers' || subTab === 'miner' || subTab === 'kb' || subTab === 'contacts') {
        setPatientsSubTab('answers');
      } else setPatientsSubTab('queue');
    } else if (section === 'schedule' && subTab) {
      if (subTab === 'reminders') setScheduleSubTab('reminders');
      else if (subTab === 'calls') setScheduleSubTab('calls');
      else setScheduleSubTab('calendar');
    } else if (section === 'billing' && subTab) {
      if (subTab === 'ledger' || subTab === 'cashflow') setBillingSubTab('cashflow');
      else if (subTab === 'recurring' || subTab === 'bills') setBillingSubTab('bills');
      else if (subTab === 'review_queue' || subTab === 'digests') setBillingSubTab(subTab);
      else setBillingSubTab('approvals');
    } else if (section === 'assistant' && subTab) {
      setAssistantSubTab(subTab as AssistantSubTab);
    } else if (section === 'settings' && subTab) {
      if (subTab === 'connections' || subTab === 'team' || subTab === 'reports' || subTab === 'advanced' || subTab === 'health') {
        setSettingsSubTab(subTab);
      } else if (subTab === 'staff') setSettingsSubTab('team');
      else if (subTab === 'mcp') setSettingsSubTab('advanced');
      else setSettingsSubTab('health');
    }
  };

  const notifications = useMemo<NotificationAlert[]>(() => {
    const items: NotificationAlert[] = [];
    if (draftCount > 0) {
      items.push({
        id: 'drafts',
        tone: 'amber',
        title: `${draftCount} Payment${draftCount === 1 ? '' : 's'} Need Your OK`,
        detail: 'Check entries before adding them to clinic totals.',
        onClick: () => navigate('billing', 'approvals'),
      });
    }
    if (pendingBookingsCount > 0) {
      items.push({
        id: 'bookings',
        tone: 'emerald',
        title: `${pendingBookingsCount} Appointment Request${pendingBookingsCount === 1 ? '' : 's'}`,
        detail: 'Patients waiting for confirmation in New Inquiries.',
        onClick: () => navigate('patients', 'inquiries'),
      });
    }
    if (slaCount > 0) {
      items.push({
        id: 'sla',
        tone: 'rose',
        title: `${slaCount} Patient${slaCount === 1 ? '' : 's'} Waiting >15 min`,
        detail: 'Open Messages to reply quickly.',
        onClick: () => navigate('chats'),
      });
    }
    if (lowStockCount > 0) {
      items.push({
        id: 'stock',
        tone: 'rose',
        title: `${lowStockCount} Low Stock Item${lowStockCount === 1 ? '' : 's'}`,
        detail: 'Check clinic stock in Setup (Admin Mode).',
        onClick: () => navigate('settings', 'reports'),
      });
    }
    return items;
  }, [draftCount, pendingBookingsCount, slaCount, lowStockCount]);

  // ─── Existing API Handlers (100% contract preserved) ───
  const handleStatusChange = async (
    recordId: string,
    nextStatus: 'paid' | 'done' | 'void'
  ) => {
    setUpdatingId(recordId);
    try {
      const res = await fetch(`/api/records/${recordId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: nextStatus,
          actorName: 'Clinic Operator (Web)',
        }),
      });
      const json = (await res.json()) as {
        record?: LedgerRecord;
        stockDeductions?: Array<{ sku: string; deducted: number; newStock: number }>;
        error?: string;
      };
      if (!res.ok || !json.record) {
        pushToast(logAndFormatError('update-record', json.error), 'error');
        return;
      }
      setRecords((prev) =>
        prev.map((item) => (item.id === recordId ? json.record! : item))
      );
      if (json.stockDeductions && json.stockDeductions.length > 0) {
        setInventoryItems((prev) =>
          prev.map((inv) => {
            const match = json.stockDeductions!.find((d) => d.sku === inv.sku);
            return match ? { ...inv, current_stock: match.newStock } : inv;
          })
        );
      }
      pushToast(`Updated ${json.record.short_code} to "${json.record.status}".`, 'success');
    } finally {
      setUpdatingId(null);
    }
  };

  const handleApproveDraft = async (recordId: string) => {
    setUpdatingId(recordId);
    try {
      const res = await fetch(`/api/records/${recordId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'approve_draft',
          actorName: 'Clinic Operator (Web)',
        }),
      });
      const json = (await res.json()) as { record?: LedgerRecord; error?: string };
      if (!res.ok || !json.record) {
        pushToast(logAndFormatError('approve-draft', json.error), 'error');
        return;
      }
      setRecords((prev) =>
        prev.map((item) => (item.id === recordId ? json.record! : item))
      );
      pushToast(`Approved ${json.record.short_code} into confirmed ledger.`, 'success');
    } finally {
      setUpdatingId(null);
    }
  };

  const handleReviewAction = async (itemId: string, action: 'approve' | 'dismiss') => {
    setUpdatingId(itemId);
    try {
      const res = await fetch(`/api/review-queue/${itemId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, actorName: 'Clinic Operator (Web)' }),
      });
      const json = (await res.json()) as { record?: LedgerRecord; error?: string };
      if (!res.ok) {
        pushToast(json.error ?? 'Action failed', 'error');
        return;
      }
      setReviewQueue((prev) => prev.filter((q) => q.id !== itemId));
      if (action === 'approve' && json.record) {
        setRecords((prev) => [json.record!, ...prev]);
        pushToast(`Approved & logged ${json.record.short_code}.`, 'success');
      } else {
        pushToast('Dismissed AI review item.', 'info');
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const handleToggleModule = async (
    moduleKey:
      | 'ai_brain'
      | 'ai_receptionist'
      | 'digests'
      | 'cross_group'
      | 'erp_bus'
      | 'reminders'
      | 'super_assistant'
  ) => {
    setTogglingModule(moduleKey);
    try {
      const res = await fetch('/api/org/modules', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ module: moduleKey, enabled: !modules[moduleKey] }),
      });
      const json = (await res.json()) as {
        modules?: OrganizationModules;
        error?: string;
      };
      if (!res.ok || !json.modules) {
        pushToast(json.error ?? 'Failed to toggle module', 'error');
        return;
      }
      setModules(json.modules);
      pushToast(
        `${moduleKey} is now ${json.modules[moduleKey] ? 'ENABLED' : 'DISABLED'}.`,
        'success'
      );
    } finally {
      setTogglingModule(null);
    }
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSchedule(true);
    try {
      const res = await fetch('/api/digests/schedule', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          morning_roster_time: schedule.morning_roster_time,
          recall_time: schedule.recall_time,
          owner_digest_time: schedule.owner_digest_time,
          ops_group_jid: schedule.ops_group_jid,
          owner_group_jid: schedule.owner_group_jid,
          enabled_jobs: schedule.enabled_jobs,
        }),
      });
      const json = (await res.json()) as { schedule?: DigestSchedule; error?: string };
      if (!res.ok || !json.schedule) {
        pushToast(json.error ?? 'Failed to save schedule', 'error');
        return;
      }
      setSchedule(json.schedule);
      pushToast('Saved IST digest schedule.', 'success');
    } finally {
      setSavingSchedule(false);
    }
  };

  const handlePreviewDigest = async (jobType: DigestJobType) => {
    setPreviewLoading(jobType);
    try {
      const res = await fetch('/api/digests/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobType, saveRun: true }),
      });
      const json = (await res.json()) as {
        jobType?: DigestJobType;
        itemsCount?: number;
        summaryText?: string;
        run?: DigestRun | null;
        error?: string;
      };
      if (!res.ok || !json.summaryText || !json.jobType) {
        pushToast(json.error ?? 'Preview failed', 'error');
        return;
      }
      setPreviewResult({
        jobType: json.jobType,
        itemsCount: json.itemsCount ?? 0,
        summaryText: json.summaryText,
      });
      if (json.run) setDigestRuns((prev) => [json.run!, ...prev]);
    } finally {
      setPreviewLoading(null);
    }
  };

  const handleSaveRoutingRule = async (rule: GroupRoutingRule) => {
    setSavingRuleId(rule.id);
    try {
      const slaMinutes = Number(rule.config?.sla_minutes ?? 30);
      const res = await fetch('/api/workflows/rules', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: rule.id,
          target_group_jid: rule.target_group_jid,
          is_active: rule.is_active,
          ...(rule.trigger_event === 'task.sla_breached' ? { sla_minutes: slaMinutes } : {}),
        }),
      });
      const json = (await res.json()) as { rule?: GroupRoutingRule; error?: string };
      if (!res.ok || !json.rule) {
        pushToast(json.error ?? 'Failed to save routing rule', 'error');
        return;
      }
      setRoutingRules((prev) => prev.map((r) => (r.id === rule.id ? json.rule! : r)));
      pushToast(`Saved routing rule (${json.rule.trigger_event}).`, 'success');
    } finally {
      setSavingRuleId(null);
    }
  };

  const handleRestock = async (item: InventoryItem) => {
    const addQty = Number(restockQtyById[item.id] ?? '100');
    if (!Number.isFinite(addQty) || addQty <= 0) {
      pushToast('Enter a valid positive restock quantity.', 'warning');
      return;
    }
    setRestockingId(item.id);
    try {
      const res = await fetch(`/api/inventory/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ addQty, actorName: 'Clinic Operator (Web)' }),
      });
      const json = (await res.json()) as { item?: InventoryItem; error?: string };
      if (!res.ok || !json.item) {
        pushToast(json.error ?? 'Restock failed', 'error');
        return;
      }
      setInventoryItems((prev) => prev.map((it) => (it.id === item.id ? json.item! : it)));
      setRestockQtyById((prev) => ({ ...prev, [item.id]: '' }));
      pushToast(`Restocked ${json.item.sku}: ${json.item.current_stock} ${json.item.unit}.`, 'success');
    } finally {
      setRestockingId(null);
    }
  };

  const handleCreateApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) return;
    setCreatingKey(true);
    setCreatedPlaintextKey(null);
    try {
      const res = await fetch('/api/erp/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newKeyName.trim(), scopes: newKeyScopes }),
      });
      const json = (await res.json()) as {
        key?: ApiKeyRecord;
        plaintextKey?: string;
        error?: string;
      };
      if (!res.ok || !json.key || !json.plaintextKey) {
        pushToast(json.error ?? 'Failed to create API key', 'error');
        return;
      }
      setApiKeys((prev) => [json.key!, ...prev]);
      setCreatedPlaintextKey(json.plaintextKey);
      setNewKeyName('');
      pushToast('API key created — copy it now.', 'warning');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleRevokeApiKey = async (keyId: string) => {
    setUpdatingId(keyId);
    try {
      const res = await fetch(`/api/erp/keys?id=${encodeURIComponent(keyId)}`, {
        method: 'DELETE',
      });
      const json = (await res.json()) as { key?: ApiKeyRecord; error?: string };
      if (!res.ok || !json.key) {
        pushToast(json.error ?? 'Failed to revoke key', 'error');
        return;
      }
      setApiKeys((prev) => prev.map((k) => (k.id === keyId ? json.key! : k)));
      pushToast(`Revoked key ${json.key.key_prefix}.`, 'info');
    } finally {
      setUpdatingId(null);
    }
  };

  const handleCreateWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWebhookName.trim() || !newWebhookUrl.trim()) return;
    setCreatingWebhook(true);
    setCreatedSigningSecret(null);
    try {
      const res = await fetch('/api/erp/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newWebhookName.trim(),
          target_url: newWebhookUrl.trim(),
          event_filters: newWebhookFilters,
        }),
      });
      const json = (await res.json()) as {
        webhook?: WebhookEndpoint;
        signingSecret?: string;
        error?: string;
      };
      if (!res.ok || !json.webhook) {
        pushToast(json.error ?? 'Failed to register webhook', 'error');
        return;
      }
      setWebhookEndpoints((prev) => [json.webhook!, ...prev]);
      if (json.signingSecret) setCreatedSigningSecret(json.signingSecret);
      setNewWebhookName('');
      setNewWebhookUrl('');
      pushToast('Registered webhook endpoint.', 'success');
    } finally {
      setCreatingWebhook(false);
    }
  };

  const handleDeleteWebhook = async (id: string) => {
    setUpdatingId(id);
    try {
      const res = await fetch(`/api/erp/webhooks?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const json = (await res.json()) as { deleted?: boolean; error?: string };
      if (!res.ok || !json.deleted) {
        pushToast(json.error ?? 'Failed to delete webhook', 'error');
        return;
      }
      setWebhookEndpoints((prev) => prev.filter((w) => w.id !== id));
      pushToast('Deleted webhook endpoint.', 'info');
    } finally {
      setUpdatingId(null);
    }
  };

  const handleTestWebhook = async (endpointId: string) => {
    setTestingWebhookId(endpointId);
    try {
      const res = await fetch('/api/erp/webhooks/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpointId }),
      });
      const json = (await res.json()) as { delivery?: WebhookDelivery; error?: string };
      if (!res.ok || !json.delivery) {
        pushToast(json.error ?? 'Test ping failed', 'error');
        return;
      }
      setWebhookDeliveries((prev) => [json.delivery!, ...prev]);
      pushToast(`Test ping ${json.delivery.status.toUpperCase()}.`, 'info');
    } finally {
      setTestingWebhookId(null);
    }
  };

  const connectionStatus =
    healthStatus === 'ok'
      ? 'connected'
      : healthStatus === 'warning' || healthStatus === 'error'
        ? 'setup_needed'
        : connectionsCount && connectionsCount.connected === connectionsCount.total
          ? 'connected'
          : connectionsCount
            ? 'setup_needed'
            : 'connected';

  const connectionLabel =
    healthHeadline ??
    (connectionStatus === 'connected' ? 'All Systems Working' : 'Needs Setup');

  return (
    <AppShell
      activeSection={activeSection}
      onSelectSection={(sec) => navigate(sec)}
      onOpenConnections={() => navigate('settings', 'connections')}
      orgName={orgName}
      todayLabel={todayLabel}
      connectionStatus={connectionStatus}
      connectionLabel={connectionLabel}
      badges={{
        chats: unansweredCount,
        patients: pendingBookingsCount,
        schedule: remindersBadgeCount,
        billing: draftCount,
      }}
      notifications={notifications}
      onOpenSearch={() => setCommandOpen(true)}
    >
      {activeSection === 'today' && (
        <TodayHomeHub
          todayLabel={todayLabel}
          records={records}
          healthStatus={healthStatus}
          healthHeadline={healthHeadline}
          onOpenHealth={() => navigate('settings', 'health')}
          onOpenMessages={() => navigate('chats')}
          onOpenPatients={(sub) => navigate('patients', sub ?? 'queue')}
          onOpenSchedule={(sub) => navigate('schedule', sub ?? 'calendar')}
          onOpenMoney={(sub) => navigate('billing', sub ?? 'approvals')}
          onOpenDrafts={() => navigate('assistant', 'drafts')}
          onApproveDraft={async (id) => {
            await handleApproveDraft(id);
            triggerImmediatePulse();
          }}
          onRecordCreated={(rec) => {
            setRecords((prev) => [rec, ...prev]);
            triggerImmediatePulse();
          }}
        />
      )}

      {activeSection === 'chats' && (
        <WhatsAppSplitWorkspace
          records={records}
          onUnansweredCountChange={setUnansweredCount}
          onSlaCountChange={setSlaCount}
          onOpenBillingDrafts={() => navigate('billing', 'approvals')}
          onOpenPatientsBookings={() => navigate('patients', 'inquiries')}
          onOpenSchedule={() => navigate('schedule', 'reminders')}
        />
      )}

      {activeSection === 'patients' && (
        <PatientsHub
          initialSubTab={patientsSubTab}
          onPendingBookingsCountChange={setPendingBookingsCount}
        />
      )}

      {activeSection === 'schedule' && (
        <ScheduleHub
          initialSubTab={scheduleSubTab}
          onBadgeCountChange={setRemindersBadgeCount}
        />
      )}

      {activeSection === 'billing' && (
        <BillingHub
          initialSubTab={billingSubTab}
          initialSearch={billingSearch}
          records={records}
          audits={initialAudits}
          reviewQueue={reviewQueue}
          updatingId={updatingId}
          onApproveDraft={handleApproveDraft}
          onStatusChange={handleStatusChange}
          onReviewAction={handleReviewAction}
          schedule={schedule}
          setSchedule={setSchedule}
          savingSchedule={savingSchedule}
          onSaveSchedule={handleSaveSchedule}
          previewLoading={previewLoading}
          previewResult={previewResult}
          onPreviewDigest={handlePreviewDigest}
          digestRuns={digestRuns}
        />
      )}

      {activeSection === 'assistant' && (
        <AssistantHub initialSubTab={assistantSubTab} />
      )}

      {activeSection === 'settings' && (
        <SettingsHub
          initialSubTab={settingsSubTab}
          orgName={orgName}
          modules={modules}
          togglingModule={togglingModule}
          onToggleModule={handleToggleModule}
          onConnectedCountChange={handleConnectedCountChange}
          onHealthStatusChange={handleHealthStatusChange}
          dlqIssueCount={dlqIssueCount}
          lowStockCount={lowStockCount}
          reviewQueueCount={reviewQueue.length}
          activeWebhooksCount={webhookEndpoints.filter((w) => w.is_active).length}
          reportsSlot={
            <ReportsHub
              initialSubTab={reportsSubTab}
              erpEnabled={Boolean(modules.erp_bus)}
              audits={initialAudits}
              dlqIssueCount={dlqIssueCount}
              routingRules={routingRules}
              setRoutingRules={setRoutingRules}
              inventoryItems={inventoryItems}
              restockQtyById={restockQtyById}
              setRestockQtyById={setRestockQtyById}
              savingRuleId={savingRuleId}
              restockingId={restockingId}
              onSaveRoutingRule={handleSaveRoutingRule}
              onRestock={handleRestock}
              stateEvents={initialStateEvents}
              slaEscalations={initialSlaEscalations}
              apiKeys={apiKeys}
              newKeyName={newKeyName}
              setNewKeyName={setNewKeyName}
              newKeyScopes={newKeyScopes}
              setNewKeyScopes={setNewKeyScopes}
              creatingKey={creatingKey}
              createdPlaintextKey={createdPlaintextKey}
              onCreateApiKey={handleCreateApiKey}
              onRevokeApiKey={handleRevokeApiKey}
              webhookEndpoints={webhookEndpoints}
              webhookDeliveries={webhookDeliveries}
              newWebhookName={newWebhookName}
              setNewWebhookName={setNewWebhookName}
              newWebhookUrl={newWebhookUrl}
              setNewWebhookUrl={setNewWebhookUrl}
              newWebhookFilters={newWebhookFilters}
              setNewWebhookFilters={setNewWebhookFilters}
              creatingWebhook={creatingWebhook}
              createdSigningSecret={createdSigningSecret}
              testingWebhookId={testingWebhookId}
              onCreateWebhook={handleCreateWebhook}
              onDeleteWebhook={handleDeleteWebhook}
              onTestWebhook={handleTestWebhook}
              updatingId={updatingId}
            />
          }
        />
      )}

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        records={records}
        onNavigate={navigate}
        onJumpToRecord={(shortCode) => {
          setBillingSearch(shortCode);
          navigate('billing', 'cashflow');
        }}
        erpEnabled={Boolean(modules.erp_bus)}
      />
    </AppShell>
  );
}

function getActiveDomainsForSection(section: RailSection): SyncDomain[] {
  switch (section) {
    case 'today':
      return ['inbox', 'ledger', 'drafts', 'queue', 'calendar', 'calls', 'gateway'];
    case 'chats':
      return ['inbox', 'ledger', 'reminders'];
    case 'patients':
      return ['queue', 'leads', 'calendar', 'inbox'];
    case 'schedule':
      return ['calendar', 'calls', 'reminders'];
    case 'billing':
      return ['ledger', 'desk_logs'];
    case 'assistant':
      return ['assistant', 'drafts', 'desk_logs', 'media'];
    case 'settings':
      return ['gateway'];
  }
}

export default function LedgerDashboardClient(props: Props) {
  return (
    <UiModeProvider>
      <ToastProvider>
        <LiveSyncProvider activeDomains={getActiveDomainsForSection('today')}>
          <DashboardInner {...props} />
        </LiveSyncProvider>
      </ToastProvider>
    </UiModeProvider>
  );
}
