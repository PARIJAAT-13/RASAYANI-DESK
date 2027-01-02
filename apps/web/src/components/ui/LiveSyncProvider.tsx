'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  computeChangedDomains,
  computeSyncPollDelayMs,
  createZeroSyncVersions,
  getSyncDomainToastLabel,
  type SyncDomain,
  type SyncPulseResponse,
  type SyncVersionMap,
} from '@rasayani/shared/liveSync';
import { useToast } from './ToastProvider';

export type LiveSyncStatus = 'live' | 'syncing' | 'paused' | 'offline';

interface SubscriberEntry {
  domains: Set<SyncDomain>;
  callback: () => void;
}

interface LiveSyncContextValue {
  status: LiveSyncStatus;
  versions: SyncVersionMap;
  lastSyncedAt: string | null;
  lastEventSummary: string | null;
  subscribe: (domains: SyncDomain[], callback: () => void) => () => void;
  triggerImmediatePulse: () => void;
  setBaseIntervalMs: (ms: number) => void;
  setActiveDomains: (domains: SyncDomain[]) => void;
}

const LiveSyncContext = createContext<LiveSyncContextValue | null>(null);

export function LiveSyncProvider({
  children,
  activeDomains,
}: {
  children: React.ReactNode;
  activeDomains?: SyncDomain[];
}) {
  const { pushToast } = useToast();
  const [status, setStatus] = useState<LiveSyncStatus>('syncing');
  const [versions, setVersions] = useState<SyncVersionMap>(createZeroSyncVersions);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [lastEventSummary, setLastEventSummary] = useState<string | null>(null);

  const prevVersionsRef = useRef<SyncVersionMap | null>(null);
  const subscribersRef = useRef<Set<SubscriberEntry>>(new Set());
  const activeDomainsRef = useRef<Set<SyncDomain>>(new Set(activeDomains ?? []));
  // Polling Fix #2: 10s active default -> 60s idle after 60s without user interaction -> paused when tab hidden
  const baseIntervalMsRef = useRef(10_000);
  const lastActivityRef = useRef(Date.now());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const failuresRef = useRef(0);
  const lastToastAtRef = useRef(0);
  const mountedRef = useRef(true);

  const setActiveDomains = useCallback((domains: SyncDomain[]) => {
    activeDomainsRef.current = new Set(domains);
  }, []);

  const setBaseIntervalMs = useCallback((ms: number) => {
    const safeMs = Math.max(5_000, Math.floor(ms));
    baseIntervalMsRef.current = safeMs;
  }, []);

  useEffect(() => {
    activeDomainsRef.current = new Set(activeDomains ?? []);
  }, [activeDomains]);

  const subscribe = useCallback((domains: SyncDomain[], callback: () => void) => {
    const entry: SubscriberEntry = {
      domains: new Set(domains),
      callback,
    };
    subscribersRef.current.add(entry);
    return () => {
      subscribersRef.current.delete(entry);
    };
  }, []);

  const scheduleNextRef = useRef<() => void>(() => undefined);

  const runPulse = useCallback(async () => {
    if (!mountedRef.current) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      setStatus('paused');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch('/api/sync/pulse', {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) {
        failuresRef.current += 1;
        if (mountedRef.current) setStatus('offline');
        scheduleNextRef.current();
        return;
      }

      const data = (await res.json()) as SyncPulseResponse;
      if (!mountedRef.current) return;

      failuresRef.current = 0;
      setStatus('live');
      setLastSyncedAt(data.serverTime ?? new Date().toISOString());
      setLastEventSummary(data.lastEventSummary ?? null);

      const changed = computeChangedDomains(prevVersionsRef.current, data.versions);
      prevVersionsRef.current = data.versions;

      if (changed.length > 0) {
        setVersions(data.versions);
        const changedSet = new Set(changed);

        for (const sub of subscribersRef.current) {
          let matched = false;
          for (const d of changedSet) {
            if (sub.domains.has(d)) {
              matched = true;
              break;
            }
          }
          if (matched) {
            try {
              sub.callback();
            } catch {
              // Keep other subscribers running cleanly
            }
          }
        }

        // Subtle emerald toast when background domain updates outside current focus
        const now = Date.now();
        const offScreenDomain = changed.find(
          (d) => d !== 'gateway' && !activeDomainsRef.current.has(d)
        );
        if (offScreenDomain && now - lastToastAtRef.current > 4000) {
          lastToastAtRef.current = now;
          pushToast(
            data.lastEventSummary || getSyncDomainToastLabel(offScreenDomain),
            'info'
          );
        }
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      failuresRef.current += 1;
      if (mountedRef.current) setStatus('offline');
    }

    scheduleNextRef.current();
  }, [pushToast]);

  useEffect(() => {
    mountedRef.current = true;

    const scheduleNext = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (!mountedRef.current) return;
      const isVisible =
        typeof document === 'undefined' || document.visibilityState === 'visible';
      const rawDelay = computeSyncPollDelayMs(failuresRef.current, isVisible);
      if (rawDelay === null) {
        setStatus('paused');
        return;
      }
      const isIdle = Date.now() - lastActivityRef.current > 60_000;
      const effectiveBase = isIdle ? 60_000 : baseIntervalMsRef.current;
      const delay =
        failuresRef.current <= 0 ? effectiveBase : Math.max(rawDelay, effectiveBase);
      timerRef.current = setTimeout(() => {
        void runPulse();
      }, delay);
    };

    scheduleNextRef.current = scheduleNext;

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        failuresRef.current = 0;
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        void runPulse();
      } else {
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        abortRef.current?.abort();
        setStatus('paused');
      }
    };

    const handleFocus = () => {
      lastActivityRef.current = Date.now();
      if (document.visibilityState === 'visible') {
        failuresRef.current = 0;
        void runPulse();
      }
    };

    const markActive = () => {
      lastActivityRef.current = Date.now();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('mousemove', markActive, { passive: true });
    window.addEventListener('keydown', markActive, { passive: true });
    window.addEventListener('touchstart', markActive, { passive: true });
    void runPulse();

    return () => {
      mountedRef.current = false;
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('mousemove', markActive);
      window.removeEventListener('keydown', markActive);
      window.removeEventListener('touchstart', markActive);
      if (timerRef.current) clearTimeout(timerRef.current);
      abortRef.current?.abort();
    };
  }, [runPulse]);

  const triggerImmediatePulse = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    failuresRef.current = 0;
    void runPulse();
  }, [runPulse]);

  return (
    <LiveSyncContext.Provider
      value={{
        status,
        versions,
        lastSyncedAt,
        lastEventSummary,
        subscribe,
        triggerImmediatePulse,
        setBaseIntervalMs,
        setActiveDomains,
      }}
    >
      {children}
    </LiveSyncContext.Provider>
  );
}

const NOOP_CTX: LiveSyncContextValue = {
  status: 'paused',
  versions: createZeroSyncVersions(),
  lastSyncedAt: null,
  lastEventSummary: null,
  subscribe: () => () => undefined,
  triggerImmediatePulse: () => undefined,
  setBaseIntervalMs: () => undefined,
  setActiveDomains: () => undefined,
};

export function useLiveSync(): LiveSyncContextValue {
  return useContext(LiveSyncContext) ?? NOOP_CTX;
}
