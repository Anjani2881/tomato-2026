import type pg from 'pg';
import { inTransaction } from '../db.ts';
import { AppError } from '../errors.ts';

export interface Payment {
  eventId: string;
  orderId: string;
  amount: number;
}

// Marks an order as paid. Returns false if this event was already handled.
export async function recordPayment(pool: pg.Pool, payment: Payment): Promise<boolean> {
  const { eventId, orderId, amount } = payment;

  return inTransaction(pool, async (client) => {
    const { rows } = await client.query<{ correct: boolean }>(
      'SELECT total = $2::numeric AS correct FROM orders WHERE id = $1 FOR UPDATE',
      [orderId, amount],
    );
    const order = rows[0];
    if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'This order does not exist');

    const saved = await client.query(
      `INSERT INTO payment_events (id, order_id, amount) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO NOTHING`,
      [eventId, orderId, amount],
    );
    if (saved.rowCount === 0) return false;

    // Throwing undoes the insert above, so a wrong amount leaves nothing behind.
    if (!order.correct) {
      throw new AppError(422, 'AMOUNT_MISMATCH', 'The amount does not match the order total');
    }

    // Keep the first payment time if a second payment arrives.
    await client.query(
      'UPDATE orders SET paid_at = COALESCE(paid_at, now()), updated_at = now() WHERE id = $1',
      [orderId],
    );
    return true;
  });
}
