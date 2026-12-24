-- Dispatch as database functions. Each one needs several steps while holding
-- locks. Run from the server, every step is a trip to the database and back, and
-- the locks are held all that time. Here the whole thing is one trip.
--
-- Every query inside a function sees what was saved before that query began, so
-- checking something again after waiting for a lock gives the up-to-date answer.
-- Both functions lock the order first and the rider second. Taking locks in one
-- sequence everywhere is what prevents deadlocks.

-- What a rider is busy with: orders they carry, plus offers they may still accept.
CREATE FUNCTION rider_load(rider uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*) FROM orders WHERE rider_id = rider AND status IN ('READY', 'PICKED_UP'))
       + (SELECT count(*) FROM offers WHERE rider_id = rider AND status = 'PENDING' AND expires_at > now())
$$;

-- Handles one job from the queue: offers the order to a rider, or tries again later.
-- Returns false when there was nothing to do.
CREATE FUNCTION dispatch_next(
  offer_seconds int, online_seconds int, radius_metres int, give_up_seconds int
) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  job     dispatch_jobs;
  waited  float8;
  nearest uuid;
BEGIN
  -- Take the job that has been due the longest. SKIP LOCKED passes over jobs that
  -- another worker holds, so two workers never handle the same one. If this worker
  -- crashes, its lock is released and the job is still there for the next one.
  SELECT * INTO job FROM dispatch_jobs
  WHERE run_at <= now() ORDER BY run_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN false; END IF;
  waited := extract(epoch FROM now() - job.created_at);

  -- Lock 1, the order. Finds nothing if the order already has a rider.
  PERFORM 1 FROM orders
  WHERE id = job.order_id AND status = 'READY' AND rider_id IS NULL FOR UPDATE;
  IF NOT FOUND OR waited > give_up_seconds THEN
    UPDATE offers SET status = 'EXPIRED' WHERE order_id = job.order_id AND status = 'PENDING';
    DELETE FROM dispatch_jobs WHERE order_id = job.order_id;
    RETURN true;
  END IF;

  -- The job runs again when an offer ends, so an offer still open here has timed out.
  UPDATE offers SET status = 'EXPIRED' WHERE order_id = job.order_id AND status = 'PENDING';

  -- Lock 2, the nearest online rider with space. Riders who already let this order
  -- pass go to the back, so it only returns to them after the others.
  SELECT u.id INTO nearest
  FROM orders o
  JOIN users restaurant ON restaurant.id = o.restaurant_id
  JOIN rider_locations l ON ST_DWithin(l.position, restaurant.location, radius_metres)
  JOIN users u ON u.id = l.rider_id
  WHERE o.id = job.order_id
    AND l.updated_at > now() - make_interval(secs => online_seconds)
    AND rider_load(u.id) < u.capacity
  ORDER BY (SELECT count(*) FROM offers past WHERE past.order_id = o.id AND past.rider_id = u.id),
           ST_Distance(l.position, restaurant.location)
  LIMIT 1
  FOR UPDATE OF u;

  IF nearest IS NULL THEN
    -- Look again soon at first, then less often the longer the order has waited.
    UPDATE dispatch_jobs SET run_at = now() + make_interval(secs => least(60, greatest(2, waited / 10)))
    WHERE order_id = job.order_id;
    RETURN true;
  END IF;

  -- Another worker may have filled this rider while we waited for the lock.
  -- The job is still due, so it runs again now and finds someone else.
  IF (SELECT rider_load(id) >= capacity FROM users WHERE id = nearest) THEN RETURN true; END IF;

  INSERT INTO offers (order_id, rider_id, expires_at)
  VALUES (job.order_id, nearest, now() + make_interval(secs => offer_seconds));
  UPDATE dispatch_jobs SET run_at = now() + make_interval(secs => offer_seconds)
  WHERE order_id = job.order_id;
  RETURN true;
END $$;

-- Gives an offered order to the rider. Returns ACCEPTED, or the reason it cannot.
CREATE FUNCTION accept_offer(this_offer uuid, this_rider uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  food  orders;
  offer offers;
BEGIN
  -- Lock 1, the order: the worker cannot time out the offer meanwhile.
  SELECT * INTO food FROM orders
  WHERE id = (SELECT order_id FROM offers WHERE id = this_offer AND rider_id = this_rider) FOR UPDATE;
  IF NOT FOUND THEN RETURN 'OFFER_NOT_FOUND'; END IF;

  -- Read the offer only now that the order is locked, so it cannot be out of date.
  -- clock_timestamp() is the real time; now() is when this request reached the
  -- database, which could be before the deadline if we waited for the lock.
  SELECT * INTO offer FROM offers WHERE id = this_offer;
  IF offer.status = 'ACCEPTED' THEN RETURN 'ACCEPTED'; END IF;
  IF offer.status = 'EXPIRED' OR offer.expires_at <= clock_timestamp() THEN RETURN 'OFFER_EXPIRED'; END IF;
  IF food.status <> 'READY' OR food.rider_id IS NOT NULL THEN RETURN 'ORDER_TAKEN'; END IF;

  -- Lock 2, the rider: two accepts by one rider run one after the other, so the
  -- second one counts the first.
  PERFORM 1 FROM users WHERE id = this_rider FOR UPDATE;
  IF (SELECT count(*) FROM orders WHERE rider_id = this_rider AND status IN ('READY', 'PICKED_UP'))
     >= (SELECT capacity FROM users WHERE id = this_rider) THEN RETURN 'RIDER_FULL'; END IF;

  UPDATE offers SET status = 'ACCEPTED' WHERE id = this_offer;
  UPDATE orders SET rider_id = this_rider, updated_at = now() WHERE id = food.id;
  RETURN 'ACCEPTED';
END $$;
