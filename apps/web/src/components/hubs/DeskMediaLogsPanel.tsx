'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { formatINR, formatIST } from '@rasayani/shared/parser';
import type { DeskMediaLog, DeskMediaModality } from '@rasayani/shared/types';
import { Camera, FileText, Mic, RefreshCw } from 'lucide-react';
import { DrawerModal, EmptyState, StatusBadge } from '../ui/Primitives';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useToast } from '../ui/ToastProvider';
import { logAndFormatError } from '@/lib/friendlyError';

export default function DeskMediaLogsPanel() {
  const { pushToast } = useToast();
  const { subscribe } = useLiveSync();
  const [logs, setLogs] = useState<DeskMediaLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [migrationPending, setMigrationPending] = useState(false);
  const [filter, setFilter] = useState<'all' | DeskMediaModality>('all');
  const [selected, setSelected] = useState<DeskMediaLog | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadMedia = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch(
        `/api/desk-media?modality=${encodeURIComponent(filter)}`,
        { cache: 'no-store' }
      );
      const json = (await res.json()) as {
        logs?: DeskMediaLog[];
        migrationPending?: boolean;
      };
      if (res.ok) {
        setLogs(json.logs ?? []);
        setMigrationPending(Boolean(json.migrationPending));
      }
    } catch (err) {
      if (!silent) pushToast(logAndFormatError('desk-media', err), 'error');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [filter, pushToast]);

  useEffect(() => {
    void loadMedia(false);
  }, [loadMedia]);

  useEffect(() => {
    return subscribe(['media'], () => {
      void loadMedia(true);
    });
  }, [subscribe, loadMedia]);

  const openDetail = async (item: DeskMediaLog) => {
    setSelected(item);
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/desk-media/${item.id}`, { cache: 'no-store' });
      const json = (await res.json()) as { log?: DeskMediaLog };
      if (res.ok && json.log) setSelected(json.log);
    } finally {
      setDetailLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E6ECE9] bg-white p-5">
        <div>
          <h3 className="text-base font-bold text-[#0F1F1B]">Photos &amp; Voice Logs</h3>
          <p className="mt-0.5 text-sm text-[#5B6E68]">
            Tap any receipt photo, PDF bill, or voice note to compare the original with extracted details.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              ['all', 'All'],
              ['photo_ocr', 'Photo OCR'],
              ['voice_note', 'Voice Note'],
              ['pdf_ocr', 'PDF Bill'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setFilter(val)}
              className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                filter === val
                  ? 'bg-[#0F3D33] text-white'
                  : 'bg-[#F2F6F4] text-[#5B6E68] hover:bg-[#E6ECE9]'
              }`}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void loadMedia()}
            className="inline-flex items-center gap-1 rounded-xl border border-[#E6ECE9] px-3 py-1.5 text-xs font-semibold text-[#5B6E68]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {migrationPending && (
        <div className="rounded-xl border border-[#F6D57A] bg-[#FFFBEB] p-4 text-sm text-[#92400E]">
          Run <code>017_update12c_multimodal_desk_logging.sql</code> in Supabase SQL Editor to turn on Photos &amp; Voice Logs.
        </div>
      )}

      {logs.length === 0 ? (
        <EmptyState
          icon={<Camera className="h-5 w-5" />}
          title="No photos or voice notes logged yet"
          description="Send a receipt photo, PDF bill, or voice note inside the staff WhatsApp group to see it verified here."
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {logs.map((item) => {
            const conf = Number(item.confidence ?? 0);
            const isHigh = conf >= 0.72;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => void openDetail(item)}
                className="flex flex-col gap-2.5 rounded-2xl border border-[#E6ECE9] bg-white p-4 text-left transition hover:border-[#0D8A5B]/50 hover:bg-[#EDF7F2]/30"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0F3D33]">
                    {item.modality === 'voice_note' ? (
                      <Mic className="h-3.5 w-3.5 text-[#0F766E]" />
                    ) : item.modality === 'pdf_ocr' ? (
                      <FileText className="h-3.5 w-3.5 text-[#92400E]" />
                    ) : (
                      <Camera className="h-3.5 w-3.5 text-[#0D8A5B]" />
                    )}
                    {item.media_ref}
                  </span>
                  <StatusBadge tone={isHigh ? 'ok' : 'warn'}>
                    {isHigh ? 'High Match' : 'Needs Check'}
                  </StatusBadge>
                </div>
                <p className="line-clamp-2 text-sm text-[#0F1F1B]">
                  {item.extracted_fields?.summary || item.ocr_or_transcript}
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap gap-1.5">
                    {item.detected_hashtag && (
                      <StatusBadge tone="teal">{item.detected_hashtag}</StatusBadge>
                    )}
                    <StatusBadge tone={item.routing_outcome === 'rough_draft' ? 'warn' : 'ok'}>
                      {item.routing_outcome.replace('_', ' ')}
                    </StatusBadge>
                  </div>
                  {typeof item.extracted_fields?.amount_inr === 'number' && (
                    <span className="font-bold text-[#0F1F1B] tabular-nums">
                      {formatINR(item.extracted_fields.amount_inr)}
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-[#849690] tabular-nums">
                  {formatIST(item.created_at)}
                </div>
              </button>
            );
          })}
        </div>
      )}

      <DrawerModal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected ? `Side-by-Side Verification · ${selected.media_ref}` : ''}
        subtitle={
          selected
            ? `${selected.modality.replace('_', ' ')} · Confidence ${Math.round(Number(selected.confidence) * 100)}%`
            : ''
        }
        maxWidthClass="max-w-4xl"
      >
        {selected && (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            {/* Left Pane: Original photo or transcript */}
            <div className="space-y-3 rounded-2xl border border-[#E6ECE9] bg-[#F6F8F7] p-4">
              <div className="text-xs font-bold uppercase tracking-wide text-[#5B6E68]">
                Original {selected.modality === 'voice_note' ? 'Voice Transcript' : 'Receipt / Document'}
              </div>
              {detailLoading ? (
                <p className="text-sm text-[#5B6E68]">Loading preview...</p>
              ) : selected.preview_base64 && selected.mime_type.startsWith('image/') ? (
                <img
                  src={`data:${selected.mime_type};base64,${selected.preview_base64}`}
                  alt={`Receipt ${selected.media_ref}`}
                  className="max-h-80 w-full rounded-xl border border-[#E6ECE9] object-contain bg-white"
                />
              ) : null}
              <div className="rounded-xl bg-white p-3 text-sm text-[#0F1F1B] whitespace-pre-wrap leading-relaxed ring-1 ring-[#E6ECE9]">
                {selected.ocr_or_transcript || 'No text extracted.'}
              </div>
            </div>

            {/* Right Pane: Structured extracted fields */}
            <div className="space-y-3 rounded-2xl border border-[#E6ECE9] bg-white p-4">
              <div className="text-xs font-bold uppercase tracking-wide text-[#5B6E68]">
                Extracted Details
              </div>
              <dl className="divide-y divide-[#E6ECE9] text-sm">
                <div className="flex justify-between py-2">
                  <dt className="text-[#5B6E68]">Hashtag Bucket</dt>
                  <dd className="font-mono font-bold text-[#0F3D33]">
                    {selected.detected_hashtag || 'Unassigned'}
                  </dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="text-[#5B6E68]">Amount</dt>
                  <dd className="font-bold tabular-nums text-[#0F1F1B]">
                    {typeof selected.extracted_fields?.amount_inr === 'number'
                      ? formatINR(selected.extracted_fields.amount_inr)
                      : 'Missing'}
                  </dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="text-[#5B6E68]">Party / Vendor</dt>
                  <dd className="font-semibold text-[#0F1F1B]">
                    {selected.extracted_fields?.party_name || '—'}
                  </dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="text-[#5B6E68]">Invoice / Ref</dt>
                  <dd className="font-mono text-xs text-[#0F1F1B]">
                    {selected.extracted_fields?.invoice_no || '—'}
                  </dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="text-[#5B6E68]">Saved As</dt>
                  <dd className="font-mono text-xs font-bold text-[#0D8A5B]">
                    {selected.linked_record_ref || 'Pending'}
                  </dd>
                </div>
              </dl>
              <p className="rounded-xl bg-[#F2F6F4] p-3 text-xs text-[#5B6E68]">
                Need to adjust or re-tag this entry? Open <strong>Clinic Tools → Rough Drafts</strong> or <strong>Money</strong> to update it.
              </p>
            </div>
          </div>
        )}
      </DrawerModal>
    </div>
  );
}
