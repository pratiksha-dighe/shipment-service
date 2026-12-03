import type { ShipmentEvent } from './types.js';

/** The subscriber rejected the event itself (bad payload); retrying will not help. */
export class PermanentDeliveryError extends Error {}

// Payload problems are permanent. Everything else (5xx, 401/403/404 from misconfiguration,
// timeouts, network errors) is retried, so fixing the config lets the backlog drain.
const PERMANENT_STATUSES = new Set([400, 413, 422]);

export interface HttpDeliveryOptions {
  url: string;
  /** Sent as `Authorization: Bearer <secret>`; the subscriber checks it. */
  secret?: string;
  timeoutMs?: number;
}

export function httpDelivery({ url, secret, timeoutMs = 5000 }: HttpDeliveryOptions) {
  return async (event: ShipmentEvent): Promise<void> => {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-correlation-id': event.correlationId,
        ...(secret ? { authorization: `Bearer ${secret}` } : {}),
      },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.body?.cancel();
    if (res.ok) return;

    const message = `subscriber responded ${res.status}`;
    throw PERMANENT_STATUSES.has(res.status) ? new PermanentDeliveryError(message) : new Error(message);
  };
}
