import { NextResponse } from 'next/server';
import { z } from 'zod';
import { slugifyVoiceName } from '@rasayani/shared/voiceReminder';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const PUBLIC_COLUMNS =
  'id, org_id, created_by_staff_id, name, slug, mode, language_code, audio_mime_type, audio_size_bytes, audio_duration_sec, external_voice_id, is_default, created_at, updated_at';

const PatchVoiceProfileSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine(
      (s) => !s.includes('..') && !s.includes('/') && !s.includes('\\'),
      'Invalid name'
    )
    .optional(),
  mode: z
    .enum(['clone_local', 'uploaded_clip', 'clone_cloud', 'edge_tts'])
    .optional(),
  language_code: z.enum(['auto', 'en-IN', 'hi-IN', 'te-IN']).optional(),
  external_voice_id: z.string().trim().max(256).nullable().optional(),
  is_default: z.boolean().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const { id } = await context.params;
    const raw = await request.json();
    const parsed = PatchVoiceProfileSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid voice profile update' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();
    const nowIso = new Date().toISOString();

    if (parsed.data.is_default === true) {
      await supabase
        .from('voice_profiles')
        .update({ is_default: false, updated_at: nowIso })
        .eq('org_id', orgId)
        .eq('is_default', true);
    }

    const updatePatch: Record<string, unknown> = {
      ...parsed.data,
      updated_at: nowIso,
    };
    if (parsed.data.name) {
      updatePatch.slug = slugifyVoiceName(parsed.data.name);
    }

    const { data, error } = await supabase
      .from('voice_profiles')
      .update(updatePatch)
      .eq('org_id', orgId)
      .eq('id', id)
      .select(PUBLIC_COLUMNS)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    if (!data) {
      return NextResponse.json(
        { error: 'Voice profile not found' },
        { status: 404 }
      );
    }

    return NextResponse.json({ ok: true, profile: data }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const { id } = await context.params;
    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();

    const { data: existing } = await supabase
      .from('voice_profiles')
      .select('id, is_default')
      .eq('org_id', orgId)
      .eq('id', id)
      .maybeSingle();

    const { error } = await supabase
      .from('voice_profiles')
      .delete()
      .eq('org_id', orgId)
      .eq('id', id);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    if (existing?.is_default) {
      const { data: nextCandidate } = await supabase
        .from('voice_profiles')
        .select('id')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (nextCandidate?.id) {
        await supabase
          .from('voice_profiles')
          .update({ is_default: true, updated_at: new Date().toISOString() })
          .eq('org_id', orgId)
          .eq('id', nextCandidate.id);
      }
    }

    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
