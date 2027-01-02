'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { MaskedIntegrationField } from '@rasayani/shared/integrations';
import {
  CheckCircle2,
  Copy,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  MessageSquare,
  PlugZap,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Users,
  Volume2,
  XCircle,
} from 'lucide-react';

interface ProviderSection {
  status: 'connected' | 'error' | 'configured' | 'missing';
  fields: MaskedIntegrationField[];
  webhookPath?: string;
  lastTestMessage: string | null;
  lastTestedAt: string | null;
}

interface IntegrationsPayload {
  orgId: string;
  meta_whatsapp: ProviderSection;
  gemini_ai: ProviderSection;
  staff_groups: {
    status: 'connected' | 'missing';
    ops_group_jids: string[];
    owner_group_jid: string | null;
    admin_alert_jid: string | null;
    assistant_jid: string | null;
  };
  optional_services: ProviderSection;
  systemHealth: {
    supabaseConnected: boolean;
    migrations: {
      core_001_005: boolean;
      hardening_006: boolean;
      receptionist_007: boolean;
      bookings_008: boolean;
      vault_009: boolean;
    };
    envMasterKeySet: boolean;
    adminPinRequired: boolean;
    connectedCount: number;
    totalCount: number;
  };
}

const STATUS_PILL: Record<string, string> = {
  connected: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  configured: 'bg-sky-100 text-sky-800 border-sky-200',
  error: 'bg-rose-100 text-rose-800 border-rose-200',
  missing: 'bg-amber-100 text-amber-800 border-amber-200',
};

const SOURCE_BADGE: Record<string, string> = {
  dashboard: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  env: 'bg-sky-50 text-sky-700 ring-sky-200',
  default: 'bg-slate-100 text-slate-600 ring-slate-200',
  missing: 'bg-amber-50 text-amber-700 ring-amber-200',
};

function generateRandomToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return (
    'rd_vt_' +
    Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  );
}

import { useUiMode } from './ui/UiModeProvider';
import { logAndFormatError } from '@/lib/friendlyError';

export default function ConnectionsPanel({
  onConnectedCountChange,
}: {
  onConnectedCountChange?: (count: number, total: number) => void;
}) {
  const { isAdmin } = useUiMode();
  const [data, setData] = useState<IntegrationsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [adminPin, setAdminPin] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [visibleSecrets, setVisibleSecrets] = useState<Record<string, boolean>>({});
  const [webhookUrl, setWebhookUrl] = useState('/api/whatsapp/cloud');

  // Form inputs — secrets stay strictly blank until user types a new value
  const [metaDraft, setMetaDraft] = useState<Record<string, string>>({});
  const [geminiDraft, setGeminiDraft] = useState<Record<string, string>>({});
  const [optionalDraft, setOptionalDraft] = useState<Record<string, string>>({});
  const [staffDraft, setStaffDraft] = useState({
    ops_primary: '',
    owner_group_jid: '',
    admin_alert_jid: '',
    assistant_jid: '',
  });
  const [testBanner, setTestBanner] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});

  // Keep parent callback & pin in refs so mount/load effects never loop on re-renders
  const onConnectedCountChangeRef = useRef(onConnectedCountChange);
  onConnectedCountChangeRef.current = onConnectedCountChange;
  const didInitialLoadRef = useRef(false);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setWebhookUrl(`${window.location.origin}/api/whatsapp/cloud`);
    }
  }, []);

  const showToast = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    setTimeout(() => setToast(null), 5000);
  };

  const authHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (adminPin.trim()) {
      headers['x-admin-pin'] = adminPin.trim();
    }
    return headers;
  }, [adminPin]);

  const hydrateFromPayload = useCallback((payload: IntegrationsPayload) => {
    setData(payload);
    onConnectedCountChangeRef.current?.(
      payload.systemHealth.connectedCount,
      payload.systemHealth.totalCount
    );

      // Only pre-populate NON-secret fields and group JIDs; secret inputs always stay blank!
      const nextMeta: Record<string, string> = {};
      for (const f of payload.meta_whatsapp.fields) {
        nextMeta[f.key] = f.isSecret ? '' : f.displayValue ?? f.defaultValue ?? '';
      }
      setMetaDraft(nextMeta);

      const nextGemini: Record<string, string> = {};
      for (const f of payload.gemini_ai.fields) {
        nextGemini[f.key] = f.isSecret ? '' : f.displayValue ?? f.defaultValue ?? '';
      }
      setGeminiDraft(nextGemini);

      const nextOpt: Record<string, string> = {};
      for (const f of payload.optional_services.fields) {
        nextOpt[f.key] = f.isSecret ? '' : f.displayValue ?? '';
      }
      setOptionalDraft(nextOpt);

      setStaffDraft({
        ops_primary: payload.staff_groups.ops_group_jids[0] ?? '',
        owner_group_jid: payload.staff_groups.owner_group_jid ?? '',
        admin_alert_jid: payload.staff_groups.admin_alert_jid ?? '',
        assistant_jid: payload.staff_groups.assistant_jid ?? '',
      });
  }, []);

  const loadIntegrations = useCallback(async () => {
    setLoading(true);
    setPinError(null);
    try {
      const res = await fetch('/api/integrations', {
        cache: 'no-store',
        headers: authHeaders(),
      });
      const json = (await res.json()) as IntegrationsPayload & { error?: string };
      if (res.status === 401) {
        setPinError(json.error ?? 'Admin PIN required.');
        setData(null);
        return;
      }
      if (!res.ok) {
        showToast('err', logAndFormatError('load-integrations', json.error));
        return;
      }
      hydrateFromPayload(json);
    } catch (err) {
      showToast('err', logAndFormatError('load-integrations', err));
    } finally {
      setLoading(false);
    }
  }, [authHeaders, hydrateFromPayload]);

  useEffect(() => {
    if (didInitialLoadRef.current) return;
    didInitialLoadRef.current = true;
    void loadIntegrations();
  }, [loadIntegrations]);

  const handleSaveProvider = async (
    provider: 'meta_whatsapp' | 'gemini_ai' | 'staff_groups' | 'optional_services',
    testAfter = false
  ) => {
    setBusyKey(`${provider}:${testAfter ? 'test' : 'save'}`);
    try {
      const values =
        provider === 'meta_whatsapp'
          ? metaDraft
          : provider === 'gemini_ai'
            ? geminiDraft
            : provider === 'optional_services'
              ? optionalDraft
              : {
                  ops_group_jids: staffDraft.ops_primary.trim()
                    ? [staffDraft.ops_primary.trim()]
                    : [],
                  owner_group_jid: staffDraft.owner_group_jid.trim() || null,
                  admin_alert_jid: staffDraft.admin_alert_jid.trim() || null,
                  assistant_jid: staffDraft.assistant_jid.trim() || null,
                };

      const saveRes = await fetch('/api/integrations/save', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ provider, values }),
      });
      const saveJson = (await saveRes.json()) as IntegrationsPayload & {
        error?: string;
        updatedKeys?: string[];
      };
      if (!saveRes.ok) {
        showToast('err', saveJson.error ?? 'Failed to save configuration.');
        return;
      }

      hydrateFromPayload(saveJson);
      showToast(
        'ok',
        saveJson.updatedKeys && saveJson.updatedKeys.length > 0
          ? `Saved ${saveJson.updatedKeys.length} setting(s) securely to vault.`
          : 'No new values to update (existing secrets preserved).'
      );

      if (testAfter && provider !== 'optional_services') {
        await handleTestProvider(provider);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestProvider = async (
    provider:
      | 'meta_whatsapp'
      | 'gemini_ai'
      | 'staff_groups'
      | 'supabase'
      | 'voice_clone'
  ) => {
    setBusyKey(`${provider}:ping`);
    try {
      const res = await fetch('/api/integrations/test', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ provider }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        status: 'connected' | 'error';
        message: string;
        error?: string;
      };
      if (!res.ok && !json.message) {
        showToast('err', json.error ?? 'Connection test failed.');
        return;
      }
      setTestBanner((prev) => ({
        ...prev,
        [provider]: { ok: Boolean(json.ok), message: json.message ?? json.error ?? '' },
      }));
      await loadIntegrations();
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevertKey = async (key: string) => {
    setBusyKey(`revert:${key}`);
    try {
      const res = await fetch(`/api/integrations/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      const json = (await res.json()) as IntegrationsPayload & { error?: string };
      if (!res.ok) {
        showToast('err', json.error ?? `Failed to revert ${key}.`);
        return;
      }
      hydrateFromPayload(json);
      showToast('ok', `Reverted ${key} back to .env / default.`);
    } finally {
      setBusyKey(null);
    }
  };

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      showToast('ok', `Copied ${label}.`);
    } catch {
      showToast('err', 'Clipboard permission denied.');
    }
  };

  const renderFieldInput = (
    field: MaskedIntegrationField,
    draft: Record<string, string>,
    setDraft: React.Dispatch<React.SetStateAction<Record<string, string>>>
  ) => {
    const isShown = Boolean(visibleSecrets[field.key]);
    const placeholder = field.isSecret
      ? field.configured
        ? `Saved securely (${field.displayValue ?? '••••'}) — paste to replace`
        : field.placeholder ?? 'Paste secret value'
      : field.placeholder ?? '';

    return (
      <div key={field.key} className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-xs font-semibold text-slate-700">
            {field.label}{' '}
            <span className="font-mono text-[10px] font-normal text-slate-400">
              {field.key}
            </span>
          </label>
          <div className="flex items-center gap-1.5">
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${
                SOURCE_BADGE[field.source] ?? SOURCE_BADGE.missing
              }`}
            >
              {field.source}
            </span>
            {field.canRevert && (
              <button
                type="button"
                disabled={busyKey === `revert:${field.key}`}
                onClick={() => void handleRevertKey(field.key)}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                title="Revert dashboard override to .env/default"
              >
                <RotateCcw className="h-3 w-3" />
                Revert
              </button>
            )}
          </div>
        </div>

        <div className="flex gap-2">
          {field.key === 'GEMINI_MODEL' ? (
            <select
              value={draft[field.key] ?? 'gemini-2.5-flash'}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
              }
              className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="gemini-2.5-flash">gemini-2.5-flash (Recommended)</option>
              <option value="gemini-2.5-pro">gemini-2.5-pro</option>
              <option value="gemini-2.0-flash">gemini-2.0-flash</option>
            </select>
          ) : (
            <div className="relative flex-1">
              <input
                type={field.isSecret && !isShown ? 'password' : 'text'}
                autoComplete="off"
                value={draft[field.key] ?? ''}
                placeholder={placeholder}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
                }
                className="w-full rounded-lg border border-slate-200 px-3 py-2 pr-9 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              {field.isSecret && (
                <button
                  type="button"
                  onClick={() =>
                    setVisibleSecrets((prev) => ({
                      ...prev,
                      [field.key]: !prev[field.key],
                    }))
                  }
                  className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-700"
                  title={isShown ? 'Hide typed text' : 'Show typed text'}
                >
                  {isShown ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              )}
            </div>
          )}

          {field.key === 'META_WA_VERIFY_TOKEN' && (
            <button
              type="button"
              onClick={() => {
                const token = generateRandomToken();
                setDraft((prev) => ({ ...prev, META_WA_VERIFY_TOKEN: token }));
                setVisibleSecrets((prev) => ({ ...prev, META_WA_VERIFY_TOKEN: true }));
                showToast('ok', 'Generated verify token — click Save Changes to store it.');
              }}
              className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Generate
            </button>
          )}
        </div>
      </div>
    );
  };

  if (pinError) {
    return (
      <section className="mx-auto max-w-md rounded-xl border border-amber-200 bg-amber-50 p-6 text-center shadow-sm">
        <Lock className="mx-auto h-8 w-8 text-amber-700" />
        <h2 className="mt-3 text-base font-bold text-amber-900">
          Admin PIN Required
        </h2>
        <p className="mt-1 text-xs text-amber-800">{pinError}</p>
        <div className="mt-4 flex gap-2">
          <input
            type="password"
            value={adminPin}
            onChange={(e) => setAdminPin(e.target.value)}
            placeholder="Enter DASHBOARD_ADMIN_PIN"
            className="flex-1 rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm"
          />
          <button
            type="button"
            onClick={() => void loadIntegrations()}
            className="rounded-lg bg-amber-700 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-800"
          >
            Unlock
          </button>
        </div>
      </section>
    );
  }

  const health = data?.systemHealth;
  const connected = health?.connectedCount ?? 0;
  const total = health?.totalCount ?? 4;
  const pct = Math.round((connected / total) * 100);

  return (
    <div className="space-y-6">
      {toast && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-sm font-medium ${
            toast.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Top Overview Banner */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200">
                <ShieldCheck className="h-3.5 w-3.5" />
                Encrypted Server Vault (AES-256-GCM)
              </span>
              <span className="text-xs font-semibold text-slate-600">
                {connected} / {total} Connected
              </span>
            </div>
            <h2 className="mt-2 text-lg font-bold text-slate-900">
              Connections &amp; API Keys
            </h2>
            <p className="text-xs text-slate-500">
              Manage Meta Cloud API, Gemini AI, and internal WhatsApp group JIDs
              in one place. Changes apply live in both <code>apps/web</code> and{' '}
              <code>apps/gateway</code> with zero restart.
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadIntegrations()}
            className="inline-flex items-center gap-1.5 self-start rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {/* Progress Bar */}
        <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className="h-full rounded-full bg-emerald-600 transition-all"
            style={{ width: `${pct}%` }}
          />
        </div>

        {/* Migration Chips (Admin Mode only) */}
        {isAdmin && health && (
          <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-slate-500">Migrations:</span>
            {(
              [
                ['001–005 Core', health.migrations.core_001_005],
                ['006 Hardening', health.migrations.hardening_006],
                ['007 Receptionist', health.migrations.receptionist_007],
                ['008 Bookings', health.migrations.bookings_008],
                ['009 Vault', health.migrations.vault_009],
              ] as Array<[string, boolean]>
            ).map(([label, ok]) => (
              <span
                key={label}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-semibold ${
                  ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-amber-200 bg-amber-50 text-amber-800'
                }`}
              >
                {ok ? (
                  <CheckCircle2 className="h-3 w-3" />
                ) : (
                  <XCircle className="h-3 w-3" />
                )}
                {label}
              </span>
            ))}
          </div>
        )}

        {health?.adminPinRequired && (
          <div className="mt-4 flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
            <Lock className="h-4 w-4 text-slate-500" />
            <input
              type="password"
              value={adminPin}
              onChange={(e) => setAdminPin(e.target.value)}
              placeholder="Admin PIN active for saves"
              className="flex-1 bg-transparent text-xs focus:outline-none"
            />
          </div>
        )}
      </section>

      {data && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Card 1: Meta WhatsApp Cloud API */}
          <section className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="rounded-lg bg-emerald-50 p-2 text-emerald-700">
                    <MessageSquare className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-[#0F1F1B]">
                      Patient WhatsApp Line
                    </h3>
                    <p className="text-xs text-[#5B6E68]">
                      Auto-connect link &amp; sender for patient inquiries and booking replies
                    </p>
                  </div>
                </div>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                    STATUS_PILL[data.meta_whatsapp.status]
                  }`}
                >
                  {data.meta_whatsapp.status === 'missing'
                    ? 'Not connected yet'
                    : data.meta_whatsapp.status}
                </span>
              </div>

              {/* Copy Webhook URL */}
              <div className="rounded-lg border border-sky-200 bg-sky-50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-sky-900">
                    Webhook Callback URL
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyText(webhookUrl, 'Webhook URL')}
                    className="inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 text-[11px] font-semibold text-sky-800 ring-1 ring-sky-200 hover:bg-sky-100"
                  >
                    <Copy className="h-3 w-3" />
                    Copy
                  </button>
                </div>
                <code className="mt-1 block break-all text-[11px] text-sky-800">
                  {webhookUrl}
                </code>
                <p className="mt-1 text-[10px] text-sky-700">
                  Paste this URL &amp; your Verify Token into Meta Developers →
                  WhatsApp → Configuration.
                </p>
              </div>

              <div className="space-y-3">
                {data.meta_whatsapp.fields.map((f) =>
                  renderFieldInput(f, metaDraft, setMetaDraft)
                )}
              </div>

              {(testBanner.meta_whatsapp || data.meta_whatsapp.lastTestMessage) && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    (testBanner.meta_whatsapp?.ok ??
                    data.meta_whatsapp.status === 'connected')
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-rose-200 bg-rose-50 text-rose-800'
                  }`}
                >
                  {testBanner.meta_whatsapp?.message ??
                    data.meta_whatsapp.lastTestMessage}
                </div>
              )}
            </div>

            <div className="mt-5 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => void handleSaveProvider('meta_whatsapp', false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                Save Changes
              </button>
              <button
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => void handleSaveProvider('meta_whatsapp', true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                <PlugZap className="h-3.5 w-3.5" />
                {busyKey === 'meta_whatsapp:test' || busyKey === 'meta_whatsapp:ping'
                  ? 'Testing...'
                  : 'Save & Test Connection'}
              </button>
            </div>
          </section>

          {/* Card 2: Google Gemini AI */}
          <section className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="rounded-lg bg-violet-50 p-2 text-violet-700">
                    <Sparkles className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Google Gemini AI
                    </h3>
                    <p className="text-xs text-slate-500">
                      Shared across Module 1 Brain &amp; AI Receptionist Q&amp;A
                    </p>
                  </div>
                </div>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase ${
                    STATUS_PILL[data.gemini_ai.status]
                  }`}
                >
                  {data.gemini_ai.status}
                </span>
              </div>

              <div className="space-y-3">
                {data.gemini_ai.fields.map((f) =>
                  renderFieldInput(f, geminiDraft, setGeminiDraft)
                )}
              </div>

              {(testBanner.gemini_ai || data.gemini_ai.lastTestMessage) && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    (testBanner.gemini_ai?.ok ?? data.gemini_ai.status === 'connected')
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-rose-200 bg-rose-50 text-rose-800'
                  }`}
                >
                  {testBanner.gemini_ai?.message ?? data.gemini_ai.lastTestMessage}
                </div>
              )}
            </div>

            <div className="mt-5 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => void handleSaveProvider('gemini_ai', true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-violet-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-800 disabled:opacity-50"
              >
                <PlugZap className="h-3.5 w-3.5" />
                {busyKey === 'gemini_ai:test' || busyKey === 'gemini_ai:ping'
                  ? 'Testing...'
                  : 'Save & Test Connection'}
              </button>
            </div>
          </section>

          {/* Card 3: Internal WhatsApp Staff Group JIDs */}
          <section className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="rounded-lg bg-teal-50 p-2 text-teal-700">
                    <Users className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Internal WhatsApp Staff Group JIDs
                    </h3>
                    <p className="text-xs text-slate-500">
                      Destination groups for privacy-safe LD-xxxx alerts &amp; digests
                    </p>
                  </div>
                </div>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase ${
                    STATUS_PILL[data.staff_groups.status]
                  }`}
                >
                  {data.staff_groups.status}
                </span>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600">
                After scanning the Baileys QR in <code>apps/gateway</code>, send 1
                message in your staff group and paste its{' '}
                <code>1203...@g.us</code> ID here — no SQL required.
              </div>

              <div className="space-y-3">
                <div>
                  <label className="text-xs font-semibold text-slate-700">
                    Ops Group JID (primary)
                  </label>
                  <input
                    type="text"
                    placeholder="12036304...@g.us"
                    value={staffDraft.ops_primary}
                    onChange={(e) =>
                      setStaffDraft((prev) => ({
                        ...prev,
                        ops_primary: e.target.value,
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700">
                    Owner Group JID
                  </label>
                  <input
                    type="text"
                    placeholder="12036305...@g.us"
                    value={staffDraft.owner_group_jid}
                    onChange={(e) =>
                      setStaffDraft((prev) => ({
                        ...prev,
                        owner_group_jid: e.target.value,
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="text-xs font-semibold text-slate-700">
                      Admin Alert JID
                    </label>
                    <input
                      type="text"
                      placeholder="9198...@s.whatsapp.net"
                      value={staffDraft.admin_alert_jid}
                      onChange={(e) =>
                        setStaffDraft((prev) => ({
                          ...prev,
                          admin_alert_jid: e.target.value,
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-700">
                      Assistant JID
                    </label>
                    <input
                      type="text"
                      placeholder="9199...@s.whatsapp.net"
                      value={staffDraft.assistant_jid}
                      onChange={(e) =>
                        setStaffDraft((prev) => ({
                          ...prev,
                          assistant_jid: e.target.value,
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                    />
                  </div>
                </div>
              </div>

              {testBanner.staff_groups && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    testBanner.staff_groups.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-rose-200 bg-rose-50 text-rose-800'
                  }`}
                >
                  {testBanner.staff_groups.message}
                </div>
              )}
            </div>

            <div className="mt-5 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => void handleSaveProvider('staff_groups', true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                Save &amp; Verify
              </button>
            </div>
          </section>

          {/* Card 4: Supabase Bootstrap & Optional Add-ons */}
          <section className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="rounded-lg bg-sky-50 p-2 text-sky-700">
                    <Database className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Supabase Bootstrap &amp; Optional Add-ons
                    </h3>
                    <p className="text-xs text-slate-500">
                      Read-only DB health &amp; future Whisper fallback key
                    </p>
                  </div>
                </div>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase ${
                    data.systemHealth.supabaseConnected
                      ? STATUS_PILL.connected
                      : STATUS_PILL.error
                  }`}
                >
                  {data.systemHealth.supabaseConnected ? 'connected' : 'error'}
                </span>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                <code>SUPABASE_URL</code> and <code>SUPABASE_SERVICE_ROLE_KEY</code>{' '}
                remain environment-backed for bootstrap security. Master vault
                encryption key:{' '}
                <strong>
                  {data.systemHealth.envMasterKeySet ? 'Available' : 'Missing'}
                </strong>
                .
              </div>

              {testBanner.supabase && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    testBanner.supabase.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-amber-200 bg-amber-50 text-amber-800'
                  }`}
                >
                  {testBanner.supabase.message}
                </div>
              )}

              <div className="border-t border-slate-100 pt-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                  <KeyRound className="h-3.5 w-3.5" />
                  Optional Services (Whisper Fallback)
                </div>
                {data.optional_services.fields
                  .filter((f) => !f.key.startsWith('VOICE_CLONE_'))
                  .map((f) => renderFieldInput(f, optionalDraft, setOptionalDraft))}
              </div>
            </div>

            <div className="mt-5 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => void handleTestProvider('supabase')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Recheck Health
              </button>
              <button
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => void handleSaveProvider('optional_services', false)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                Save Optional Key
              </button>
            </div>
          </section>

          {/* Card 5: Update 9 Voice Clone Engine (Local ₹0 XTTS or Cloud TTS) */}
          <section className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-2">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="rounded-lg bg-emerald-50 p-2 text-emerald-700">
                    <Volume2 className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Voice Clone Engine (Update 9 Custom PTT Reminders)
                    </h3>
                    <p className="text-xs text-slate-500">
                      Optional local Coqui XTTS-v2 microservice (<code>services/voice-cloner</code>) or cloud TTS endpoint. Exact Uploaded Clips &amp; Edge Neural TTS work at ₹0 with zero setup.
                    </p>
                  </div>
                </div>
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold uppercase text-emerald-800">
                  ₹0 Ready
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {data.optional_services.fields
                  .filter((f) => f.key.startsWith('VOICE_CLONE_'))
                  .map((f) => renderFieldInput(f, optionalDraft, setOptionalDraft))}
              </div>

              {testBanner.voice_clone && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    testBanner.voice_clone.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-amber-200 bg-amber-50 text-amber-800'
                  }`}
                >
                  {testBanner.voice_clone.message}
                </div>
              )}
            </div>

            <div className="mt-5 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => void handleSaveProvider('optional_services', false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                Save Voice Config
              </button>
              <button
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => void handleTestProvider('voice_clone')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                <PlugZap className="h-3.5 w-3.5" />
                {busyKey === 'voice_clone:ping' ? 'Pinging...' : 'Test Health'}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
