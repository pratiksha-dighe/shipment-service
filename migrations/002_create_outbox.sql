-- Transactional outbox: events are written in the same transaction as the shipment change,
-- then delivered to subscribers by the outbox relay. An event can never be lost or sent for
-- a change that was rolled back.
CREATE TABLE outbox_events (
  id              uuid PRIMARY KEY,               -- = eventId
  type            text NOT NULL,
  payload         jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  delivered_at    timestamptz,
  dead_at         timestamptz,                    -- subscriber permanently rejected it
  last_error      text
);

CREATE INDEX outbox_events_due_idx ON outbox_events (next_attempt_at)
  WHERE delivered_at IS NULL AND dead_at IS NULL;
