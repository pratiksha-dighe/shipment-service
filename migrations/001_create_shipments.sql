CREATE TABLE shipments (
  id              uuid PRIMARY KEY,
  sender_name     text NOT NULL,
  recipient_name  text NOT NULL,
  origin          text NOT NULL,
  destination     text NOT NULL,
  weight_kg       double precision NOT NULL CHECK (weight_kg > 0),
  status          text NOT NULL,
  idempotency_key text UNIQUE,
  request_hash    text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX shipments_status_created_idx ON shipments (status, created_at DESC);
