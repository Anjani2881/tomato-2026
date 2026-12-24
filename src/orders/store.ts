import { createHash } from 'node:crypto';
import type pg from 'pg';
import type { TokenUser } from '../auth.ts';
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

  const people = await pool.query<{ restaurant: boolean; has_address: boolean }>(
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

  // One statement saves the order and its first event, so it is both or neither.
  const inserted = await pool.query<Order>(
    `WITH placed AS (
       INSERT INTO orders
         (customer_id, restaurant_id, items, total, idempotency_key, request_hash, dropoff)
       VALUES ($1, $2, $3, $4, $5, $6,
         COALESCE(ST_MakePoint($7, $8)::geography, (SELECT location FROM users WHERE id = $1)))
       ON CONFLICT (customer_id, idempotency_key) DO NOTHING
       RETURNING *
     ), event AS (
       INSERT INTO order_events (order_id, status, actor_id)
       SELECT id, status, customer_id FROM placed
     )
     SELECT ${ORDER_COLUMNS} FROM placed`,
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
  if (order) return { order, created: true };

  // The key was used before, so nothing was saved. Return the first order.
  const existing = await pool.query<Order & { request_hash: string }>(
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
  // Check the order, then change it only if its status is still the one we checked.
  // If another request changed it in between, nothing is saved and we check again.
  // Orders only move forward, so this can repeat a few times at most.
  while (true) {
    const order = await getOrder(pool, id, user);
    checkTransition(order, next, user.role);

    // One statement, so the status, its event and the dispatch job are saved
    // together. The worker finds a rider later; the restaurant does not wait for it.
    const { rows } = await pool.query<Order>(
      `WITH changed AS (
         UPDATE orders SET status = $2, updated_at = now() WHERE id = $1 AND status = $3
         RETURNING *
       ), event AS (
         INSERT INTO order_events (order_id, status, actor_id) SELECT id, status, $4 FROM changed
       ), job AS (
         INSERT INTO dispatch_jobs (order_id) SELECT id FROM changed WHERE status = 'READY'
       )
       SELECT ${ORDER_COLUMNS} FROM changed`,
      [id, next, order.status, user.id],
    );
    if (rows[0]) return rows[0];
  }
}

function orderNotFound() {
  return new AppError(404, 'ORDER_NOT_FOUND', 'This order does not exist');
}
