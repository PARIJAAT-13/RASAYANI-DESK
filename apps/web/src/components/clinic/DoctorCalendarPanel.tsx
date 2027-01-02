'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { getISTDateString } from '@rasayani/shared/parser';
import {
  CLINIC_TIMINGS_DISPLAY,
  getNextOpenClinicDateIst,
  isClinicClosedDayIst,
  type GeneratedDaySlot,
} from '@rasayani/shared/clinicSuite';
import type { ClinicResource } from '@rasayani/shared/types';
import { CalendarDays, CheckCircle2, RefreshCw, Ticket, X } from 'lucide-react';
import { StatusBadge } from '../ui/Primitives';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useToast } from '../ui/ToastProvider';

interface ResourceGridRow {
  resource: ClinicResource;
  slots: GeneratedDaySlot[];
}

export default function DoctorCalendarPanel() {
  const { pushToast } = useToast();
  const { subscribe } = useLiveSync();
  const [dateStr, setDateStr] = useState(() =>
    getNextOpenClinicDateIst(getISTDateString())
  );
  const [isClosedSunday, setIsClosedSunday] = useState(false);
  const [grid, setGrid] = useState<ResourceGridRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [migrationPending, setMigrationPending] = useState(false);

  const [selectedSlot, setSelectedSlot] = useState<{
    resource: ClinicResource;
    slot: GeneratedDaySlot;
  } | null>(null);
  const [bookDraft, setBookDraft] = useState({
    patient_name: '',
    patient_phone: '',
    treatment_label: 'Ayurvedic Consultation',
  });
  const [booking, setBooking] = useState(false);

  const loadCalendar = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch(`/api/clinic/calendar?date=${encodeURIComponent(dateStr)}`, {
        cache: 'no-store',
      });
      const json = (await res.json()) as {
        grid?: ResourceGridRow[];
        isClosed?: boolean;
        migrationPending?: boolean;
      };
      if (res.ok) {
        setGrid(json.grid ?? []);
        setIsClosedSunday(Boolean(json.isClosed) || isClinicClosedDayIst(dateStr));
        setMigrationPending(Boolean(json.migrationPending));
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [dateStr]);

  useEffect(() => {
    void loadCalendar(false);
  }, [loadCalendar]);

  useEffect(() => {
    return subscribe(['calendar'], () => {
      void loadCalendar(true);
    });
  }, [subscribe, loadCalendar]);

  const handleBookSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSlot || !bookDraft.patient_name.trim()) return;
    setBooking(true);
    try {
      const res = await fetch('/api/clinic/calendar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resource_id: selectedSlot.resource.id,
          slot_start_at: selectedSlot.slot.startIso,
          slot_end_at: selectedSlot.slot.endIso,
          ...bookDraft,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        pushToast(json.error ?? 'Slot could not be booked.', 'error');
        return;
      }
      pushToast(`Booked ${selectedSlot.slot.labelIst} with ${selectedSlot.resource.name}.`, 'success');
      setSelectedSlot(null);
      setBookDraft({
        patient_name: '',
        patient_phone: '',
        treatment_label: 'Ayurvedic Consultation',
      });
      await loadCalendar();
    } finally {
      setBooking(false);
    }
  };

  const handleCheckIn = async (apptId: string) => {
    const res = await fetch(`/api/clinic/calendar/${apptId}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'check_in' }),
    });
    const json = (await res.json()) as { token?: { token_number: number }; error?: string };
    if (!res.ok) {
      pushToast(json.error ?? 'Check-in failed.', 'error');
      return;
    }
    pushToast(
      `Checked in! Issued Front-Desk Token #${String(json.token?.token_number ?? 1).padStart(2, '0')}.`,
      'success'
    );
    await loadCalendar();
  };

  return (
    <div className="space-y-5">
      {migrationPending && (
        <div className="rounded-xl border border-[#F6D57A] bg-[#FEF3C7] px-4 py-2.5 text-xs text-[#92400E]">
          Apply <code>supabase/migrations/014_update10_clinic_ops_growth_suite.sql</code> in Supabase to load Dr. Hegde &amp; Panchakarma therapy room schedules.
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E6ECE9] bg-white p-4">
        <div className="flex items-center gap-2.5">
          <CalendarDays className="h-4 w-4 text-[#0D8A5B]" />
          <label className="text-xs font-bold text-[#0F1F1B]">IST Date:</label>
          <input
            type="date"
            value={dateStr}
            onChange={(e) => setDateStr(e.target.value)}
            className="rounded-lg border border-[#E6ECE9] px-3 py-1.5 text-xs tabular-nums"
          />
          <StatusBadge tone="ok">DB Zero Double-Booking Guard</StatusBadge>
        </div>
        <button
          type="button"
          onClick={() => void loadCalendar()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6ECE9] px-3 py-1.5 text-xs font-semibold text-[#5B6E68]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {isClosedSunday || isClinicClosedDayIst(dateStr) ? (
        <div className="rounded-xl border border-[#F6D57A] bg-[#FFFBEB] p-8 text-center">
          <div className="text-base font-bold text-[#92400E]">
            Clinic Closed (Sunday)
          </div>
          <p className="mt-1 text-xs text-[#78350F]">
            Regular clinic hours are {CLINIC_TIMINGS_DISPLAY} IST. 0 bookable slots on Sunday.
          </p>
          <button
            type="button"
            onClick={() => setDateStr(getNextOpenClinicDateIst(dateStr))}
            className="mt-3 rounded-xl bg-[#0D8A5B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0A734B]"
          >
            Jump to Next Open Day
          </button>
        </div>
      ) : grid.length === 0 ? (
        <div className="rounded-xl border border-[#E6ECE9] bg-white p-8 text-center text-xs text-[#5B6E68]">
          No active doctors or therapy rooms loaded yet.
        </div>
      ) : (
        <div className="space-y-4">
          {grid.map(({ resource, slots }) => (
            <div key={resource.id} className="rounded-xl border border-[#E6ECE9] bg-white p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[#0F1F1B]">{resource.name}</h3>
                  <p className="text-[11px] text-[#5B6E68] tabular-nums">
                    {resource.resource_type === 'therapy_room' ? 'Therapy Room' : 'Doctor OPD'} ·{' '}
                    {resource.slot_duration_min}m slots · 9:30 AM to 7:30 PM IST
                  </p>
                </div>
                <StatusBadge tone="neutral">
                  {slots.filter((s) => s.available).length} open
                </StatusBadge>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
                {slots.map((slot) => {
                  if (slot.available) {
                    return (
                      <button
                        key={slot.startIso}
                        type="button"
                        onClick={() => setSelectedSlot({ resource, slot })}
                        className="rounded-xl border border-[#BFE6D0] bg-[#E7F5EE] px-2.5 py-2 text-center text-xs font-semibold text-[#146C43] tabular-nums transition hover:bg-[#DCFCE7]"
                      >
                        {slot.labelIst}
                        <div className="text-[9px] font-medium opacity-80">Available</div>
                      </button>
                    );
                  }
                  const b = slot.booking;
                  return (
                    <div
                      key={slot.startIso}
                      className="rounded-xl border border-[#D4A74A] bg-[#FFF8D6] px-2 py-1.5 text-center text-[11px] text-[#3F2E05]"
                    >
                      <div className="font-bold tabular-nums">{slot.labelIst}</div>
                      <div className="truncate font-semibold">
                        {b?.patient_name ?? 'Booked'}
                      </div>
                      {b?.patient_confirmed_at && (
                        <div className="inline-flex items-center gap-0.5 text-[9px] text-[#146C43]">
                          <CheckCircle2 className="h-2.5 w-2.5" />
                          Confirmed
                        </div>
                      )}
                      {b && b.status === 'confirmed' && (
                        <button
                          type="button"
                          onClick={() => void handleCheckIn(b.id)}
                          className="mt-1 inline-flex w-full items-center justify-center gap-0.5 rounded bg-[#0F3D33] px-1 py-0.5 text-[9px] font-semibold text-white"
                        >
                          <Ticket className="h-2.5 w-2.5" />
                          Check In
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {selectedSlot && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center bg-[#0F1F1B]/40 p-4"
          onClick={() => setSelectedSlot(null)}
        >
          <form
            onSubmit={(e) => void handleBookSlot(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-[#E6ECE9] bg-white p-5 shadow-2xl space-y-3"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-[#0F1F1B]">
                  Book {selectedSlot.slot.labelIst} IST
                </h3>
                <p className="text-[11px] text-[#5B6E68]">{selectedSlot.resource.name}</p>
              </div>
              <button type="button" onClick={() => setSelectedSlot(null)}>
                <X className="h-4 w-4 text-[#849690]" />
              </button>
            </div>
            <input
              type="text"
              required
              placeholder="Patient name"
              value={bookDraft.patient_name}
              onChange={(e) => setBookDraft({ ...bookDraft, patient_name: e.target.value })}
              className="w-full rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs"
            />
            <input
              type="text"
              placeholder="WhatsApp phone (for 24h & 2h reminders)"
              value={bookDraft.patient_phone}
              onChange={(e) => setBookDraft({ ...bookDraft, patient_phone: e.target.value })}
              className="w-full rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs tabular-nums"
            />
            <input
              type="text"
              placeholder="Treatment label"
              value={bookDraft.treatment_label}
              onChange={(e) =>
                setBookDraft({ ...bookDraft, treatment_label: e.target.value })
              }
              className="w-full rounded-lg border border-[#E6ECE9] px-3 py-2 text-xs"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSelectedSlot(null)}
                className="rounded-lg border border-[#E6ECE9] px-3 py-1.5 text-xs font-semibold text-[#5B6E68]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={booking}
                className="rounded-lg bg-[#0D8A5B] px-4 py-1.5 text-xs font-semibold text-white"
              >
                {booking ? 'Booking...' : 'Confirm Slot'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
