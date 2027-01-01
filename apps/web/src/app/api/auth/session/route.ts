import { NextResponse } from 'next/server';
import { getOrgId } from '@/lib/supabase';
import {
  SESSION_COOKIE_NAME,
  getSessionSecret,
  isAuthProtectionRequired,
  parseCookieHeader,
  verifySessionToken,
} from '@/lib/sessionAuth';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const authEnabled = isAuthProtectionRequired();
  if (!authEnabled) {
    return NextResponse.json(
      { authenticated: true, authEnabled: false, orgId: getOrgId() },
      { status: 200 }
    );
  }

  const cookies = parseCookieHeader(request.headers.get('cookie'));
  const token = cookies[SESSION_COOKIE_NAME];
  const session = await verifySessionToken(token, getSessionSecret());

  if (!session) {
    return NextResponse.json(
      { authenticated: false, authEnabled: true, orgId: null },
      { status: 200 }
    );
  }

  return NextResponse.json(
    { authenticated: true, authEnabled: true, orgId: session.orgId, role: session.role },
    { status: 200 }
  );
}
