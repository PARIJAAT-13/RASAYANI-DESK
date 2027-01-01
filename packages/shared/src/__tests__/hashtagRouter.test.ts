import { describe, expect, it } from 'vitest';
import type { HashtagRoute } from '../types.js';
import {
  extractHashtagsFromText,
  extractStructuredLogFields,
  matchHashtagRoute,
  normalizeHashtag,
  parseTagAdminCommand,
} from '../hashtagRouter.js';

const sampleRoutes: HashtagRoute[] = [
  {
    id: 'r1',
    org_id: 'org_rasayani_hyd',
    hashtag: '#vendor',
    aliases: ['#vendorpayment', '#supplier', '#herbs'],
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
    id: 'r2',
    org_id: 'org_rasayani_hyd',
    hashtag: '#therapy',
    aliases: ['#panchakarma'],
    display_label: 'Therapy Logs',
    target_bucket: 'therapy',
    default_category: 'panchakarma',
    requires_amount: false,
    requires_party: false,
    requires_approval: false,
    description: null,
    is_active: true,
    is_system: true,
    created_by_staff_id: null,
    created_at: '2027-01-01T00:00:00Z',
    updated_at: '2027-01-01T00:00:00Z',
  },
];

describe('Update 12A hashtagRouter', () => {
  it('normalizes valid hashtags and rejects invalid ones', () => {
    expect(normalizeHashtag('Vendor!')).toBe('#vendor');
    expect(normalizeHashtag('##My_Tag')).toBe('#my_tag');
    expect(normalizeHashtag('a')).toBeNull();
    expect(normalizeHashtag('   ')).toBeNull();
  });

  it('extracts hashtags cleanly and matches primary tags & aliases', () => {
    const ext = extractHashtagsFromText('#SUPPLIER Sharma Herbs 2.5k #Herbs');
    expect(ext.hashtags).toEqual(['#supplier', '#herbs']);
    expect(ext.cleanText).toBe('Sharma Herbs 2.5k');

    const matched = matchHashtagRoute(ext.hashtags, sampleRoutes);
    expect(matched?.hashtag).toBe('#vendor');
  });

  it('parses INR amounts including 2.5k and detects missing required fields', () => {
    const ok = extractStructuredLogFields('paid to Sharma Herbs 2.5k', sampleRoutes[0]);
    expect(ok.amountInr).toBe(2500);
    expect(ok.partyName).toMatch(/Sharma Herbs/i);
    expect(ok.missingFields).toEqual([]);

    const missingParty = extractStructuredLogFields('₹1,500', sampleRoutes[0]);
    expect(missingParty.amountInr).toBe(1500);
    expect(missingParty.missingFields).toEqual(['party']);

    const missingBoth = extractStructuredLogFields('', sampleRoutes[0]);
    expect(missingBoth.missingFields).toEqual(['amount', 'party']);
  });

  it('parses /tag add, /tag list, and /tag remove commands', () => {
    const add = parseTagAdminCommand('/tag add #panchakarma therapy requires_amount');
    expect(add).toMatchObject({
      action: 'add',
      hashtag: '#panchakarma',
      targetBucket: 'therapy',
      requiresAmount: true,
    });
    expect(parseTagAdminCommand('/tag list')).toEqual({ action: 'list' });
    expect(parseTagAdminCommand('/tag remove #panchakarma')).toEqual({
      action: 'remove',
      hashtag: '#panchakarma',
    });
    expect(parseTagAdminCommand('/tag add #bad unknown_bucket')?.action).toBe('invalid');
  });
});
