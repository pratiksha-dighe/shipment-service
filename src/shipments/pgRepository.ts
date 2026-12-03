import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { HttpError } from '../errors.js';
import { insertOutboxEvent } from '../events/pgOutbox.js';
import type { CreateShipmentInput, ListShipmentsQuery, Shipment, ShipmentStatus } from './model.js';
import type { CreateResult, EventFactory, IdempotencyInfo, ShipmentRepository } from './repository.js';

interface ShipmentRow {
  id: string;
  sender_name: string;
  recipient_name: string;
  origin: string;
  destination: string;
  weight_kg: number;
  status: ShipmentStatus;
  request_hash: string | null;
  created_at: Date;
  updated_at: Date;
}

function toShipment(row: ShipmentRow): Shipment {
  return {
    id: row.id,
    senderName: row.sender_name,
    recipientName: row.recipient_name,
    origin: row.origin,
    destination: row.destination,
    weightKg: row.weight_kg,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export class PgShipmentRepository implements ShipmentRepository {
  constructor(private readonly pool: pg.Pool) {}

  private async inTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async create(input: CreateShipmentInput, idem: IdempotencyInfo | undefined, eventFor: EventFactory): Promise<CreateResult> {
    const shipment = await this.inTransaction(async (client) => {
      const inserted = await client.query<ShipmentRow>(
        `INSERT INTO shipments (id, sender_name, recipient_name, origin, destination, weight_kg, status, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4, $5, $6, 'CREATED', $7, $8)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING *`,
        [
          randomUUID(),
          input.senderName,
          input.recipientName,
          input.origin,
          input.destination,
          input.weightKg,
          idem?.key ?? null,
          idem?.requestHash ?? null,
        ],
      );
      const row = inserted.rows[0];
      if (!row) return null;
      const created = toShipment(row);
      await insertOutboxEvent(client, eventFor(created));
      return created;
    });
    if (shipment) return { shipment, created: true };

    // Only reachable when the idempotency key already exists.
    const existing = await this.pool.query<ShipmentRow>('SELECT * FROM shipments WHERE idempotency_key = $1', [
      idem?.key,
    ]);
    const prev = existing.rows[0];
    if (!prev) throw new Error('Idempotency conflict but no existing row found');
    if (prev.request_hash !== idem?.requestHash) {
      throw new HttpError(422, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was already used with a different request body');
    }
    return { shipment: toShipment(prev), created: false };
  }

  async findById(id: string): Promise<Shipment | null> {
    const res = await this.pool.query<ShipmentRow>('SELECT * FROM shipments WHERE id = $1', [id]);
    return res.rows[0] ? toShipment(res.rows[0]) : null;
  }

  async list(query: ListShipmentsQuery): Promise<Shipment[]> {
    const res = await this.pool.query<ShipmentRow>(
      `SELECT * FROM shipments
       WHERE ($1::text IS NULL OR status = $1)
       ORDER BY created_at DESC
       LIMIT $2`,
      [query.status ?? null, query.limit],
    );
    return res.rows.map(toShipment);
  }

  async updateStatus(
    id: string,
    from: ShipmentStatus,
    to: ShipmentStatus,
    eventFor: EventFactory,
  ): Promise<Shipment | null> {
    return this.inTransaction(async (client) => {
      const res = await client.query<ShipmentRow>(
        `UPDATE shipments SET status = $3, updated_at = now()
         WHERE id = $1 AND status = $2
         RETURNING *`,
        [id, from, to],
      );
      if (!res.rows[0]) return null;
      const updated = toShipment(res.rows[0]);
      await insertOutboxEvent(client, eventFor(updated));
      return updated;
    });
  }
}
