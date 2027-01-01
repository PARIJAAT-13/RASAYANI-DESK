import { SlidingWindowRateLimiter, type RateLimitResult } from '@rasayani/shared/prodSecurity';

export { SlidingWindowRateLimiter, type RateLimitResult };

export const sharedRateLimiter = new SlidingWindowRateLimiter();

export function getClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const fwd = request.headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  const realIp = request.headers.get('x-real-ip');
  if (realIp) return realIp.trim();
  return 'unknown';
}

export function rateLimitExceededResponse(retryAfterSec: number): Response {
  return new Response(
    JSON.stringify({
      error: 'Too many requests. Please wait a moment and try again.',
      retryAfterSec,
    }),
    {
      status: 429,
      headers: {
        'Content-Type': 'application/json',
        'Retry-After': String(retryAfterSec),
      },
    }
  );
}
