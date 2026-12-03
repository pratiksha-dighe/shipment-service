import { setTimeout as sleep } from 'node:timers/promises';
import type { Logger } from 'pino';
import { PermanentDeliveryError } from './httpDelivery.js';
import type { OutboxStore, ShipmentEvent } from './types.js';

export interface OutboxRelayOptions {
  pollIntervalMs?: number;
  batchSize?: number;
  /** How long a claimed event is hidden from other relay instances. */
  leaseMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

/**
 * Delivers outbox events to the subscriber, at least once.
 * Failures are retried with exponential backoff; permanent rejections are marked dead.
 * Subscribers must be idempotent (they dedupe on eventId).
 */
export class OutboxRelay {
  private readonly opts: Required<OutboxRelayOptions>;
  private running = false;
  private loop: Promise<void> | undefined;
  private readonly abort = new AbortController();

  constructor(
    private readonly store: OutboxStore,
    private readonly deliver: (event: ShipmentEvent) => Promise<void>,
    private readonly logger: Logger,
    opts: OutboxRelayOptions = {},
  ) {
    this.opts = {
      pollIntervalMs: 1000,
      batchSize: 20,
      leaseMs: 30_000,
      baseBackoffMs: 1000,
      maxBackoffMs: 60_000,
      ...opts,
    };
  }

  start(): void {
    this.running = true;
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.abort.abort();
    await this.loop;
  }

  /** Delivers one batch of due events. Returns how many were claimed. */
  async runOnce(): Promise<number> {
    const entries = await this.store.claimDue(this.opts.batchSize, this.opts.leaseMs);
    for (const { event, attempts } of entries) {
      try {
        await this.deliver(event);
        await this.store.markDelivered(event.eventId);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof PermanentDeliveryError) {
          await this.store.markDead(event.eventId, message);
          this.logger.error({ eventId: event.eventId, type: event.type, err: message }, 'event rejected permanently');
        } else {
          const delay = Math.min(this.opts.maxBackoffMs, this.opts.baseBackoffMs * 2 ** attempts);
          await this.store.markFailed(event.eventId, message, new Date(Date.now() + delay));
          this.logger.warn(
            { eventId: event.eventId, type: event.type, attempt: attempts + 1, retryInMs: delay, err: message },
            'event delivery failed; will retry',
          );
        }
      }
    }
    return entries.length;
  }

  private async run(): Promise<void> {
    while (this.running) {
      let claimed = 0;
      try {
        claimed = await this.runOnce();
      } catch (err) {
        this.logger.error({ err }, 'outbox relay batch failed');
      }
      if (claimed === this.opts.batchSize) continue; // more may be waiting
      try {
        await sleep(this.opts.pollIntervalMs, undefined, { signal: this.abort.signal });
      } catch {
        return; // stopped
      }
    }
  }
}
