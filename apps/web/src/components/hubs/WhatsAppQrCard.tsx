'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import type {
  GatewayControlCommand,
  GatewayQrApiStatus,
} from '@rasayani/shared/liveSync';
import {
  CheckCircle2,
  Loader2,
  PowerOff,
  QrCode,
  RefreshCw,
  Smartphone,
  Terminal,
  WifiOff,
} from 'lucide-react';
import { DrawerModal } from '../ui/Primitives';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useToast } from '../ui/ToastProvider';

interface WhatsAppQrResponse extends GatewayQrApiStatus {
  migrationPending?: boolean;
}

function formatUptime(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

export default function WhatsAppQrCard() {
  const { pushToast } = useToast();
  const { subscribe, triggerImmediatePulse } = useLiveSync();

  const [status, setStatus] = useState<WhatsAppQrResponse | null>(null);
  const [svgMarkup, setSvgMarkup] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sendingAction, setSendingAction] = useState<GatewayControlCommand | null>(null);
  const [confirmSwitchOpen, setConfirmSwitchOpen] = useState(false);
  const hasLoadedRef = useRef(false);
  const inFlightRef = useRef(false);

  const loadQrStatus = useCallback(async (silent = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const showSpinner = !silent && !hasLoadedRef.current;
    if (showSpinner) setLoading(true);
    try {
      const res = await fetch('/api/gateway/whatsapp-qr', { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as WhatsAppQrResponse;
      hasLoadedRef.current = true;
      setStatus(json);
    } finally {
      inFlightRef.current = false;
      if (showSpinner) setLoading(false);
    }
  }, []);

  // Check once on initial mount
  useEffect(() => {
    void loadQrStatus(false);
  }, [loadQrStatus]);

  // Instant silent update ONLY when gateway_heartbeats bumps gateway_ver
  useEffect(() => {
    return subscribe(['gateway'], () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadQrStatus(true);
    });
  }, [subscribe, loadQrStatus]);

  // Smart visibility-aware polling:
  // - 3s ONLY while actively pairing (awaiting_qr / connecting / pending command)
  // - 30s calm check when connected / offline / logged_out (never fast-polls connected!)
  // - Completely paused when document.hidden === true
  useEffect(() => {
    const isActivelyPairing =
      status?.state === 'awaiting_qr' ||
      status?.state === 'connecting' ||
      Boolean(status?.pendingCommand);
    const intervalMs = isActivelyPairing ? 3000 : 30_000;

    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadQrStatus(true);
    }, intervalMs);

    const onVisibility = () => {
      if (!document.hidden && isActivelyPairing) {
        void loadQrStatus(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [status?.state, status?.pendingCommand, loadQrStatus]);

  // Client-side SVG QR rendering (100% Cloudflare Workers safe)
  useEffect(() => {
    let active = true;
    const qrText = status?.qrCode;
    if (!qrText) {
      setSvgMarkup(null);
      return;
    }
    QRCode.toString(qrText, {
      type: 'svg',
      width: 240,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0F3D33',
        light: '#FFFFFF',
      },
    })
      .then((svg) => {
        if (active) setSvgMarkup(svg);
      })
      .catch(() => {
        if (active) setSvgMarkup(null);
      });
    return () => {
      active = false;
    };
  }, [status?.qrCode]);

  const sendControlAction = async (action: GatewayControlCommand) => {
    setSendingAction(action);
    try {
      const res = await fetch('/api/gateway/whatsapp-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        pushToast(json.error ?? 'Could not send command to WhatsApp gateway.', 'error');
        return;
      }
      const msg =
        action === 'reconnect'
          ? 'Reconnecting WhatsApp now...'
          : action === 'reset_session'
            ? 'Clearing old link — a fresh QR code will appear in a few seconds.'
            : 'Disconnecting WhatsApp session...';
      pushToast(msg, 'success');
      setConfirmSwitchOpen(false);
      triggerImmediatePulse();
      await loadQrStatus(true);
    } finally {
      setSendingAction(null);
    }
  };

  if (loading && !status) {
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-[#E6ECE9] bg-white p-6 text-sm text-[#5B6E68]">
        <Loader2 className="h-4 w-4 animate-spin text-[#0D8A5B]" />
        Checking WhatsApp connection...
      </div>
    );
  }

  const effectiveState = status?.state ?? 'offline';
  const countdownPct = status?.qrSecondsRemaining
    ? Math.max(0, Math.min(100, Math.round((status.qrSecondsRemaining / 55) * 100)))
    : 0;

  return (
    <>
      {/* STATE 1: Connected */}
      {effectiveState === 'connected' && status?.waConnected && (
        <div className="rounded-2xl border border-[#BFE6D0] bg-[#E7F5EE] p-5 sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#0D8A5B] text-white">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-[#0F3D33]">
                  WhatsApp Connected
                </h3>
                <p className="mt-0.5 text-sm text-[#146C43]">
                  {status.botPhoneMasked
                    ? `Linked phone: ${status.botPhoneMasked}`
                    : 'Your clinic WhatsApp phone is linked and ready.'}{' '}
                  · <span className="tabular-nums">Uptime: {formatUptime(status.uptimeSec)}</span>
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={sendingAction !== null}
                onClick={() => void sendControlAction('reconnect')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#96D7B6] bg-white px-4 py-2 text-xs font-semibold text-[#0F3D33] hover:bg-[#EDF7F2] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${sendingAction === 'reconnect' ? 'animate-spin' : ''}`}
                />
                Reconnect
              </button>
              <button
                type="button"
                disabled={sendingAction !== null}
                onClick={() => setConfirmSwitchOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#D1DDD8] bg-white px-4 py-2 text-xs font-semibold text-[#5B6E68] hover:border-[#F2D27A] hover:bg-[#FFFBEB] hover:text-[#92400E] disabled:opacity-50"
              >
                <QrCode className="h-3.5 w-3.5" />
                Switch Phone / New QR
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STATE 2: Awaiting Live QR Scan */}
      {effectiveState === 'awaiting_qr' && (
        <div className="rounded-2xl border border-[#BFE6D0] bg-white p-5 shadow-sm sm:p-6">
          <div className="flex flex-col items-center gap-6 md:flex-row md:items-start">
            <div className="flex shrink-0 flex-col items-center gap-2.5">
              <div className="flex h-[264px] w-[264px] items-center justify-center rounded-2xl border-2 border-[#0F3D33]/15 bg-white p-3 shadow-inner">
                {svgMarkup ? (
                  <div
                    className="h-[240px] w-[240px] [&_svg]:h-full [&_svg]:w-full"
                    dangerouslySetInnerHTML={{ __html: svgMarkup }}
                  />
                ) : (
                  <div className="flex flex-col items-center gap-2 text-xs text-[#5B6E68]">
                    <Loader2 className="h-6 w-6 animate-spin text-[#0D8A5B]" />
                    Preparing QR code...
                  </div>
                )}
              </div>
              <div className="w-[264px] space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E6ECE9]">
                  <div
                    className="h-full rounded-full bg-[#0D8A5B] transition-all duration-700"
                    style={{ width: `${countdownPct}%` }}
                  />
                </div>
                <p className="text-center text-[11px] font-medium text-[#5B6E68] tabular-nums">
                  Refreshes automatically every ~45s
                  {status?.qrSecondsRemaining ? ` (${status.qrSecondsRemaining}s left)` : ''}
                </p>
              </div>
            </div>

            <div className="flex-1 space-y-4">
              <div>
                <div className="inline-flex items-center gap-1.5 rounded-full bg-[#E7F5EE] px-2.5 py-1 text-[11px] font-bold text-[#146C43]">
                  <Smartphone className="h-3.5 w-3.5" />
                  Ready to Scan
                </div>
                <h3 className="mt-2 text-lg font-bold text-[#0F1F1B]">
                  Pair Clinic WhatsApp in 10 Seconds
                </h3>
                <p className="mt-1 text-sm text-[#5B6E68]">
                  No terminal needed — scan directly from this screen.
                </p>
              </div>

              <ol className="space-y-2.5 text-sm text-[#0F1F1B]">
                <li className="flex items-start gap-2.5">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#0F3D33] text-xs font-bold text-white">
                    1
                  </span>
                  <span>Open WhatsApp on the clinic phone.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#0F3D33] text-xs font-bold text-white">
                    2
                  </span>
                  <span>Tap <strong>Menu (⋮) / Settings → Linked Devices → Link a Device</strong>.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#0F3D33] text-xs font-bold text-white">
                    3
                  </span>
                  <span>Point your phone camera at this QR code. It connects automatically!</span>
                </li>
              </ol>

              <button
                type="button"
                disabled={sendingAction !== null}
                onClick={() => void sendControlAction('reset_session')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#D1DDD8] bg-[#F6F8F7] px-4 py-2 text-xs font-semibold text-[#5B6E68] hover:bg-[#EDF7F2] hover:text-[#0F3D33] disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Generate Fresh QR Code
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STATE 3: Offline (Gateway Not Running) */}
      {effectiveState === 'offline' && (
        <div className="rounded-2xl border border-[#F6D57A] bg-[#FFFBEB] p-5 sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-start gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#FEF3C7] text-[#B45309]">
                <WifiOff className="h-6 w-6" />
              </div>
              <div className="space-y-2">
                <h3 className="text-base font-bold text-[#92400E]">
                  Your WhatsApp Gateway isn&apos;t running yet
                </h3>
                <p className="text-sm text-[#78350F]">
                  Start the gateway once on your clinic computer or server. As soon as it starts, your QR code or live connection status will appear right here automatically.
                </p>
                <div className="inline-flex items-center gap-2 rounded-xl border border-[#F2D27A] bg-white px-3 py-2 font-mono text-xs text-[#0F3D33]">
                  <Terminal className="h-3.5 w-3.5 text-[#0D8A5B]" />
                  <span>npm --workspace=@rasayani/gateway run dev</span>
                </div>
                {status?.migrationPending && (
                  <p className="text-xs font-medium text-[#92400E]">
                    Tip: Apply migration <code>019_update14_dashboard_whatsapp_qr.sql</code> in Supabase to enable live QR pairing.
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadQrStatus(false)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#0D8A5B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0A734B]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Check Again
            </button>
          </div>
        </div>
      )}

      {/* STATE 4: Connecting / Logged Out */}
      {(effectiveState === 'connecting' || effectiveState === 'logged_out') && (
        <div className="rounded-2xl border border-[#E6ECE9] bg-white p-5 sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#EDF7F2] text-[#0D8A5B]">
                {effectiveState === 'connecting' ? (
                  <Loader2 className="h-6 w-6 animate-spin" />
                ) : (
                  <PowerOff className="h-6 w-6 text-[#B91C1C]" />
                )}
              </div>
              <div>
                <h3 className="text-base font-bold text-[#0F1F1B]">
                  {effectiveState === 'connecting'
                    ? 'Connecting to WhatsApp...'
                    : 'WhatsApp Needs Re-Pairing'}
                </h3>
                <p className="mt-0.5 text-sm text-[#5B6E68]">
                  {effectiveState === 'connecting'
                    ? 'This usually takes a few seconds. If no link exists, a scannable QR code will appear automatically.'
                    : 'The clinic phone was logged out. Tap below to generate a brand-new QR code.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={sendingAction !== null}
              onClick={() => void sendControlAction('reset_session')}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#0D8A5B] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
            >
              <QrCode className="h-4 w-4" />
              Generate Fresh QR Code
            </button>
          </div>
        </div>
      )}

      {/* Confirmation Modal for Switch Phone / Reset Session */}
      <DrawerModal
        open={confirmSwitchOpen}
        onClose={() => setConfirmSwitchOpen(false)}
        title="Switch Phone or Generate New QR?"
        subtitle="This resets the current WhatsApp session safely and opens a brand-new QR code to scan."
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-sm text-[#5B6E68]">
            Use this when changing the clinic phone or fixing a stuck connection. Your messages, patients, bills, and reminders in Rasayani Desk stay completely safe.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmSwitchOpen(false)}
              className="rounded-xl border border-[#E6ECE9] px-4 py-2 text-xs font-semibold text-[#5B6E68] hover:bg-[#F2F6F4]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={sendingAction !== null}
              onClick={() => void sendControlAction('reset_session')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0D8A5B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0A734B] disabled:opacity-50"
            >
              <QrCode className="h-3.5 w-3.5" />
              {sendingAction === 'reset_session' ? 'Resetting...' : 'Yes, Generate New QR'}
            </button>
          </div>
        </div>
      </DrawerModal>
    </>
  );
}
