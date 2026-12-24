import pg from 'pg';

export function createPool(databaseUrl: string): pg.Pool {
  // Supabase's transaction mode (port 6543) shares its connections between queries,
  // so we can open many. Its session mode allows 15 in total.
  const sharesConnections = new URL(databaseUrl).port === '6543';
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: sharesConnections ? 40 : 10,
    // Opening a connection takes several trips to the database, so keep them for a while.
    idleTimeoutMillis: 5 * 60 * 1000,
    // Our tables are in "public" and PostGIS is in "extensions". Look in both.
    onConnect: async (client) => {
      await client.query('SET search_path TO public, extensions');
    },
  });
  // Without this, losing an idle connection would crash the server.
  pool.on('error', (error) => console.error('Idle database connection failed:', error.message));
  return pool;
}

// Runs the work in one transaction: everything is saved, or nothing is.
export async function inTransaction<T>(
  pool: pg.Pool,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    client.release();
    return result;
  } catch (error) {
    // If even the rollback fails, the connection is broken: drop it from the pool.
    const rollbackError = await client.query('ROLLBACK').then(
      () => undefined,
      (e: Error) => e,
    );
    client.release(rollbackError);
    throw error;
  }
}
