import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import type { ApiKeyRecord } from '@rasayani/shared/types';
import { createServerSupabaseClient, getOrgId } from '@/lib/supabase';
import { hashApiKey } from '@/app/api/v1/auth';

const DEFAULT_SCOPES = ['records:read', 'messages:send', 'webhooks:write'];

export async function GET() {
  try {
    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const { data, error } = await supabase
      .from('api_keys')
      .select('id, org_id, name, key_prefix, scopes, is_active, last_used_at, created_at')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json(
      { keys: (data ?? []) as ApiKeyRecord[] },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      name?: string;
      scopes?: string[];
    };

    const name = body.name?.trim();
    if (!name) {
      return NextResponse.json(
        { error: 'API key name is required.' },
        { status: 400 }
      );
    }

    const scopes =
      Array.isArray(body.scopes) && body.scopes.length > 0
        ? body.scopes.map((s) => s.trim()).filter(Boolean)
        : DEFAULT_SCOPES;

    const plaintextKey = `rd_live_${randomBytes(16).toString('hex')}`;
    const keyPrefix = plaintextKey.slice(0, 16);
    const keyHash = hashApiKey(plaintextKey);

    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const { data, error } = await supabase
      .from('api_keys')
      .insert({
        org_id: orgId,
        name,
        key_prefix: keyPrefix,
        key_hash: keyHash,
        scopes,
        is_active: true,
      })
      .select('id, org_id, name, key_prefix, scopes, is_active, last_used_at, created_at')
      .single();

    if (error || !data) {
      return NextResponse.json(
        { error: error?.message ?? 'Failed to create API key.' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { key: data as ApiKeyRecord, plaintextKey },
      { status: 201 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const url = new URL(request.url);
    let id = url.searchParams.get('id')?.trim() || '';
    if (!id) {
      try {
        const body = (await request.json()) as { id?: string };
        id = body.id?.trim() || '';
      } catch {
        // Ignore empty body
      }
    }

    if (!id) {
      return NextResponse.json(
        { error: 'API key id is required.' },
        { status: 400 }
      );
    }

    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const { data, error } = await supabase
      .from('api_keys')
      .update({ is_active: false })
      .eq('id', id)
      .eq('org_id', orgId)
      .select('id, org_id, name, key_prefix, scopes, is_active, last_used_at, created_at')
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    if (!data) {
      return NextResponse.json(
        { error: `API key ${id} not found.` },
        { status: 404 }
      );
    }

    return NextResponse.json({ key: data as ApiKeyRecord }, { status: 200 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
