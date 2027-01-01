import { describe, expect, it } from 'vitest';
import {
  ESCALATION_OFFSETS_MS,
  MAX_VOICE_UPLOAD_BYTES,
  buildSpokenReminderScript,
  computeNextEscalation,
  detectVoiceLocale,
  parseVoiceReminderModifiers,
  validateVoiceUpload,
} from '../voiceReminder.js';

describe('Update 9 — parseVoiceReminderModifiers', () => {
  it('detects urgent_voice + escalation_enabled + named voice:<slug> + locale hints', () => {
    const res = parseVoiceReminderModifiers(
      '/remind urgent voice:my-voice in english 7pm take medicine'
    );
    expect(res.deliveryMode).toBe('urgent_voice');
    expect(res.escalationEnabled).toBe(true);
    expect(res.voiceProfileSlug).toBe('my-voice');
    expect(res.voiceLocale).toBe('en-IN');
    expect(res.cleanedText).toBe('7pm take medicine');
  });

  it('detects natural voice & Hinglish phrases ("bol kar yaad dilana", "using dr-hegde voice")', () => {
    const r1 = parseVoiceReminderModifiers(
      'voice remind me tomorrow 10am check Panchakarma stock using dr-hegde voice'
    );
    expect(r1.deliveryMode).toBe('voice');
    expect(r1.escalationEnabled).toBe(false);
    expect(r1.voiceProfileSlug).toBe('dr-hegde');
    expect(r1.cleanedText).toBe('tomorrow 10am check Panchakarma stock');

    const r2 = parseVoiceReminderModifiers(
      'kal 8am dawai lena bol kar yaad dilana in hindi'
    );
    expect(r2.deliveryMode).toBe('voice');
    expect(r2.voiceLocale).toBe('hi-IN');
    expect(r2.cleanedText).toBe('kal 8am dawai lena');

    const r3 = parseVoiceReminderModifiers('call me to remind at 6pm call vendor');
    expect(r3.deliveryMode).toBe('urgent_voice');
    expect(r3.escalationEnabled).toBe(true);
    expect(r3.cleanedText).toBe('at 6pm call vendor');
  });

  it('leaves plain text reminders untouched as deliveryMode = text', () => {
    const plain = parseVoiceReminderModifiers('/remind tomorrow 4pm call Ramesh');
    expect(plain.deliveryMode).toBe('text');
    expect(plain.escalationEnabled).toBe(false);
    expect(plain.voiceProfileSlug).toBeNull();
    expect(plain.cleanedText).toBe('tomorrow 4pm call Ramesh');
  });
});

describe('Update 9 — validateVoiceUpload', () => {
  it('accepts valid audio MIME types, strips codec params, and produces safe slugs', () => {
    const res = validateVoiceUpload({
      mimeType: 'audio/ogg; codecs=opus',
      byteLength: 240_000,
      name: 'Dr. Hegde Morning Voice!',
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.normalizedMimeType).toBe('audio/ogg');
      expect(res.slug).toBe('dr-hegde-morning-voice');
      expect(res.storageKey).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      );
    }
  });

  it('rejects >10 MB files, non-audio MIME types, empty files, and path traversal names', () => {
    expect(
      validateVoiceUpload({
        mimeType: 'audio/wav',
        byteLength: MAX_VOICE_UPLOAD_BYTES + 1,
        name: 'My Voice',
      }).ok
    ).toBe(false);

    expect(
      validateVoiceUpload({
        mimeType: 'application/x-msdownload',
        byteLength: 1024,
        name: 'My Voice',
      }).ok
    ).toBe(false);

    expect(
      validateVoiceUpload({
        mimeType: 'audio/mpeg',
        byteLength: 0,
        name: 'My Voice',
      }).ok
    ).toBe(false);

    expect(
      validateVoiceUpload({
        mimeType: 'audio/wav',
        byteLength: 2048,
        name: '../etc/passwd',
      }).ok
    ).toBe(false);
  });
});

describe('Update 9 — detectVoiceLocale & buildSpokenReminderScript (Indian English slang)', () => {
  it('auto-detects en-IN, hi-IN (Devanagari & Hinglish), and te-IN (Telugu & Romanized)', () => {
    expect(detectVoiceLocale('Check Shirodhara room preparation')).toBe('en-IN');
    expect(detectVoiceLocale('दवाई लेना है शाम को')).toBe('hi-IN');
    expect(detectVoiceLocale('Ramesh ko dawai yaad dilana')).toBe('hi-IN');
    expect(detectVoiceLocale('రేపు ఉదయం క్లినిక్ తెరవాలి')).toBe('te-IN');
    expect(detectVoiceLocale('Repu mandulu gurthu cheppu')).toBe('te-IN');
  });

  it('builds clean Indian English slang spoken scripts without emojis, URLs, or markdown', () => {
    const s0 = buildSpokenReminderScript({
      title: '🚨 *Call Dr. Deepali* https://clinic.example.com/123 `urgent`',
      partyName: 'Deepali',
      deliveryMode: 'voice',
      step: 0,
      locale: 'en-IN',
    });
    expect(s0).toContain('Arrey boss');
    expect(s0).toContain('Call Dr. Deepali');
    expect(s0).not.toContain('https://');
    expect(s0).not.toContain('*');
    expect(s0).not.toContain('🚨');

    const s2 = buildSpokenReminderScript({
      title: 'Approve pharmacy invoice',
      deliveryMode: 'urgent_voice',
      step: 2,
      locale: 'en-IN',
    });
    expect(s2).toContain('second urgent ping yaar');
    expect(s2).toContain('do the needful');
  });
});

describe('Update 9 — 4-Stage Escalation Timing Ladder', () => {
  it('progresses T+0m -> T+2m -> T+5m -> T+10m and halts cleanly after Step 3', () => {
    expect(ESCALATION_OFFSETS_MS).toEqual([120_000, 180_000, 300_000]);

    const t0 = new Date('2027-01-01T10:00:00.000Z');
    const step0 = computeNextEscalation(0, t0, true, 3);
    expect(step0.action).toBe('voice_and_card');
    expect(step0.nextStep).toBe(1);
    expect(step0.nextEscalationAt?.toISOString()).toBe('2027-01-01T10:02:00.000Z');

    const step1 = computeNextEscalation(1, step0.nextEscalationAt!, true, 3);
    expect(step1.action).toBe('text_nudge');
    expect(step1.nextStep).toBe(2);
    expect(step1.nextEscalationAt?.toISOString()).toBe('2027-01-01T10:05:00.000Z');

    const step2 = computeNextEscalation(2, step1.nextEscalationAt!, true, 3);
    expect(step2.action).toBe('urgent_voice_retry');
    expect(step2.nextStep).toBe(3);
    expect(step2.nextEscalationAt?.toISOString()).toBe('2027-01-01T10:10:00.000Z');

    const step3 = computeNextEscalation(3, step2.nextEscalationAt!, true, 3);
    expect(step3.action).toBe('final_high_priority_alert');
    expect(step3.nextEscalationAt).toBeNull();
  });
});
