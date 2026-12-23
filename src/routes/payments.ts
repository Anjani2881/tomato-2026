import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { AppError } from '../errors.ts';
import { isValidSignature } from '../payments/signature.ts';
import { recordPayment } from '../payments/store.ts';
import { errorResponses } from '../schemas.ts';

interface PaymentEvent {
  id: string;
  type: string;
  data: { order_id?: string; amount?: number };
}

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

export async function paymentRoutes(
  app: FastifyInstance,
  { pool, webhookSecret }: { pool: pg.Pool; webhookSecret: string },
) {
  // The signature covers the exact bytes sent, so keep them before parsing.
  // This only affects routes in this file.
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (request, body, done) => {
    request.rawBody = body as Buffer;
    parseJson(request, body.toString('utf8'), done);
  });

  app.post<{ Body: PaymentEvent; Headers: { 'x-signature'?: string } }>(
    '/api/payments/webhook',
    {
      // Runs before validation, so a forged request learns nothing about the format.
      preValidation: async (request) => {
        const rawBody = request.rawBody ?? Buffer.alloc(0);
        if (!isValidSignature(request.headers['x-signature'], rawBody, webhookSecret)) {
          throw new AppError(401, 'INVALID_SIGNATURE', 'Signature is missing, wrong or too old');
        }
      },
      schema: {
        tags: ['payments'],
        summary: 'Receive events from the payment provider',
        description:
          'Needs the header `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. ' +
          'Signatures older than 5 minutes are refused. Repeating an event is safe and changes nothing.',
        body: {
          type: 'object',
          required: ['id', 'type', 'data'],
          properties: {
            id: { type: 'string', minLength: 1, maxLength: 200 },
            type: { type: 'string' },
            data: {
              type: 'object',
              properties: {
                order_id: { type: 'string', format: 'uuid' },
                amount: { type: 'number', minimum: 0, maximum: 1e9 },
              },
            },
          },
          // Other event types may have any data, but a payment needs both fields.
          if: { properties: { type: { const: 'payment.succeeded' } } },
          then: { properties: { data: { type: 'object', required: ['order_id', 'amount'] } } },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              received: { type: 'boolean' },
              status: { type: 'string', enum: ['processed', 'duplicate', 'ignored'] },
            },
          },
          ...errorResponses(400, 401, 404, 422),
        },
      },
    },
    async (request) => {
      const { id, type, data } = request.body;
      // Say OK to events we don't use, or the provider would keep resending them.
      if (type !== 'payment.succeeded') return { received: true, status: 'ignored' };

      const isNew = await recordPayment(pool, {
        eventId: id,
        orderId: data.order_id!,
        amount: data.amount!,
      });
      return { received: true, status: isNew ? 'processed' : 'duplicate' };
    },
  );
}
