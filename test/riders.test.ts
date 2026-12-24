import type pg from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type Actor, type App, bearer, createActors, near, startApp } from './helpers.ts';

let app: App;
let pool: pg.Pool;
let rider: Actor;
let otherRider: Actor;
let customer: Actor;

beforeAll(async () => {
  ({ app, pool } = await startApp());
  const actors = await createActors(app, { riders: 2, customers: 1 });
  [rider, otherRider] = actors.riders as [Actor, Actor];
  customer = actors.customers[0]!;
});
afterAll(() => app.close());

function ping(body: object, as = rider, id = as.id) {
  return app.inject({
    method: 'POST',
    url: `/api/riders/${id}/location`,
    headers: bearer(as),
    payload: body,
  });
}

test('many pings keep one row, with the last position', async () => {
  for (const lat of [12.9, 12.91, 12.92]) {
    expect((await ping({ lat, lng: 77.6 })).statusCode).toBe(200);
  }

  const { rows } = await pool.query(
    `SELECT ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lng,
            updated_at > now() - interval '5 seconds' AS fresh
     FROM rider_locations WHERE rider_id = $1`,
    [rider.id],
  );
  expect(rows).toEqual([{ lat: 12.92, lng: 77.6, fresh: true }]);
});

test('parallel first pings from one rider all succeed', async () => {
  const responses = await Promise.all(Array.from({ length: 10 }, () => ping(near, otherRider)));
  expect(responses.map((r) => r.statusCode)).toEqual(Array(10).fill(200));
});

test('only the rider can send their position', async () => {
  expect((await ping(near, otherRider, rider.id)).statusCode).toBe(403);
  expect((await ping(near, customer)).statusCode).toBe(403);
  expect((await app.inject({ method: 'POST', url: `/api/riders/${rider.id}/location` })).statusCode).toBe(401);
});

test('positions that are not on Earth are rejected', async () => {
  expect((await ping({ lat: 91, lng: 0 })).statusCode).toBe(400);
  expect((await ping({ lat: 0, lng: -181 })).statusCode).toBe(400);
  expect((await ping({ lat: 12.9 })).statusCode).toBe(400);
  expect((await ping(near, rider, 'abc')).statusCode).toBe(400);
});
