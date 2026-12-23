import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, bearer, createActors, near, startApp } from './helpers.ts';

let app: App;

beforeAll(async () => {
  ({ app } = await startApp());
});
afterAll(() => app.close());

const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
const newUser = (extra: object = {}) => ({
  email: `${randomUUID()}@example.com`,
  password: 'correct horse',
  name: 'Asha',
  role: 'customer',
  ...extra,
});

test('a new user can register, log in and use the token', async () => {
  const user = newUser();
  const registered = await post('/api/auth/register', user);
  expect(registered.statusCode).toBe(201);

  // Emails are not case sensitive.
  const login = await post('/api/auth/login', {
    email: user.email.toUpperCase(),
    password: user.password,
  });
  expect(login.statusCode).toBe(200);

  const me = await app.inject({ url: '/api/auth/me', headers: bearer(login.json()) });
  expect(me.json()).toEqual({ id: registered.json().id, role: 'customer' });
});

test('wrong password and unknown email give the same answer', async () => {
  const user = newUser();
  await post('/api/auth/register', user);

  const wrongPassword = await post('/api/auth/login', { email: user.email, password: 'nope' });
  const unknownEmail = await post('/api/auth/login', {
    email: 'nobody@example.com',
    password: 'nope',
  });

  expect(wrongPassword.statusCode).toBe(401);
  expect(unknownEmail.statusCode).toBe(401);
  expect(unknownEmail.json()).toEqual(wrongPassword.json());
});

test('an email can only be registered once', async () => {
  const user = newUser();
  await post('/api/auth/register', user);
  expect((await post('/api/auth/register', user)).statusCode).toBe(409);
});

test('nobody can register as an admin', async () => {
  const response = await post('/api/auth/register', newUser({ role: 'admin' }));
  expect(response.statusCode).toBe(400);
});

test('a restaurant must have a location', async () => {
  const without = await post('/api/auth/register', newUser({ role: 'restaurant' }));
  const withLocation = await post(
    '/api/auth/register',
    newUser({ role: 'restaurant', location: near }),
  );

  expect(without.json().error.code).toBe('LOCATION_REQUIRED');
  expect(withLocation.statusCode).toBe(201);
});

test('forged and expired tokens are rejected', async () => {
  const { app: other } = await startApp({ jwtSecret: 'a-different-secret-a-different-secret' });
  const user = { id: randomUUID(), role: 'customer' } as const;
  const tokens = [
    other.jwt.sign(user),
    app.jwt.sign({ ...user, iat: Math.floor(Date.now() / 1000) - 172_800 } as typeof user),
    // "alg": "none" is the classic way to fake a token without a secret.
    `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(user)).toString('base64url')}.`,
  ];
  await other.close();

  for (const token of tokens) {
    const response = await app.inject({ url: '/api/auth/me', headers: bearer({ token }) });
    expect(response.statusCode).toBe(401);
  }
});

test('the test hook creates the requested actors with working tokens', async () => {
  const actors = await createActors(app, {
    riders: 3,
    restaurants: 2,
    customers: 1,
    rider_capacity: 4,
  });

  expect(actors.riders).toHaveLength(3);
  expect(actors.riders.every((rider) => rider.capacity === 4)).toBe(true);
  expect(actors.restaurants).toHaveLength(2);
  expect(Object.keys(actors.customers[0]!).sort()).toEqual(['id', 'token']);

  const me = await app.inject({ url: '/api/auth/me', headers: bearer(actors.riders[0]!) });
  expect(me.json()).toEqual({ id: actors.riders[0]!.id, role: 'rider' });
});

test('the test hook does not exist unless it is enabled', async () => {
  const { app: production } = await startApp({ evalEnabled: false });
  const response = await production.inject({
    method: 'POST',
    url: '/api/eval/actors',
    payload: { near, riders: 1 },
  });
  await production.close();

  expect(response.statusCode).toBe(404);
});
