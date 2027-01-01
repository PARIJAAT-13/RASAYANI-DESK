import type { Logger } from 'pino';

export interface OutboundSendTask {
  chatJid: string;
  text: string;
  quotedWaMessageId?: string;
  orgId: string;
  audioBuffer?: Buffer;
  audioMimeType?: string;
  ptt?: boolean;
  onSent?: (sentMessageId: string | null) => Promise<void> | void;
  onSendError?: (error: Error) => Promise<void> | void;
}

export interface OutboundQueueOptions {
  minJitterMs: number;
  maxJitterMs: number;
  sendFn: (task: OutboundSendTask) => Promise<string | null | void>;
  onSendFailure?: (task: OutboundSendTask, error: Error) => Promise<void>;
  sleepFn?: (ms: number) => Promise<void>;
  randomFn?: () => number;
  logger: Logger;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Strict FIFO outbound WhatsApp queue with 1500-3000ms randomized jitter
 * between dispatches to avoid WhatsApp rate limits / spam heuristics.
 */
export class OutboundQueue {
  private readonly queue: OutboundSendTask[] = [];
  private processing = false;
  private stopped = false;
  private drainResolvers: Array<() => void> = [];
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly randomFn: () => number;

  constructor(private readonly options: OutboundQueueOptions) {
    this.sleepFn = options.sleepFn ?? defaultSleep;
    this.randomFn = options.randomFn ?? Math.random;
  }

  enqueue(task: OutboundSendTask): void {
    if (this.stopped) {
      this.options.logger.warn(
        { chatJid: task.chatJid },
        'OutboundQueue stopped; dropping new task'
      );
      return;
    }
    this.queue.push(task);
    void this.processLoop();
  }

  size(): number {
    return this.queue.length;
  }

  isBusy(): boolean {
    return this.processing || this.queue.length > 0;
  }

  computeJitterMs(): number {
    const { minJitterMs, maxJitterMs } = this.options;
    const span = Math.max(0, maxJitterMs - minJitterMs);
    return Math.floor(minJitterMs + this.randomFn() * (span + 1));
  }

  async drain(timeoutMs = 15_000): Promise<void> {
    this.stopped = true;
    if (!this.isBusy()) return;

    let timer: NodeJS.Timeout | null = null;
    await Promise.race([
      new Promise<void>((resolve) => {
        this.drainResolvers.push(() => {
          if (timer) clearTimeout(timer);
          resolve();
        });
      }),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  }

  private async processLoop(): Promise<void> {
    if (this.processing) return;
    this.processing = true;

    try {
      while (this.queue.length > 0) {
        const task = this.queue.shift()!;
        const jitterMs = this.computeJitterMs();
        await this.sleepFn(jitterMs);

        try {
          const sentId = await this.options.sendFn(task);
          if (task.onSent) {
            await task.onSent(typeof sentId === 'string' ? sentId : null);
          }
        } catch (err) {
          const error = err instanceof Error ? err : new Error(String(err));
          this.options.logger.error(
            { err: error, chatJid: task.chatJid },
            'Outbound WhatsApp send failed; forwarding to DLQ'
          );
          if (task.onSendError) {
            await task.onSendError(error);
          }
          if (this.options.onSendFailure) {
            await this.options.onSendFailure(task, error).catch((dlqErr) => {
              this.options.logger.error(
                { err: dlqErr },
                'Failed to persist outbound failure to DLQ'
              );
            });
          }
        }
      }
    } finally {
      this.processing = false;
      if (this.queue.length === 0) {
        const resolvers = this.drainResolvers.splice(0);
        for (const resolve of resolvers) resolve();
      }
    }
  }
}
