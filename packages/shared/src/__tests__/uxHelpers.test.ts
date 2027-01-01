import { describe, expect, it } from 'vitest';
import {
  aggregateSelfCheckStatus,
  formatFriendlyChannelLabel,
  formatFriendlyError,
  getIstGreeting,
  isPanelVisibleInMode,
  isValidUiMode,
} from '../uxHelpers.js';

describe('Update 11 uxHelpers', () => {
  it('translates technical errors into calm plain-English clinic messages', () => {
    expect(formatFriendlyError(new TypeError('Failed to fetch'))).toMatch(
      /Could not reach the clinic server/i
    );
    expect(formatFriendlyError('relation "clinic_leads" does not exist (42P01)')).toMatch(
      /database setup step/i
    );
    expect(formatFriendlyError('duplicate key value violates unique constraint 23505')).toMatch(
      /already exists/i
    );
    expect(formatFriendlyError('401 Unauthorized: Admin PIN required')).toMatch(
      /Admin PIN/i
    );
    expect(formatFriendlyError('{"code":"PGRST116","details":"raw"}')).not.toContain(
      'PGRST116'
    );
    expect(formatFriendlyError('Please enter patient name')).toBe(
      'Please enter patient name'
    );
  });

  it('enforces Simple vs Admin visibility rules', () => {
    expect(isValidUiMode('simple')).toBe(true);
    expect(isValidUiMode('admin')).toBe(true);
    expect(isValidUiMode('dev')).toBe(false);

    const adminPanels = [
      'mcp_server',
      'erp_bus',
      'dlq_audit_json',
      'workflow_rules',
      'broadcast_throttling',
      'voice_clone_endpoint',
      'raw_jids',
    ] as const;

    for (const p of adminPanels) {
      expect(isPanelVisibleInMode(p, 'simple')).toBe(false);
      expect(isPanelVisibleInMode(p, 'admin')).toBe(true);
    }
  });

  it('aggregates self-check status cleanly', () => {
    const ok = aggregateSelfCheckStatus([
      { id: 'db', label: 'DB', status: 'ok', summary: 'Connected' },
    ]);
    expect(ok.overallStatus).toBe('ok');
    expect(ok.headline).toMatch(/working smoothly/i);

    const warn = aggregateSelfCheckStatus([
      { id: 'db', label: 'DB', status: 'ok', summary: 'Connected' },
      { id: 'ai', label: 'AI', status: 'warning', summary: 'Key missing' },
    ]);
    expect(warn.overallStatus).toBe('warning');
    expect(warn.warningCount).toBe(1);

    const err = aggregateSelfCheckStatus([
      { id: 'db', label: 'DB', status: 'error', summary: 'Down' },
      { id: 'ai', label: 'AI', status: 'warning', summary: 'Key missing' },
    ]);
    expect(err.overallStatus).toBe('error');
    expect(err.errorCount).toBe(1);
    expect(err.warningCount).toBe(1);
  });

  it('formats friendly channel labels and IST greetings', () => {
    expect(formatFriendlyChannelLabel('meta_cloud')).toBe('Patient WhatsApp');
    expect(formatFriendlyChannelLabel('baileys_group')).toBe('Staff WhatsApp Group');
    expect(formatFriendlyChannelLabel('baileys_dm')).toBe('Staff WhatsApp');

    // 2027-01-10T04:00:00Z = 09:30 IST
    expect(getIstGreeting(new Date('2027-01-10T04:00:00.000Z'))).toBe('Good Morning');
    // 2027-01-10T08:00:00Z = 13:30 IST
    expect(getIstGreeting(new Date('2027-01-10T08:00:00.000Z'))).toBe('Good Afternoon');
    // 2027-01-10T13:30:00Z = 19:00 IST
    expect(getIstGreeting(new Date('2027-01-10T13:30:00.000Z'))).toBe('Good Evening');
  });
});
