'use client';

import React, { useEffect, useState } from 'react';
import { BellRing, CalendarDays, Eye, PhoneCall, Sparkles, X } from 'lucide-react';
import RemindersPanel from '../RemindersPanel';
import DoctorCalendarPanel from '../clinic/DoctorCalendarPanel';
import PatientCallingPanel from '../clinic/PatientCallingPanel';
import { SectionHeader, StatusBadge, SubTabBar } from '../ui/Primitives';
import { useToast } from '../ui/ToastProvider';

export type ScheduleSubTab = 'reminders' | 'calendar' | 'calls';

export default function ScheduleHub({
  initialSubTab = 'reminders',
  onBadgeCountChange,
}: {
  initialSubTab?: ScheduleSubTab;
  onBadgeCountChange: (count: number) => void;
}) {
  const { pushToast } = useToast();
  const [subTab, setSubTab] = useState<ScheduleSubTab>(initialSubTab);
  const [briefLoading, setBriefLoading] = useState(false);
  const [briefText, setBriefText] = useState<string | null>(null);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const handlePreviewMorningBrief = async () => {
    setBriefLoading(true);
    try {
      const res = await fetch('/api/digests/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobType: 'morning_roster', saveRun: false }),
      });
      const json = (await res.json()) as { summaryText?: string; error?: string };
      if (!res.ok || !json.summaryText) {
        pushToast(json.error ?? 'Could not generate morning briefing.', 'error');
        return;
      }
      setBriefText(json.summaryText);
    } finally {
      setBriefLoading(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-7xl space-y-5">
        <SectionHeader
          title="Schedule"
          subtitle="Book doctor and therapy-room slots without double-booking, see calls to make today, and set text or voice reminders."
          badge={<StatusBadge tone="ok">India Time (IST)</StatusBadge>}
          actions={
            <button
              type="button"
              disabled={briefLoading}
              onClick={() => void handlePreviewMorningBrief()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#D1DDD8] bg-white px-3.5 py-2 text-xs font-semibold text-[#0F3D33] hover:bg-[#EDF7F2] disabled:opacity-50"
            >
              <Eye className="h-3.5 w-3.5 text-[#0D8A5B]" />
              {briefLoading ? 'Preparing...' : 'Morning Summary Preview'}
            </button>
          }
        />

        <SubTabBar<ScheduleSubTab>
          active={subTab}
          onChange={setSubTab}
          items={[
            {
              id: 'calendar',
              label: 'Doctor Calendar',
              icon: <CalendarDays className="h-3.5 w-3.5" />,
            },
            {
              id: 'calls',
              label: 'Calls to Make',
              icon: <PhoneCall className="h-3.5 w-3.5" />,
            },
            {
              id: 'reminders',
              label: 'Reminders',
              icon: <BellRing className="h-3.5 w-3.5" />,
            },
          ]}
        />

        {briefText && (
          <div className="chat-canvas-bg rounded-xl border border-[#E8E4DA] p-4">
            <div className="bubble-out mx-auto max-w-2xl rounded-2xl rounded-tl-sm p-4 text-xs text-[#0F1F1B]">
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-bold text-[#146C43]">
                <span className="inline-flex items-center gap-1">
                  <Sparkles className="h-3.5 w-3.5" />
                  Morning Briefing (WhatsApp Preview)
                </span>
                <button
                  type="button"
                  onClick={() => setBriefText(null)}
                  className="rounded p-0.5 text-[#146C43] hover:bg-white/60"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <pre className="whitespace-pre-wrap font-sans leading-relaxed">
                {briefText}
              </pre>
            </div>
          </div>
        )}

        {subTab === 'reminders' && (
          <RemindersPanel onBadgeCountChange={onBadgeCountChange} />
        )}
        {subTab === 'calendar' && <DoctorCalendarPanel />}
        {subTab === 'calls' && <PatientCallingPanel />}
      </div>
    </div>
  );
}
