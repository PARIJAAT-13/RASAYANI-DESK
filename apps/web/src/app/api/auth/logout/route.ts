import { NextResponse } from 'next/server';
import { buildClearSessionCookieHeader } from '@/lib/sessionAuth';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const isSecure =
    process.env.NODE_ENV === 'production' ||
    new URL(request.url).protocol === 'https:';
  const res = NextResponse.json({ ok: true }, { status: 200 });
  res.headers.set('Set-Cookie', buildClearSessionCookieHeader(isSecure));
  return res;
}
