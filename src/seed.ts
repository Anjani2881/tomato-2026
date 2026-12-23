// Creates one login per role for demos: npm run seed
// Running it again resets their passwords to DEMO_PASSWORD.
import { hashPassword } from './auth.ts';
import { loadConfig } from './config.ts';
import { createPool } from './db.ts';
import { migrate } from './migrate.ts';

const password = process.env.DEMO_PASSWORD ?? '';
if (password.length < 8) throw new Error('Set DEMO_PASSWORD to at least 8 characters');

const pool = createPool(loadConfig().databaseUrl);
try {
  await migrate(pool);
  for (const role of ['customer', 'restaurant', 'rider', 'admin']) {
    const email = `${role}@tomato.example`;
    await pool.query(
      `INSERT INTO users (email, password_hash, name, role, capacity, location)
       VALUES ($1, $2, $3, $4, $5, ST_MakePoint(77.5946, 12.9716)::geography)
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [email, await hashPassword(password), `Demo ${role}`, role, role === 'rider' ? 2 : null],
    );
    console.log(`${role}: ${email}`);
  }
} finally {
  await pool.end();
}
