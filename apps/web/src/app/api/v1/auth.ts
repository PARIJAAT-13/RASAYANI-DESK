import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ApiKeyRecord, Organization } from '@rasayani/shared/types';
import { createServerSupabaseClient } from '@/lib/supabase';

export function hashApiKey(plaintextKey: string): string {
  return createHash('sha256').update(plaintextKey, 'utf8').digest('hex');
}

export type AuthResult =
  | {
      ok: true;
      supabase: SupabaseClient;
      org: Organization;
      apiKey: ApiKeyRecord;
    }
  | {
      ok: false;
      response: NextResponse;
    };

export async function authenticateV1Request(
  request: Request,
  requiredScope: string
): Promise<AuthResult> {
  const authHeader = request.headers.get('authorization')?.trim() ?? '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Missing or invalid Authorization: Bearer <api_key> header.' },
        { status: 401 }
      ),
    };
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Empty Bearer API key.' },
        { status: 401 }
      ),
    };
  }

  const supabase = createServerSupabaseClient();
  const keyHash = hashApiKey(token);

  const { data: keyRow, error: keyError } = await supabase
    .from('api_keys')
    .select('id, org_id, name, key_prefix, scopes, is_active, last_used_at, created_at')
    .eq('key_hash', keyHash)
    .eq('is_active', true)
    .maybeSingle();

  if (keyError || !keyRow) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Invalid or revoked API key.' },
        { status: 401 }
      ),
    };
  }

  const apiKey = keyRow as ApiKeyRecord;

  const { data: orgRow, error: orgError } = await supabase
    .from('organizations')
    .select('*')
    .eq('id', apiKey.org_id)
    .single();

  if (orgError || !orgRow) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Organization not found for API key.' },
        { status: 403 }
      ),
    };
  }

  const org = orgRow as Organization;
  if (!org.modules?.erp_bus) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Developer & ERP Bus module is disabled for this organization.' },
        { status: 403 }
      ),
    };
  }

  if (!Array.isArray(apiKey.scopes) || !apiKey.scopes.includes(requiredScope)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: `API key missing required scope: ${requiredScope}` },
        { status: 403 }
      ),
    };
  }

  await supabase
    .from('api_keys')
    .update({ last_used_at: new Date().toISOString() })
    .eq('id', apiKey.id);

  return { ok: true, supabase, org, apiKey };
}
