import type { OutboxEntry, OutboxStore, ShipmentEvent } from './types.js';

interface Row {
  event: ShipmentEvent;
  attempts: number;
  nextAttemptAt: number;
  deliveredAt?: number;
  deadAt?: number;
  lastError?: string;
}

/** In-memory outbox for tests. Mirrors PgOutboxStore's behaviour. */
export class InMemoryOutbox implements OutboxStore {
  readonly rows: Row[] = [];

  add(event: ShipmentEvent): void {
    this.rows.push({ event, attempts: 0, nextAttemptAt: Date.now() });
  }

  /** Every event ever added, in order. */
  events(): ShipmentEvent[] {
    return this.rows.map((r) => r.event);
  }

  async claimDue(limit: number, leaseMs: number): Promise<OutboxEntry[]> {
    const now = Date.now();
    const due = this.rows.filter((r) => !r.deliveredAt && !r.deadAt && r.nextAttemptAt <= now).slice(0, limit);
    for (const r of due) r.nextAttemptAt = now + leaseMs;
    return due.map((r) => ({ event: r.event, attempts: r.attempts }));
  }

  async markDelivered(eventId: string): Promise<void> {
    const r = this.find(eventId);
    r.deliveredAt = Date.now();
    delete r.lastError;
  }

  async markFailed(eventId: string, error: string, retryAt: Date): Promise<void> {
    const r = this.find(eventId);
    r.attempts++;
    r.lastError = error;
    r.nextAttemptAt = retryAt.getTime();
  }

  async markDead(eventId: string, error: string): Promise<void> {
    const r = this.find(eventId);
    r.attempts++;
    r.lastError = error;
    r.deadAt = Date.now();
  }

  private find(eventId: string): Row {
    const r = this.rows.find((x) => x.event.eventId === eventId);
    if (!r) throw new Error(`outbox event ${eventId} not found`);
    return r;
  }
}
