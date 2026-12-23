import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, startApp } from './helpers.ts';

let app: App;

beforeAll(async () => {
  ({ app } = await startApp());
});
afterAll(() => app.close());

test('GET /health says the server and database are running', async () => {
  const response = await app.inject({ url: '/health' });

  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ status: 'ok' });
});

test('GET /docs serves the API docs and lists the routes', async () => {
  const page = await app.inject({ url: '/docs' });
  const spec = await app.inject({ url: '/docs/json' });

  expect(page.statusCode).toBe(200);
  expect(spec.json().paths).toHaveProperty('/api/auth/login');
});

test('every kind of error has the same shape', async () => {
  const responses = await Promise.all([
    app.inject({ url: '/nothing-here' }),
    app.inject({ url: '/api/auth/me' }),
    app.inject({ method: 'POST', url: '/api/auth/login', payload: {} }),
    app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{broken',
    }),
  ]);

  expect(responses.map((r) => [r.statusCode, r.json().error.code])).toEqual([
    [404, 'NOT_FOUND'],
    [401, 'UNAUTHORIZED'],
    [400, 'VALIDATION_ERROR'],
    [400, 'BAD_REQUEST'],
  ]);
  for (const response of responses) {
    expect(response.json().error.message).toEqual(expect.any(String));
  }
});

test('an unexpected failure does not leak details', async () => {
  const { app: broken, pool } = await startApp();
  pool.query = () => Promise.reject(new Error('password is hunter2')) as never;

  const response = await broken.inject({ url: '/health' });
  await broken.close();

  expect(response.statusCode).toBe(500);
  expect(response.json().error.code).toBe('INTERNAL_ERROR');
  expect(response.body).not.toContain('hunter2');
});
