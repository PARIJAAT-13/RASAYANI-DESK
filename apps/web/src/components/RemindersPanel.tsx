'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatINR } from '@rasayani/shared/parser';
import { formatIstShort } from '@rasayani/shared/reminders';
import type {
  LedgerRecord,
  RecurrenceRule,
  ReminderDeliveryMode,
  ReminderPrefs,
  ReminderPriority,
  ReminderRecord,
  ReminderType,
  VoiceLocale,
  VoiceProfile,
  VoiceProfileMode,
} from '@rasayani/shared/types';
import {
  AlarmClock,
  AlertTriangle,
  BellOff,
  Calendar,
  CheckCircle2,
  Clock,
  Mic,
  Moon,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  Send,
  Sparkles,
  Square,
  Star,
  Trash2,
  Upload,
  Volume2,
  XCircle,
} from 'lucide-react';
import { useLiveSync } from './ui/LiveSyncProvider';
import { useToast } from './ui/ToastProvider';
import { logAndFormatError } from '@/lib/friendlyError';

interface RemindersPayload {
  overdue: ReminderRecord[];
  today: ReminderRecord[];
  upcoming: ReminderRecord[];
  recurring: ReminderRecord[];
  completed: ReminderRecord[];
  summary: {
    overdueCount: number;
    todayCount: number;
    upcomingCount: number;
    recurringCount: number;
  };
  prefs: ReminderPrefs;
}

interface SearchPayload {
  reminders: ReminderRecord[];
  ledgerRecords: LedgerRecord[];
  bookings: Array<{
    id: string;
    lead_code: string;
    patient_first_name: string;
    service_requested: string;
    preferred_date: string;
    preferred_time: string;
    status: string;
  }>;
}

const PRIORITY_PILL: Record<ReminderPriority, string> = {
  low: 'bg-[#F1F5F9] text-[#475569] border-[#E2E8F0]',
  normal: 'bg-[#E6F4F3] text-[#0F766E] border-[#BFE2DF]',
  high: 'bg-[#FEF3C7] text-[#92400E] border-[#F6D57A]',
  urgent: 'bg-[#FEE2E2] text-[#B91C1C] border-[#FECACA]',
};

function formatEscalationCountdown(nextIso: string | null | undefined): string {
  if (!nextIso) return '';
  const diffSec = Math.max(0, Math.round((new Date(nextIso).getTime() - Date.now()) / 1000));
  if (diffSec < 60) return `in ${diffSec}s`;
  return `in ${Math.ceil(diffSec / 60)}m`;
}

export default function RemindersPanel({
  onBadgeCountChange,
}: {
  onBadgeCountChange?: (count: number) => void;
}) {
  const { pushToast } = useToast();
  const { subscribe } = useLiveSync();
  const [data, setData] = useState<RemindersPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [actingId, setActingId] = useState<string | null>(null);

  // Voice Profiles state
  const [voiceProfiles, setVoiceProfiles] = useState<VoiceProfile[]>([]);
  const [voiceMigrationPending, setVoiceMigrationPending] = useState(false);
  const [voiceName, setVoiceName] = useState('My Voice');
  const [voiceMode, setVoiceMode] = useState<VoiceProfileMode>('clone_local');
  const [voiceLang, setVoiceLang] = useState<VoiceLocale>('en-IN');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [recordedDurationSec, setRecordedDurationSec] = useState<number | null>(null);
  const [uploadingVoice, setUploadingVoice] = useState(false);
  const [testingProfileId, setTestingProfileId] = useState<string | null>(null);

  // In-browser Mic Recorder state
  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordStartMsRef = useRef<number>(0);

  // Quick Add state
  const [naturalText, setNaturalText] = useState('');
  const [deliveryMode, setDeliveryMode] = useState<ReminderDeliveryMode>('text');
  const [selectedVoiceId, setSelectedVoiceId] = useState<string>('');
  const [showStructured, setShowStructured] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [structured, setStructured] = useState({
    title: '',
    reminder_type: 'reminder' as ReminderType,
    party_name: '',
    due_at: '',
    priority: 'normal' as ReminderPriority,
    recurrence_rule: 'none' as RecurrenceRule,
    pre_alert_minutes: 15,
  });

  // Recall Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchPayload | null>(null);
  const [searching, setSearching] = useState(false);

  // Group section view
  const [activeGroup, setActiveGroup] = useState<
    'overdue' | 'today' | 'upcoming' | 'recurring' | 'completed'
  >('today');

  const loadVoiceProfiles = useCallback(async () => {
    try {
      const res = await fetch('/api/voice-profiles', { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as {
        profiles?: VoiceProfile[];
        migrationPending?: boolean;
      };
      const list = json.profiles ?? [];
      setVoiceProfiles(list);
      setVoiceMigrationPending(Boolean(json.migrationPending));
      const def = list.find((p) => p.is_default) ?? list[0];
      if (def && !selectedVoiceId) {
        setSelectedVoiceId(def.id);
      }
    } catch {
      // Optional voice table load
    }
  }, [selectedVoiceId]);

  const loadReminders = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/reminders', { cache: 'no-store' });
      const json = (await res.json()) as RemindersPayload & { error?: string };
      if (!res.ok) {
        if (!silent) pushToast(json.error ?? 'Failed to load reminders.', 'error');
        return;
      }
      setData(json);
      if (json.prefs.default_delivery_mode) {
        setDeliveryMode(json.prefs.default_delivery_mode);
      }
      onBadgeCountChange?.(json.summary.overdueCount + json.summary.todayCount);
      if (json.summary.overdueCount > 0 && activeGroup === 'today' && json.today.length === 0) {
        setActiveGroup('overdue');
      }
    } catch (err) {
      if (!silent) pushToast(err instanceof Error ? err.message : 'Network error', 'error');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [activeGroup, onBadgeCountChange, pushToast]);

  useEffect(() => {
    return subscribe(['reminders'], () => {
      void loadReminders(true);
      void loadVoiceProfiles();
    });
  }, [subscribe, loadReminders, loadVoiceProfiles]);

  useEffect(() => {
    void loadReminders();
    void loadVoiceProfiles();
    return () => {
      if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopRecording = useCallback(() => {
    if (recordTimerRef.current) {
      clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
  }, []);

  const startRecording = async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      pushToast('Microphone recording is not supported in this browser.', 'warning');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      recordChunksRef.current = [];
      const preferredMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')
          ? 'audio/ogg;codecs=opus'
          : '';
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      recordStartMsRef.current = Date.now();
      setRecordSeconds(0);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        const elapsed = Math.max(
          1,
          Math.round(((Date.now() - recordStartMsRef.current) / 1000) * 10) / 10
        );
        const mime = (recorder.mimeType || 'audio/webm').split(';')[0] || 'audio/webm';
        const ext = mime.includes('ogg') ? 'ogg' : 'webm';
        const blob = new Blob(recordChunksRef.current, { type: mime });
        const file = new File([blob], `mic-sample.${ext}`, { type: mime });
        setSelectedFile(file);
        setRecordedDurationSec(elapsed);
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        pushToast(`Recorded ${elapsed}s voice sample — click Save Voice Profile!`, 'info');
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);

      recordTimerRef.current = setInterval(() => {
        const sec = Math.floor((Date.now() - recordStartMsRef.current) / 1000);
        setRecordSeconds(sec);
        if (sec >= 30) {
          stopRecording();
        }
      }, 500);
    } catch {
      pushToast('Microphone permission denied or unavailable.', 'error');
    }
  };

  const handleUploadVoiceProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voiceName.trim()) {
      pushToast('Enter a name for your voice profile.', 'warning');
      return;
    }
    if (!selectedFile) {
      pushToast('Select an audio file or record a 10–25s mic sample first.', 'warning');
      return;
    }

    setUploadingVoice(true);
    try {
      const fd = new FormData();
      fd.append('name', voiceName.trim());
      fd.append('mode', voiceMode);
      fd.append('language_code', voiceLang);
      fd.append('file', selectedFile);
      if (recordedDurationSec) {
        fd.append('duration_sec', String(recordedDurationSec));
      }
      if (voiceProfiles.length === 0) {
        fd.append('is_default', 'true');
      }

      const res = await fetch('/api/voice-profiles', {
        method: 'POST',
        body: fd,
      });
      const json = (await res.json()) as {
        profile?: VoiceProfile;
        error?: string;
      };
      if (!res.ok || !json.profile) {
        pushToast(json.error ?? 'Failed to upload voice profile.', 'error');
        return;
      }
      setSelectedFile(null);
      setRecordedDurationSec(null);
      setSelectedVoiceId(json.profile.id);
      pushToast(
        `Saved voice "${json.profile.name}" (${json.profile.mode}). Ready for WhatsApp PTT!`,
        'success'
      );
      await loadVoiceProfiles();
    } finally {
      setUploadingVoice(false);
    }
  };

  const handleSetDefaultVoice = async (id: string) => {
    const res = await fetch(`/api/voice-profiles/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_default: true }),
    });
    if (res.ok) {
      setSelectedVoiceId(id);
      pushToast('Default voice profile updated.', 'success');
      await loadVoiceProfiles();
    }
  };

  const handleSwitchVoiceMode = async (profile: VoiceProfile) => {
    const nextMode: VoiceProfileMode =
      profile.mode === 'clone_local' ? 'uploaded_clip' : 'clone_local';
    const res = await fetch(`/api/voice-profiles/${profile.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: nextMode }),
    });
    if (res.ok) {
      pushToast(
        `Switched "${profile.name}" to ${
          nextMode === 'clone_local' ? 'AI Voice Clone (Dynamic)' : 'Exact Uploaded Clip'
        }.`,
        'info'
      );
      await loadVoiceProfiles();
    }
  };

  const handleDeleteVoice = async (id: string) => {
    const res = await fetch(`/api/voice-profiles/${id}`, { method: 'DELETE' });
    if (res.ok) {
      pushToast('Voice profile deleted.', 'info');
      if (selectedVoiceId === id) setSelectedVoiceId('');
      await loadVoiceProfiles();
    }
  };

  const handleSendTestVoice = async (profileId: string | null) => {
    const key = profileId ?? 'default';
    setTestingProfileId(key);
    try {
      const res = await fetch('/api/reminders/test-voice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voice_profile_id: profileId }),
      });
      const json = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        pushToast(json.error ?? 'Failed to queue test voice note.', 'error');
        return;
      }
      pushToast(
        json.message ?? 'Queued test PTT voice note to WhatsApp!',
        'success'
      );
    } finally {
      setTestingProfileId(null);
    }
  };

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!showStructured && !naturalText.trim()) return;
    if (showStructured && (!structured.title.trim() || !structured.due_at)) return;

    setSubmitting(true);
    try {
      const voicePayload = {
        delivery_mode: deliveryMode,
        voice_profile_id:
          deliveryMode !== 'text' && selectedVoiceId ? selectedVoiceId : null,
        escalation_enabled: deliveryMode === 'urgent_voice',
      };

      const body = showStructured
        ? {
            ...structured,
            ...voicePayload,
            due_at: new Date(structured.due_at).toISOString(),
          }
        : {
            naturalText: naturalText.trim(),
            ...voicePayload,
          };

      const res = await fetch('/api/reminders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as {
        error?: string;
        reminder?: ReminderRecord;
        deferredByQuietHours?: boolean;
        conflicts?: Array<{ shortCode: string; title: string }>;
      };
      if (!res.ok) {
        pushToast(json.error ?? 'Failed to schedule reminder.', 'error');
        return;
      }
      setNaturalText('');
      setStructured({
        title: '',
        reminder_type: 'reminder',
        party_name: '',
        due_at: '',
        priority: 'normal',
        recurrence_rule: 'none',
        pre_alert_minutes: 15,
      });
      const extra: string[] = [];
      if (deliveryMode === 'urgent_voice') extra.push('Urgent Voice + Escalation');
      else if (deliveryMode === 'voice') extra.push('Voice Note PTT');
      if (json.deferredByQuietHours) extra.push('deferred past quiet hours');
      if (json.conflicts && json.conflicts.length > 0) {
        extra.push(`overlaps ${json.conflicts.map((c) => c.shortCode).join(', ')}`);
      }
      pushToast(
        `Scheduled ${json.reminder?.short_code ?? 'reminder'}${
          extra.length ? ` (${extra.join(' · ')})` : ''
        }.`,
        'success'
      );
      await loadReminders();
    } finally {
      setSubmitting(false);
    }
  };

  const handleAction = async (
    id: string,
    action: 'done' | 'snooze' | 'cancel' | 'acknowledge',
    duration?: '15m' | '1h' | 'kal'
  ) => {
    setActingId(id);
    try {
      const res = await fetch(`/api/reminders/${id}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, duration }),
      });
      const json = (await res.json()) as {
        error?: string;
        nextOccurrence?: ReminderRecord | null;
      };
      if (!res.ok) {
        pushToast(logAndFormatError('reminder-action', json.error), 'error');
        return;
      }
      if (action === 'acknowledge') {
        pushToast('Escalation acknowledged — repeat pings stopped.', 'success');
      } else if (action === 'done' && json.nextOccurrence) {
        pushToast(
          `Completed! Next recurring occurrence: ${json.nextOccurrence.short_code}.`,
          'success'
        );
      } else {
        pushToast(`Reminder marked ${action}.`, 'success');
      }
      await loadReminders();
    } finally {
      setActingId(null);
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults(null);
      return;
    }
    setSearching(true);
    try {
      const res = await fetch(`/api/reminders/search?q=${encodeURIComponent(q)}`, {
        cache: 'no-store',
      });
      if (res.ok) {
        setSearchResults((await res.json()) as SearchPayload);
      }
    } finally {
      setSearching(false);
    }
  };

  const handlePatchPref = async (patch: Partial<ReminderPrefs>) => {
    const res = await fetch('/api/reminders/prefs', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const json = (await res.json()) as { prefs?: ReminderPrefs; error?: string };
    if (!res.ok || !json.prefs) {
      pushToast(logAndFormatError('reminder-prefs', json.error), 'error');
      return;
    }
    if (data) setData({ ...data, prefs: json.prefs });
    pushToast('Reminder preferences saved.', 'success');
  };

  const summary = data?.summary ?? {
    overdueCount: 0,
    todayCount: 0,
    upcomingCount: 0,
    recurringCount: 0,
  };

  const currentList = data ? data[activeGroup] : [];

  return (
    <div className="space-y-6">
      {/* KPI Strip */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-[#E6ECE9] bg-white p-4">
          <div className="flex items-center justify-between text-xs font-medium text-[#5B6E68]">
            <span>Overdue / Fired</span>
            <AlertTriangle className="h-4 w-4 text-[#B91C1C]" />
          </div>
          <p className="mt-2 text-2xl font-bold text-[#B91C1C] tabular-nums">
            {summary.overdueCount}
          </p>
        </div>
        <div className="rounded-xl border border-[#E6ECE9] bg-white p-4">
          <div className="flex items-center justify-between text-xs font-medium text-[#5B6E68]">
            <span>Due Today (IST)</span>
            <AlarmClock className="h-4 w-4 text-[#D97706]" />
          </div>
          <p className="mt-2 text-2xl font-bold text-[#0F1F1B] tabular-nums">
            {summary.todayCount}
          </p>
        </div>
        <div className="rounded-xl border border-[#E6ECE9] bg-white p-4">
          <div className="flex items-center justify-between text-xs font-medium text-[#5B6E68]">
            <span>Next 7 Days</span>
            <Calendar className="h-4 w-4 text-[#0F766E]" />
          </div>
          <p className="mt-2 text-2xl font-bold text-[#0F1F1B] tabular-nums">
            {summary.upcomingCount}
          </p>
        </div>
        <div className="rounded-xl border border-[#E6ECE9] bg-white p-4">
          <div className="flex items-center justify-between text-xs font-medium text-[#5B6E68]">
            <span>Custom Voice Profiles</span>
            <Volume2 className="h-4 w-4 text-[#0D8A5B]" />
          </div>
          <p className="mt-2 text-2xl font-bold text-[#0D8A5B] tabular-nums">
            {voiceProfiles.length}
          </p>
        </div>
      </section>

      {/* Update 9 — My Voice Profiles Card (Upload + In-Browser Mic Recorder + PTT Test) */}
      <section className="rounded-xl border border-[#E6ECE9] bg-white p-5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-[#0F1F1B]">
                My Voice Profiles — Spoken WhatsApp PTT Reminders (₹0/month)
              </h3>
              <span className="rounded-full border border-[#BFE6D0] bg-[#E7F5EE] px-2.5 py-0.5 text-[10px] font-semibold text-[#146C43]">
                Indian English Slang + HI / TE
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[#5B6E68]">
              Upload or record a 10–25s voice sample (or reply{' '}
              <code className="rounded bg-[#F2F6F4] px-1 font-mono text-[#0F3D33]">
                /voice save My Voice
              </code>{' '}
              to any WhatsApp voice note). Automatic ₹0 fallback to Edge Neural TTS if local cloner is offline.
            </p>
          </div>
          <button
            type="button"
            disabled={testingProfileId === 'default'}
            onClick={() => void handleSendTestVoice(null)}
            className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-xl border border-[#D1DDD8] bg-[#F2F6F4] px-3 py-1.5 text-xs font-semibold text-[#0F3D33] hover:bg-[#EDF7F2] disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5 text-[#0D8A5B]" />
            {testingProfileId === 'default' ? 'Sending...' : 'Test Default Voice on WhatsApp'}
          </button>
        </div>

        {voiceMigrationPending && (
          <div className="mt-3 rounded-lg border border-[#F6D57A] bg-[#FEF3C7] px-3.5 py-2 text-xs text-[#92400E]">
            Apply <code>supabase/migrations/013_update9_voice_reminders_escalation.sql</code> in Supabase to persist custom uploaded voice profiles (Edge Neural TTS works immediately).
          </div>
        )}

        <form
          onSubmit={(e) => void handleUploadVoiceProfile(e)}
          className="mt-4 grid grid-cols-1 gap-3 rounded-xl border border-[#E6ECE9] bg-[#F6F8F7] p-3.5 lg:grid-cols-12 lg:items-end"
        >
          <div className="lg:col-span-3">
            <label className="block text-[11px] font-semibold text-[#5B6E68]">
              Voice Name
            </label>
            <input
              type="text"
              value={voiceName}
              onChange={(e) => setVoiceName(e.target.value)}
              placeholder='e.g. "My Voice" or "Dr. Hegde"'
              className="mt-1 w-full rounded-lg border border-[#E6ECE9] bg-white px-3 py-2 text-xs text-[#0F1F1B] focus:border-[#0D8A5B] focus:outline-none"
            />
          </div>

          <div className="lg:col-span-3">
            <label className="block text-[11px] font-semibold text-[#5B6E68]">
              Voice Mode
            </label>
            <select
              value={voiceMode}
              onChange={(e) => setVoiceMode(e.target.value as VoiceProfileMode)}
              className="mt-1 w-full rounded-lg border border-[#E6ECE9] bg-white px-2.5 py-2 text-xs text-[#0F1F1B]"
            >
              <option value="clone_local">AI Voice Clone (Dynamic XTTS)</option>
              <option value="uploaded_clip">Exact Uploaded Clip (Zero Python)</option>
              <option value="clone_cloud">Cloud Voice Clone (Vault API)</option>
            </select>
          </div>

          <div className="lg:col-span-2">
            <label className="block text-[11px] font-semibold text-[#5B6E68]">
              Language
            </label>
            <select
              value={voiceLang}
              onChange={(e) => setVoiceLang(e.target.value as VoiceLocale)}
              className="mt-1 w-full rounded-lg border border-[#E6ECE9] bg-white px-2.5 py-2 text-xs text-[#0F1F1B]"
            >
              <option value="en-IN">Indian English</option>
              <option value="hi-IN">Hindi / Hinglish</option>
              <option value="te-IN">Telugu</option>
              <option value="auto">Auto-detect</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2 lg:col-span-4">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#D1DDD8] bg-white px-3 py-2 text-xs font-semibold text-[#0F1F1B] hover:bg-[#EDF7F2]">
              <Upload className="h-3.5 w-3.5 text-[#0D8A5B]" />
              <span className="max-w-[120px] truncate">
                {selectedFile ? selectedFile.name : 'Choose Audio'}
              </span>
              <input
                type="file"
                accept=".wav,.mp3,.m4a,.mp4,.ogg,.opus,.webm,audio/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  setSelectedFile(f);
                  setRecordedDurationSec(null);
                }}
              />
            </label>

            {!isRecording ? (
              <button
                type="button"
                onClick={() => void startRecording()}
                className="inline-flex items-center gap-1 rounded-lg border border-[#D1DDD8] bg-white px-3 py-2 text-xs font-semibold text-[#0F3D33] hover:bg-[#EDF7F2]"
                title="Record 15s voice sample directly in browser"
              >
                <Mic className="h-3.5 w-3.5 text-[#B91C1C]" />
                Record Mic
              </button>
            ) : (
              <button
                type="button"
                onClick={stopRecording}
                className="inline-flex items-center gap-1 rounded-lg bg-[#B91C1C] px-3 py-2 text-xs font-semibold text-white tabular-nums"
              >
                <Square className="h-3 w-3" />
                Stop ({recordSeconds}s)
              </button>
            )}

            <button
              type="submit"
              disabled={uploadingVoice || !selectedFile}
              className="inline-flex items-center gap-1 rounded-lg bg-[#0D8A5B] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {uploadingVoice ? 'Saving...' : 'Save Voice'}
            </button>
          </div>
        </form>

        {voiceProfiles.length > 0 && (
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
            {voiceProfiles.map((vp) => (
              <div
                key={vp.id}
                className="flex flex-col justify-between gap-3 rounded-xl border border-[#E6ECE9] bg-white p-3.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-bold text-[#0F1F1B]">
                        {vp.name}
                      </span>
                      <code className="rounded bg-[#F2F6F4] px-1.5 py-0.5 font-mono text-[10px] text-[#0F3D33]">
                        voice:{vp.slug}
                      </code>
                      {vp.is_default && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-[#FEF3C7] px-2 py-0.5 text-[10px] font-bold text-[#92400E]">
                          <Star className="h-2.5 w-2.5" />
                          Default
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#5B6E68]">
                      <button
                        type="button"
                        onClick={() => void handleSwitchVoiceMode(vp)}
                        className="rounded border border-[#E6ECE9] bg-[#F6F8F7] px-2 py-0.5 text-[10px] font-semibold text-[#0F766E] hover:bg-[#EDF7F2]"
                        title="Click to switch between AI Voice Clone and Exact Uploaded Clip"
                      >
                        {vp.mode === 'clone_local'
                          ? 'AI Voice Clone (Dynamic)'
                          : vp.mode === 'uploaded_clip'
                            ? 'Exact Uploaded Clip'
                            : vp.mode}
                      </button>
                      <span>· {vp.language_code}</span>
                      {vp.audio_size_bytes && (
                        <span className="tabular-nums">
                          · {Math.round(vp.audio_size_bytes / 1024)} KB
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    {!vp.is_default && (
                      <button
                        type="button"
                        onClick={() => void handleSetDefaultVoice(vp.id)}
                        className="rounded-lg border border-[#E6ECE9] px-2 py-1 text-[10px] font-semibold text-[#5B6E68] hover:bg-[#F2F6F4]"
                      >
                        Set Default
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={testingProfileId === vp.id}
                      onClick={() => void handleSendTestVoice(vp.id)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#0D8A5B] px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
                      title="Send live test PTT voice note to WhatsApp"
                    >
                      <Send className="h-3 w-3" />
                      {testingProfileId === vp.id ? '...' : 'Test WA'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteVoice(vp.id)}
                      className="rounded-lg p-1 text-[#849690] hover:bg-[#FEE2E2] hover:text-[#B91C1C]"
                      title="Delete voice profile"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {vp.audio_size_bytes && (
                  <audio
                    controls
                    preload="none"
                    src={`/api/voice-profiles/${vp.id}/audio`}
                    className="h-8 w-full"
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Quick Add Bar (Natural Language + Delivery Mode Pills + Voice Selector) */}
      <section className="rounded-xl border border-[#E6ECE9] bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-[#0F1F1B]">
            <Sparkles className="h-4 w-4 text-[#0D8A5B]" />
            Quick Schedule (EN / HI / Hinglish / TE)
          </div>
          <button
            type="button"
            onClick={() => setShowStructured((v) => !v)}
            className="text-xs font-semibold text-[#0D8A5B] hover:underline"
          >
            {showStructured ? 'Use Natural Text' : 'Full Form (Recurrence / Priority)'}
          </button>
        </div>

        {/* Delivery Mode Pills + Voice Profile Dropdown */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-[#E6ECE9] bg-[#F2F6F4] p-1">
            {(
              [
                ['text', 'Text Card'],
                ['voice', '🎙️ Voice Note'],
                ['urgent_voice', '🚨 Urgent Voice + Escalate'],
              ] as Array<[ReminderDeliveryMode, string]>
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => setDeliveryMode(m)}
                className={`rounded-lg px-3 py-1 text-xs font-semibold transition ${
                  deliveryMode === m
                    ? m === 'urgent_voice'
                      ? 'bg-[#B91C1C] text-white shadow-sm'
                      : 'bg-[#0F3D33] text-white shadow-sm'
                    : 'text-[#5B6E68] hover:text-[#0F1F1B]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {deliveryMode !== 'text' && (
            <select
              value={selectedVoiceId}
              onChange={(e) => setSelectedVoiceId(e.target.value)}
              className="rounded-xl border border-[#E6ECE9] bg-white px-3 py-1.5 text-xs font-medium text-[#0F1F1B]"
            >
              <option value="">
                Default Voice (Uploaded Default or Edge Indian English)
              </option>
              {voiceProfiles.map((vp) => (
                <option key={vp.id} value={vp.id}>
                  {vp.name} ({vp.mode === 'uploaded_clip' ? 'Clip' : 'Clone'})
                </option>
              ))}
            </select>
          )}
        </div>

        <form onSubmit={(e) => void handleQuickAdd(e)} className="space-y-3">
          {!showStructured ? (
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={naturalText}
                onChange={(e) => setNaturalText(e.target.value)}
                placeholder='e.g. "tomorrow 7pm take medicine" or "urgent voice:my-voice in 15m call Dr. Deepali"'
                className="flex-1 min-w-[240px] rounded-xl border border-[#E6ECE9] px-3.5 py-2 text-xs text-[#0F1F1B] focus:border-[#0D8A5B] focus:outline-none"
              />
              <button
                type="submit"
                disabled={submitting || !naturalText.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#0D8A5B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                {submitting ? 'Scheduling...' : 'Schedule'}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <input
                type="text"
                required
                placeholder="Reminder title"
                value={structured.title}
                onChange={(e) => setStructured({ ...structured, title: e.target.value })}
                className="rounded-xl border border-[#E6ECE9] px-3 py-2 text-xs md:col-span-2"
              />
              <select
                value={structured.reminder_type}
                onChange={(e) =>
                  setStructured({
                    ...structured,
                    reminder_type: e.target.value as ReminderType,
                  })
                }
                className="rounded-xl border border-[#E6ECE9] bg-white px-3 py-2 text-xs"
              >
                <option value="reminder">Reminder</option>
                <option value="meeting">Meeting</option>
                <option value="followup">Follow-up</option>
                <option value="callback">Callback</option>
                <option value="payment_chase">Payment Chase</option>
              </select>
              <input
                type="datetime-local"
                required
                value={structured.due_at}
                onChange={(e) => setStructured({ ...structured, due_at: e.target.value })}
                className="rounded-xl border border-[#E6ECE9] px-3 py-2 text-xs"
              />
              <select
                value={structured.priority}
                onChange={(e) =>
                  setStructured({
                    ...structured,
                    priority: e.target.value as ReminderPriority,
                  })
                }
                className="rounded-xl border border-[#E6ECE9] bg-white px-3 py-2 text-xs"
              >
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
              <select
                value={structured.recurrence_rule}
                onChange={(e) =>
                  setStructured({
                    ...structured,
                    recurrence_rule: e.target.value as RecurrenceRule,
                  })
                }
                className="rounded-xl border border-[#E6ECE9] bg-white px-3 py-2 text-xs"
              >
                <option value="none">One-time</option>
                <option value="daily">Daily</option>
                <option value="weekdays">Weekdays (Mon–Fri)</option>
                <option value="weekly">Weekly</option>
                <option value="biweekly">Biweekly</option>
                <option value="monthly">Monthly</option>
              </select>
              <input
                type="text"
                placeholder="Party name (optional)"
                value={structured.party_name}
                onChange={(e) =>
                  setStructured({ ...structured, party_name: e.target.value })
                }
                className="rounded-xl border border-[#E6ECE9] px-3 py-2 text-xs"
              />
              <input
                type="number"
                min={0}
                max={240}
                placeholder="Pre-alert mins"
                value={structured.pre_alert_minutes}
                onChange={(e) =>
                  setStructured({
                    ...structured,
                    pre_alert_minutes: Number(e.target.value) || 0,
                  })
                }
                className="rounded-xl border border-[#E6ECE9] px-3 py-2 text-xs"
              />
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0D8A5B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                Save Reminder
              </button>
            </div>
          )}
        </form>
      </section>

      {/* Universal Recall Search Bar */}
      <section className="rounded-xl border border-[#E6ECE9] bg-white p-4">
        <form onSubmit={(e) => void handleSearch(e)} className="flex flex-wrap gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-[#849690]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder='Universal Recall: type a name (e.g. "Ramesh") for reminders, dues & bookings...'
              className="w-full rounded-xl border border-[#E6ECE9] py-2 pl-9 pr-3 text-xs text-[#0F1F1B] focus:border-[#0D8A5B] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={searching}
            className="rounded-xl bg-[#0F3D33] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1C574A] disabled:opacity-50"
          >
            {searching ? 'Searching...' : 'Recall'}
          </button>
          {searchResults && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSearchResults(null);
              }}
              className="rounded-xl border border-[#E6ECE9] px-3 py-2 text-xs font-semibold text-[#5B6E68] hover:bg-[#F2F6F4]"
            >
              Clear
            </button>
          )}
        </form>

        {searchResults && (
          <div className="mt-4 grid grid-cols-1 gap-3 border-t border-[#E6ECE9] pt-4 md:grid-cols-3">
            <div>
              <h4 className="text-[11px] font-bold uppercase text-[#5B6E68]">
                Reminders ({searchResults.reminders.length})
              </h4>
              <ul className="mt-2 space-y-1.5 text-xs">
                {searchResults.reminders.map((r) => (
                  <li key={r.id} className="rounded-lg border border-[#E6ECE9] bg-[#F6F8F7] p-2">
                    <span className="font-mono font-bold text-[#0F3D33]">{r.short_code}</span>{' '}
                    {r.title}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h4 className="text-[11px] font-bold uppercase text-[#5B6E68]">
                Ledger ({searchResults.ledgerRecords.length})
              </h4>
              <ul className="mt-2 space-y-1.5 text-xs">
                {searchResults.ledgerRecords.map((l) => (
                  <li key={l.id} className="rounded-lg border border-[#E6ECE9] bg-[#F6F8F7] p-2">
                    <span className="font-mono font-bold text-[#0F3D33]">{l.short_code}</span>{' '}
                    {l.record_type} ({l.status}) {l.amount_inr ? formatINR(l.amount_inr) : ''}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h4 className="text-[11px] font-bold uppercase text-[#5B6E68]">
                Bookings ({searchResults.bookings.length})
              </h4>
              <ul className="mt-2 space-y-1.5 text-xs">
                {searchResults.bookings.map((b) => (
                  <li key={b.id} className="rounded-lg border border-[#E6ECE9] bg-[#F6F8F7] p-2">
                    <span className="font-mono font-bold text-[#0F3D33]">{b.lead_code}</span>{' '}
                    {b.patient_first_name} — {b.service_requested} ({b.preferred_date})
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </section>

      {/* Main Split: Action Lists + Quiet Hours / Voice Prefs */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="rounded-xl border border-[#E6ECE9] bg-white lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E6ECE9] p-4">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['overdue', `Overdue (${summary.overdueCount})`],
                  ['today', `Today (${summary.todayCount})`],
                  ['upcoming', `Next 7d (${summary.upcomingCount})`],
                  ['recurring', `Recurring (${summary.recurringCount})`],
                  ['completed', `Done`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveGroup(key)}
                  className={`rounded-full px-3 py-1 text-xs font-semibold transition tabular-nums ${
                    activeGroup === key
                      ? 'bg-[#0F3D33] text-white'
                      : 'bg-[#F2F6F4] text-[#5B6E68] hover:bg-[#E6ECE9]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void loadReminders()}
              className="inline-flex items-center gap-1 rounded-lg border border-[#E6ECE9] px-2.5 py-1 text-xs font-semibold text-[#5B6E68] hover:bg-[#F2F6F4]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          <div className="divide-y divide-[#E6ECE9]">
            {currentList.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#5B6E68]">
                No reminders in this bucket yet. Send{' '}
                <code className="rounded bg-[#F2F6F4] px-1.5 py-0.5 font-mono text-[#0F3D33]">
                  /remind urgent 7pm call Ramesh
                </code>{' '}
                in WhatsApp!
              </div>
            ) : (
              currentList.map((r) => {
                const isActivelyEscalating = Boolean(
                  r.escalation_enabled &&
                    !r.acknowledged_at &&
                    r.next_escalation_at &&
                    r.status === 'fired'
                );
                const maxSteps = r.escalation_max_steps ?? 3;
                const displayPing = Math.min(maxSteps, Math.max(1, r.escalation_step ?? 1));

                return (
                  <div
                    key={r.id}
                    className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-[#0F3D33] tabular-nums">
                          {r.short_code}
                        </span>
                        <span className="text-sm font-semibold text-[#0F1F1B]">
                          {r.title}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                            PRIORITY_PILL[r.priority]
                          }`}
                        >
                          {r.priority}
                        </span>
                        {r.delivery_mode === 'urgent_voice' && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#FEE2E2] px-2 py-0.5 text-[10px] font-bold text-[#B91C1C]">
                            <Volume2 className="h-3 w-3" />
                            Urgent Voice
                          </span>
                        )}
                        {r.delivery_mode === 'voice' && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#E7F5EE] px-2 py-0.5 text-[10px] font-bold text-[#146C43]">
                            <Volume2 className="h-3 w-3" />
                            Voice PTT
                          </span>
                        )}
                        {isActivelyEscalating && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-[#FECACA] bg-[#FEE2E2] px-2.5 py-0.5 text-[10px] font-bold text-[#B91C1C] tabular-nums">
                            Escalating · Ping {displayPing}/{maxSteps} · Next{' '}
                            {formatEscalationCountdown(r.next_escalation_at)}
                          </span>
                        )}
                        {r.recurrence_rule !== 'none' && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#E7F5EE] px-2 py-0.5 text-[10px] font-semibold text-[#146C43]">
                            <Repeat className="h-3 w-3" />
                            {r.recurrence_rule}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#5B6E68]">
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Clock className="h-3.5 w-3.5" />
                          {formatIstShort(r.due_at)}
                        </span>
                        <span>· {r.reminder_type}</span>
                        {r.party_name && <span>· {r.party_name}</span>}
                        <span className="rounded bg-[#F2F6F4] px-1.5 py-0.5 text-[10px] font-medium">
                          via {r.created_via}
                        </span>
                        {r.voice_fallback_reason && (
                          <span
                            className="rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] font-medium text-[#92400E]"
                            title={r.voice_fallback_reason}
                          >
                            Fallback TTS used
                          </span>
                        )}
                      </div>
                    </div>

                    {r.status !== 'done' && r.status !== 'cancelled' && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {isActivelyEscalating && (
                          <button
                            type="button"
                            disabled={actingId === r.id}
                            onClick={() => void handleAction(r.id, 'acknowledge')}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#B91C1C] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#991B1B] disabled:opacity-50"
                            title="Acknowledge and stop repeat escalation pings"
                          >
                            <BellOff className="h-3.5 w-3.5" />
                            Stop Pings
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={actingId === r.id}
                          onClick={() => void handleAction(r.id, 'done')}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#0D8A5B] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Done
                        </button>
                        <button
                          type="button"
                          disabled={actingId === r.id}
                          onClick={() => void handleAction(r.id, 'snooze', '15m')}
                          className="rounded-lg border border-[#F6D57A] bg-[#FEF3C7] px-2 py-1 text-[11px] font-semibold text-[#92400E] hover:bg-[#FDE68A]"
                        >
                          +15m
                        </button>
                        <button
                          type="button"
                          disabled={actingId === r.id}
                          onClick={() => void handleAction(r.id, 'snooze', '1h')}
                          className="rounded-lg border border-[#F6D57A] bg-[#FEF3C7] px-2 py-1 text-[11px] font-semibold text-[#92400E] hover:bg-[#FDE68A]"
                        >
                          +1h
                        </button>
                        <button
                          type="button"
                          disabled={actingId === r.id}
                          onClick={() => void handleAction(r.id, 'snooze', 'kal')}
                          className="rounded-lg border border-[#F6D57A] bg-[#FEF3C7] px-2 py-1 text-[11px] font-semibold text-[#92400E] hover:bg-[#FDE68A]"
                        >
                          10 AM
                        </button>
                        <button
                          type="button"
                          disabled={actingId === r.id}
                          onClick={() => void handleAction(r.id, 'cancel')}
                          className="rounded-lg border border-[#E6ECE9] p-1 text-[#849690] hover:bg-[#FEE2E2] hover:text-[#B91C1C]"
                          title="Cancel reminder"
                        >
                          <XCircle className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Quiet Hours, Voice Defaults & Auto-Follow-Up Preferences Card */}
        <section className="rounded-xl border border-[#E6ECE9] bg-white p-5 lg:col-span-4">
          <div className="flex items-center gap-2">
            <Moon className="h-4 w-4 text-[#0F3D33]" />
            <h3 className="text-sm font-bold text-[#0F1F1B]">
              Quiet Hours &amp; Voice Defaults
            </h3>
          </div>
          <p className="mt-1 text-xs text-[#5B6E68]">
            Smart automation &amp; voice escalation rules for Rasayani Ayurveda.
          </p>

          {data && (
            <div className="mt-4 divide-y divide-[#E6ECE9] text-sm">
              <div className="flex items-center justify-between py-3">
                <div>
                  <div className="text-xs font-semibold text-[#0F1F1B]">
                    Quiet Hours ({data.prefs.quiet_start_ist}–{data.prefs.quiet_end_ist} IST)
                  </div>
                  <div className="text-[11px] text-[#5B6E68]">
                    Defers non-overridden alerts to morning
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void handlePatchPref({
                      quiet_hours_enabled: !data.prefs.quiet_hours_enabled,
                    })
                  }
                  className={`rounded-full px-3 py-1 text-[11px] font-semibold ${
                    data.prefs.quiet_hours_enabled
                      ? 'bg-[#0D8A5B] text-white'
                      : 'bg-[#F1F5F9] text-[#475569]'
                  }`}
                >
                  {data.prefs.quiet_hours_enabled ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="flex items-center justify-between py-3">
                <div>
                  <div className="text-xs font-semibold text-[#0F1F1B]">
                    Urgent Voice Overrides Quiet Hours
                  </div>
                  <div className="text-[11px] text-[#5B6E68]">
                    Allow 🚨 Urgent Voice notes during 22:00–07:30 IST
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void handlePatchPref({
                      urgent_override_quiet_hours: !data.prefs.urgent_override_quiet_hours,
                    })
                  }
                  className={`rounded-full px-3 py-1 text-[11px] font-semibold ${
                    data.prefs.urgent_override_quiet_hours
                      ? 'bg-[#B91C1C] text-white'
                      : 'bg-[#F1F5F9] text-[#475569]'
                  }`}
                >
                  {data.prefs.urgent_override_quiet_hours ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="py-3">
                <label className="block text-xs font-semibold text-[#0F1F1B]">
                  Default Reminder Delivery Mode
                </label>
                <select
                  value={data.prefs.default_delivery_mode ?? 'text'}
                  onChange={(e) =>
                    void handlePatchPref({
                      default_delivery_mode: e.target.value as ReminderDeliveryMode,
                    })
                  }
                  className="mt-1.5 w-full rounded-lg border border-[#E6ECE9] bg-white px-2.5 py-1.5 text-xs text-[#0F1F1B]"
                >
                  <option value="text">Text Card (Default)</option>
                  <option value="voice">🎙️ Spoken Voice Note (PTT)</option>
                  <option value="urgent_voice">🚨 Urgent Voice + Escalation Ladder</option>
                </select>
              </div>

              <div className="flex items-center justify-between py-3">
                <div>
                  <div className="text-xs font-semibold text-[#0F1F1B]">
                    {data.prefs.auto_due_followup_days}-Day Auto Due Follow-Up
                  </div>
                  <div className="text-[11px] text-[#5B6E68]">
                    Schedules payment chase when /due is logged
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void handlePatchPref({
                      auto_due_followup_enabled: !data.prefs.auto_due_followup_enabled,
                    })
                  }
                  className={`rounded-full px-3 py-1 text-[11px] font-semibold ${
                    data.prefs.auto_due_followup_enabled
                      ? 'bg-[#0D8A5B] text-white'
                      : 'bg-[#F1F5F9] text-[#475569]'
                  }`}
                >
                  {data.prefs.auto_due_followup_enabled ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="flex items-center justify-between py-3">
                <div>
                  <div className="text-xs font-semibold text-[#0F1F1B]">
                    Next-Day Therapy Check-In
                  </div>
                  <div className="text-[11px] text-[#5B6E68]">
                    Plus {data.prefs.auto_booking_prep_minutes}m prep alert on bookings
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void handlePatchPref({
                      auto_booking_checkin_enabled: !data.prefs.auto_booking_checkin_enabled,
                    })
                  }
                  className={`rounded-full px-3 py-1 text-[11px] font-semibold ${
                    data.prefs.auto_booking_checkin_enabled
                      ? 'bg-[#0D8A5B] text-white'
                      : 'bg-[#F1F5F9] text-[#475569]'
                  }`}
                >
                  {data.prefs.auto_booking_checkin_enabled ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
