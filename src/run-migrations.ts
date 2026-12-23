// Applies new database migrations: npm run migrate
import { createPool } from './db.ts';
import { migrate } from './migrate.ts';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is not set. See .env.example');

// Show which database this is, but never the password.
console.log(`Database: ${new URL(databaseUrl).host}`);

const pool = createPool(databaseUrl);
try {
  const applied = await migrate(pool);
  for (const name of applied) console.log(`Applied ${name}`);
  if (applied.length === 0) console.log('Already up to date');
} finally {
  await pool.end();
}
