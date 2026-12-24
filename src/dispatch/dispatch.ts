import type pg from 'pg';
import { ONLINE_SECONDS } from '../riders/locations.ts';

export const OFFER_SECONDS = 30;
export const RADIUS_METRES = 5000;
// Food that has waited this long is cold. Stop looking and leave it to ops.
export const GIVE_UP_SECONDS = 30 * 60;

// Offers the order that has been due the longest to a rider, or tries again later.
// Returns false when there was nothing to do.
// The steps and locks are in migrations/006_dispatch_functions.sql.
export async function dispatchNext(pool: pg.Pool): Promise<boolean> {
  const { rows } = await pool.query<{ found: boolean }>(
    'SELECT dispatch_next($1, $2, $3, $4) AS found',
    [OFFER_SECONDS, ONLINE_SECONDS, RADIUS_METRES, GIVE_UP_SECONDS],
  );
  return rows[0]!.found;
}
