import { formatFriendlyError } from '@rasayani/shared/uxHelpers';

export { formatFriendlyError };

export function logAndFormatError(
  context: string,
  error: unknown,
  fallback?: string
): string {
  console.error(`[Rasayani Desk] ${context}:`, error);
  return formatFriendlyError(error, fallback);
}
