import type { ShipmentStatus } from '../shipments/model.js';

/** Event contract shared with consumers (see consumers.yaml). Changing it can break them. */
export interface EventEnvelope<TType extends string, TData> {
  eventId: string;
  type: TType;
  occurredAt: string;
  correlationId: string;
  data: TData;
}

export type ShipmentCreatedEvent = EventEnvelope<
  'shipment.created',
  { shipmentId: string; status: 'CREATED'; origin: string; destination: string }
>;

export type ShipmentStatusChangedEvent = EventEnvelope<
  'shipment.status_changed',
  { shipmentId: string; from: ShipmentStatus; to: ShipmentStatus; location?: string }
>;

export type ShipmentEvent = ShipmentCreatedEvent | ShipmentStatusChangedEvent;

export interface OutboxEntry {
  event: ShipmentEvent;
  /** Failed delivery attempts so far. */
  attempts: number;
}

/** Storage side of the outbox, used by the relay. Events are added by the repository, inside its transaction. */
export interface OutboxStore {
  /**
   * Returns up to `limit` due events, oldest first, and leases them for `leaseMs` so another relay
   * instance does not deliver them at the same time.
   */
  claimDue(limit: number, leaseMs: number): Promise<OutboxEntry[]>;
  markDelivered(eventId: string): Promise<void>;
  markFailed(eventId: string, error: string, retryAt: Date): Promise<void>;
  /** The subscriber rejected the event permanently; stop retrying it. */
  markDead(eventId: string, error: string): Promise<void>;
}
