import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildTestApp, validShipment } from './helpers.js';

describe('POST /shipments', () => {
  it('creates a shipment and queues shipment.created in the outbox', async () => {
    const { app, outbox } = buildTestApp();

    const res = await request(app).post('/shipments').set('x-correlation-id', 'corr-123').send(validShipment);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ ...validShipment, status: 'CREATED' });
    expect(res.headers['x-correlation-id']).toBe('corr-123');
    expect(outbox.events()).toHaveLength(1);
    expect(outbox.events()[0]).toMatchObject({
      type: 'shipment.created',
      correlationId: 'corr-123',
      data: { shipmentId: res.body.id, status: 'CREATED' },
    });
  });

  it('returns a consistent validation error', async () => {
    const { app } = buildTestApp();

    const res = await request(app).post('/shipments').send({ ...validShipment, weightKg: -1 });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.correlationId).toEqual(expect.any(String));
  });

  it('rejects malformed JSON', async () => {
    const { app } = buildTestApp();

    const res = await request(app).post('/shipments').set('content-type', 'application/json').send('{bad');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('is idempotent with the same Idempotency-Key and body', async () => {
    const { app, outbox } = buildTestApp();

    const first = await request(app).post('/shipments').set('idempotency-key', 'k1').send(validShipment);
    const second = await request(app).post('/shipments').set('idempotency-key', 'k1').send(validShipment);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    expect(outbox.events()).toHaveLength(1);
  });

  it('rejects a reused Idempotency-Key with a different body', async () => {
    const { app } = buildTestApp();

    await request(app).post('/shipments').set('idempotency-key', 'k1').send(validShipment);
    const res = await request(app)
      .post('/shipments')
      .set('idempotency-key', 'k1')
      .send({ ...validShipment, weightKg: 9 });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});

describe('GET /shipments', () => {
  it('gets a shipment by id', async () => {
    const { app } = buildTestApp();
    const created = await request(app).post('/shipments').send(validShipment);

    const res = await request(app).get(`/shipments/${created.body.id}`);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(created.body.id);
  });

  it('returns 404 for an unknown shipment and 400 for a malformed id', async () => {
    const { app } = buildTestApp();

    const missing = await request(app).get('/shipments/7f1c1c55-4f6a-4c6e-9d8e-2a4f0f0e1a11');
    const malformed = await request(app).get('/shipments/not-a-uuid');

    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
    expect(malformed.status).toBe(400);
  });

  it('filters the list by status', async () => {
    const { app } = buildTestApp();
    const a = await request(app).post('/shipments').send(validShipment);
    await request(app).post('/shipments').send(validShipment);
    await request(app).patch(`/shipments/${a.body.id}/status`).send({ status: 'PICKED_UP' });

    const res = await request(app).get('/shipments?status=PICKED_UP');

    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].id).toBe(a.body.id);
  });
});

describe('PATCH /shipments/:id/status', () => {
  it('moves through a valid transition and queues shipment.status_changed', async () => {
    const { app, outbox } = buildTestApp();
    const created = await request(app).post('/shipments').send(validShipment);

    const res = await request(app)
      .patch(`/shipments/${created.body.id}/status`)
      .send({ status: 'PICKED_UP', location: 'Pune hub' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('PICKED_UP');
    expect(outbox.events().at(-1)).toMatchObject({
      type: 'shipment.status_changed',
      data: { shipmentId: created.body.id, from: 'CREATED', to: 'PICKED_UP', location: 'Pune hub' },
    });
  });

  it('rejects an invalid transition with 409 and queues no event', async () => {
    const { app, outbox } = buildTestApp();
    const created = await request(app).post('/shipments').send(validShipment);

    const res = await request(app).patch(`/shipments/${created.body.id}/status`).send({ status: 'DELIVERED' });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STATUS_TRANSITION');
    expect(outbox.events()).toHaveLength(1); // only shipment.created
  });
});

describe('health endpoints', () => {
  it('reports liveness', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
  });

  it('reports not ready when a dependency check fails', async () => {
    const { app } = buildTestApp({
      readinessChecks: { postgres: () => Promise.reject(new Error('down')) },
    });

    const res = await request(app).get('/ready');

    expect(res.status).toBe(503);
    expect(res.body.checks).toEqual({ postgres: 'failing' });
  });
});
