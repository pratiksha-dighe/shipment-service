import type pg from 'pg';
import type { OutboxEntry, OutboxStore, ShipmentEvent } from './types.js';

/** Adds an event to the outbox. Call it with the client of the transaction that made the change. */
export async function insertOutboxEvent(client: pg.PoolClient, event: ShipmentEvent): Promise<void> {
  await client.query('INSERT INTO outbox_events (id, type, payload) VALUES ($1, $2, $3)', [
    event.eventId,
    event.type,
    JSON.stringify(event),
  ]);
}

export class PgOutboxStore implements OutboxStore {
  constructor(private readonly pool: pg.Pool) {}

  async claimDue(limit: number, leaseMs: number): Promise<OutboxEntry[]> {
    // SKIP LOCKED + pushing next_attempt_at forward = a lease, so several instances can run the relay safely.
    const res = await this.pool.query<{ payload: ShipmentEvent; attempts: number; created_at: Date }>(
      `UPDATE outbox_events
          SET next_attempt_at = now() + $2 * interval '1 millisecond'
        WHERE id IN (
          SELECT id FROM outbox_events
           WHERE delivered_at IS NULL AND dead_at IS NULL AND next_attempt_at <= now()
           ORDER BY created_at
           LIMIT $1
           FOR UPDATE SKIP LOCKED)
        RETURNING payload, attempts, created_at`,
      [limit, leaseMs],
    );
    return res.rows
      .sort((a, b) => a.created_at.getTime() - b.created_at.getTime())
      .map((r) => ({ event: r.payload, attempts: r.attempts }));
  }

  async markDelivered(eventId: string): Promise<void> {
    await this.pool.query('UPDATE outbox_events SET delivered_at = now(), last_error = NULL WHERE id = $1', [eventId]);
  }

  async markFailed(eventId: string, error: string, retryAt: Date): Promise<void> {
    await this.pool.query(
      'UPDATE outbox_events SET attempts = attempts + 1, last_error = $2, next_attempt_at = $3 WHERE id = $1',
      [eventId, error.slice(0, 1000), retryAt],
    );
  }

  async markDead(eventId: string, error: string): Promise<void> {
    await this.pool.query(
      'UPDATE outbox_events SET attempts = attempts + 1, last_error = $2, dead_at = now() WHERE id = $1',
      [eventId, error.slice(0, 1000)],
    );
  }
}
