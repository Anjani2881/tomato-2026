import { buildApp } from './app.ts';
import { config } from './config.ts';

const app = await buildApp({ logger: true });

// Hosting platforms stop a server with SIGTERM. Finish open requests first.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}

// 0.0.0.0 accepts connections from outside the container.
await app.listen({ port: config.port, host: '0.0.0.0' });
