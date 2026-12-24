import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type pg from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { sign } from '../src/payments/signature.ts';
import { type Actor, type App, bearer, createActors, startApp, testConfig } from './helpers.ts';

let app: App;
let pool: pg.Pool;
let customer: Actor;
let restaurant: Actor;

beforeAll(async () => {
  ({ app, pool } = await startApp());
  const actors = await createActors(app, { customers: 1, restaurants: 1 });
  customer = actors.customers[0]!;
  restaurant = actors.restaurants[0]!;
});
afterAll(() => app.close());

const nowSeconds = () => Math.floor(Date.now() / 1000);

async function placeOrder(): Promise<{ id: string; total: number }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/orders',
    headers: { ...bearer(customer), 'idempotency-key': randomUUID() },
    payload: { restaurant_id: restaurant.id, items: [{ name: 'Thali', quantity: 1, price: 199.99 }] },
  });
  return response.json();
}

function payment(order: { id: string; total: number }, id: string = randomUUID()) {
  return { id, type: 'payment.succeeded', data: { order_id: order.id, amount: order.total } };
}

function send(
  event: object | string,
  { secret = testConfig.paymentWebhookSecret, t = nowSeconds(), signature = '' } = {},
) {
  const body = typeof event === 'string' ? event : JSON.stringify(event);
  return app.inject({
    method: 'POST',
    url: '/api/payments/webhook',
    headers: {
      'content-type': 'application/json',
      'x-signature': signature || `t=${t},v1=${sign(secret, t, body)}`,
    },
    payload: body,
  });
}

const accept = (id: string) =>
  app.inject({
    method: 'POST',
    url: `/api/orders/${id}/status`,
    headers: bearer(restaurant),
    payload: { status: 'ACCEPTED' },
  });

async function isPaid(id: string): Promise<boolean> {
  const order = await app.inject({ url: `/api/orders/${id}`, headers: bearer(customer) });
  return order.json().paid;
}

test('an order can only be accepted after it is paid for', async () => {
  const order = await placeOrder();
  expect((await accept(order.id)).json().error.code).toBe('NOT_PAID');

  const webhook = await send(payment(order));
  expect(webhook.json()).toEqual({ received: true, status: 'processed' });

  const accepted = await accept(order.id);
  expect(accepted.statusCode).toBe(200);
  expect(accepted.json()).toMatchObject({ status: 'ACCEPTED', paid: true });
});

test('forged webhooks are rejected and change nothing', async () => {
  const order = await placeOrder();
  const event = payment(order);
  const good = JSON.stringify(event);
  const t = nowSeconds();
  const goodSignature = sign(testConfig.paymentWebhookSecret, t, good);

  const attempts = await Promise.all([
    send(event, { secret: 'wrong-secret' }),
    // A real signature, but the body was changed afterwards.
    send(good.replace('199.99', '1.00'), { signature: `t=${t},v1=${goodSignature}` }),
    // A real signature, but the time was changed afterwards.
    send(good, { signature: `t=${t + 1},v1=${goodSignature}` }),
    send(good, { signature: `t=${t},v1=abc` }),
    send(good, { signature: 'nonsense' }),
    app.inject({ method: 'POST', url: '/api/payments/webhook', payload: event }),
  ]);

  expect(attempts.map((r) => r.statusCode)).toEqual([401, 401, 401, 401, 401, 401]);
  expect(await isPaid(order.id)).toBe(false);
});

test('an old request replayed later is rejected', async () => {
  const order = await placeOrder();

  expect((await send(payment(order), { t: nowSeconds() - 301 })).statusCode).toBe(401);
  expect((await send(payment(order), { t: nowSeconds() + 310 })).statusCode).toBe(401);
  expect(await isPaid(order.id)).toBe(false);
  expect((await send(payment(order), { t: nowSeconds() - 200 })).statusCode).toBe(200);
});

test('the same event sent 10 times at once is processed once', async () => {
  const order = await placeOrder();
  const event = payment(order);
  const responses = await Promise.all(Array.from({ length: 10 }, () => send(event)));

  expect(responses.every((r) => r.statusCode === 200)).toBe(true);
  expect(responses.filter((r) => r.json().status === 'processed')).toHaveLength(1);
  const { rows } = await pool.query(
    'SELECT count(*)::int AS saved FROM payment_events WHERE order_id = $1',
    [order.id],
  );
  expect(rows[0].saved).toBe(1);
});

test('two copies of an event that overlap are processed once', async () => {
  const order = await placeOrder();
  const event = payment(order);

  // Hold the order, so both copies are certainly in progress together.
  const other = await pool.connect();
  await other.query('BEGIN');
  await other.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [order.id]);
  const sending = Promise.all([send(event), send(event)]);
  await sleep(100);
  await other.query('COMMIT');
  other.release();

  const statuses = (await sending).map((r) => r.json().status);
  expect(statuses.sort()).toEqual(['duplicate', 'processed']);
});

test('a wrong amount does not pay for the order, and a corrected event still can', async () => {
  const order = await placeOrder();
  const id = randomUUID();

  const wrong = await send(payment({ ...order, total: 1 }, id));
  expect(wrong.json().error.code).toBe('AMOUNT_MISMATCH');
  expect(await isPaid(order.id)).toBe(false);

  expect((await send(payment(order, id))).json().status).toBe('processed');
  expect(await isPaid(order.id)).toBe(true);
});

test('signed but unusable events get a clear answer', async () => {
  const unknownOrder = await send(payment({ id: randomUUID(), total: 5 }));
  const otherType = await send({ id: 'evt', type: 'payment.refunded', data: {} });
  const missingData = await send({ id: 'evt', type: 'payment.succeeded', data: {} });

  expect(unknownOrder.statusCode).toBe(404);
  expect(otherType.json().status).toBe('ignored');
  expect(missingData.json().error.code).toBe('VALIDATION_ERROR');
});

test('the signature covers the exact bytes, not the parsed JSON', async () => {
  const order = await placeOrder();
  const spaced = JSON.stringify(payment(order), null, 4);

  expect((await send(spaced)).statusCode).toBe(200);
});
