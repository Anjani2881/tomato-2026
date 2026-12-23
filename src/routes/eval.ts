import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import type { Role } from '../auth.ts';
import { errorResponses, type Point, pointSchema } from '../schemas.ts';

const SPREAD_METRES = 2000;

const count = { type: 'integer', minimum: 0, maximum: 1000, default: 0 } as const;
const actor = { id: { type: 'string' }, token: { type: 'string' } } as const;
const actorList = { type: 'array', items: { type: 'object', properties: actor } } as const;

interface ActorsBody {
  riders: number;
  restaurants: number;
  customers: number;
  near: Point;
  rider_capacity: number;
}

// Test hook from the contest brief. It hands out login tokens, so it only
// exists when EVAL_ENABLED=true. It never creates admins.
export async function evalRoutes(app: FastifyInstance, { pool }: { pool: pg.Pool }) {
  app.post<{ Body: ActorsBody }>(
    '/api/eval/actors',
    {
      schema: {
        tags: ['eval'],
        summary: 'Create test riders, restaurants and customers near a point',
        body: {
          type: 'object',
          required: ['near'],
          properties: {
            riders: count,
            restaurants: count,
            customers: count,
            near: pointSchema,
            rider_capacity: { type: 'integer', minimum: 1, maximum: 100, default: 2 },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              riders: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { ...actor, capacity: { type: 'integer' } },
                },
              },
              restaurants: actorList,
              customers: actorList,
            },
          },
          ...errorResponses(400),
        },
      },
    },
    async (request) => {
      const { riders, restaurants, customers, near, rider_capacity } = request.body;

      // One query creates everyone, each at a random spot around the point.
      const { rows } = await pool.query<{ id: string; role: Role; capacity: number | null }>(
        `INSERT INTO users (role, name, capacity, location)
         SELECT role, 'Test ' || role || ' ' || n,
                CASE WHEN role = 'rider' THEN $4::int END,
                ST_Project(ST_MakePoint($5, $6)::geography, $7 * sqrt(random()), 2 * pi() * random())
         FROM (VALUES ('rider', $1::int), ('restaurant', $2::int), ('customer', $3::int))
                AS wanted (role, total),
              generate_series(1, total) AS n
         RETURNING id, role, capacity`,
        [riders, restaurants, customers, rider_capacity, near.lng, near.lat, SPREAD_METRES],
      );

      const withRole = (role: Role) =>
        rows
          .filter((row) => row.role === role)
          .map(({ id, capacity }) => ({ id, token: app.jwt.sign({ id, role }), capacity }));
      return {
        riders: withRole('rider'),
        restaurants: withRole('restaurant'),
        customers: withRole('customer'),
      };
    },
  );
}
