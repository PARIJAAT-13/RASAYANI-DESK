/**
 * Privacy helpers for internal staff WhatsApp groups.
 * Full patient data stays in Supabase for the authenticated web dashboard;
 * outbound group messages only carry first names and masked contact details.
 */

const PHONE_MASK = '[phone hidden]';

// Indian mobile numbers: optional +91 / 91 prefix, 10 digits starting 6-9,
// optionally split as "98765 43210" or "98765-43210".
const INDIAN_PHONE_REGEX =
  /(?<![\d])(?:\+\s?91[\s-]?|91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?![\d])/g;

const SENSITIVE_LABEL_REGEX = /(?:medical\s+note|diagnosis|symptoms?)\s*:/i;

/**
 * Returns the first name token only ("Preeti Sharma" -> "Preeti"), else "Patient".
 */
export function extractFirstName(
  fullName: string | null | undefined
): string {
  const trimmed = fullName?.trim() ?? '';
  if (!trimmed) return 'Patient';
  const first = trimmed.split(/\s+/)[0]?.replace(/[,;:]+$/, '') ?? '';
  return first || 'Patient';
}

/**
 * Replaces Indian phone numbers (10-12 digits, incl. +91 formats) with `[phone hidden]`.
 */
export function maskPhoneNumbers(text: string): string {
  if (!text) return text;
  return text.replace(INDIAN_PHONE_REGEX, PHONE_MASK);
}

/**
 * Masks phone numbers and strips any content labeled
 * `Medical Note:`, `Diagnosis:` or `Symptoms:` before posting to staff groups.
 */
export function sanitizeForStaffGroup(text: string): string {
  if (!text) return text;

  const keptLines: string[] = [];
  for (const line of text.split('\n')) {
    const match = SENSITIVE_LABEL_REGEX.exec(line);
    if (!match) {
      keptLines.push(line);
      continue;
    }
    const before = line.slice(0, match.index);
    // Drop the entire line when only bullets/whitespace/punctuation precede the label
    if (before.replace(/[\s\-•*–—:|]+/g, '') === '') {
      continue;
    }
    keptLines.push(before.trimEnd());
  }

  return maskPhoneNumbers(keptLines.join('\n'));
}
