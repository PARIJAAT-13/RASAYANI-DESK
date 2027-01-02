'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SelfCheckItem, SelfCheckSeverity } from '@rasayani/shared/uxHelpers';
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { logAndFormatError } from '@/lib/friendlyError';

interface SelfCheckResponse {
  checkedAt: string;
  orgId: string;
  overallStatus: SelfCheckSeverity;
  okCount: number;
  warningCount: number;
  errorCount: number;
  headline: string;
  items: SelfCheckItem[];
  pending: {
    drafts: number;
    unansweredThreads: number;
    dueReminders: number;
  };
  features: Array<{
    label: string;
    table: string;
    ready: boolean;
    migrationFile: string;
  }>;
}

export default function SystemHealthCard({
  autoRun = true,
  onStatusChange,
  onOpenConnections,
}: {
  autoRun?: boolean;
  onStatusChange?: (status: SelfCheckSeverity, headline: string) => void;
  onOpenConnections?: () => void;
}) {
  const [result, setResult] = useState<SelfCheckResponse | null>(null);
  const [checking, setChecking] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  const didInitialRunRef = useRef(false);

  const runCheck = useCallback(async () => {
    setChecking(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/health/self-check', { cache: 'no-store' });
      const json = (await res.json()) as SelfCheckResponse & { error?: string };
      if (!res.ok) {
        setErrorMsg(logAndFormatError('self-check', json.error ?? 'Check failed'));
        return;
      }
      setResult(json);
      onStatusChangeRef.current?.(json.overallStatus, json.headline);
    } catch (err) {
      setErrorMsg(logAndFormatError('self-check', err));
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (!autoRun || didInitialRunRef.current) return;
    didInitialRunRef.current = true;
    void runCheck();
  }, [autoRun, runCheck]);

  const missingFeatures = (result?.features ?? []).filter((f) => !f.ready);

  return (
    <div className="space-y-5 rounded-2xl border border-[#E6ECE9] bg-white p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-[#0D8A5B]" />
            <h3 className="text-base font-bold text-[#0F1F1B]">
              Check Everything Is Working
            </h3>
          </div>
          <p className="mt-1 text-sm text-[#5B6E68]">
            Runs a safe 2-second check of your clinic database, WhatsApp links, AI helper, and reminders.
          </p>
        </div>
        <button
          type="button"
          disabled={checking}
          onClick={() => void runCheck()}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-[#0D8A5B] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#0A734B] disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`} />
          {checking ? 'Checking...' : 'Check Everything Now'}
        </button>
      </div>

      {errorMsg && (
        <div className="flex flex-col gap-3 rounded-xl border border-[#FECACA] bg-[#FEE2E2]/60 p-4 text-sm text-[#991B1B] sm:flex-row sm:items-center sm:justify-between">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => void runCheck()}
            className="shrink-0 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-[#991B1B] ring-1 ring-[#FECACA] hover:bg-[#FEE2E2]"
          >
            Try Again
          </button>
        </div>
      )}

      {result && (
        <>
          <div
            className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm font-semibold ${
              result.overallStatus === 'ok'
                ? 'border-[#BFE6D0] bg-[#E7F5EE] text-[#146C43]'
                : result.overallStatus === 'warning'
                  ? 'border-[#F6D57A] bg-[#FEF3C7] text-[#92400E]'
                  : 'border-[#FECACA] bg-[#FEE2E2] text-[#B91C1C]'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              {result.overallStatus === 'ok' ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : result.overallStatus === 'warning' ? (
                <AlertTriangle className="h-4 w-4" />
              ) : (
                <XCircle className="h-4 w-4" />
              )}
              {result.headline}
            </span>
            <span className="text-xs font-medium opacity-80 tabular-nums">
              {result.okCount} working · {result.warningCount} tips · {result.errorCount} issues
            </span>
          </div>

          <div className="divide-y divide-[#E6ECE9] rounded-xl border border-[#E6ECE9]">
            {result.items.map((item) => (
              <div
                key={item.id}
                className="flex flex-col gap-1.5 p-4 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="flex items-start gap-3">
                  {item.status === 'ok' ? (
                    <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#0D8A5B]" />
                  ) : item.status === 'warning' ? (
                    <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#D97706]" />
                  ) : (
                    <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#B91C1C]" />
                  )}
                  <div>
                    <div className="text-sm font-bold text-[#0F1F1B]">{item.label}</div>
                    <p className="text-sm text-[#5B6E68]">{item.summary}</p>
                    {item.fixHint && (
                      <p className="mt-1 rounded-lg bg-[#F6F8F7] px-2.5 py-1.5 text-xs text-[#0F3D33]">
                        <strong>How to fix:</strong> {item.fixHint}
                      </p>
                    )}
                  </div>
                </div>
                {(item.id === 'ai_brain' || item.id === 'whatsapp') &&
                  item.status !== 'ok' &&
                  onOpenConnections && (
                    <button
                      type="button"
                      onClick={onOpenConnections}
                      className="shrink-0 rounded-lg border border-[#D1DDD8] bg-white px-3 py-1.5 text-xs font-semibold text-[#0F3D33] hover:bg-[#EDF7F2]"
                    >
                      Open Setup
                    </button>
                  )}
              </div>
            ))}
          </div>

          {missingFeatures.length > 0 && (
            <div className="rounded-xl border border-[#F6D57A] bg-[#FFFBEB] p-4">
              <div className="text-sm font-bold text-[#92400E]">
                Optional Clinic Screens Waiting for One-Time Setup
              </div>
              <p className="mt-0.5 text-xs text-[#92400E]/90">
                Ask your technician (or paste the listed file in Supabase SQL Editor) to turn on these screens:
              </p>
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {missingFeatures.map((f) => (
                  <div
                    key={f.table}
                    className="flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-xs ring-1 ring-[#FDE68A]"
                  >
                    <span className="font-semibold text-[#0F1F1B]">{f.label}</span>
                    <span className="font-mono text-[10px] text-[#92400E]">
                      {f.migrationFile}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
