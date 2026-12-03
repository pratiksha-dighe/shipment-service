import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { httpDelivery, PermanentDeliveryError } from '../src/events/httpDelivery.js';
import { InMemoryOutbox } from '../src/events/memoryOutbox.js';
import { OutboxRelay } from '../src/events/outboxRelay.js';
import type { ShipmentEvent } from '../src/events/types.js';

const logger = pino({ level: 'silent' });

function event(n: number): ShipmentEvent {
  return {
    eventId: `evt-${n}`,
    type: 'shipment.created',
    occurredAt: new Date().toISOString(),
    correlationId: `corr-${n}`,
    data: { shipmentId: `s-${n}`, status: 'CREATED', origin: 'Pune', destination: 'Mumbai' },
  };
}

describe('OutboxRelay', () => {
  it('delivers due events in order and marks them delivered', async () => {
    const outbox = new InMemoryOutbox();
    outbox.add(event(1));
    outbox.add(event(2));
    const delivered: string[] = [];
    const relay = new OutboxRelay(outbox, async (e) => void delivered.push(e.eventId), logger);

    expect(await relay.runOnce()).toBe(2);
    expect(delivered).toEqual(['evt-1', 'evt-2']);
    expect(outbox.rows.every((r) => r.deliveredAt)).toBe(true);
    expect(await relay.runOnce()).toBe(0); // nothing left
  });

  it('retries a failed delivery with exponential backoff', async () => {
    const outbox = new InMemoryOutbox();
    outbox.add(event(1));
    const relay = new OutboxRelay(outbox, async () => Promise.reject(new Error('subscriber responded 503')), logger, {
      baseBackoffMs: 1000,
    });

    const before = Date.now();
    await relay.runOnce();
    const row = outbox.rows[0]!;
    expect(row.attempts).toBe(1);
    expect(row.lastError).toBe('subscriber responded 503');
    expect(row.nextAttemptAt).toBeGreaterThanOrEqual(before + 1000);
    expect(await relay.runOnce()).toBe(0); // not due yet

    row.nextAttemptAt = 0; // time passes
    await relay.runOnce();
    expect(row.attempts).toBe(2);
    expect(row.nextAttemptAt).toBeGreaterThanOrEqual(Date.now() + 1900); // 2s backoff
  });

  it('stops retrying an event the subscriber rejects permanently', async () => {
    const outbox = new InMemoryOutbox();
    outbox.add(event(1));
    const relay = new OutboxRelay(outbox, async () => Promise.reject(new PermanentDeliveryError('422')), logger);

    await relay.runOnce();

    expect(outbox.rows[0]!.deadAt).toBeDefined();
    outbox.rows[0]!.nextAttemptAt = 0;
    expect(await relay.runOnce()).toBe(0);
  });

  it('leases claimed events so a second relay does not pick them up', async () => {
    const outbox = new InMemoryOutbox();
    outbox.add(event(1));

    expect(await outbox.claimDue(10, 30_000)).toHaveLength(1);
    expect(await outbox.claimDue(10, 30_000)).toHaveLength(0);
  });
});

describe('httpDelivery', () => {
  let server: Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    server = undefined;
  });

  async function subscriber(status: number, seen: { headers?: Record<string, unknown>; body?: string }) {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.headers = req.headers;
        seen.body = body;
        res.statusCode = status;
        res.end();
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/events/shipment`;
  }

  it('POSTs the event with the secret and correlation ID', async () => {
    const seen: { headers?: Record<string, unknown>; body?: string } = {};
    const url = await subscriber(200, seen);

    await httpDelivery({ url, secret: 's3cret' })(event(1));

    expect(seen.headers?.authorization).toBe('Bearer s3cret');
    expect(seen.headers?.['x-correlation-id']).toBe('corr-1');
    expect(JSON.parse(seen.body!)).toMatchObject({ eventId: 'evt-1' });
  });

  it('treats 422 as permanent and 503 as retryable', async () => {
    const url422 = await subscriber(422, {});
    await expect(httpDelivery({ url: url422 })(event(1))).rejects.toBeInstanceOf(PermanentDeliveryError);
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));

    const url503 = await subscriber(503, {});
    const err = await httpDelivery({ url: url503 })(event(1)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(PermanentDeliveryError);
  });
});
