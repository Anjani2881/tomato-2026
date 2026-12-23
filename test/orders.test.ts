import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { ORDER_STATUSES, type OrderStatus } from '../src/orders/state.ts';
import { orderTotal } from '../src/orders/store.ts';
import { type Actor, type App, bearer, createActors, near, startApp } from './helpers.ts';

let app: App;
let pool: pg.Pool;
let customer: Actor;
let otherCustomer: Actor;
let restaurant: Actor;
let otherRestaurant: Actor;
let rider: Actor;

beforeAll(async () => {
  ({ app, pool } = await startApp());
  const actors = await createActors(app, { customers: 2, restaurants: 2, riders: 1 });
  [customer, otherCustomer] = actors.customers as [Actor, Actor];
  [restaurant, otherRestaurant] = actors.restaurants as [Actor, Actor];
  rider = actors.riders[0]!;
});
afterAll(() => app.close());

const items = [{ name: 'Masala dosa', quantity: 2, price: 120.5 }];

function placeOrder(body: object = {}, key: string = randomUUID(), as = customer) {
  return app.inject({
    method: 'POST',
    url: '/api/orders',
    headers: { ...bearer(as), 'idempotency-key': key },
    payload: { restaurant_id: restaurant.id, items, ...body },
  });
}

function setStatus(id: string, status: string, as: Actor) {
  return app.inject({
    method: 'POST',
    url: `/api/orders/${id}/status`,
    headers: bearer(as),
    payload: { status },
  });
}

// Puts an order straight into a status, to test what can happen next.
async function orderIn(status: OrderStatus): Promise<string> {
  const { id } = (await placeOrder()).json();
  await pool.query('UPDATE orders SET status = $2, rider_id = $3, paid_at = now() WHERE id = $1', [
    id,
    status,
    rider.id,
  ]);
  return id;
}

test('a customer can place an order and read it back', async () => {
  const placed = await placeOrder({ dropoff: near });
  expect(placed.statusCode).toBe(201);
  expect(placed.json()).toMatchObject({
    status: 'PLACED',
    total: 241,
    customer_id: customer.id,
    rider_id: null,
    dropoff: near,
  });

  const read = await app.inject({
    url: `/api/orders/${placed.json().id}`,
    headers: bearer(customer),
  });
  expect(read.json()).toEqual(placed.json());
});

test('totals are exact', () => {
  expect(orderTotal([{ name: 'a', quantity: 3, price: 0.1 }])).toBe(0.3);
  expect(orderTotal([{ name: 'a', quantity: 1, price: 19.99 }, { name: 'b', quantity: 2, price: 5.01 }])).toBe(30.01);
});

test('20 parallel requests with one key make one order', async () => {
  const key = randomUUID();
  const responses = await Promise.all(Array.from({ length: 20 }, () => placeOrder({}, key)));

  expect(responses.filter((r) => r.statusCode === 201)).toHaveLength(1);
  expect(responses.filter((r) => r.statusCode === 200)).toHaveLength(19);
  expect(new Set(responses.map((r) => r.json().id)).size).toBe(1);

  const { rows } = await pool.query(
    'SELECT count(*)::int AS events FROM order_events WHERE order_id = $1',
    [responses[0]!.json().id],
  );
  expect(rows[0].events).toBe(1);
});

test('a key cannot be reused for a different order, but customers do not share keys', async () => {
  const key = randomUUID();
  const first = await placeOrder({}, key);
  const different = await placeOrder({ items: [{ ...items[0], quantity: 9 }] }, key);
  const otherPerson = await placeOrder({}, key, otherCustomer);

  expect(different.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  expect(otherPerson.statusCode).toBe(201);
  expect(otherPerson.json().id).not.toBe(first.json().id);
});

test('bad orders are rejected', async () => {
  const noKey = await app.inject({
    method: 'POST',
    url: '/api/orders',
    headers: bearer(customer),
    payload: { restaurant_id: restaurant.id, items },
  });
  expect(noKey.statusCode).toBe(400);
  expect((await placeOrder({ items: [] })).statusCode).toBe(400);
  expect((await placeOrder({ items: [{ ...items[0], quantity: -1 }] })).statusCode).toBe(400);
  expect((await placeOrder({ dropoff: { lat: 200, lng: 0 } })).statusCode).toBe(400);
  expect((await placeOrder({ items: [{ ...items[0], name: 'a\0b' }] })).statusCode).toBe(400);
  expect((await placeOrder({}, 'a\0b')).statusCode).toBe(400);
  // A customer's id is a real user, but not a restaurant.
  expect((await placeOrder({ restaurant_id: customer.id })).statusCode).toBe(404);
  expect((await placeOrder({}, randomUUID(), rider)).statusCode).toBe(403);
});

test('a customer with no saved address must send a dropoff', async () => {
  const registered = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: {
      email: `${randomUUID()}@example.com`,
      password: 'correct horse',
      name: 'Ravi',
      role: 'customer',
    },
  });
  const ravi = registered.json();

  expect((await placeOrder({}, 'k1', ravi)).json().error.code).toBe('DROPOFF_REQUIRED');
  expect((await placeOrder({ dropoff: near }, 'k1', ravi)).statusCode).toBe(201);
});

test('every one of the 36 status changes is allowed or rejected correctly', async () => {
  const legal: Record<string, Actor> = {
    'PLACED>ACCEPTED': restaurant,
    'PLACED>CANCELLED': customer,
    'ACCEPTED>READY': restaurant,
    'ACCEPTED>CANCELLED': customer,
    'READY>PICKED_UP': rider,
    'PICKED_UP>DELIVERED': rider,
  };

  for (const from of ORDER_STATUSES) {
    for (const to of ORDER_STATUSES) {
      const id = await orderIn(from);
      const actor = legal[`${from}>${to}`];
      const response = await setStatus(id, to, actor ?? restaurant);

      expect([from, to, response.statusCode]).toEqual([from, to, actor ? 200 : 409]);
      if (!actor) expect(response.json().error.code).toBe('ILLEGAL_TRANSITION');
    }
  }
});

test('only the right person can change or read an order', async () => {
  const id = await orderIn('PLACED');

  expect((await setStatus(id, 'ACCEPTED', customer)).statusCode).toBe(403);
  expect((await setStatus(id, 'ACCEPTED', otherRestaurant)).statusCode).toBe(403);
  expect((await setStatus(id, 'CANCELLED', otherCustomer)).statusCode).toBe(403);
  const read = await app.inject({ url: `/api/orders/${id}`, headers: bearer(otherCustomer) });
  expect(read.statusCode).toBe(403);
});

test('an admin can make legal changes only', async () => {
  const admin = {
    id: (await pool.query(`INSERT INTO users (role, name) VALUES ('admin', 'Admin') RETURNING id`)).rows[0].id,
    token: '',
  };
  admin.token = app.jwt.sign({ id: admin.id, role: 'admin' });
  const { id } = (await placeOrder()).json();
  await pool.query('UPDATE orders SET paid_at = now() WHERE id = $1', [id]);

  expect((await setStatus(id, 'DELIVERED', admin)).statusCode).toBe(409);
  expect((await setStatus(id, 'ACCEPTED', admin)).statusCode).toBe(200);
  expect((await setStatus(id, 'READY', admin)).statusCode).toBe(200);
  expect((await setStatus(id, 'PICKED_UP', admin)).json().error.code).toBe('NO_RIDER');
});

test('when accept and cancel arrive together, only a legal order of events happens', async () => {
  for (let i = 0; i < 10; i++) {
    const id = await orderIn('PLACED');
    await Promise.all([
      setStatus(id, 'ACCEPTED', restaurant),
      setStatus(id, 'ACCEPTED', restaurant),
      setStatus(id, 'CANCELLED', customer),
    ]);
    const { rows } = await pool.query(
      'SELECT status FROM order_events WHERE order_id = $1 ORDER BY id',
      [id],
    );
    // Either cancelled straight away, or accepted once and then cancelled.
    expect([
      ['PLACED', 'CANCELLED'],
      ['PLACED', 'ACCEPTED', 'CANCELLED'],
    ]).toContainEqual(rows.map((row) => row.status));
  }
});

test('unknown and badly formed order ids are handled', async () => {
  const get = (id: string) => app.inject({ url: `/api/orders/${id}`, headers: bearer(customer) });
  expect((await get(randomUUID())).statusCode).toBe(404);
  expect((await get('abc')).statusCode).toBe(400);
});
