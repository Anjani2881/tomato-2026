import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createPool } from './db.ts';
import { startWorker } from './dispatch/worker.ts';
import { keepAwake } from './keep-awake.ts';
import { migrate } from './migrate.ts';

const config = loadConfig();
const pool = createPool(config.databaseUrl);
const app = await buildApp(config, pool, { logger: true });

const applied = await migrate(pool);
app.log.info({ applied }, 'database is up to date');

const stopWorker = startWorker(pool, (error) => app.log.error(error, 'dispatch failed'));
// Render sets this to the public address of the server. It is not set locally.
const publicUrl = process.env.RENDER_EXTERNAL_URL;
const stopKeepAwake =
  publicUrl && keepAwake(publicUrl, (error) => app.log.warn(error, 'keep-awake call failed'));
app.addHook('onClose', async () => {
  if (stopKeepAwake) stopKeepAwake();
  await stopWorker();
  await pool.end();
});

// Hosting platforms stop a server with SIGTERM. Finish open requests first.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}

// 0.0.0.0 accepts connections from outside the container.
await app.listen({ port: config.port, host: '0.0.0.0' });
