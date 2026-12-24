-- The queue. A row means "this order needs a rider"; run_at says when to look
-- at it next. It is saved together with the READY status, so no order is lost.
CREATE TABLE dispatch_jobs (
  order_id   uuid PRIMARY KEY REFERENCES orders,
  run_at     timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dispatch_jobs_run_at ON dispatch_jobs (run_at);

CREATE TABLE offers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id   uuid NOT NULL REFERENCES orders,
  rider_id   uuid NOT NULL REFERENCES users,
  status     text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'EXPIRED')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- An order is offered to one rider at a time and accepted once. The code already
-- makes sure of this; if it ever had a bug, the database would still refuse.
CREATE UNIQUE INDEX offers_one_open_per_order ON offers (order_id) WHERE status <> 'EXPIRED';
CREATE INDEX offers_order_id ON offers (order_id);
CREATE INDEX offers_pending ON offers (rider_id) WHERE status = 'PENDING';

-- Counts what a rider is carrying without reading their old orders.
CREATE INDEX orders_active_by_rider ON orders (rider_id) WHERE status IN ('READY', 'PICKED_UP');

ALTER TABLE dispatch_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE offers ENABLE ROW LEVEL SECURITY;
