import type pg from 'pg';

// The job queue, kept in Postgres. Changes run inside the caller's transaction,
// so a job and the change that caused it are saved together.

export async function addJob(client: pg.PoolClient, orderId: string) {
  await client.query('INSERT INTO dispatch_jobs (order_id) VALUES ($1)', [orderId]);
}

export async function hasDueJob(pool: pg.Pool): Promise<boolean> {
  const { rowCount } = await pool.query('SELECT 1 FROM dispatch_jobs WHERE run_at <= now() LIMIT 1');
  return rowCount === 1;
}

// Takes the job that has been due the longest. SKIP LOCKED passes over jobs that
// another worker holds, so two workers never handle the same one. If this worker
// crashes, its lock is released and the job is still there for the next worker.
export async function takeJob(
  client: pg.PoolClient,
): Promise<{ orderId: string; ageSeconds: number } | undefined> {
  const { rows } = await client.query<{ orderId: string; ageSeconds: number }>(
    `SELECT order_id AS "orderId", extract(epoch FROM now() - created_at)::float8 AS "ageSeconds"
     FROM dispatch_jobs WHERE run_at <= now()
     ORDER BY run_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
  );
  return rows[0];
}

export async function runJobAgainIn(client: pg.PoolClient, orderId: string, seconds: number) {
  await client.query(
    'UPDATE dispatch_jobs SET run_at = now() + make_interval(secs => $2) WHERE order_id = $1',
    [orderId, seconds],
  );
}

export async function removeJob(client: pg.PoolClient, orderId: string) {
  await client.query('DELETE FROM dispatch_jobs WHERE order_id = $1', [orderId]);
}
