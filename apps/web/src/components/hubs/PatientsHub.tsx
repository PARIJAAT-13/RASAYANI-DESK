'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { KbTrainingSuggestion } from '@rasayani/shared/types';
import {
  CheckCircle2,
  MessageSquare,
  Sparkles,
  Star,
  Ticket,
  XCircle,
} from 'lucide-react';
import ReceptionistPanel from '../ReceptionistPanel';
import LeadPipelinePanel from '../clinic/LeadPipelinePanel';
import FrontDeskQueuePanel from '../clinic/FrontDeskQueuePanel';
import {
  EmptyState,
  SectionHeader,
  StatCard,
  StatusBadge,
  SubTabBar,
} from '../ui/Primitives';
import { useToast } from '../ui/ToastProvider';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useUiMode } from '../ui/UiModeProvider';
import { logAndFormatError } from '@/lib/friendlyError';

export type PatientsSubTab = 'queue' | 'inquiries' | 'leads' | 'answers';

interface OverviewRoiSnippet {
  funnel: {
    leadsReceived: number;
    aiAnsweredPct: number;
    slotsRequested: number;
    bookingsConfirmed: number;
    avgResponseSec: number;
  };
  adAttribution: Array<{
    adSource: string;
    adHeadline: string;
    leadsCount: number;
    bookingsCount: number;
  }>;
  pendingBookings: Array<{
    id: string;
    lead_code: string;
    patient_first_name: string;
    service_requested: string;
    preferred_date: string;
    preferred_time: string;
  }>;
}

export default function PatientsHub({
  initialSubTab = 'queue',
  onPendingBookingsCountChange,
}: {
  initialSubTab?: PatientsSubTab;
  onPendingBookingsCountChange?: (count: number) => void;
}) {
  const { pushToast } = useToast();
  const { subscribe } = useLiveSync();
  const { isAdmin } = useUiMode();
  const [subTab, setSubTab] = useState<PatientsSubTab>(initialSubTab);
  const [suggestions, setSuggestions] = useState<KbTrainingSuggestion[]>([]);
  const [loadingMiner, setLoadingMiner] = useState(false);
  const [mining, setMining] = useState(false);
  const [roi, setRoi] = useState<OverviewRoiSnippet | null>(null);
  const [roiError, setRoiError] = useState<string | null>(null);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const loadSuggestions = useCallback(async () => {
    setLoadingMiner(true);
    try {
      const res = await fetch('/api/kb-training', { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as { suggestions?: KbTrainingSuggestion[] };
      setSuggestions(json.suggestions ?? []);
    } catch (err) {
      pushToast(logAndFormatError('suggested-answers', err), 'error');
    } finally {
      setLoadingMiner(false);
    }
  }, [pushToast]);

  const loadRoi = useCallback(async () => {
    setRoiError(null);
    try {
      const res = await fetch('/api/receptionist/overview', { cache: 'no-store' });
      const json = (await res.json()) as OverviewRoiSnippet & { error?: string };
      if (!res.ok) {
        setRoiError(logAndFormatError('patients-overview', json.error));
        return;
      }
      setRoi(json);
      onPendingBookingsCountChange?.(json.pendingBookings?.length ?? 0);
    } catch (err) {
      setRoiError(logAndFormatError('patients-overview', err));
    }
  }, [onPendingBookingsCountChange]);

  useEffect(() => {
    if (subTab === 'answers') void loadSuggestions();
    if (subTab === 'inquiries') void loadRoi();
  }, [subTab, loadSuggestions, loadRoi]);

  useEffect(() => {
    return subscribe(['inbox', 'calendar', 'queue', 'leads'], () => {
      if (subTab === 'inquiries') void loadRoi();
      if (subTab === 'answers') void loadSuggestions();
    });
  }, [subscribe, subTab, loadRoi, loadSuggestions]);

  const handleMine = async () => {
    setMining(true);
    try {
      const res = await fetch('/api/kb-training/mine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = (await res.json()) as {
        createdCount?: number;
        suggestions?: KbTrainingSuggestion[];
        error?: string;
      };
      if (!res.ok) {
        pushToast(logAndFormatError('find-answers', json.error), 'error');
        return;
      }
      setSuggestions(json.suggestions ?? []);
      pushToast(`Found ${json.createdCount ?? 0} new suggested answer(s).`, 'success');
    } catch (err) {
      pushToast(logAndFormatError('find-answers', err), 'error');
    } finally {
      setMining(false);
    }
  };

  const handleSuggestionAction = async (id: string, action: 'approve' | 'dismiss') => {
    try {
      const res = await fetch(`/api/kb-training/${id}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) {
        pushToast(logAndFormatError('answer-action', 'Could not update suggestion.'), 'error');
        return;
      }
      pushToast(
        action === 'approve'
          ? 'Saved to Clinic Answers.'
          : 'Suggestion dismissed.',
        action === 'approve' ? 'success' : 'info'
      );
      await loadSuggestions();
    } catch (err) {
      pushToast(logAndFormatError('answer-action', err), 'error');
    }
  };

  const pendingSuggestions = suggestions.filter((s) => s.status === 'pending').length;

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-7xl space-y-5">
        <SectionHeader
          title="Patients"
          subtitle="Manage walk-in tokens, reply to new inquiries, track follow-ups, and edit the clinic's saved answers."
          badge={<StatusBadge tone="ok">Patient WhatsApp</StatusBadge>}
        />

        <SubTabBar<PatientsSubTab>
          active={subTab}
          onChange={setSubTab}
          items={[
            {
              id: 'queue',
              label: 'Walk-In Queue',
              icon: <Ticket className="h-3.5 w-3.5" />,
            },
            {
              id: 'inquiries',
              label: 'New Inquiries',
              icon: <MessageSquare className="h-3.5 w-3.5" />,
            },
            {
              id: 'leads',
              label: 'Auto Follow-Ups',
              icon: <Star className="h-3.5 w-3.5 text-[#D4A74A]" />,
            },
            {
              id: 'answers',
              label: 'Clinic Answers',
              icon: <Sparkles className="h-3.5 w-3.5" />,
              badge: pendingSuggestions,
              badgeTone: 'amber',
            },
          ]}
        />

        {subTab === 'queue' && <FrontDeskQueuePanel />}

        {subTab === 'inquiries' && (
          <div className="space-y-5">
            {isAdmin && roi && !roiError && (
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
                <StatCard label="Inquiries Received" value={roi.funnel.leadsReceived} />
                <StatCard
                  label="AI Answered"
                  value={`${roi.funnel.aiAnsweredPct}%`}
                  tone="emerald"
                />
                <StatCard
                  label="Slots Requested"
                  value={roi.funnel.slotsRequested}
                  tone="teal"
                />
                <StatCard
                  label="Confirmed Visits"
                  value={roi.funnel.bookingsConfirmed}
                  tone="emerald"
                />
                <StatCard
                  label="Avg Reply Time"
                  value={`${roi.funnel.avgResponseSec}s`}
                />
              </div>
            )}
            <ReceptionistPanel initialTab="inbox" />
          </div>
        )}

        {subTab === 'leads' && <LeadPipelinePanel />}

        {subTab === 'answers' && (
          <div className="space-y-6">
            <ReceptionistPanel initialTab="kb" />

            <div className="space-y-4">
              <div className="flex flex-col gap-3 rounded-2xl border border-[#E6ECE9] bg-white p-5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="text-base font-bold text-[#0F1F1B]">
                    Suggested Answers
                  </h3>
                  <p className="mt-0.5 text-sm text-[#5B6E68]">
                    Looks through past staff replies to suggest new FAQ answers you can approve with 1 click.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={mining}
                  onClick={() => void handleMine()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#0D8A5B] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
                >
                  <Sparkles className="h-4 w-4" />
                  {mining ? 'Checking Chats...' : 'Find Suggested Answers'}
                </button>
              </div>

              {loadingMiner ? (
                <div className="rounded-2xl border border-[#E6ECE9] bg-white p-8 text-center text-sm text-[#5B6E68]">
                  Loading suggested answers...
                </div>
              ) : suggestions.length === 0 ? (
                <EmptyState
                  icon={<Sparkles className="h-5 w-5" />}
                  title="No suggested answers yet"
                  description="Click 'Find Suggested Answers' to scan common patient questions and save approved replies."
                />
              ) : (
                <div className="space-y-3">
                  {suggestions.map((s) => (
                    <div
                      key={s.id}
                      className="rounded-2xl border border-[#E6ECE9] bg-white p-5"
                    >
                      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                        <div className="space-y-1.5 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusBadge
                              tone={
                                s.status === 'approved'
                                  ? 'ok'
                                  : s.status === 'pending'
                                    ? 'warn'
                                    : 'neutral'
                              }
                            >
                              {s.status}
                            </StatusBadge>
                            <span className="text-xs text-[#849690] tabular-nums">
                              Asked {s.occurrence_count}x
                            </span>
                          </div>
                          <div className="font-bold text-[#0F1F1B]">
                            Q: {s.suggested_question}
                          </div>
                          <div className="text-[#5B6E68]">A: {s.suggested_answer}</div>
                        </div>
                        {s.status === 'pending' && (
                          <div className="flex shrink-0 gap-2">
                            <button
                              type="button"
                              onClick={() => void handleSuggestionAction(s.id, 'approve')}
                              className="inline-flex items-center gap-1 rounded-xl bg-[#0D8A5B] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0A734B]"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Save Answer
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSuggestionAction(s.id, 'dismiss')}
                              className="inline-flex items-center gap-1 rounded-xl border border-[#E6ECE9] bg-white px-3.5 py-2 text-xs font-semibold text-[#5B6E68] hover:bg-[#FEE2E2] hover:text-[#B91C1C]"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              Dismiss
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
