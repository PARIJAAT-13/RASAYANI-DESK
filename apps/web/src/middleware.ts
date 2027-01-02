import { NextResponse, type NextRequest } from 'next/server';
import {
  SESSION_COOKIE_NAME,
  getSessionSecret,
  isAuthProtectionRequired,
  verifySessionToken,
} from '@/lib/sessionAuth';

const PUBLIC_PATHS = [
  '/login',
  '/favicon.ico',
  '/robots.txt',
  '/rasayani-logo.png',
  '/api/health/live',
  '/api/whatsapp/cloud',
  '/api/clinic/leads/webhook',
  '/api/clinic/calls/missed-webhook',
  '/api/mcp',
];

function isWhitelistedPath(pathname: string): boolean {
  if (pathname.startsWith('/_next/') || pathname.startsWith('/api/auth/')) {
    return true;
  }
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (isWhitelistedPath(pathname)) {
    return NextResponse.next();
  }

  if (!isAuthProtectionRequired()) {
    return NextResponse.next();
  }

  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const session = await verifySessionToken(token, getSessionSecret());

  if (session) {
    return NextResponse.next();
  }

  if (pathname.startsWith('/api/')) {
    return NextResponse.json(
      { error: 'Please sign in to continue.' },
      { status: 401 }
    );
  }

  const loginUrl = request.nextUrl.clone();
  loginUrl.pathname = '/login';
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|robots.txt).*)'],
};
