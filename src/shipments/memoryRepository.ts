import { randomUUID } from 'node:crypto';
import { HttpError } from '../errors.js';
import { InMemoryOutbox } from '../events/memoryOutbox.js';
import type { CreateShipmentInput, ListShipmentsQuery, Shipment, ShipmentStatus } from './model.js';
import type { CreateResult, EventFactory, IdempotencyInfo, ShipmentRepository } from './repository.js';

/** In-memory repository for tests. Mirrors PgShipmentRepository's behaviour. */
export class InMemoryShipmentRepository implements ShipmentRepository {
  private readonly shipments = new Map<string, Shipment>();
  private readonly byIdempotencyKey = new Map<string, { id: string; requestHash: string }>();

  constructor(readonly outbox = new InMemoryOutbox()) {}

  async create(input: CreateShipmentInput, idem: IdempotencyInfo | undefined, eventFor: EventFactory): Promise<CreateResult> {
    if (idem) {
      const prev = this.byIdempotencyKey.get(idem.key);
      if (prev) {
        if (prev.requestHash !== idem.requestHash) {
          throw new HttpError(422, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was already used with a different request body');
        }
        return { shipment: this.shipments.get(prev.id)!, created: false };
      }
    }
    const now = new Date().toISOString();
    const shipment: Shipment = { id: randomUUID(), ...input, status: 'CREATED', createdAt: now, updatedAt: now };
    this.shipments.set(shipment.id, shipment);
    if (idem) this.byIdempotencyKey.set(idem.key, { id: shipment.id, requestHash: idem.requestHash });
    this.outbox.add(eventFor(shipment));
    return { shipment, created: true };
  }

  async findById(id: string): Promise<Shipment | null> {
    return this.shipments.get(id) ?? null;
  }

  async list(query: ListShipmentsQuery): Promise<Shipment[]> {
    return [...this.shipments.values()]
      .filter((s) => !query.status || s.status === query.status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, query.limit);
  }

  async updateStatus(
    id: string,
    from: ShipmentStatus,
    to: ShipmentStatus,
    eventFor: EventFactory,
  ): Promise<Shipment | null> {
    const current = this.shipments.get(id);
    if (!current || current.status !== from) return null;
    const updated: Shipment = { ...current, status: to, updatedAt: new Date().toISOString() };
    this.shipments.set(id, updated);
    this.outbox.add(eventFor(updated));
    return updated;
  }
}
