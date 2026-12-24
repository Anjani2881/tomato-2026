import { createHash } from 'node:crypto';
import type pg from 'pg';
import type { TokenUser } from '../auth.ts';
import { inTransaction } from '../db.ts';
import { addJob } from '../dispatch/queue.ts';
import { AppError } from '../errors.ts';
import type { Point } from '../schemas.ts';
import { checkAccess, checkTransition, type OrderStatus } from './state.ts';

export interface OrderItem {
  name: string;
  quantity: number;
  price: number;
}

export interface NewOrder {
  restaurant_id: string;
  items: OrderItem[];
  dropoff?: Point;
}

export interface Order {
  id: string;
  status: OrderStatus;
  total: number;
  paid: boolean;
  items: OrderItem[];
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  dropoff: Point;
  created_at: Date;
  updated_at: Date;
}

// Postgres returns exact decimals as text, so total is cast to a plain number.
export const ORDER_COLUMNS = `
  id, status, total::float8 AS total, paid_at IS NOT NULL AS paid, items, customer_id, restaurant_id, rider_id,
  json_build_object('lat', ST_Y(dropoff::geometry), 'lng', ST_X(dropoff::geometry)) AS dropoff,
  created_at, updated_at`;

// Adds up in paise, because 0.1 + 0.2 is not exactly 0.3 in JavaScript.
export function orderTotal(items: OrderItem[]): number {
  const paise = items.reduce((sum, item) => sum + Math.round(item.price * 100) * item.quantity, 0);
  return paise / 100;
}

// Sending the same key again returns the first order instead of making another.
export async function createOrder(
  pool: pg.Pool,
  customerId: string,
  key: string,
  input: NewOrder,
): Promise<{ order: Order; created: boolean }> {
  const { restaurant_id, items, dropoff } = input;
  const requestHash = createHash('sha256')
    .update(
      JSON.stringify([
        restaurant_id,
        items.map((item) => [item.name, item.quantity, item.price]),
        dropoff?.lat,
        dropoff?.lng,
      ]),
    )
    .digest('hex');

  return inTransaction(pool, async (client) => {
    const people = await client.query<{ restaurant: boolean; has_address: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM users WHERE id = $1 AND role = 'restaurant') AS restaurant,
              EXISTS (SELECT 1 FROM users WHERE id = $2 AND location IS NOT NULL) AS has_address`,
      [restaurant_id, customerId],
    );
    if (!people.rows[0]?.restaurant) {
      throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'This restaurant does not exist');
    }
    if (!dropoff && !people.rows[0].has_address) {
      throw new AppError(400, 'DROPOFF_REQUIRED', 'Send a dropoff, or save an address first');
    }

    const inserted = await client.query<Order>(
      `INSERT INTO orders
         (customer_id, restaurant_id, items, total, idempotency_key, request_hash, dropoff)
       VALUES ($1, $2, $3, $4, $5, $6,
         COALESCE(ST_MakePoint($7, $8)::geography, (SELECT location FROM users WHERE id = $1)))
       ON CONFLICT (customer_id, idempotency_key) DO NOTHING
       RETURNING ${ORDER_COLUMNS}`,
      [
        customerId,
        restaurant_id,
        JSON.stringify(items),
        orderTotal(items),
        key,
        requestHash,
        dropoff?.lng,
        dropoff?.lat,
      ],
    );
    const order = inserted.rows[0];
    if (order) {
      await addEvent(client, order.id, 'PLACED', customerId);
      return { order, created: true };
    }

    const existing = await client.query<Order & { request_hash: string }>(
      `SELECT ${ORDER_COLUMNS}, request_hash FROM orders
       WHERE customer_id = $1 AND idempotency_key = $2`,
      [customerId, key],
    );
    const first = existing.rows[0]!;
    if (first.request_hash !== requestHash) {
      throw new AppError(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used for a different order',
      );
    }
    return { order: first, created: false };
  });
}

export async function getOrder(pool: pg.Pool, id: string, user: TokenUser): Promise<Order> {
  const { rows } = await pool.query<Order>(`SELECT ${ORDER_COLUMNS} FROM orders WHERE id = $1`, [
    id,
  ]);
  const order = rows[0];
  if (!order) throw orderNotFound();
  checkAccess(order, user);
  return order;
}

export async function changeStatus(
  pool: pg.Pool,
  id: string,
  next: OrderStatus,
  user: TokenUser,
): Promise<Order> {
  return inTransaction(pool, async (client) => {
    // FOR UPDATE locks the order. A second change waits here, then sees the new
    // status, so two requests can never both act on the old one.
    const { rows } = await client.query<Order>(
      `SELECT ${ORDER_COLUMNS} FROM orders WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const order = rows[0];
    if (!order) throw orderNotFound();
    checkAccess(order, user);
    checkTransition(order, next, user.role);

    const updated = await client.query<Order>(
      `UPDATE orders SET status = $2, updated_at = now() WHERE id = $1 RETURNING ${ORDER_COLUMNS}`,
      [id, next],
    );
    await addEvent(client, id, next, user.id);
    // The worker finds a rider later. The restaurant does not wait for it.
    if (next === 'READY') await addJob(client, id);
    return updated.rows[0]!;
  });
}

function orderNotFound() {
  return new AppError(404, 'ORDER_NOT_FOUND', 'This order does not exist');
}

async function addEvent(client: pg.PoolClient, orderId: string, status: string, actorId: string) {
  await client.query('INSERT INTO order_events (order_id, status, actor_id) VALUES ($1, $2, $3)', [
    orderId,
    status,
    actorId,
  ]);
}
