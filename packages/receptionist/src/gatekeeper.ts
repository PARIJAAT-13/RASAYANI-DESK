import type { ReceptionistContact, ReceptionistContactTag } from './types.js';

export type GatekeeperDecision =
  | {
      action: 'silent_ignore';
      reason: string;
      suggestedTag?: ReceptionistContactTag;
    }
  | {
      action: 'route_enquiry';
      skipIntro: boolean;
      isAdLead: boolean;
      suggestedTag?: ReceptionistContactTag;
      adSource?: string;
    };

const IGNORED_TAGS = new Set<ReceptionistContactTag>([
  'family',
  'friend',
  'vendor',
  'staff',
  'spam',
]);

const SPAM_PITCH_PATTERNS: RegExp[] = [
  /\b(seo|backlinks?|google\s+ranking|rank\s+(?:your|#1)|digital\s+marketing)\b/i,
  /\b(website\s+(?:redesign|development|design)|web\s+development\s+services?)\b/i,
  /\b(bulk\s+sms|whatsapp\s+(?:blasting|bulk|marketing\s+panel|api\s+reseller))\b/i,
  /\b(social\s+media\s+(?:agency|management\s+services?|marketing\s+package))\b/i,
  /\b(business\s+loan|instant\s+loan|pre[-\s]?approved\s+loan|personal\s+loan|loan\s+offer)\b/i,
  /\b(insurance\s+(?:policy|agent|plan|renewal)|term\s+plan|mutual\s+fund\s+distributor)\b/i,
  /\b(distributorship|dealership|franchise\s+opportunity|wholesale\s+supplier|raw\s+material\s+supplier)\b/i,
  /\b(lead\s+generation\s+(?:agency|services?)|b2b\s+database|verified\s+leads?\s+for\s+sale)\b/i,
  /\b(earn\s+₹?\d+[,\d]*\s*(?:per\s+day|daily|weekly)|work\s+from\s+home\s+job|part[-\s]?time\s+income)\b/i,
  /\b(erp\s+software\s+demo|crm\s+sales|software\s+proposal|free\s+website\s+audit)\b/i,
];

/**
 * Deterministic spam / vendor-pitch detector for unknown contacts (zero LLM cost).
 */
export function detectSpamOrVendorPitch(messageText: string): boolean {
  const normalized = messageText.trim();
  if (!normalized) return false;
  return SPAM_PITCH_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * Smart Contact Gatekeeper:
 * - Silently ignores family, friend, vendor, staff, and spam contacts.
 * - Auto-tags Meta Click-to-WhatsApp ad referrals as active_lead (meta_ctwa).
 * - Skips generic intro pitch for existing_patient and active_lead.
 * - Blocks obvious SEO/vendor/loan spam pitches from unknown numbers.
 */
export function evaluateContact(
  contact: Pick<ReceptionistContact, 'tag'>,
  messageText: string,
  hasAdReferral: boolean
): GatekeeperDecision {
  if (IGNORED_TAGS.has(contact.tag)) {
    return {
      action: 'silent_ignore',
      reason: `ignored_tag_${contact.tag}`,
    };
  }

  if (hasAdReferral) {
    return {
      action: 'route_enquiry',
      skipIntro: false,
      isAdLead: true,
      suggestedTag: 'active_lead',
      adSource: 'meta_ctwa',
    };
  }

  if (contact.tag === 'existing_patient') {
    return {
      action: 'route_enquiry',
      skipIntro: true,
      isAdLead: false,
    };
  }

  if (contact.tag === 'active_lead') {
    return {
      action: 'route_enquiry',
      skipIntro: true,
      isAdLead: false,
    };
  }

  // contact.tag === 'unknown'
  if (detectSpamOrVendorPitch(messageText)) {
    return {
      action: 'silent_ignore',
      reason: 'spam_detected',
      suggestedTag: 'spam',
    };
  }

  return {
    action: 'route_enquiry',
    skipIntro: false,
    isAdLead: false,
    suggestedTag: 'active_lead',
  };
}
