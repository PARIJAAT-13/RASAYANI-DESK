import { describe, expect, it } from 'vitest';
import type { HashtagRoute } from '../types.js';
import {
  buildOcrExtractionPrompt,
  evaluateMultimodalConfidence,
  normalizeSpokenHashtags,
} from '../multimodalDesk.js';

const routes: HashtagRoute[] = [
  {
    id: 'v1',
    org_id: 'org_rasayani_hyd',
    hashtag: '#vendor',
    aliases: ['#herbs'],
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
    id: 't1',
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
  {
    id: 'c1',
    org_id: 'org_rasayani_hyd',
    hashtag: '#laundry',
    aliases: [],
    display_label: 'Laundry',
    target_bucket: 'custom_log',
    default_category: 'laundry',
    requires_amount: false,
    requires_party: false,
    requires_approval: false,
    description: null,
    is_active: true,
    is_system: false,
    created_by_staff_id: null,
    created_at: '2027-01-01T00:00:00Z',
    updated_at: '2027-01-01T00:00:00Z',
  },
];

describe('Update 12C multimodalDesk', () => {
  it('normalizes spoken EN/HI/Hinglish hashtags including dynamic custom tags', () => {
    expect(
      normalizeSpokenHashtags('hashtag therapy, Rajesh ji ka abhyangam complete ho gaya', routes)
    ).toContain('#therapy');
    expect(normalizeSpokenHashtags('kharcha likho 450 diesel', routes)).toContain('#expense');
    expect(normalizeSpokenHashtags('payment aaya 1500 Suresh', routes)).toContain('#income');
    expect(normalizeSpokenHashtags('hashtag laundry 12 towels sent', routes)).toContain('#laundry');
  });

  it('builds OCR prompt listing org custom hashtags', () => {
    const prompt = buildOcrExtractionPrompt(routes);
    expect(prompt).toContain('#vendor');
    expect(prompt).toContain('#laundry');
    expect(prompt).toContain('ONLY valid JSON');
  });

  it('gives caption #hashtag precedence and enforces 0.72 confidence threshold', () => {
    const autoFile = evaluateMultimodalConfidence({
      captionText: '#vendor bill',
      extraction: {
        suggested_hashtag: '#notes', // AI guessed wrong — caption #vendor MUST win
        confidence: 0.91,
        amount_inr: 3500,
        party_name: 'Sharma Herbs',
        missing_fields: [],
      },
      availableRoutes: routes,
    });
    expect(autoFile.decision).toBe('auto_file');
    expect(autoFile.resolvedHashtag).toBe('#vendor');

    const blurry = evaluateMultimodalConfidence({
      captionText: '#vendor',
      extraction: {
        suggested_hashtag: '#vendor',
        confidence: 0.52,
        amount_inr: 3500,
        party_name: 'Sharma Herbs',
        missing_fields: [],
      },
      availableRoutes: routes,
    });
    expect(blurry.decision).toBe('rough_draft');
    expect(blurry.reason).toBe('low_confidence');
  });
});
