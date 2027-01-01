import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Lightweight zero-DB liveness probe for Cloudflare Workers / UptimeRobot.
 */
export async function GET() {
  return NextResponse.json(
    {
      ok: true,
      service: 'rasayani-web',
      timestamp: new Date().toISOString(),
    },
    { status: 200 }
  );
}
