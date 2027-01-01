import { NextResponse } from 'next/server';
import {
  slugifyVoiceName,
  validateVoiceUpload,
} from '@rasayani/shared/voiceReminder';
import type {
  VoiceLocale,
  VoiceProfile,
  VoiceProfileMode,
} from '@rasayani/shared/types';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const ALLOWED_MODES = new Set<VoiceProfileMode>([
  'clone_local',
  'uploaded_clip',
  'clone_cloud',
  'edge_tts',
]);

const ALLOWED_LOCALES = new Set<VoiceLocale>([
  'auto',
  'en-IN',
  'hi-IN',
  'te-IN',
]);

const PUBLIC_COLUMNS =
  'id, org_id, created_by_staff_id, name, slug, mode, language_code, audio_mime_type, audio_size_bytes, audio_duration_sec, external_voice_id, is_default, created_at, updated_at';

export async function GET(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const url = new URL(request.url);
    const orgId = url.searchParams.get('orgId')?.trim() || getOrgId();
    const supabase = createServerSupabaseClient();

    const { data, error } = await supabase
      .from('voice_profiles')
      .select(PUBLIC_COLUMNS)
      .eq('org_id', orgId)
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: false });

    if (error) {
      const missingTable =
        error.code === '42P01' ||
        error.code === 'PGRST205' ||
        /voice_profiles/i.test(error.message);
      if (missingTable) {
        return NextResponse.json(
          {
            profiles: [] as VoiceProfile[],
            migrationPending: true,
            message:
              'Run migration 013_update9_voice_reminders_escalation.sql in Supabase to enable uploaded voice profiles.',
          },
          { status: 200 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json(
      { profiles: (data ?? []) as VoiceProfile[], migrationPending: false },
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
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const formData = await request.formData();
    const orgId =
      (formData.get('orgId') as string | null)?.trim() || getOrgId();
    const rawName = ((formData.get('name') as string | null) ?? '').trim();
    const rawMode = ((formData.get('mode') as string | null) ?? 'clone_local')
      .trim() as VoiceProfileMode;
    const rawLocale = (
      (formData.get('language_code') as string | null) ?? 'en-IN'
    ).trim() as VoiceLocale;
    const rawIsDefault = formData.get('is_default');
    const externalVoiceId =
      ((formData.get('external_voice_id') as string | null) ?? '').trim() ||
      null;
    const rawDuration = Number(formData.get('duration_sec') ?? '');
    const durationSec =
      Number.isFinite(rawDuration) && rawDuration > 0
        ? Math.round(rawDuration * 100) / 100
        : null;

    if (!ALLOWED_MODES.has(rawMode)) {
      return NextResponse.json(
        { error: `Invalid voice mode "${rawMode}".` },
        { status: 400 }
      );
    }
    if (!ALLOWED_LOCALES.has(rawLocale)) {
      return NextResponse.json(
        { error: `Invalid language_code "${rawLocale}".` },
        { status: 400 }
      );
    }
    if (!rawName || rawName.includes('..') || rawName.includes('/') || rawName.includes('\\')) {
      return NextResponse.json(
        { error: 'Provide a valid voice profile name.' },
        { status: 400 }
      );
    }

    const fileEntry = formData.get('file');
    let audioBase64: string | null = null;
    let audioMimeType: string | null = null;
    let audioSizeBytes: number | null = null;
    let safeName = rawName.slice(0, 80);
    let slug = slugifyVoiceName(safeName);

    if (fileEntry && typeof fileEntry === 'object' && 'arrayBuffer' in fileEntry) {
      const blob = fileEntry as File;
      const arr = await blob.arrayBuffer();
      const buf = Buffer.from(arr);

      // Infer fallback MIME from extension when browser leaves blob.type empty
      let mime = blob.type || '';
      if (!mime && 'name' in blob && typeof blob.name === 'string') {
        const lower = blob.name.toLowerCase();
        if (lower.endsWith('.wav')) mime = 'audio/wav';
        else if (lower.endsWith('.mp3')) mime = 'audio/mpeg';
        else if (lower.endsWith('.m4a') || lower.endsWith('.mp4')) mime = 'audio/mp4';
        else if (lower.endsWith('.ogg') || lower.endsWith('.opus')) mime = 'audio/ogg';
        else if (lower.endsWith('.webm')) mime = 'audio/webm';
      }

      const check = validateVoiceUpload({
        mimeType: mime,
        byteLength: buf.byteLength,
        name: rawName,
      });
      if (!check.ok) {
        return NextResponse.json({ error: check.error }, { status: 400 });
      }

      audioBase64 = buf.toString('base64');
      audioMimeType = check.normalizedMimeType;
      audioSizeBytes = buf.byteLength;
      safeName = check.safeName;
      slug = check.slug;
    } else if (rawMode === 'clone_local' || rawMode === 'uploaded_clip') {
      return NextResponse.json(
        {
          error:
            'Please upload or record an audio sample (.wav, .mp3, .m4a, .ogg, .webm, <= 10 MB).',
        },
        { status: 400 }
      );
    }

    const supabase = createServerSupabaseClient();
    const { data: existingRows, error: listErr } = await supabase
      .from('voice_profiles')
      .select('id, is_default')
      .eq('org_id', orgId);

    if (listErr) {
      const missingTable =
        listErr.code === '42P01' || /voice_profiles/i.test(listErr.message);
      return NextResponse.json(
        {
          error: missingTable
            ? 'Table voice_profiles is missing. Run migration 013_update9_voice_reminders_escalation.sql in Supabase first.'
            : listErr.message,
        },
        { status: missingTable ? 503 : 500 }
      );
    }

    const requestedDefault =
      rawIsDefault === 'true' || rawIsDefault === '1' || (existingRows ?? []).length === 0;

    const nowIso = new Date().toISOString();
    if (requestedDefault && (existingRows ?? []).some((r) => r.is_default)) {
      await supabase
        .from('voice_profiles')
        .update({ is_default: false, updated_at: nowIso })
        .eq('org_id', orgId)
        .eq('is_default', true);
    }

    const { data: saved, error: saveErr } = await supabase
      .from('voice_profiles')
      .upsert(
        {
          org_id: orgId,
          name: safeName,
          slug,
          mode: rawMode,
          language_code: rawLocale,
          audio_mime_type: audioMimeType,
          audio_size_bytes: audioSizeBytes,
          audio_duration_sec: durationSec,
          audio_base64: audioBase64,
          external_voice_id: externalVoiceId,
          is_default: requestedDefault,
          updated_at: nowIso,
        },
        { onConflict: 'org_id,slug' }
      )
      .select(PUBLIC_COLUMNS)
      .single();

    if (saveErr || !saved) {
      return NextResponse.json(
        { error: saveErr?.message ?? 'Failed to save voice profile' },
        { status: 500 }
      );
    }

    await supabase
      .from('audit_logs')
      .insert({
        org_id: orgId,
        record_id: null,
        action: 'voice_profile_uploaded',
        actor_type: 'web_user',
        actor_identifier: 'dashboard_operator',
        new_state: {
          slug: saved.slug,
          mode: saved.mode,
          language_code: saved.language_code,
          size_bytes: saved.audio_size_bytes,
          is_default: saved.is_default,
        },
        reason: `Uploaded voice profile "${saved.name}" (${saved.mode})`,
      })
      .then(() => undefined, () => undefined);

    return NextResponse.json({ ok: true, profile: saved }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
