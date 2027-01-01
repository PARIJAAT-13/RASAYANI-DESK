import { NextResponse } from 'next/server';
import {
  buildIntegrationsPayload,
  verifyAdminPin,
} from '@/lib/integrationsApi';
import { getOrgId } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const pinErr = verifyAdminPin(request);
  if (pinErr) return pinErr;

  try {
    const url = new URL(request.url);
    const orgId = url.searchParams.get('orgId')?.trim() || getOrgId();
    const payload = await buildIntegrationsPayload(orgId);
    return NextResponse.json(payload, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
