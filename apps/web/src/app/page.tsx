import { getISTDayBounds } from '@rasayani/shared/parser';
import type {
  AIReviewQueueItem,
  ApiKeyRecord,
  AuditLog,
  DigestRun,
  DigestSchedule,
  GroupRoutingRule,
  InventoryItem,
  LedgerRecord,
  Organization,
  OrganizationModules,
  SlaEscalation,
  StateMachineEvent,
  WebhookDelivery,
  WebhookEndpoint,
} from '@rasayani/shared/types';
import LedgerDashboardClient from '@/components/LedgerDashboardClient';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const DEFAULT_MODULES: OrganizationModules = {
  core: true,
  ai_brain: false,
  digests: false,
  cross_group: false,
  erp_bus: false,
  voice_ocr: false,
  reminders: false,
  analytics: false,
};

function createDefaultSchedule(orgId: string): DigestSchedule {
  return {
    org_id: orgId,
    morning_roster_time: '08:30',
    recall_time: '10:00',
    owner_digest_time: '21:00',
    ops_group_jid: null,
    owner_group_jid: null,
    enabled_jobs: {
      morning_roster: true,
      dues_recall: true,
      owner_digest: true,
    },
    updated_at: new Date().toISOString(),
  };
}

export default async function HomePage() {
  const { dateLabel } = getISTDayBounds();

  if (!isSupabaseConfigured()) {
    return (
      <main className="mx-auto max-w-3xl px-6 py-16">
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-amber-900">
          <h1 className="text-xl font-bold">Rasayani Desk — Setup Required</h1>
          <p className="mt-2 text-sm">
            Configure <code>SUPABASE_URL</code> (or{' '}
            <code>NEXT_PUBLIC_SUPABASE_URL</code>) and{' '}
            <code>SUPABASE_SERVICE_ROLE_KEY</code> in your environment to view
            the live clinic ledger.
          </p>
        </div>
      </main>
    );
  }

  const supabase = createServerSupabaseClient();
  const orgId = getOrgId();

  const [
    { data: orgData },
    { data: recordsData },
    { data: auditData },
    { data: reviewData },
    { count: dlqPendingCount },
    { data: scheduleData },
    { data: digestRunsData },
    { data: routingRulesData },
    { data: inventoryData },
    { data: stateEventsData },
    { data: slaEscalationsData },
    { data: apiKeysData },
    { data: webhookEndpointsData },
    { data: webhookDeliveriesData },
  ] = await Promise.all([
    supabase.from('organizations').select('*').eq('id', orgId).maybeSingle(),
    supabase
      .from('ledger_records')
      .select('*')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(100),
    supabase
      .from('audit_logs')
      .select('*')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(15),
    supabase
      .from('ai_review_queue')
      .select('*')
      .eq('org_id', orgId)
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
      .limit(100),
    supabase
      .from('failed_events')
      .select('id', { count: 'exact', head: true })
      .eq('org_id', orgId)
      .in('status', ['pending', 'dead']),
    supabase
      .from('digest_schedules')
      .select('*')
      .eq('org_id', orgId)
      .maybeSingle(),
    supabase
      .from('digest_runs')
      .select('*')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(25),
    supabase
      .from('group_routing_rules')
      .select('*')
      .eq('org_id', orgId)
      .order('created_at', { ascending: true }),
    supabase
      .from('inventory_items')
      .select('*')
      .eq('org_id', orgId)
      .order('sku', { ascending: true }),
    supabase
      .from('state_machine_events')
      .select('*')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(25),
    supabase
      .from('sla_escalations')
      .select('*')
      .eq('org_id', orgId)
      .order('escalated_at', { ascending: false })
      .limit(25),
    supabase
      .from('api_keys')
      .select('id, org_id, name, key_prefix, scopes, is_active, last_used_at, created_at')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false }),
    supabase
      .from('webhook_endpoints')
      .select('*')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false }),
    supabase
      .from('webhook_deliveries')
      .select('*')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(25),
  ]);

  const org = orgData as Organization | null;
  const records: LedgerRecord[] = (recordsData ?? []).map((row) => ({
    ...(row as LedgerRecord),
    amount_inr:
      row.amount_inr === null || row.amount_inr === undefined
        ? null
        : Number(row.amount_inr),
    ai_confidence:
      row.ai_confidence === null || row.ai_confidence === undefined
        ? null
        : Number(row.ai_confidence),
  }));
  const audits = (auditData ?? []) as AuditLog[];
  const reviewQueue: AIReviewQueueItem[] = (reviewData ?? []).map((row) => ({
    ...(row as AIReviewQueueItem),
    confidence: Number(row.confidence),
  }));

  const digestSchedule =
    (scheduleData as DigestSchedule | null) ?? createDefaultSchedule(orgId);
  const digestRuns = (digestRunsData ?? []) as DigestRun[];
  const routingRules = (routingRulesData ?? []) as GroupRoutingRule[];
  const inventoryItems: InventoryItem[] = (inventoryData ?? []).map((row) => ({
    ...(row as InventoryItem),
    current_stock: Number(row.current_stock),
    low_stock_threshold: Number(row.low_stock_threshold),
  }));
  const stateMachineEvents = (stateEventsData ?? []) as StateMachineEvent[];
  const slaEscalations = (slaEscalationsData ?? []) as SlaEscalation[];
  const apiKeys = (apiKeysData ?? []) as ApiKeyRecord[];
  const webhookEndpoints = ((webhookEndpointsData ?? []) as WebhookEndpoint[]).map(
    (w) => ({
      ...w,
      signing_secret:
        w.signing_secret.length > 8
          ? `whsec_****${w.signing_secret.slice(-4)}`
          : 'whsec_****',
    })
  );
  const webhookDeliveries = (webhookDeliveriesData ?? []) as WebhookDelivery[];

  return (
    <main>
      <LedgerDashboardClient
        orgName={org?.name ?? 'Rasayani Ayurveda, Hyderabad'}
        todayLabel={dateLabel}
        initialRecords={records}
        initialAudits={audits}
        initialReviewQueue={reviewQueue}
        initialModules={org?.modules ?? DEFAULT_MODULES}
        dlqIssueCount={dlqPendingCount ?? 0}
        initialDigestSchedule={digestSchedule}
        initialDigestRuns={digestRuns}
        initialRoutingRules={routingRules}
        initialInventoryItems={inventoryItems}
        initialStateEvents={stateMachineEvents}
        initialSlaEscalations={slaEscalations}
        initialApiKeys={apiKeys}
        initialWebhookEndpoints={webhookEndpoints}
        initialWebhookDeliveries={webhookDeliveries}
      />
    </main>
  );
}
