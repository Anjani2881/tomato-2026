import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { requireRole } from '../auth.ts';
import { ORDER_STATUSES, type OrderStatus } from '../orders/state.ts';
import { changeStatus, createOrder, getOrder, type NewOrder } from '../orders/store.ts';
import { bearerAuth, errorResponses, pointSchema } from '../schemas.ts';

const itemsSchema = {
  type: 'array',
  minItems: 1,
  maxItems: 100,
  items: {
    type: 'object',
    required: ['name', 'quantity', 'price'],
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 200 },
      quantity: { type: 'integer', minimum: 1, maximum: 100 },
      price: { type: 'number', minimum: 0.01, maximum: 100000 },
    },
  },
} as const;

export const orderSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    status: { type: 'string', enum: ORDER_STATUSES },
    total: { type: 'number' },
    paid: { type: 'boolean' },
    items: itemsSchema,
    customer_id: { type: 'string' },
    restaurant_id: { type: 'string' },
    rider_id: { type: 'string', nullable: true },
    dropoff: pointSchema,
    created_at: { type: 'string', format: 'date-time' },
    updated_at: { type: 'string', format: 'date-time' },
  },
} as const;

const orderIdParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', format: 'uuid' } },
} as const;

export async function orderRoutes(app: FastifyInstance, { pool }: { pool: pg.Pool }) {
  app.post<{ Body: NewOrder; Headers: { 'idempotency-key': string } }>(
    '/api/orders',
    {
      onRequest: requireRole('customer'),
      schema: {
        tags: ['orders'],
        summary: 'Place an order',
        description:
          'Send the same Idempotency-Key when retrying: you get the first order back (200) ' +
          'instead of a second one. Without a dropoff, your saved address is used.',
        security: bearerAuth,
        headers: {
          type: 'object',
          required: ['idempotency-key'],
          properties: { 'idempotency-key': { type: 'string', minLength: 1, maxLength: 200 } },
        },
        body: {
          type: 'object',
          required: ['restaurant_id', 'items'],
          properties: {
            restaurant_id: { type: 'string', format: 'uuid' },
            items: itemsSchema,
            dropoff: pointSchema,
          },
        },
        response: { 200: orderSchema, 201: orderSchema, ...errorResponses(400, 401, 403, 404, 409) },
      },
    },
    async (request, reply) => {
      const key = request.headers['idempotency-key'];
      const { order, created } = await createOrder(pool, request.user.id, key, request.body);
      reply.code(created ? 201 : 200);
      return order;
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/orders/:id',
    {
      onRequest: requireRole(),
      schema: {
        tags: ['orders'],
        summary: 'Get an order',
        security: bearerAuth,
        params: orderIdParams,
        response: { 200: orderSchema, ...errorResponses(400, 401, 403, 404) },
      },
    },
    (request) => getOrder(pool, request.params.id, request.user),
  );

  app.post<{ Params: { id: string }; Body: { status: OrderStatus } }>(
    '/api/orders/:id/status',
    {
      onRequest: requireRole(),
      schema: {
        tags: ['orders'],
        summary: 'Move an order to its next status',
        description:
          'PLACED → ACCEPTED → READY (restaurant) → PICKED_UP → DELIVERED (assigned rider). ' +
          'An order must be paid for before it can be ACCEPTED. ' +
          'The customer or restaurant can cancel until the food is READY.',
        security: bearerAuth,
        params: orderIdParams,
        body: {
          type: 'object',
          required: ['status'],
          properties: { status: { type: 'string', enum: ORDER_STATUSES } },
        },
        response: { 200: orderSchema, ...errorResponses(400, 401, 403, 404, 409) },
      },
    },
    (request) => changeStatus(pool, request.params.id, request.body.status, request.user),
  );
}
