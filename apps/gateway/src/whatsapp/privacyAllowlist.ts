import type { Organization } from '@rasayani/shared/types';

export type PrivacyAllowlistReason =
  | 'allowed_clinic_group'
  | 'allowed_personal_dm_enabled'
  | 'allowed_registered_staff_dm'
  | 'allowed_registered_patient_dm'
  | 'blocked_empty_group_allowlist'
  | 'blocked_non_clinic_group'
  | 'blocked_personal_dm';

export interface PrivacyAllowlistDecision {
  allowed: boolean;
  reason: PrivacyAllowlistReason;
}

export function parseCsvJids(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Resolves the effective clinic group allowlist.
 * - If WHATSAPP_ALLOWED_GROUP_JIDS env var is configured (non-empty), it is the
 *   strict authoritative list.
 * - Otherwise, falls back to the organization's configured clinic group JIDs
 *   from DB (`ops_group_jids`, `owner_group_jid`, `patient_group_jids`, `admin_alert_jid`).
 */
export function resolveAllowedClinicGroupJids(
  envAllowedJids: string[] | undefined,
  org?: Pick<
    Organization,
    'ops_group_jids' | 'owner_group_jid' | 'patient_group_jids' | 'admin_alert_jid'
  > | null
): Set<string> {
  const explicit = (envAllowedJids ?? []).map((j) => j.trim()).filter(Boolean);
  if (explicit.length > 0) {
    return new Set(explicit);
  }

  const out = new Set<string>();
  if (!org) return out;

  for (const jid of org.ops_group_jids ?? []) {
    if (jid?.trim()) out.add(jid.trim());
  }
  for (const jid of org.patient_group_jids ?? []) {
    if (jid?.trim()) out.add(jid.trim());
  }
  if (org.owner_group_jid?.trim()) out.add(org.owner_group_jid.trim());
  if (org.admin_alert_jid?.trim().endsWith('@g.us')) {
    out.add(org.admin_alert_jid.trim());
  }

  return out;
}

/**
 * Fail-closed privacy allowlist check for inbound WhatsApp messages and reactions.
 * Personal groups not in `allowedGroupJids` and personal DMs when
 * `allowPersonalDms === false` (unless registered staff or patient) are dropped.
 */
export function evaluatePrivacyAllowlist(input: {
  chatJid: string;
  isGroup: boolean;
  allowedGroupJids: Set<string>;
  allowPersonalDms: boolean;
  isAuthorizedStaff?: boolean;
  isRegisteredPatient?: boolean;
}): PrivacyAllowlistDecision {
  const chatJid = input.chatJid.trim();

  if (input.isGroup || chatJid.endsWith('@g.us')) {
    if (input.allowedGroupJids.size === 0) {
      return { allowed: false, reason: 'blocked_empty_group_allowlist' };
    }
    if (!input.allowedGroupJids.has(chatJid)) {
      return { allowed: false, reason: 'blocked_non_clinic_group' };
    }
    return { allowed: true, reason: 'allowed_clinic_group' };
  }

  if (input.allowPersonalDms) {
    return { allowed: true, reason: 'allowed_personal_dm_enabled' };
  }
  if (input.isAuthorizedStaff) {
    return { allowed: true, reason: 'allowed_registered_staff_dm' };
  }
  if (input.isRegisteredPatient) {
    return { allowed: true, reason: 'allowed_registered_patient_dm' };
  }

  return { allowed: false, reason: 'blocked_personal_dm' };
}
