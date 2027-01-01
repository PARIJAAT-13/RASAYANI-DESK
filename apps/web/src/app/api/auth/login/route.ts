import { NextResponse } from 'next/server';
import { getOrgId } from '@/lib/supabase';
import {
  buildSessionCookieHeader,
  getDashboardAccessPin,
  getSessionSecret,
  signSessionToken,
  verifyAccessPin,
} from '@/lib/sessionAuth';
import {
  getClientIp,
  rateLimitExceededResponse,
  sharedRateLimiter,
} from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rlKey = `login_fail:${ip}`;
  const isSecure =
    process.env.NODE_ENV === 'production' ||
    new URL(request.url).protocol === 'https:';

  const expectedPin = getDashboardAccessPin();
  if (!expectedPin) {
    return NextResponse.json(
      {
        error:
          process.env.NODE_ENV === 'production'
            ? 'Clinic PIN is not configured yet. Ask your administrator to set DASHBOARD_ACCESS_PIN.'
            : 'No PIN is set for local mode — you can open the dashboard directly.',
      },
      { status: process.env.NODE_ENV === 'production' ? 503 : 400 }
    );
  }

  let body: { pin?: string };
  try {
    body = (await request.json()) as { pin?: string };
  } catch {
    return NextResponse.json({ error: 'Please enter your clinic PIN.' }, { status: 400 });
  }

  const provided = typeof body.pin === 'string' ? body.pin : '';
  if (!verifyAccessPin(provided)) {
    const check = sharedRateLimiter.check(rlKey, 5, 15 * 60_000);
    if (!check.allowed) {
      return rateLimitExceededResponse(check.retryAfterSec);
    }
    return NextResponse.json(
      { error: 'That PIN did not match. Please try again.' },
      { status: 401 }
    );
  }

  const secret = getSessionSecret();
  if (!secret || secret.length < 8) {
    return NextResponse.json(
      { error: 'Session signing secret is not configured.' },
      { status: 503 }
    );
  }

  // Clear failed attempts after successful login
  sharedRateLimiter.reset(rlKey);

  const orgId = getOrgId();
  const token = await signSessionToken({ orgId, role: 'clinic_operator' }, secret);

  const res = NextResponse.json({ ok: true, orgId }, { status: 200 });
  res.headers.set('Set-Cookie', buildSessionCookieHeader(token, isSecure));
  return res;
}
