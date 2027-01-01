import { describe, expect, it } from 'vitest';
import type { HashtagRoute } from '../types.js';
import {
  classifyLogCompleteness,
  isCasualChatter,
  mergeFollowupAnswer,
} from '../roughDrafts.js';

const routes: HashtagRoute[] = [
  {
    id: 'v1',
    org_id: 'org_rasayani_hyd',
    hashtag: '#vendor',
    aliases: ['#supplier'],
    display_label: 'Vendor Payments',
    target_bucket: 'vendor_payment',
    default_category: 'vendor_payment',
    requires_amount: true,
    requires_party: true,
    requires_approval: true,
    description: null,
    is_active: true,
    is_system: true,
    created_by_staff_id: null,
    created_at: '2027-01-01T00:00:00Z',
    updated_at: '2027-01-01T00:00:00Z',
  },
  {
    id: 'e1',
    org_id: 'org_rasayani_hyd',
    hashtag: '#expense',
    aliases: ['#exp'],
    display_label: 'Expenses',
    target_bucket: 'expense',
    default_category: 'clinic_expense',
    requires_amount: true,
    requires_party: false,
    requires_approval: true,
    description: null,
    is_active: true,
    is_system: true,
    created_by_staff_id: null,
    created_at: '2027-01-01T00:00:00Z',
    updated_at: '2027-01-01T00:00:00Z',
  },
];

describe('Update 12B roughDrafts', () => {
  it('filters obvious casual chatter so the bot never spams greetings', () => {
    expect(isCasualChatter('ok')).toBe(true);
    expect(isCasualChatter('thanks!')).toBe(true);
    expect(isCasualChatter('Good Morning')).toBe(true);
    expect(isCasualChatter('👍👍')).toBe(true);
    expect(isCasualChatter('paid 1200')).toBe(false);
    expect(isCasualChatter('#vendor')).toBe(false);
  });

  it('flags missing fields, unknown hashtags, and untagged clinic amounts', () => {
    const missingVendor = classifyLogCompleteness({
      rawText: '#vendor 1500',
      matchedRoute: routes[0],
    });
    expect(missingVendor.status).toBe('needs_clarification');
    expect(missingVendor.missingFields).toEqual(['party']);
    expect(missingVendor.followupQuestion).toMatch(/vendor/i);

    const unknownTag = classifyLogCompleteness({
      rawText: '#petrol 500',
      matchedRoute: null,
      unknownHashtags: ['#petrol'],
    });
    expect(unknownTag.status).toBe('needs_clarification');
    expect(unknownTag.followupQuestion).toContain('#petrol');

    const untagged = classifyLogCompleteness({
      rawText: 'paid 1200',
      matchedRoute: null,
    });
    expect(untagged.status).toBe('needs_clarification');
    expect(untagged.amountInr).toBe(1200);
    expect(untagged.roughCategory).toBe('expense');
  });

  it('merges follow-up replies cleanly into complete filings', () => {
    const merged = mergeFollowupAnswer({
      draft: {
        raw_text: 'paid 1200',
        rough_category: 'expense',
        suggested_hashtag: '#expense',
        extracted_json: { amount_inr: 1200 },
      },
      replyText: 'Sharma Herbs #vendor',
      availableRoutes: routes,
    });
    expect(merged.readyToFile).toBe(true);
    expect(merged.resolvedRoute?.hashtag).toBe('#vendor');
    expect(merged.mergedFields.amount_inr).toBe(1200);
    expect(merged.mergedFields.party_name).toMatch(/Sharma Herbs/i);
  });
});
