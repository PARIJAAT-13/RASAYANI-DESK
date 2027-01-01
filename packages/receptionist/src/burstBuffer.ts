export interface BurstItem<TMeta = unknown> {
  text: string;
  waMessageId: string;
  meta: TMeta;
  receivedAtMs: number;
}

export interface FlushedBurst<TMeta = unknown> {
  key: string;
  orgId: string;
  phoneE164: string;
  mergedText: string;
  waMessageIds: string[];
  items: BurstItem<TMeta>[];
  latestMeta: TMeta;
}

export interface BurstBufferOptions {
  /** Debounce window after the latest message (default 7000ms). */
  windowMs?: number;
  /** Maximum total wait from the first message in a burst (default 12000ms). */
  maxWaitMs?: number;
}

interface PendingBurst<TMeta> {
  orgId: string;
  phoneE164: string;
  firstReceivedAtMs: number;
  items: BurstItem<TMeta>[];
  timer: ReturnType<typeof setTimeout>;
  onFlush: (burst: FlushedBurst<TMeta>) => Promise<void> | void;
}

/**
 * 6–8s Burst-Message Buffer keyed by `${orgId}:${phoneE164}`.
 * Combines rapid back-to-back texts ("Hi", "Price?", "Tomorrow?") into a single
 * merged turn before invoking the LLM, avoiding fragmented replies.
 */
export class BurstMessageBuffer<TMeta = unknown> {
  private readonly windowMs: number;
  private readonly maxWaitMs: number;
  private readonly pending = new Map<string, PendingBurst<TMeta>>();

  constructor(options: BurstBufferOptions = {}) {
    this.windowMs = options.windowMs ?? 7000;
    this.maxWaitMs = Math.max(this.windowMs, options.maxWaitMs ?? 12000);
  }

  private makeKey(orgId: string, phoneE164: string): string {
    return `${orgId}:${phoneE164}`;
  }

  enqueue(
    orgId: string,
    phoneE164: string,
    item: Omit<BurstItem<TMeta>, 'receivedAtMs'>,
    onFlush: (burst: FlushedBurst<TMeta>) => Promise<void> | void
  ): void {
    const key = this.makeKey(orgId, phoneE164);
    const now = Date.now();
    const existing = this.pending.get(key);

    if (existing) {
      clearTimeout(existing.timer);
      existing.items.push({ ...item, receivedAtMs: now });
      existing.onFlush = onFlush;

      const elapsed = now - existing.firstReceivedAtMs;
      const remaining = Math.max(0, this.maxWaitMs - elapsed);
      const delay = Math.min(this.windowMs, remaining);

      existing.timer = setTimeout(() => {
        void this.flushKey(key);
      }, delay);
      return;
    }

    const entry: PendingBurst<TMeta> = {
      orgId,
      phoneE164,
      firstReceivedAtMs: now,
      items: [{ ...item, receivedAtMs: now }],
      onFlush,
      timer: setTimeout(() => {
        void this.flushKey(key);
      }, this.windowMs),
    };

    this.pending.set(key, entry);
  }

  async flushKey(key: string): Promise<void> {
    const entry = this.pending.get(key);
    if (!entry) return;

    clearTimeout(entry.timer);
    this.pending.delete(key);

    const mergedText = entry.items
      .map((i) => i.text.trim())
      .filter((t) => t.length > 0)
      .join('\n');

    const latestMeta = entry.items[entry.items.length - 1].meta;
    await entry.onFlush({
      key,
      orgId: entry.orgId,
      phoneE164: entry.phoneE164,
      mergedText,
      waMessageIds: entry.items.map((i) => i.waMessageId),
      items: entry.items,
      latestMeta,
    });
  }

  async flushAll(): Promise<void> {
    const keys = Array.from(this.pending.keys());
    for (const key of keys) {
      await this.flushKey(key);
    }
  }

  pendingCount(): number {
    return this.pending.size;
  }
}
