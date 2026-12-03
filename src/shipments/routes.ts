import { createHash, randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { HttpError, notFound } from '../errors.js';
import {
  canTransition,
  CreateShipmentBody,
  ListShipmentsQuery,
  ShipmentIdParam,
  UpdateStatusBody,
} from './model.js';
import type { IdempotencyInfo, ShipmentRepository } from './repository.js';

export interface ShipmentRouteDeps {
  repo: ShipmentRepository;
}

function readIdempotency(req: Request, body: unknown): IdempotencyInfo | undefined {
  const key = req.header('idempotency-key');
  if (key === undefined) return undefined;
  if (key.length < 1 || key.length > 128) {
    throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must be 1-128 characters');
  }
  return { key, requestHash: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
}

export function shipmentRoutes({ repo }: ShipmentRouteDeps): Router {
  const router = Router();

  router.post('/', async (req, res) => {
    const body = CreateShipmentBody.parse(req.body);
    // The event goes into the outbox in the same transaction as the insert; the relay delivers it.
    const { shipment, created } = await repo.create(body, readIdempotency(req, body), (s) => ({
      eventId: randomUUID(),
      type: 'shipment.created',
      occurredAt: s.createdAt,
      correlationId: req.correlationId,
      data: { shipmentId: s.id, status: 'CREATED', origin: s.origin, destination: s.destination },
    }));
    res.status(created ? 201 : 200).json(shipment);
  });

  router.get('/', async (req, res) => {
    const query = ListShipmentsQuery.parse(req.query);
    res.json({ items: await repo.list(query) });
  });

  router.get('/:id', async (req, res) => {
    const { id } = ShipmentIdParam.parse(req.params);
    const shipment = await repo.findById(id);
    if (!shipment) throw notFound(`Shipment ${id} not found`);
    res.json(shipment);
  });

  router.patch('/:id/status', async (req, res) => {
    const { id } = ShipmentIdParam.parse(req.params);
    const { status, location } = UpdateStatusBody.parse(req.body);

    const current = await repo.findById(id);
    if (!current) throw notFound(`Shipment ${id} not found`);
    if (!canTransition(current.status, status)) {
      throw new HttpError(409, 'INVALID_STATUS_TRANSITION', `Cannot move shipment from ${current.status} to ${status}`);
    }

    const updated = await repo.updateStatus(id, current.status, status, (s) => ({
      eventId: randomUUID(),
      type: 'shipment.status_changed',
      occurredAt: s.updatedAt,
      correlationId: req.correlationId,
      data: { shipmentId: id, from: current.status, to: status, ...(location ? { location } : {}) },
    }));
    if (!updated) {
      throw new HttpError(409, 'CONCURRENT_UPDATE', 'Shipment was modified by another request; retry');
    }
    res.json(updated);
  });

  return router;
}
