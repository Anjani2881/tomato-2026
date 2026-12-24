import type pg from 'pg';
import { AppError } from '../errors.ts';

export interface Payment {
  eventId: string;
  orderId: string;
  amount: number;
}

// Marks an order as paid. Returns false if this event was already handled.
export async function recordPayment(pool: pg.Pool, payment: Payment): Promise<boolean> {
  const { eventId, orderId, amount } = payment;

  const { rows } = await pool.query<{ correct: boolean; seen: boolean }>(
    `SELECT total = $2::numeric AS correct,
            EXISTS (SELECT 1 FROM payment_events WHERE id = $3) AS seen
     FROM orders WHERE id = $1`,
    [orderId, amount, eventId],
  );
  const order = rows[0];
  if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'This order does not exist');
  if (order.seen) return false;
  if (!order.correct) {
    throw new AppError(422, 'AMOUNT_MISMATCH', 'The amount does not match the order total');
  }

  // One statement, so the event and the payment are saved together. If the same
  // event arrives twice at once, only one insert succeeds and the other does nothing.
  // Keep the first payment time if a second payment arrives.
  const paid = await pool.query(
    `WITH saved AS (
       INSERT INTO payment_events (id, order_id, amount) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO NOTHING
       RETURNING order_id
     )
     UPDATE orders SET paid_at = COALESCE(paid_at, now()), updated_at = now()
     FROM saved WHERE orders.id = saved.order_id`,
    [eventId, orderId, amount],
  );
  return paid.rowCount === 1;
}
