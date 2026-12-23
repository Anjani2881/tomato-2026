ALTER TABLE orders ADD COLUMN paid_at timestamptz;

CREATE TABLE payment_events (
  -- The provider's event id. As the primary key, it can only be saved once.
  id          text PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES orders,
  amount      numeric(12, 2) NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payment_events_order_id ON payment_events (order_id);

ALTER TABLE payment_events ENABLE ROW LEVEL SECURITY;
