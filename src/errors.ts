import type { FastifyInstance } from 'fastify';

// Every error leaves the API as { "error": { "code", "message", "details"? } }.
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const codeByStatus: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
};

// Postgres cannot store the null character, and says so with these codes.
const badTextCodes = ['22021', '22P05'];

interface HttpError extends Error {
  code?: string;
  statusCode?: number;
  validation?: { instancePath: string; message?: string }[];
  validationContext?: string;
}

export function registerErrorHandlers(app: FastifyInstance) {
  app.setErrorHandler((error: HttpError, request, reply) => {
    if (error instanceof AppError) {
      const { code, message } = error;
      return reply.code(error.statusCode).send({ error: { code, message } });
    }

    if (error.validation) {
      const details = error.validation.map((issue) => ({
        field: `${error.validationContext ?? 'body'}${issue.instancePath.replaceAll('/', '.')}`,
        message: issue.message ?? 'is invalid',
      }));
      return reply
        .code(400)
        .send({ error: { code: 'VALIDATION_ERROR', message: 'Request is not valid', details } });
    }

    if (badTextCodes.includes(error.code ?? '')) {
      return reply
        .code(400)
        .send({ error: { code: 'BAD_REQUEST', message: 'Text contains a null character' } });
    }

    const status = error.statusCode ?? 500;
    if (status >= 400 && status < 500) {
      const code = codeByStatus[status] ?? 'BAD_REQUEST';
      return reply.code(status).send({ error: { code, message: error.message } });
    }

    // Never show internal details to the caller. Log them instead.
    request.log.error(error);
    return reply
      .code(500)
      .send({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
  });

  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send({
      error: { code: 'NOT_FOUND', message: `${request.method} ${request.url} does not exist` },
    }),
  );
}
