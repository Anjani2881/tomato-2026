import type pg from 'pg';
import { AppError } from '../errors.ts';
import type { Point } from '../schemas.ts';

// Riders ping every 5 seconds. After this long without one, they are offline.
export const ONLINE_SECONDS = 60;

// Replaces the rider's last position. One small write, however many pings came before.
export async function saveLocation(pool: pg.Pool, riderId: string, { lat, lng }: Point) {
  const saved = await pool.query(
    `INSERT INTO rider_locations (rider_id, position)
     SELECT id, ST_MakePoint($2, $3)::geography FROM users WHERE id = $1 AND role = 'rider'
     ON CONFLICT (rider_id) DO UPDATE SET position = EXCLUDED.position, updated_at = now()`,
    [riderId, lng, lat],
  );
  if (saved.rowCount === 0) throw new AppError(404, 'RIDER_NOT_FOUND', 'This rider does not exist');
}
