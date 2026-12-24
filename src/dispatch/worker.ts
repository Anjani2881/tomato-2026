import { setTimeout as sleep } from 'node:timers/promises';
import type pg from 'pg';
import { dispatchNext } from './dispatch.ts';

const PARALLEL = 4;
const IDLE_MS = 500;

// Works through the queue in the background, separate from HTTP requests.
// Returns a function that stops it, after the jobs in progress are done.
export function startWorker(pool: pg.Pool, onError: (error: unknown) => void) {
  let running = true;

  async function loop() {
    while (running) {
      const busy = await dispatchNext(pool).catch((error) => {
        onError(error); // The job is still in the queue, so it will be tried again.
        return false;
      });
      if (!busy) await sleep(IDLE_MS);
    }
  }

  const loops = Array.from({ length: PARALLEL }, loop);
  return async () => {
    running = false;
    await Promise.all(loops);
  };
}
