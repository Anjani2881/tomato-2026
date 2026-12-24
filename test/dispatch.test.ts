import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type pg from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { dispatchNext, GIVE_UP_SECONDS } from '../src/dispatch/dispatch.ts';
import type { Offer } from '../src/dispatch/offers.ts';
import { startWorker } from '../src/dispatch/worker.ts';
import type { Point } from '../src/schemas.ts';
import { type Actor, type App, bearer, startApp } from './helpers.ts';

let app: App;
let pool: pg.Pool;
let customer: Actor;

beforeAll(async () => {
  ({ app, pool } = await startApp());
  customer = await addUser('customer');
});
afterAll(() => app.close());

// Every test gets its own town, too far from the others to share riders.
let towns = 0;
const newTown = (): Point => ({ lat: 20, lng: ++towns });
const north = (from: Point, metres: number): Point => ({ ...from, lat: from.lat + metres / 111_000 });

async function addUser(role: 'customer' | 'restaurant' | 'rider', at?: Point, capacity?: number) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO users (role, name, capacity, location)
     VALUES ($1, 'Test', $2, ST_MakePoint($3, $4)::geography) RETURNING id`,
    [role, capacity, at?.lng, at?.lat],
  );
  const id = rows[0]!.id;
  return { id, token: app.jwt.sign({ id, role }) };
}

const post = (url: string, as: Actor, payload: object = {}, headers = {}) =>
  app.inject({ method: 'POST', url, headers: { ...bearer(as), ...headers }, payload });

async function addRider(at: Point, capacity = 2) {
  const rider = await addUser('rider', undefined, capacity);
  await post(`/api/riders/${rider.id}/location`, rider, at);
  return rider;
}

// Takes an order all the way to READY, as a customer and restaurant would.
async function readyOrder(restaurant: Actor, dropoff: Point): Promise<string> {
  const items = [{ name: 'Idli', quantity: 1, price: 60 }];
  const body = { restaurant_id: restaurant.id, items, dropoff };
  const placed = await post('/api/orders', customer, body, { 'idempotency-key': randomUUID() });
  const { id } = placed.json();
  await pool.query('UPDATE orders SET paid_at = now() WHERE id = $1', [id]);
  await post(`/api/orders/${id}/status`, restaurant, { status: 'ACCEPTED' });
  const ready = await post(`/api/orders/${id}/status`, restaurant, { status: 'READY' });
  expect(ready.statusCode).toBe(200);
  return id;
}

async function offersOf(rider: Actor): Promise<Offer[]> {
  const url = `/api/riders/${rider.id}/offers`;
  return (await app.inject({ url, headers: bearer(rider) })).json().offers;
}

const accept = (rider: Actor, offerId: string) =>
  post(`/api/riders/${rider.id}/offers/${offerId}/accept`, rider);

// Runs every job that is due, with several workers at once.
async function runDueJobs(workers = 1) {
  const work = async () => {
    while (await dispatchNext(pool));
  };
  await Promise.all(Array.from({ length: workers }, work));
}

// Pretends 30 seconds passed for this order, instead of waiting for them.
async function timeOut(orderId: string) {
  await pool.query(`UPDATE offers SET expires_at = now() WHERE order_id = $1 AND status = 'PENDING'`, [orderId]);
  await makeDue(orderId);
}
const makeDue = (orderId: string) =>
  pool.query('UPDATE dispatch_jobs SET run_at = now() WHERE order_id = $1', [orderId]);

async function riderOf(orderId: string): Promise<string | null> {
  const { rows } = await pool.query('SELECT rider_id FROM orders WHERE id = $1', [orderId]);
  return rows[0].rider_id;
}

async function carrying(rider: Actor): Promise<number> {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS orders FROM orders WHERE rider_id = $1 AND status IN ('READY', 'PICKED_UP')`,
    [rider.id],
  );
  return rows[0].orders;
}

test('a ready order is offered to the nearest online rider, by the worker', async () => {
  const town = newTown();
  const restaurant = await addUser('restaurant', town);
  const silent = await addRider(north(town, 100));
  await pool.query(
    `UPDATE rider_locations SET updated_at = now() - interval '61 seconds' WHERE rider_id = $1`,
    [silent.id],
  );
  const second = await addRider(north(town, 2000));
  const nearest = await addRider(north(town, 1000));

  const order = await readyOrder(restaurant, town);
  expect(await offersOf(nearest)).toEqual([]); // The request itself does no dispatching.

  await runDueJobs();
  const offers = await offersOf(nearest);
  expect(offers).toEqual([{ offer_id: expect.any(String), order_id: order }]);
  expect(await offersOf(second)).toEqual([]);
  expect(await offersOf(silent)).toEqual([]);

  const accepted = await accept(nearest, offers[0]!.offer_id);
  expect(accepted.statusCode).toBe(200);
  expect(accepted.json()).toMatchObject({ id: order, status: 'READY', rider_id: nearest.id });
  expect(await offersOf(nearest)).toEqual([]);
});

test('an ignored offer moves to the next rider, and accepting it late fails', async () => {
  const town = newTown();
  const restaurant = await addUser('restaurant', town);
  const first = await addRider(north(town, 500));
  const second = await addRider(north(town, 1500));
  const order = await readyOrder(restaurant, town);
  await runDueJobs();
  const late = (await offersOf(first))[0]!;

  // Too late even before the worker has noticed.
  await timeOut(order);
  expect((await accept(first, late.offer_id)).json().error.code).toBe('OFFER_EXPIRED');

  await runDueJobs();
  expect(await offersOf(second)).toHaveLength(1);
  expect((await accept(first, late.offer_id)).json().error.code).toBe('OFFER_EXPIRED');

  // Everyone has had a turn, so it goes back to the nearest.
  await timeOut(order);
  await runDueJobs();
  expect(await offersOf(first)).toHaveLength(1);
});

test('an order waits for a rider when nobody is free', async () => {
  const town = newTown();
  const restaurant = await addUser('restaurant', town);
  await addRider(north(town, 6000)); // Outside the 5 km radius.
  const order = await readyOrder(restaurant, town);
  await runDueJobs();

  const rider = await addRider(town);
  await makeDue(order);
  await runDueJobs();
  expect(await offersOf(rider)).toHaveLength(1);
});

test('an order nobody takes for too long is dropped from the queue', async () => {
  const town = newTown();
  const order = await readyOrder(await addUser('restaurant', town), town);
  await pool.query(
    'UPDATE dispatch_jobs SET created_at = now() - make_interval(secs => $2) WHERE order_id = $1',
    [order, GIVE_UP_SECONDS + 1],
  );
  await runDueJobs();

  const jobs = await pool.query('SELECT 1 FROM dispatch_jobs WHERE order_id = $1', [order]);
  expect(jobs.rowCount).toBe(0);
});

test('riders can only see and accept their own offers', async () => {
  const town = newTown();
  const rider = await addRider(town);
  const other = await addRider(north(town, 3000));
  await readyOrder(await addUser('restaurant', town), town);
  await runDueJobs();
  const offer = (await offersOf(rider))[0]!;

  expect((await accept(other, offer.offer_id)).statusCode).toBe(404);
  expect((await post(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, other)).statusCode).toBe(403);
  const peek = await app.inject({ url: `/api/riders/${rider.id}/offers`, headers: bearer(other) });
  expect(peek.statusCode).toBe(403);
  expect((await accept(rider, offer.offer_id)).statusCode).toBe(200);
});

test('race: a rider accepting the same offer 10 times at once gets the order once', async () => {
  const town = newTown();
  const rider = await addRider(town, 1);
  await readyOrder(await addUser('restaurant', town), town);
  await runDueJobs();
  const offer = (await offersOf(rider))[0]!;

  const responses = await Promise.all(
    Array.from({ length: 10 }, () => accept(rider, offer.offer_id)),
  );
  expect(responses.map((r) => r.statusCode)).toEqual(Array(10).fill(200));
  expect(await carrying(rider)).toBe(1);
});

test('race: many workers never offer a rider more than they can carry', async () => {
  const town = newTown();
  const restaurant = await addUser('restaurant', town);
  const riders = [await addRider(town, 2), await addRider(north(town, 100), 2)];
  await Promise.all(Array.from({ length: 12 }, () => readyOrder(restaurant, town)));
  await runDueJobs(8);

  const offers = await Promise.all(riders.map(offersOf));
  expect(offers.map((list) => list.length)).toEqual([2, 2]);
  expect(new Set(offers.flat().map((offer) => offer.order_id)).size).toBe(4);
});

test('race: a worker that had to wait for a rider sees that they are now full', async () => {
  const town = newTown();
  const restaurant = await addUser('restaurant', town);
  const rider = await addRider(town, 1);
  const [one, two] = [await readyOrder(restaurant, town), await readyOrder(restaurant, town)];
  await pool.query(`UPDATE dispatch_jobs SET run_at = now() + interval '1 hour' WHERE order_id = $1`, [one]);

  // Act as another worker that is halfway through offering order one to this rider.
  const worker = await pool.connect();
  await worker.query('BEGIN');
  await worker.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [rider.id]);
  const dispatching = runDueJobs(); // Picks the same rider for order two, then waits.
  await sleep(100);
  await worker.query(
    `INSERT INTO offers (order_id, rider_id, expires_at) VALUES ($1, $2, now() + interval '30 seconds')`,
    [one, rider.id],
  );
  await worker.query('COMMIT');
  worker.release();
  await dispatching;

  expect((await offersOf(rider)).map((offer) => offer.order_id)).toEqual([one]);
  expect(await riderOf(two)).toBeNull();
});

test('race: accepting 6 offers at once never goes over capacity', async () => {
  const town = newTown();
  const restaurant = await addUser('restaurant', town);
  const rider = await addUser('rider', undefined, 2);
  // The worker would never make this many offers, so add them by hand.
  const offers: string[] = [];
  for (let i = 0; i < 6; i++) {
    const { rows } = await pool.query(
      `INSERT INTO offers (order_id, rider_id, expires_at)
       VALUES ($1, $2, now() + interval '30 seconds') RETURNING id`,
      [await readyOrder(restaurant, town), rider.id],
    );
    offers.push(rows[0].id);
  }

  const responses = await Promise.all(offers.map((id) => accept(rider, id)));
  expect(responses.filter((r) => r.statusCode === 200)).toHaveLength(2);
  expect(responses.filter((r) => r.json().error?.code === 'RIDER_FULL')).toHaveLength(4);
  expect(await carrying(rider)).toBe(2);
});

test('race: an accept that had to wait sees that the offer has moved on', async () => {
  const town = newTown();
  const rider = await addRider(town);
  const order = await readyOrder(await addUser('restaurant', town), town);
  await runDueJobs();
  const offer = (await offersOf(rider))[0]!;

  // Act as a worker that is halfway through timing out this offer.
  const worker = await pool.connect();
  await worker.query('BEGIN');
  await worker.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [order]);
  const accepting = Promise.resolve(accept(rider, offer.offer_id));
  await sleep(100);
  await worker.query(`UPDATE offers SET status = 'EXPIRED' WHERE id = $1`, [offer.offer_id]);
  await worker.query('COMMIT');
  worker.release();

  expect((await accepting).json().error?.code).toBe('OFFER_EXPIRED');
  expect(await riderOf(order)).toBeNull();
});

test('race: when accept and timeout happen together, exactly one wins', async () => {
  const town = newTown();
  const restaurant = await addUser('restaurant', town);
  const first = await addRider(town, 100);
  const second = await addRider(north(town, 1000), 100);

  for (let i = 0; i < 20; i++) {
    const order = await readyOrder(restaurant, town);
    await runDueJobs();
    const offer = (await offersOf(first)).find((o) => o.order_id === order)!;
    // The offer ends in 3 milliseconds, while accept and the workers are running.
    const deadline = new Date(Date.now() + 3);
    await pool.query('UPDATE offers SET expires_at = $2 WHERE id = $1', [offer.offer_id, deadline]);
    await pool.query('UPDATE dispatch_jobs SET run_at = $2 WHERE order_id = $1', [order, deadline]);
    const [accepted] = await Promise.all([accept(first, offer.offer_id), runDueJobs(3)]);
    await sleep(10); // The deadline has passed by now, so the job is certainly due.
    await runDueJobs();

    const won = accepted.statusCode === 200;
    const passedOn = (await offersOf(second)).some((o) => o.order_id === order);
    expect(await riderOf(order)).toBe(won ? first.id : null);
    expect(passedOn).toBe(!won);
  }
});

test('race: 60 orders and 20 riders with the real worker', { timeout: 30_000 }, async () => {
  const town = newTown();
  const restaurant = await addUser('restaurant', town);
  const riders = await Promise.all(
    Array.from({ length: 20 }, (_, i) => addRider(north(town, i * 100))),
  );
  const orders = await Promise.all(Array.from({ length: 60 }, () => readyOrder(restaurant, town)));

  const errors: unknown[] = [];
  const stop = startWorker(pool, (error) => errors.push(error));
  let delivered = 0;
  let mostCarried = 0;
  const deadline = Date.now() + 25_000;
  await Promise.all(
    riders.map(async (rider) => {
      while (delivered < orders.length && Date.now() < deadline) {
        const offers = await offersOf(rider);
        // Send every accept twice at once, like an impatient rider.
        await Promise.all([...offers, ...offers].map((offer) => accept(rider, offer.offer_id)));
        mostCarried = Math.max(mostCarried, await carrying(rider));
        for (const { order_id } of offers) {
          if ((await riderOf(order_id)) !== rider.id) continue;
          await post(`/api/orders/${order_id}/status`, rider, { status: 'PICKED_UP' });
          const done = await post(`/api/orders/${order_id}/status`, rider, { status: 'DELIVERED' });
          if (done.statusCode === 200) delivered++;
        }
        await sleep(20);
      }
    }),
  );
  await stop();

  expect(errors).toEqual([]);
  expect(delivered).toBe(60);
  expect(mostCarried).toBeLessThanOrEqual(2);
  const { rows } = await pool.query(
    `SELECT count(*)::int AS accepted, count(DISTINCT order_id)::int AS orders
     FROM offers WHERE order_id = ANY($1) AND status = 'ACCEPTED'`,
    [orders],
  );
  expect(rows[0]).toEqual({ accepted: 60, orders: 60 });
});
