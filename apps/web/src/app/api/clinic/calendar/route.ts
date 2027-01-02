import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getISTDateString } from '@rasayani/shared/parser';
import {
  CLINIC_CLOSE_HOUR_IST,
  CLINIC_CLOSE_MINUTE_IST,
  CLINIC_OPEN_HOUR_IST,
  CLINIC_OPEN_MINUTE_IST,
  generateDaySlotsIst,
  hasSlotConflict,
  isClinicClosedDayIst,
  normalizeIndianPhone,
  phoneToWhatsappJid,
} from '@rasayani/shared/clinicSuite';
import type { ClinicAppointment, ClinicResource } from '@rasayani/shared/types';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const CreateApptSchema = z.object({
  resource_id: z.string().uuid(),
  patient_name: z.string().trim().min(1).max(120),
  patient_phone: z.string().trim().max(24).optional().nullable(),
  treatment_label: z.string().trim().min(1).max(160).default('Ayurvedic Consultation'),
  slot_start_at: z.string().trim().min(1),
  slot_end_at: z.string().trim().optional(),
  lead_id: z.string().uuid().optional().nullable(),
});

export async function GET(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const url = new URL(request.url);
    const orgId = url.searchParams.get('orgId')?.trim() || getOrgId();
    const dateStr = url.searchParams.get('date')?.trim() || getISTDateString();
    const supabase = createServerSupabaseClient();

    const dayStartIso = new Date(`${dateStr}T00:00:00+05:30`).toISOString();
    const dayEndIso = new Date(`${dateStr}T23:59:59+05:30`).toISOString();

    const [resRes, apptRes] = await Promise.all([
      supabase
        .from('clinic_resources')
        .select('*')
        .eq('org_id', orgId)
        .eq('is_active', true)
        .order('resource_type', { ascending: true })
        .order('name', { ascending: true }),
      supabase
        .from('clinic_appointments')
        .select('*')
        .eq('org_id', orgId)
        .gte('slot_start_at', dayStartIso)
        .lte('slot_start_at', dayEndIso)
        .order('slot_start_at', { ascending: true }),
    ]);

    if (resRes.error) {
      const missing = resRes.error.code === '42P01' || /clinic_resources/i.test(resRes.error.message);
      if (missing) {
        return NextResponse.json(
          { date: dateStr, resources: [], appointments: [], grid: [], migrationPending: true },
          { status: 200 }
        );
      }
      return NextResponse.json({ error: resRes.error.message }, { status: 500 });
    }

    const resources = (resRes.data ?? []) as ClinicResource[];
    const appointments = (apptRes.data ?? []) as ClinicAppointment[];

    const isClosedSunday = isClinicClosedDayIst(dateStr);

    const grid = resources.map((resource) => {
      const resAppts = appointments.filter((a) => a.resource_id === resource.id);
      return {
        resource,
        slots: isClosedSunday
          ? []
          : generateDaySlotsIst({
              dateStr,
              startHourIst: Math.max(resource.start_hour_ist, CLINIC_OPEN_HOUR_IST),
              startMinuteIst: CLINIC_OPEN_MINUTE_IST,
              endHourIst: Math.min(resource.end_hour_ist, CLINIC_CLOSE_HOUR_IST),
              endMinuteIst: CLINIC_CLOSE_MINUTE_IST,
              slotDurationMin: resource.slot_duration_min,
              bookedSlots: resAppts,
            }),
      };
    });

    return NextResponse.json(
      { date: dateStr, isClosed: isClosedSunday, resources, appointments, grid, migrationPending: false },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const raw = await request.json();
    const parsed = CreateApptSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid appointment payload' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();
    const startDate = new Date(parsed.data.slot_start_at);
    if (Number.isNaN(startDate.getTime())) {
      return NextResponse.json({ error: 'Invalid slot_start_at timestamp.' }, { status: 400 });
    }

    const { data: resource } = await supabase
      .from('clinic_resources')
      .select('slot_duration_min')
      .eq('org_id', orgId)
      .eq('id', parsed.data.resource_id)
      .maybeSingle();

    const durationMin = Number(resource?.slot_duration_min ?? 30);
    const endDate = parsed.data.slot_end_at
      ? new Date(parsed.data.slot_end_at)
      : new Date(startDate.getTime() + durationMin * 60_000);

    // Pre-check overlap before insert
    const { data: existing } = await supabase
      .from('clinic_appointments')
      .select('id, slot_start_at, slot_end_at, status')
      .eq('org_id', orgId)
      .eq('resource_id', parsed.data.resource_id)
      .in('status', ['confirmed', 'checked_in'])
      .gte('slot_start_at', new Date(startDate.getTime() - 3 * 3600_000).toISOString())
      .lte('slot_start_at', new Date(endDate.getTime() + 3 * 3600_000).toISOString());

    if (hasSlotConflict(startDate, endDate, existing ?? [])) {
      return NextResponse.json(
        { error: 'This slot is already booked — double-booking prevented.' },
        { status: 409 }
      );
    }

    const normPhone = parsed.data.patient_phone
      ? normalizeIndianPhone(parsed.data.patient_phone)
      : null;
    const apptRef = `AP-${Math.floor(1000 + Math.random() * 8999)}`;

    const { data: appointment, error } = await supabase
      .from('clinic_appointments')
      .insert({
        org_id: orgId,
        resource_id: parsed.data.resource_id,
        appt_ref: apptRef,
        patient_name: parsed.data.patient_name,
        patient_phone: normPhone,
        patient_jid: normPhone ? phoneToWhatsappJid(normPhone) : null,
        treatment_label: parsed.data.treatment_label,
        slot_start_at: startDate.toISOString(),
        slot_end_at: endDate.toISOString(),
        status: 'confirmed',
        lead_id: parsed.data.lead_id ?? null,
      })
      .select('*')
      .single();

    if (error) {
      if (error.code === '23505') {
        return NextResponse.json(
          { error: 'Slot just got booked by another staff member (DB conflict guard).' },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    // If linked to a lead, stop drips and move stage to consult_booked
    if (parsed.data.lead_id) {
      await supabase
        .from('clinic_leads')
        .update({
          stage: 'consult_booked',
          drip_status: 'stopped_booked',
          next_drip_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq('org_id', orgId)
        .eq('id', parsed.data.lead_id)
        .then(() => undefined, () => undefined);
    }

    return NextResponse.json({ ok: true, appointment }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
