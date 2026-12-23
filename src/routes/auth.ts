import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { hashPassword, requireRole, type Role, verifyPassword } from '../auth.ts';
import { AppError } from '../errors.ts';
import { bearerAuth, errorResponses, type Point, pointSchema } from '../schemas.ts';

const DEFAULT_RIDER_CAPACITY = 2;

const email = { type: 'string', format: 'email', maxLength: 254 } as const;
const tokenResponse = {
  type: 'object',
  required: ['id', 'role', 'token'],
  properties: { id: { type: 'string' }, role: { type: 'string' }, token: { type: 'string' } },
} as const;

interface RegisterBody {
  email: string;
  password: string;
  name: string;
  role: Exclude<Role, 'admin'>;
  location?: Point;
}

export async function authRoutes(app: FastifyInstance, { pool }: { pool: pg.Pool }) {
  app.post<{ Body: RegisterBody }>(
    '/api/auth/register',
    {
      schema: {
        tags: ['auth'],
        summary: 'Create an account',
        description: 'Restaurants must send a location. Admins cannot be created here.',
        body: {
          type: 'object',
          required: ['email', 'password', 'name', 'role'],
          properties: {
            email,
            password: { type: 'string', minLength: 8, maxLength: 128 },
            name: { type: 'string', minLength: 1, maxLength: 100 },
            role: { type: 'string', enum: ['customer', 'restaurant', 'rider'] },
            location: pointSchema,
          },
        },
        response: { 201: tokenResponse, ...errorResponses(400, 409) },
      },
    },
    async (request, reply) => {
      const { password, name, role, location } = request.body;
      if (role === 'restaurant' && !location) {
        throw new AppError(400, 'LOCATION_REQUIRED', 'A restaurant needs a location');
      }

      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, name, role, capacity, location)
         VALUES ($1, $2, $3, $4, $5, ST_MakePoint($6, $7)::geography)
         ON CONFLICT (email) DO NOTHING
         RETURNING id`,
        [
          request.body.email.toLowerCase(),
          await hashPassword(password),
          name,
          role,
          role === 'rider' ? DEFAULT_RIDER_CAPACITY : null,
          location?.lng,
          location?.lat,
        ],
      );
      const user = rows[0];
      if (!user) throw new AppError(409, 'EMAIL_TAKEN', 'This email already has an account');

      reply.code(201);
      return { id: user.id, role, token: app.jwt.sign({ id: user.id, role }) };
    },
  );

  app.post<{ Body: { email: string; password: string } }>(
    '/api/auth/login',
    {
      schema: {
        tags: ['auth'],
        summary: 'Get a login token',
        body: {
          type: 'object',
          required: ['email', 'password'],
          properties: { email, password: { type: 'string', maxLength: 128 } },
        },
        response: { 200: tokenResponse, ...errorResponses(400, 401) },
      },
    },
    async (request) => {
      const { rows } = await pool.query<{ id: string; role: Role; password_hash: string }>(
        'SELECT id, role, password_hash FROM users WHERE email = $1',
        [request.body.email.toLowerCase()],
      );
      const user = rows[0];
      // One message for both cases, so nobody can find out which emails exist.
      if (!user || !(await verifyPassword(request.body.password, user.password_hash))) {
        throw new AppError(401, 'WRONG_LOGIN', 'Email or password is wrong');
      }
      const { id, role } = user;
      return { id, role, token: app.jwt.sign({ id, role }) };
    },
  );

  app.get(
    '/api/auth/me',
    {
      onRequest: requireRole(),
      schema: {
        tags: ['auth'],
        summary: 'Show who the token belongs to',
        security: bearerAuth,
        response: {
          200: {
            type: 'object',
            properties: { id: { type: 'string' }, role: { type: 'string' } },
          },
          ...errorResponses(401),
        },
      },
    },
    async (request) => ({ id: request.user.id, role: request.user.role }),
  );
}
