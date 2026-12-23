import { createPool } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { testDatabaseUrl } from './helpers.ts';

// Runs once before all tests: a fresh, empty test database every time.
export default async function setup() {
  const url = new URL(testDatabaseUrl);
  const name = url.pathname.slice(1);
  // This drops the database, so refuse anything that isn't clearly for tests.
  if (!/^\w+_test$/.test(name)) throw new Error(`Test database must end in _test, got "${name}"`);

  url.pathname = '/postgres';
  const admin = createPool(url.href);
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const pool = createPool(testDatabaseUrl);
  await migrate(pool);
  await pool.end();
}
