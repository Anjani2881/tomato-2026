import { buildApp } from '../src/app.ts';
import type { Config } from '../src/config.ts';
import { createPool } from '../src/db.ts';

export const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgres://tomato:tomato@localhost:54329/tomato_test';

export const near = { lat: 12.9716, lng: 77.5946 };

export const testConfig: Config = {
  port: 0,
  databaseUrl: testDatabaseUrl,
  jwtSecret: 'only-used-in-tests-only-used-in-tests',
  paymentWebhookSecret: 'whsec_only_used_in_tests',
  evalEnabled: true,
};

export async function startApp(overrides: Partial<Config> = {}) {
  const pool = createPool(testDatabaseUrl);
  const app = await buildApp({ ...testConfig, ...overrides }, pool);
  app.addHook('onClose', () => pool.end());
  return { app, pool };
}

export type App = Awaited<ReturnType<typeof startApp>>['app'];

export interface Actor {
  id: string;
  token: string;
  capacity?: number;
}

export function bearer(actor: { token: string }) {
  return { authorization: `Bearer ${actor.token}` };
}

export async function createActors(
  app: App,
  counts: { riders?: number; restaurants?: number; customers?: number; rider_capacity?: number },
): Promise<{ riders: Actor[]; restaurants: Actor[]; customers: Actor[] }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/eval/actors',
    payload: { near, ...counts },
  });
  if (response.statusCode !== 200) throw new Error(response.body);
  return response.json();
}
