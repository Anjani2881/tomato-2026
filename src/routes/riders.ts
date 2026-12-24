import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { requireRole } from '../auth.ts';
import { acceptOffer, listOffers } from '../dispatch/offers.ts';
import { AppError } from '../errors.ts';
import { saveLocation } from '../riders/locations.ts';
import { bearerAuth, errorResponses, type Point, pointSchema } from '../schemas.ts';
import { orderSchema } from './orders.ts';

const riderIdParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', format: 'uuid' } },
} as const;

// A rider may only act as themselves, so the id in the URL must be their own.
async function requireSelf(request: FastifyRequest) {
  if ((request.params as { id: string }).id.toLowerCase() !== request.user.id) {
    throw new AppError(403, 'FORBIDDEN', 'You can only do this for yourself');
  }
}

export async function riderRoutes(app: FastifyInstance, { pool }: { pool: pg.Pool }) {
  app.addHook('onRequest', requireRole('rider'));
  app.addHook('preHandler', requireSelf);

  app.post<{ Params: { id: string }; Body: Point }>(
    '/api/riders/:id/location',
    {
      schema: {
        tags: ['riders'],
        summary: 'Send the current position of a rider',
        description: 'Send this every 5 seconds. A rider who is silent for 60 seconds is offline.',
        security: bearerAuth,
        params: riderIdParams,
        body: pointSchema,
        response: {
          200: { type: 'object', properties: { received: { type: 'boolean' } } },
          ...errorResponses(400, 401, 403, 404),
        },
      },
    },
    async (request) => {
      await saveLocation(pool, request.params.id, request.body);
      return { received: true };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/riders/:id/offers',
    {
      schema: {
        tags: ['riders'],
        summary: 'List the offers a rider can accept now',
        security: bearerAuth,
        params: riderIdParams,
        response: {
          200: {
            type: 'object',
            properties: {
              offers: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { offer_id: { type: 'string' }, order_id: { type: 'string' } },
                },
              },
            },
          },
          ...errorResponses(400, 401, 403),
        },
      },
    },
    async (request) => ({ offers: await listOffers(pool, request.params.id) }),
  );

  app.post<{ Params: { id: string; offerId: string } }>(
    '/api/riders/:id/offers/:offerId/accept',
    {
      schema: {
        tags: ['riders'],
        summary: 'Accept an offer',
        description:
          'An offer is open for 30 seconds, then the order goes to the next rider. ' +
          'Accepting too late gives 409. Accepting the same offer twice is safe.',
        security: bearerAuth,
        params: {
          type: 'object',
          required: ['id', 'offerId'],
          properties: { ...riderIdParams.properties, offerId: { type: 'string', format: 'uuid' } },
        },
        response: { 200: orderSchema, ...errorResponses(400, 401, 403, 404, 409) },
      },
    },
    (request) => acceptOffer(pool, request.params.id, request.params.offerId),
  );
}
