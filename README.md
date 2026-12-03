# shipment-service

[![CI](https://github.com/pratiksha-dighe/shipment-service/actions/workflows/ci.yml/badge.svg)](https://github.com/pratiksha-dighe/shipment-service/actions/workflows/ci.yml)

Owns shipments: create them, look them up, and move them through their status lifecycle.
Every change produces an event that is written to a **transactional outbox** and delivered to subscribers over HTTP.

**Stack:** Node 24, TypeScript, Express 5, PostgreSQL (`pg`, Neon in the cloud), zod, pino, Vitest. No message broker.

## API (full contract: [openapi.yaml](openapi.yaml))

| Method | Path | Notes |
|---|---|---|
| POST | `/shipments` | Supports `Idempotency-Key`; queues `shipment.created` |
| GET | `/shipments?status=&limit=` | Newest first |
| GET | `/shipments/{id}` | Used by tracking-service |
| PATCH | `/shipments/{id}/status` | Enforces allowed transitions (409 otherwise); queues `shipment.status_changed` |
| GET | `/health`, `/ready` | Liveness / readiness (Postgres) |

```
CREATED → PICKED_UP → IN_TRANSIT → OUT_FOR_DELIVERY → DELIVERED
   └──────────┴──→ CANCELLED            ↑_________________↓
```

## Events: transactional outbox

1. The shipment change and its event are written in **one database transaction** (`outbox_events` table).
   If the transaction rolls back, there is no event; if it commits, the event can't be lost.
2. The **outbox relay** (`src/events/outboxRelay.ts`) polls every second, leases due events with
   `FOR UPDATE SKIP LOCKED` (safe with several instances), and POSTs each one to `EVENTS_WEBHOOK_URL`
   with `Authorization: Bearer $EVENTS_WEBHOOK_SECRET`.
3. Failures are retried with exponential backoff (1s, 2s, 4s… up to 60s). A 400/413/422 means the subscriber
   rejected the payload itself, so the event is marked dead instead of retried forever.
4. Delivery is at-least-once; subscribers dedupe on `eventId`.

Inspect the backlog: `SELECT type, attempts, last_error FROM outbox_events WHERE delivered_at IS NULL;`

## Other design points

- **Database per service.** Nothing else reads this Postgres.
- **Idempotent create.** Same `Idempotency-Key` + same body returns the original shipment (200). Same key + different body is 422.
- **No lost updates.** Status changes use `UPDATE … WHERE status = <expected>`; a concurrent change returns 409.
- **Correlation ID.** `x-correlation-id` is accepted or generated, logged, returned and copied into every event.
- **One error format.** `{ "error": { "code", "message", "details?", "correlationId" } }`
- **Neon-ready.** App traffic uses the pooled URL; migrations use `DATABASE_URL_UNPOOLED` (direct).
- **Consumers declared.** [consumers.yaml](consumers.yaml) lists who uses which endpoints and events.

## Run

```bash
npm install
cp .env.example .env   # set DATABASE_URL (+ DATABASE_URL_UNPOOLED on Neon) and the webhook secret
npm run dev
npm test               # no database needed: tests use in-memory fakes
```

## Known gaps / next steps

- One subscriber URL. For several subscribers, add a per-subscriber delivery table.
- Delivered outbox rows are kept; add a cleanup job (e.g. delete after 7 days).
- JWT for service-to-service calls instead of a shared secret.
- Contract test that checks responses against `openapi.yaml`.
