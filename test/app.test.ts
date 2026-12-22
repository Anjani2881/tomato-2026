import { afterAll, beforeAll, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';

let app: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await app.close();
});

test('GET /health says the server is running', async () => {
  const response = await app.inject({ url: '/health' });

  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ status: 'ok' });
});

test('GET /docs serves the API docs and lists the routes', async () => {
  const page = await app.inject({ url: '/docs' });
  const spec = await app.inject({ url: '/docs/json' });

  expect(page.statusCode).toBe(200);
  expect(spec.json().paths).toHaveProperty('/health');
});
