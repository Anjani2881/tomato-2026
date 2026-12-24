import type pg from 'pg';
import { AppError } from '../errors.ts';
import { ORDER_COLUMNS, type Order } from '../orders/store.ts';

export interface Offer {
  offer_id: string;
  order_id: string;
}

// The offers a rider can accept right now.
export async function listOffers(pool: pg.Pool, riderId: string): Promise<Offer[]> {
  const { rows } = await pool.query<Offer>(
    `SELECT id AS offer_id, order_id FROM offers
     WHERE rider_id = $1 AND status = 'PENDING' AND expires_at > now()
     ORDER BY created_at`,
    [riderId],
  );
  return rows;
}

const PROBLEMS: Record<string, [status: number, message: string]> = {
  OFFER_NOT_FOUND: [404, 'This offer does not exist'],
  OFFER_EXPIRED: [409, 'This offer has expired'],
  ORDER_TAKEN: [409, 'This order no longer needs a rider'],
  RIDER_FULL: [409, 'You are already carrying as many orders as you can'],
};

// Gives the order to the rider. Accepting the same offer again is safe: it
// returns the order, so a rider whose connection dropped can simply retry.
// The checks and locks are in migrations/006_dispatch_functions.sql.
export async function acceptOffer(pool: pg.Pool, riderId: string, offerId: string): Promise<Order> {
  const answer = await pool.query<{ result: string }>('SELECT accept_offer($1, $2) AS result', [
    offerId,
    riderId,
  ]);
  const { result } = answer.rows[0]!;
  const problem = PROBLEMS[result];
  if (problem) throw new AppError(problem[0], result, problem[1]);

  const { rows } = await pool.query<Order>(
    `SELECT ${ORDER_COLUMNS} FROM orders WHERE id = (SELECT order_id FROM offers WHERE id = $1)`,
    [offerId],
  );
  return rows[0]!;
}
