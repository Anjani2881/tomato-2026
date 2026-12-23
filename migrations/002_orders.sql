CREATE TABLE orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id     uuid NOT NULL REFERENCES users,
  restaurant_id   uuid NOT NULL REFERENCES users,
  rider_id        uuid REFERENCES users,
  status          text NOT NULL DEFAULT 'PLACED' CHECK (
                    status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED')),
  items           jsonb NOT NULL,
  total           numeric(12, 2) NOT NULL CHECK (total > 0),
  dropoff         geography(Point, 4326) NOT NULL,
  idempotency_key text NOT NULL,
  -- Fingerprint of the request, to spot a key reused for a different order.
  request_hash    text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),

  -- This is what stops duplicate orders, even when two requests arrive together.
  UNIQUE (customer_id, idempotency_key),
  -- Food cannot be picked up or delivered by nobody.
  CHECK (status NOT IN ('PICKED_UP', 'DELIVERED') OR rider_id IS NOT NULL)
);

-- One row per status change: when it happened and who did it.
CREATE TABLE order_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id   uuid NOT NULL REFERENCES orders,
  status     text NOT NULL,
  actor_id   uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order_id ON order_events (order_id);

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_events ENABLE ROW LEVEL SECURITY;
