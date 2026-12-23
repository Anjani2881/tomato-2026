import { readdir, readFile } from 'node:fs/promises';
import type pg from 'pg';
import { inTransaction } from './db.ts';

const folder = new URL('../migrations/', import.meta.url);

// Runs each new .sql file once, in name order. Returns the files it ran.
export async function migrate(pool: pg.Pool): Promise<string[]> {
  const files = (await readdir(folder)).filter((name) => name.endsWith('.sql')).sort();

  return inTransaction(pool, async (client) => {
    // If two servers start together, the second waits here until the first is done.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('tomato-migrations'))`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    await client.query('ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY');

    const { rows } = await client.query<{ name: string }>('SELECT name FROM schema_migrations');
    const applied = new Set(rows.map((row) => row.name));
    const pending = files.filter((name) => !applied.has(name));

    for (const name of pending) {
      await client.query(await readFile(new URL(name, folder), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    }
    return pending;
  });
}
