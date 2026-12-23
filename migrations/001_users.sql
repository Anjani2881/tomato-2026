-- Supabase keeps extensions out of "public", where it locks every new table.
-- PostGIS adds a table we don't own, so installing it in "public" would fail.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS postgis SCHEMA extensions;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role          text NOT NULL CHECK (role IN ('customer', 'restaurant', 'rider', 'admin')),
  name          text NOT NULL,
  -- Test actors get a token directly, so they have no email or password.
  email         text UNIQUE,
  password_hash text,
  -- Where a restaurant is, or a customer's saved address.
  location      geography(Point, 4326),
  -- How many orders a rider can carry at once.
  capacity      int CHECK (capacity > 0),
  created_at    timestamptz NOT NULL DEFAULT now(),

  CHECK ((email IS NULL) = (password_hash IS NULL)),
  CHECK (role <> 'restaurant' OR location IS NOT NULL),
  CHECK ((role = 'rider') = (capacity IS NOT NULL))
);

-- Supabase also exposes tables through its own public API. With row level
-- security on and no policies, that API can read nothing. Our server connects
-- as the table owner, so it is not affected.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
