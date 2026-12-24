import type pg from 'pg';
import { inTransaction } from '../db.ts';
import { ONLINE_SECONDS } from '../riders/locations.ts';
import { removeJob, runJobAgainIn, takeJob } from './queue.ts';

export const OFFER_SECONDS = 30;
export const RADIUS_METRES = 5000;
// Food that has waited this long is cold. Stop looking and leave it to ops.
export const GIVE_UP_SECONDS = 30 * 60;

// What a rider is busy with: orders they carry, plus offers they may still accept.
const RIDER_LOAD = `(
  (SELECT count(*) FROM orders WHERE rider_id = u.id AND status IN ('READY', 'PICKED_UP')) +
  (SELECT count(*) FROM offers WHERE rider_id = u.id AND status = 'PENDING' AND expires_at > now()))`;

// Handles one job from the queue: offers the order to a rider, or tries again later.
// Returns false when there was nothing to do.
export async function dispatchNext(pool: pg.Pool): Promise<boolean> {
  return inTransaction(pool, async (client) => {
    const job = await takeJob(client);
    if (!job) return false;
    const { orderId, ageSeconds } = job;

    // Locked in the same sequence as acceptOffer: first the order, then the rider.
    // Taking locks in one sequence everywhere is what prevents deadlocks.
    const { rows } = await client.query<{ waiting: boolean }>(
      `SELECT status = 'READY' AND rider_id IS NULL AS waiting FROM orders WHERE id = $1 FOR UPDATE`,
      [orderId],
    );
    if (!rows[0]?.waiting || ageSeconds > GIVE_UP_SECONDS) {
      await expireOffers(client, orderId);
      await removeJob(client, orderId);
      return true;
    }

    await expireOffers(client, orderId);
    const riderId = await findRider(client, orderId);
    if (!riderId) {
      // Look again soon at first, then less often the longer the order has waited.
      await runJobAgainIn(client, orderId, Math.min(60, Math.max(2, ageSeconds / 10)));
      return true;
    }

    // Another worker may have filled this rider while we waited for the lock.
    // The job is still due, so it runs again now and finds someone else.
    if (!(await hasSpace(client, riderId))) return true;

    await client.query(
      `INSERT INTO offers (order_id, rider_id, expires_at)
       VALUES ($1, $2, now() + make_interval(secs => $3))`,
      [orderId, riderId, OFFER_SECONDS],
    );
    await runJobAgainIn(client, orderId, OFFER_SECONDS);
    return true;
  });
}

async function expireOffers(client: pg.PoolClient, orderId: string) {
  await client.query(
    `UPDATE offers SET status = 'EXPIRED' WHERE order_id = $1 AND status = 'PENDING'`,
    [orderId],
  );
}

// Finds the nearest online rider with space, and locks them. Riders who already
// let this order pass go to the back, so it only returns to them after the others.
async function findRider(client: pg.PoolClient, orderId: string): Promise<string | undefined> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT u.id
     FROM orders o
     JOIN users restaurant ON restaurant.id = o.restaurant_id
     JOIN rider_locations l ON ST_DWithin(l.position, restaurant.location, $2)
     JOIN users u ON u.id = l.rider_id
     WHERE o.id = $1
       AND l.updated_at > now() - make_interval(secs => $3)
       AND ${RIDER_LOAD} < u.capacity
     ORDER BY (SELECT count(*) FROM offers WHERE order_id = o.id AND rider_id = u.id),
              ST_Distance(l.position, restaurant.location)
     LIMIT 1
     FOR UPDATE OF u`,
    [orderId, RADIUS_METRES, ONLINE_SECONDS],
  );
  return rows[0]?.id;
}

// Must be its own query, after the lock: a query only sees what was saved before it began.
async function hasSpace(client: pg.PoolClient, riderId: string): Promise<boolean> {
  const { rows } = await client.query<{ space: boolean }>(
    `SELECT ${RIDER_LOAD} < u.capacity AS space FROM users u WHERE u.id = $1`,
    [riderId],
  );
  return rows[0]!.space;
}
