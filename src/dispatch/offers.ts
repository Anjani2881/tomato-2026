import type pg from 'pg';
import { inTransaction } from '../db.ts';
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

// Gives the order to the rider. Accepting the same offer again is safe: it
// returns the order, so a rider whose connection dropped can simply retry.
export async function acceptOffer(pool: pg.Pool, riderId: string, offerId: string): Promise<Order> {
  return inTransaction(pool, async (client) => {
    // Lock 1, the order: the worker and other riders cannot change it meanwhile.
    const locked = await client.query<Order>(
      `SELECT ${ORDER_COLUMNS} FROM orders
       WHERE id = (SELECT order_id FROM offers WHERE id = $1 AND rider_id = $2)
       FOR UPDATE`,
      [offerId, riderId],
    );
    const order = locked.rows[0];
    if (!order) throw new AppError(404, 'OFFER_NOT_FOUND', 'This offer does not exist');

    // Read the offer only now that the order is locked, so it cannot be out of date.
    // clock_timestamp() is the real time; now() is when this transaction began,
    // which could be before the deadline if we waited for the lock.
    const offers = await client.query<{ status: string; late: boolean }>(
      'SELECT status, expires_at <= clock_timestamp() AS late FROM offers WHERE id = $1',
      [offerId],
    );
    const offer = offers.rows[0]!;
    if (offer.status === 'ACCEPTED') return order;
    if (offer.status === 'EXPIRED' || offer.late) {
      throw new AppError(409, 'OFFER_EXPIRED', 'This offer has expired');
    }
    if (order.status !== 'READY' || order.rider_id) {
      throw new AppError(409, 'ORDER_TAKEN', 'This order no longer needs a rider');
    }

    // Lock 2, the rider: two accepts by one rider run one after the other, so the
    // second one counts the first.
    await client.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [riderId]);
    const riders = await client.query<{ full: boolean }>(
      `SELECT capacity <= (SELECT count(*) FROM orders
                           WHERE rider_id = $1 AND status IN ('READY', 'PICKED_UP')) AS full
       FROM users WHERE id = $1`,
      [riderId],
    );
    if (riders.rows[0]!.full) {
      throw new AppError(409, 'RIDER_FULL', 'You are already carrying as many orders as you can');
    }

    await client.query(`UPDATE offers SET status = 'ACCEPTED' WHERE id = $1`, [offerId]);
    const assigned = await client.query<Order>(
      `UPDATE orders SET rider_id = $2, updated_at = now() WHERE id = $1 RETURNING ${ORDER_COLUMNS}`,
      [order.id, riderId],
    );
    return assigned.rows[0]!;
  });
}
