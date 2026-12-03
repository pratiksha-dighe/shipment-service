import type { ShipmentEvent } from '../events/types.js';
import type { CreateShipmentInput, ListShipmentsQuery, Shipment, ShipmentStatus } from './model.js';

export interface IdempotencyInfo {
  key: string;
  /** Hash of the request body, so a reused key with a different body can be rejected. */
  requestHash: string;
}

export interface CreateResult {
  shipment: Shipment;
  /** false when the idempotency key was already used and the existing shipment is returned. */
  created: boolean;
}

/** Builds the event for a change, given the saved shipment. Stored in the outbox in the same transaction. */
export type EventFactory = (shipment: Shipment) => ShipmentEvent;

export interface ShipmentRepository {
  create(input: CreateShipmentInput, idempotency: IdempotencyInfo | undefined, eventFor: EventFactory): Promise<CreateResult>;
  findById(id: string): Promise<Shipment | null>;
  list(query: ListShipmentsQuery): Promise<Shipment[]>;
  /**
   * Moves the shipment from `from` to `to` and records the event. Returns null if the shipment is no
   * longer in `from` (someone else changed it first), which prevents lost updates.
   */
  updateStatus(id: string, from: ShipmentStatus, to: ShipmentStatus, eventFor: EventFactory): Promise<Shipment | null>;
}
