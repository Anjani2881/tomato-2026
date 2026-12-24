import jwt from '@fastify/jwt';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyServerOptions } from 'fastify';
import type pg from 'pg';
import type { Config } from './config.ts';
import { registerErrorHandlers } from './errors.ts';
import { authRoutes } from './routes/auth.ts';
import { evalRoutes } from './routes/eval.ts';
import { orderRoutes } from './routes/orders.ts';
import { paymentRoutes } from './routes/payments.ts';
import { riderRoutes } from './routes/riders.ts';

// Builds the app without opening a port, so tests can call it directly.
export async function buildApp(config: Config, pool: pg.Pool, options: FastifyServerOptions = {}) {
  const app = Fastify(options);
  registerErrorHandlers(app);

  await app.register(jwt, {
    secret: config.jwtSecret,
    sign: { algorithm: 'HS256', expiresIn: '1d' },
    verify: { algorithms: ['HS256'] },
  });

  // Must be registered before the routes, so it can collect their schemas.
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Tomato Live API',
        description: 'Order dispatch and live tracking',
        version: '0.1.0',
      },
      components: {
        securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  app.get('/', { schema: { hide: true } }, (_request, reply) => reply.redirect('/docs'));

  app.get(
    '/health',
    {
      schema: {
        summary: 'Check that the server and database are running',
        response: {
          200: {
            type: 'object',
            properties: { status: { type: 'string' } },
            required: ['status'],
          },
        },
      },
    },
    async () => {
      await pool.query('SELECT 1');
      return { status: 'ok' };
    },
  );

  await app.register(authRoutes, { pool });
  await app.register(orderRoutes, { pool });
  await app.register(paymentRoutes, { pool, webhookSecret: config.paymentWebhookSecret });
  await app.register(riderRoutes, { pool });
  if (config.evalEnabled) await app.register(evalRoutes, { pool });

  return app;
}
