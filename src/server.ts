import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createPool } from './db.ts';
import { startWorker } from './dispatch/worker.ts';
import { migrate } from './migrate.ts';

const config = loadConfig();
const pool = createPool(config.databaseUrl);
const app = await buildApp(config, pool, { logger: true });

const applied = await migrate(pool);
app.log.info({ applied }, 'database is up to date');

const stopWorker = startWorker(pool, (error) => app.log.error(error, 'dispatch failed'));
app.addHook('onClose', async () => {
  await stopWorker();
  await pool.end();
});

// Hosting platforms stop a server with SIGTERM. Finish open requests first.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}

// 0.0.0.0 accepts connections from outside the container.
await app.listen({ port: config.port, host: '0.0.0.0' });
