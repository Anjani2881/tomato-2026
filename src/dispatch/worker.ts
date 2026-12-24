import { setTimeout as sleep } from 'node:timers/promises';
import type pg from 'pg';
import { dispatchNext } from './dispatch.ts';
import { hasDueJob } from './queue.ts';

const PARALLEL = 4;
const CHECK_EVERY_MS = 1000;

// Works through the queue in the background, separate from HTTP requests.
// Returns a function that stops it, after the jobs in progress are done.
export function startWorker(pool: pg.Pool, onError: (error: unknown) => void) {
  let running = true;

  // If this fails, the job is still in the queue, so it will be tried again.
  async function handleDueJobs() {
    try {
      while (running && (await dispatchNext(pool)));
    } catch (error) {
      onError(error);
    }
  }

  async function loop() {
    while (running) {
      // One small query while there is nothing to do, several workers when there is.
      const due = await hasDueJob(pool).catch(onError);
      if (due) await Promise.all(Array.from({ length: PARALLEL }, handleDueJobs));
      await sleep(CHECK_EVERY_MS);
    }
  }

  const stopped = loop();
  return () => {
    running = false;
    return stopped;
  };
}
