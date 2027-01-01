import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  LedgerRecord,
  PaymentMode,
  WebhookEnvelope,
} from './types.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function formatIsoWithISTOffset(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return shifted.toISOString().replace(/\.\d{3}Z$/, '+05:30');
}

/**
 * Signs a canonical JSON webhook payload string with HMAC-SHA256.
 */
export function signWebhookPayload(rawBody: string, secret: string): string {
  const digest = createHmac('sha256', secret)
    .update(rawBody, 'utf8')
    .digest('hex');
  return `sha256=${digest}`;
}

/**
 * Timing-safe verification of `X-Rasayani-Signature` header (`sha256=<hex>`).
 */
export function verifyWebhookSignature(
  rawBody: string,
  secret: string,
  signatureHeader: string
): boolean {
  if (!signatureHeader || !secret) return false;
  const expected = signWebhookPayload(rawBody, secret);
  const actualBuf = Buffer.from(signatureHeader.trim(), 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');

  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Matches event type against wildcard filters (`payment.*`, `booking.*`, `*`, or exact match).
 */
export function matchesEventFilter(
  eventType: string,
  filters: string[]
): boolean {
  if (!eventType || !Array.isArray(filters) || filters.length === 0) {
    return false;
  }
  for (const rawFilter of filters) {
    const filter = rawFilter.trim();
    if (!filter) continue;
    if (filter === '*' || filter === eventType) {
      return true;
    }
    if (filter.endsWith('.*')) {
      const prefix = filter.slice(0, -1); // keep trailing dot, e.g. "payment."
      if (eventType.startsWith(prefix)) {
        return true;
      }
    }
  }
  return false;
}

function mapTriggerMode(record: LedgerRecord): string {
  if (record.source_channel === 'emoji_reaction') {
    const emoji = record.metadata?.emoji;
    if (emoji === '🧾') return 'emoji_receipt';
    if (emoji === '✅') return 'emoji_done';
    if (emoji === '⏰') return 'emoji_followup';
    if (emoji === '🚨') return 'emoji_escalate';
    return 'emoji_reaction';
  }
  return record.source_channel;
}

function extractPaymentMode(record: LedgerRecord): PaymentMode | string | null {
  if (record.payment_mode) return record.payment_mode;
  const metaMode = record.metadata?.payment_mode;
  return typeof metaMode === 'string' && metaMode.trim() ? metaMode : null;
}

export interface BuildWebhookEnvelopeInput {
  eventId?: string;
  eventType: string;
  orgId: string;
  groupId: string | null;
  record: LedgerRecord;
  triggerMode?: string;
  confidence?: number;
  extraData?: Record<string, unknown>;
  now?: Date;
}

/**
 * Builds the standardized Module 4 Webhook JSON Envelope.
 */
export function buildWebhookEnvelope(
  input: BuildWebhookEnvelopeInput
): WebhookEnvelope {
  const { record } = input;
  const eventId =
    input.eventId ?? `evt_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

  return {
    event_id: eventId,
    event_type: input.eventType,
    org_id: input.orgId,
    group_id: input.groupId ?? record.source_chat_jid ?? null,
    source_message_id: record.source_wa_message_id ?? null,
    trigger_mode: input.triggerMode ?? mapTriggerMode(record),
    confidence:
      input.confidence ??
      (record.ai_confidence !== null && record.ai_confidence !== undefined
        ? Number(record.ai_confidence)
        : 1.0),
    data: {
      ref_id: record.short_code,
      entity_name: record.party_name,
      amount: record.amount_inr,
      currency: record.currency || 'INR',
      mode: extractPaymentMode(record),
      utr: record.utr_or_ref,
      status: record.status,
      logged_by_phone: record.created_by_phone,
      ...(input.extraData ?? {}),
    },
    timestamp: formatIsoWithISTOffset(input.now ?? new Date()),
  };
}

function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Formats ledger records as RFC-4180 CSV for Google Sheets / Excel import.
 */
export function formatRecordsAsCSV(records: LedgerRecord[]): string {
  const header = [
    'short_code',
    'record_type',
    'status',
    'entity_name',
    'amount',
    'currency',
    'payment_mode',
    'utr_or_ref',
    'due_at',
    'created_at',
    'notes',
  ].join(',');

  const rows = records.map((rec) =>
    [
      escapeCsvCell(rec.short_code),
      escapeCsvCell(rec.record_type),
      escapeCsvCell(rec.status),
      escapeCsvCell(rec.party_name),
      escapeCsvCell(rec.amount_inr),
      escapeCsvCell(rec.currency || 'INR'),
      escapeCsvCell(extractPaymentMode(rec)),
      escapeCsvCell(rec.utr_or_ref),
      escapeCsvCell(rec.due_at),
      escapeCsvCell(rec.created_at),
      escapeCsvCell(rec.description),
    ].join(',')
  );

  return [header, ...rows].join('\r\n');
}

function escapeXml(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatTallyDate(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return '20261230';
  const shifted = new Date(d.getTime() + IST_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

/**
 * Formats financial ledger records (payment, due, expense) into valid Tally Prime XML.
 */
export function formatRecordsAsTallyXML(
  orgName: string,
  records: LedgerRecord[]
): string {
  const financialRecords = records.filter(
    (r) =>
      r.status !== 'void' &&
      r.status !== 'draft_pending_approval' &&
      (r.record_type === 'payment' ||
        r.record_type === 'due' ||
        r.record_type === 'expense') &&
      r.amount_inr !== null
  );

  const voucherBlocks = financialRecords.map((rec) => {
    const vchType = rec.record_type === 'expense' ? 'Payment' : 'Receipt';
    const amt = Number(rec.amount_inr ?? 0).toFixed(2);
    const partyLedger = rec.party_name?.trim() || 'Clinic Walk-in Patient';
    const mode = extractPaymentMode(rec);
    const cashOrBankLedger =
      mode === 'CASH' ? 'Cash' : mode ? `${mode} Bank Account` : 'Clinic Bank Account';
    const narration = [
      rec.short_code,
      rec.utr_or_ref ? `UTR ${rec.utr_or_ref}` : null,
      rec.description,
    ]
      .filter(Boolean)
      .join(' | ');
    const tallyDate = formatTallyDate(rec.created_at);

    const debitAmt = vchType === 'Receipt' ? `-${amt}` : amt;
    const creditAmt = vchType === 'Receipt' ? amt : `-${amt}`;

    return `        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <VOUCHER VCHTYPE="${vchType}" ACTION="Create">
            <DATE>${tallyDate}</DATE>
            <VOUCHERTYPENAME>${vchType}</VOUCHERTYPENAME>
            <VOUCHERNUMBER>${escapeXml(rec.short_code)}</VOUCHERNUMBER>
            <NARRATION>${escapeXml(narration)}</NARRATION>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>${escapeXml(cashOrBankLedger)}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>${vchType === 'Receipt' ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>
              <AMOUNT>${debitAmt}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>${escapeXml(partyLedger)}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>${vchType === 'Receipt' ? 'No' : 'Yes'}</ISDEEMEDPOSITIVE>
              <AMOUNT>${creditAmt}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>`;
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ENVELOPE>',
    '  <HEADER>',
    '    <TALLYREQUEST>Import Data</TALLYREQUEST>',
    '  </HEADER>',
    '  <BODY>',
    '    <IMPORTDATA>',
    '      <REQUESTDESC>',
    '        <REPORTNAME>Vouchers</REPORTNAME>',
    '        <STATICVARIABLES>',
    `          <SVCURRENTCOMPANY>${escapeXml(orgName)}</SVCURRENTCOMPANY>`,
    '        </STATICVARIABLES>',
    '      </REQUESTDESC>',
    '      <REQUESTDATA>',
    ...voucherBlocks,
    '      </REQUESTDATA>',
    '    </IMPORTDATA>',
    '  </BODY>',
    '</ENVELOPE>',
  ].join('\n');
}
