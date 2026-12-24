-- Only the last position of each rider, so the table never grows with pings.
-- UNLOGGED makes writes cheaper by not logging them for crash recovery. After
-- a database crash the table is empty, and riders fill it again in 5 seconds.
CREATE UNLOGGED TABLE rider_locations (
  rider_id   uuid PRIMARY KEY REFERENCES users,
  position   geography(Point, 4326) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Finds the riders near a point without measuring the distance to every rider.
CREATE INDEX rider_locations_position ON rider_locations USING gist (position);

ALTER TABLE rider_locations ENABLE ROW LEVEL SECURITY;
