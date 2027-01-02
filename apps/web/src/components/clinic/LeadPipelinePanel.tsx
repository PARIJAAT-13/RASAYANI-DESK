'use client';

import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { formatINR } from '@rasayani/shared/parser';
import { buildWaMeQrLink } from '@rasayani/shared/clinicSuite';
import type {
  ClinicLead,
  ClinicLeadSource,
  ClinicLeadStage,
  LeadQrCampaign,
} from '@rasayani/shared/types';
import {
  ArrowRight,
  Copy,
  Download,
  Pause,
  Play,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Star,
  X,
} from 'lucide-react';
import { DrawerModal, StatCard, StatusBadge } from '../ui/Primitives';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useToast } from '../ui/ToastProvider';

const KANBAN_STAGES: Array<{
  id: ClinicLeadStage;
  label: string;
  next: ClinicLeadStage | null;
  nextLabel: string;
}> = [
  { id: 'new', label: 'New', next: 'contacted', nextLabel: 'Mark Contacted' },
  { id: 'contacted', label: 'Contacted', next: 'consult_booked', nextLabel: 'Book Consult' },
  { id: 'consult_booked', label: 'Consult Booked', next: 'visited', nextLabel: 'Mark Visited' },
  { id: 'visited', label: 'Visited', next: 'repeat_patient', nextLabel: 'Repeat Patient' },
  { id: 'repeat_patient', label: 'Repeat Patient', next: null, nextLabel: '' },
];

interface LeadsKpis {
  newCount: number;
  activeDrips: number;
  conversionPct: number;
  pipelineValueInr: number;
}

function formatDripCountdown(nextIso: string | null): string {
  if (!nextIso) return '';
  const diffMin = Math.max(0, Math.round((new Date(nextIso).getTime() - Date.now()) / 60_000));
  if (diffMin < 60) return `in ${diffMin}m`;
  const hrs = Math.round(diffMin / 60);
  if (hrs < 48) return `in ${hrs}h`;
  return `in ${Math.round(hrs / 24)}d`;
}

export default function LeadPipelinePanel() {
  const { pushToast } = useToast();
  const { subscribe } = useLiveSync();
  const [leads, setLeads] = useState<ClinicLead[]>([]);
  const [kpis, setKpis] = useState<LeadsKpis>({
    newCount: 0,
    activeDrips: 0,
    conversionPct: 0,
    pipelineValueInr: 0,
  });
  const [loading, setLoading] = useState(true);
  const [migrationPending, setMigrationPending] = useState(false);

  // Add Lead modal
  const [addOpen, setAddOpen] = useState(false);
  const [draft, setDraft] = useState({
    patient_name: '',
    patient_phone: '',
    treatment_interest: 'Abhyanga Consultation',
    source: 'walk_in' as ClinicLeadSource,
    estimated_value_inr: 1500,
    notes: '',
  });
  const [savingLead, setSavingLead] = useState(false);

  // Capture Tools Drawer (Webhook + SVG QR Generator)
  const [toolsOpen, setToolsOpen] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('/api/clinic/leads/webhook');
  const [businessPhone, setBusinessPhone] = useState('919701137948');
  const [qrTitle, setQrTitle] = useState('Panchakarma Desk Poster');
  const [qrTag, setQrTag] = useState('Panchakarma');
  const [qrPrefill, setQrPrefill] = useState(
    'Namaste Rasayani Ayurveda! I scanned the clinic QR and want to book Panchakarma.'
  );
  const [qrSvg, setQrSvg] = useState('');
  const [qrCampaigns, setQrCampaigns] = useState<
    Array<LeadQrCampaign & { wa_link?: string }>
  >([]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setWebhookUrl(`${window.location.origin}/api/clinic/leads/webhook`);
    }
  }, []);

  const loadLeads = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/clinic/leads', { cache: 'no-store' });
      const json = (await res.json()) as {
        leads?: ClinicLead[];
        kpis?: LeadsKpis;
        migrationPending?: boolean;
      };
      if (res.ok) {
        setLeads(json.leads ?? []);
        if (json.kpis) setKpis(json.kpis);
        setMigrationPending(Boolean(json.migrationPending));
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const loadQrCampaigns = useCallback(async () => {
    const res = await fetch('/api/clinic/qr', { cache: 'no-store' });
    if (!res.ok) return;
    const json = (await res.json()) as {
      campaigns?: Array<LeadQrCampaign & { wa_link?: string }>;
      businessPhone?: string;
    };
    setQrCampaigns(json.campaigns ?? []);
    if (json.businessPhone) setBusinessPhone(json.businessPhone);
  }, []);

  useEffect(() => {
    void loadLeads(false);
    void loadQrCampaigns();
  }, [loadLeads, loadQrCampaigns]);

  useEffect(() => {
    return subscribe(['leads'], () => {
      void loadLeads(true);
    });
  }, [subscribe, loadLeads]);

  useEffect(() => {
    const link = buildWaMeQrLink({ businessPhone, prefillMessage: qrPrefill });
    void QRCode.toString(link, {
      type: 'svg',
      width: 220,
      margin: 1,
      color: { dark: '#0F3D33', light: '#FFFFFF' },
    }).then((svg) => setQrSvg(svg));
  }, [businessPhone, qrPrefill]);

  const handleCreateLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.patient_name.trim()) return;
    setSavingLead(true);
    try {
      const res = await fetch('/api/clinic/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      const json = (await res.json()) as { lead?: ClinicLead; error?: string };
      if (!res.ok || !json.lead) {
        pushToast(json.error ?? 'Failed to add lead.', 'error');
        return;
      }
      pushToast(
        `Added ${json.lead.lead_ref} — +2h/+24h/+3d auto-drip started!`,
        'success'
      );
      setAddOpen(false);
      setDraft({
        patient_name: '',
        patient_phone: '',
        treatment_interest: 'Abhyanga Consultation',
        source: 'walk_in',
        estimated_value_inr: 1500,
        notes: '',
      });
      await loadLeads();
    } finally {
      setSavingLead(false);
    }
  };

  const handleMoveStage = async (id: string, stage: ClinicLeadStage) => {
    const res = await fetch(`/api/clinic/leads/${id}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'move_stage', stage }),
    });
    if (!res.ok) {
      pushToast('Failed to update lead stage.', 'error');
      return;
    }
    pushToast(
      stage === 'visited'
        ? 'Marked Visited — Day 3/7/25 retention loop started!'
        : stage === 'consult_booked'
          ? 'Moved to Consult Booked — auto-drips stopped.'
          : `Lead moved to ${stage.replace('_', ' ')}.`,
      'success'
    );
    await loadLeads();
  };

  const handleToggleDrip = async (lead: ClinicLead) => {
    const next = lead.drip_status === 'active' ? 'paused' : 'active';
    const res = await fetch(`/api/clinic/leads/${lead.id}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'toggle_drip', drip_status: next }),
    });
    if (res.ok) {
      pushToast(`Auto-drip ${next} for ${lead.lead_ref}.`, 'info');
      await loadLeads();
    }
  };

  const handleSaveQrCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch('/api/clinic/qr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: qrTitle,
        treatment_tag: qrTag,
        prefill_message: qrPrefill,
      }),
    });
    if (res.ok) {
      pushToast('Saved trackable QR campaign.', 'success');
      await loadQrCampaigns();
    }
  };

  const downloadQrSvg = () => {
    if (!qrSvg) return;
    const blob = new Blob([qrSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${qrTag.toLowerCase().replace(/\s+/g, '-')}-whatsapp-qr.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const webhookSnippet = `curl -X POST "${webhookUrl}" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"Anita Rao","phone":"9876543210","treatment":"Shirodhara","source":"website_form"}'`;

  return (
    <div className="space-y-5">
      {migrationPending && (
        <div className="rounded-xl border border-[#F6D57A] bg-[#FEF3C7] px-4 py-2.5 text-xs text-[#92400E]">
          Apply <code>supabase/migrations/014_update10_clinic_ops_growth_suite.sql</code> in Supabase to enable live lead persistence &amp; auto-drips.
        </div>
      )}

      {/* Top KPI Strip */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="New Leads" value={kpis.newCount} tone="default" />
        <StatCard label="Active Auto-Drips" value={kpis.activeDrips} tone="emerald" />
        <StatCard label="Conversion %" value={`${kpis.conversionPct}%`} tone="teal" />
        <StatCard
          label="Expected Pipeline"
          value={formatINR(kpis.pipelineValueInr)}
          tone="amber"
          icon={<Star className="h-4 w-4 text-[#D4A74A]" />}
        />
      </div>

      {/* Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0D8A5B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0A734B]"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Lead
          </button>
          <button
            type="button"
            onClick={() => setToolsOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#D4A74A] bg-[#FFF8D6] px-4 py-2 text-xs font-semibold text-[#92600A] hover:bg-[#FEF3C7]"
          >
            <QrCode className="h-3.5 w-3.5" />
            Capture Tools (QR + Webhook)
          </button>
        </div>
        <button
          type="button"
          onClick={() => void loadLeads()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6ECE9] bg-white px-3 py-1.5 text-xs font-semibold text-[#5B6E68] hover:bg-[#F2F6F4]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* 5-Stage Kanban Pipeline */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
        {KANBAN_STAGES.map((col) => {
          const colLeads = leads.filter((l) => l.stage === col.id);
          return (
            <div
              key={col.id}
              className="flex min-h-[260px] flex-col rounded-xl border border-[#E6ECE9] bg-[#F2F6F4] p-2.5"
            >
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="text-xs font-bold text-[#0F3D33]">{col.label}</span>
                <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-[#5B6E68] tabular-nums ring-1 ring-[#E6ECE9]">
                  {colLeads.length}
                </span>
              </div>

              <div className="space-y-2">
                {colLeads.length === 0 ? (
                  <p className="py-6 text-center text-[11px] text-[#849690]">Empty</p>
                ) : (
                  colLeads.map((lead) => (
                    <div
                      key={lead.id}
                      className="rounded-xl border border-[#E6ECE9] bg-white p-3 space-y-2 shadow-sm"
                    >
                      <div className="flex items-start justify-between gap-1">
                        <div className="min-w-0">
                          <div className="font-mono text-[10px] font-bold text-[#0F766E]">
                            {lead.lead_ref}
                          </div>
                          <div className="truncate text-xs font-bold text-[#0F1F1B]">
                            {lead.patient_name}
                          </div>
                        </div>
                        <span className="shrink-0 text-[10px] font-bold text-[#0F1F1B] tabular-nums">
                          {formatINR(lead.estimated_value_inr)}
                        </span>
                      </div>

                      <div className="text-[11px] text-[#5B6E68] truncate">
                        {lead.treatment_interest}
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        <StatusBadge tone="neutral">
                          {lead.source.replace('_', ' ')}
                        </StatusBadge>
                        {lead.drip_status === 'active' && (
                          <span className="rounded-full border border-[#D4A74A] bg-[#FFF8D6] px-1.5 py-0.5 text-[9px] font-bold text-[#92600A] tabular-nums">
                            Drip {Math.min(3, lead.drip_step + 1)}/3{' '}
                            {formatDripCountdown(lead.next_drip_at)}
                          </span>
                        )}
                        {lead.drip_status === 'stopped_replied' && (
                          <StatusBadge tone="ok">Stopped · Replied</StatusBadge>
                        )}
                        {lead.drip_status === 'stopped_booked' && (
                          <StatusBadge tone="teal">Booked</StatusBadge>
                        )}
                        {lead.post_visit_stage !== 'none' && (
                          <StatusBadge tone="booking">
                            {lead.post_visit_stage.replace('_sent', '')}
                          </StatusBadge>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-1 border-t border-[#E6ECE9] pt-2">
                        {(lead.drip_status === 'active' || lead.drip_status === 'paused') ? (
                          <button
                            type="button"
                            onClick={() => void handleToggleDrip(lead)}
                            className="inline-flex items-center gap-1 rounded-md border border-[#E6ECE9] px-1.5 py-0.5 text-[10px] font-semibold text-[#5B6E68] hover:bg-[#F2F6F4]"
                          >
                            {lead.drip_status === 'active' ? (
                              <>
                                <Pause className="h-2.5 w-2.5" />
                                Pause
                              </>
                            ) : (
                              <>
                                <Play className="h-2.5 w-2.5" />
                                Resume
                              </>
                            )}
                          </button>
                        ) : (
                          <span />
                        )}

                        {col.next && (
                          <button
                            type="button"
                            onClick={() => void handleMoveStage(lead.id, col.next!)}
                            className="inline-flex items-center gap-0.5 rounded-md bg-[#0D8A5B] px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-[#0A734B]"
                          >
                            {col.nextLabel}
                            <ArrowRight className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Add Lead Modal */}
      {addOpen && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center bg-[#0F1F1B]/40 p-4"
          onClick={() => setAddOpen(false)}
        >
          <form
            onSubmit={(e) => void handleCreateLead(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-[#E6ECE9] bg-white p-5 shadow-2xl space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0F1F1B]">Add Lead &amp; Start Auto-Drip</h3>
              <button type="button" onClick={() => setAddOpen(false)}>
                <X className="h-4 w-4 text-[#849690]" />
              </button>
            </div>
            <input
              type="text"
              required
              placeholder="Patient name"
              value={draft.patient_name}
              onChange={(e) => setDraft({ ...draft, patient_name: e.target.value })}
              className="w-full rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs"
            />
            <input
              type="text"
              placeholder="Phone (10 digits or 91...)"
              value={draft.patient_phone}
              onChange={(e) => setDraft({ ...draft, patient_phone: e.target.value })}
              className="w-full rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs tabular-nums"
            />
            <input
              type="text"
              placeholder="Treatment interest"
              value={draft.treatment_interest}
              onChange={(e) => setDraft({ ...draft, treatment_interest: e.target.value })}
              className="w-full rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={draft.source}
                onChange={(e) =>
                  setDraft({ ...draft, source: e.target.value as ClinicLeadSource })
                }
                className="rounded-lg border border-[#E6ECE9] bg-white px-2.5 py-2 text-xs"
              >
                <option value="walk_in">Walk-In</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="website_form">Website Form</option>
                <option value="qr_poster">QR Poster</option>
                <option value="meta_ctwa">Meta CTWA Ad</option>
                <option value="missed_call">Missed Call</option>
                <option value="referral">Referral</option>
              </select>
              <input
                type="number"
                min={0}
                value={draft.estimated_value_inr}
                onChange={(e) =>
                  setDraft({ ...draft, estimated_value_inr: Number(e.target.value) || 0 })
                }
                className="rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs tabular-nums"
                placeholder="Est. Value ₹"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="rounded-lg border border-[#E6ECE9] px-3 py-1.5 text-xs font-semibold text-[#5B6E68]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingLead}
                className="rounded-lg bg-[#0D8A5B] px-4 py-1.5 text-xs font-semibold text-white"
              >
                {savingLead ? 'Saving...' : 'Create Lead'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Capture Tools Drawer (Webhook + Printable SVG QR Generator) */}
      <DrawerModal
        open={toolsOpen}
        onClose={() => setToolsOpen(false)}
        title="Lead Capture Tools — Website Webhook & Clinic QR"
        subtitle="Auto-enrolls every lead into +2h / +24h / +3d WhatsApp drips (honors quiet hours & STOP opt-out)."
        maxWidthClass="max-w-3xl"
      >
        <div className="space-y-6">
          <div className="rounded-xl border border-[#E6ECE9] bg-[#F6F8F7] p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-[#0F1F1B]">
                Website Form Webhook Endpoint (CORS Enabled)
              </h4>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(webhookUrl);
                  pushToast('Copied Lead Webhook URL.', 'success');
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0F3D33] ring-1 ring-[#E6ECE9]"
              >
                <Copy className="h-3 w-3" />
                Copy URL
              </button>
            </div>
            <pre className="overflow-x-auto rounded-lg bg-[#0F1F1B] p-3 font-mono text-[11px] text-[#C7DFD7]">
              {webhookSnippet}
            </pre>
          </div>

          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <form onSubmit={(e) => void handleSaveQrCampaign(e)} className="space-y-2.5 text-xs">
              <h4 className="font-bold text-[#0F1F1B]">Printable WhatsApp QR Generator</h4>
              <input
                type="text"
                value={businessPhone}
                onChange={(e) => setBusinessPhone(e.target.value)}
                placeholder="Clinic WhatsApp number (91...)"
                className="w-full rounded-lg border border-[#E6ECE9] px-3 py-1.5 font-mono"
              />
              <input
                type="text"
                value={qrTitle}
                onChange={(e) => setQrTitle(e.target.value)}
                placeholder="Campaign title"
                className="w-full rounded-lg border border-[#E6ECE9] px-3 py-1.5"
              />
              <input
                type="text"
                value={qrTag}
                onChange={(e) => setQrTag(e.target.value)}
                placeholder="Treatment tag"
                className="w-full rounded-lg border border-[#E6ECE9] px-3 py-1.5"
              />
              <textarea
                rows={2}
                value={qrPrefill}
                onChange={(e) => setQrPrefill(e.target.value)}
                className="w-full rounded-lg border border-[#E6ECE9] px-3 py-1.5"
              />
              <button
                type="submit"
                className="rounded-lg bg-[#0F3D33] px-3.5 py-1.5 font-semibold text-white"
              >
                Save QR Campaign
              </button>
            </form>

            <div className="flex flex-col items-center justify-center rounded-xl border border-[#E6ECE9] bg-white p-4 text-center">
              {qrSvg && (
                <div
                  className="rounded-xl border border-[#E6ECE9] bg-white p-2"
                  dangerouslySetInnerHTML={{ __html: qrSvg }}
                />
              )}
              <div className="mt-2 text-xs font-bold text-[#0F3D33]">{qrTitle}</div>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={downloadQrSvg}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#0D8A5B] px-3 py-1.5 text-[11px] font-semibold text-white"
                >
                  <Download className="h-3 w-3" />
                  Download SVG
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#E6ECE9] px-3 py-1.5 text-[11px] font-semibold text-[#0F1F1B]"
                >
                  <Printer className="h-3 w-3" />
                  Print
                </button>
              </div>
            </div>
          </div>

          {qrCampaigns.length > 0 && (
            <div className="divide-y divide-[#E6ECE9] rounded-xl border border-[#E6ECE9] text-xs">
              {qrCampaigns.map((c) => (
                <div key={c.id} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                  <div>
                    <div className="font-semibold text-[#0F1F1B]">{c.title}</div>
                    <div className="text-[11px] text-[#5B6E68]">{c.treatment_tag}</div>
                  </div>
                  <StatusBadge tone="ok">{c.scans_count} scans</StatusBadge>
                </div>
              ))}
            </div>
          )}
        </div>
      </DrawerModal>
    </div>
  );
}
