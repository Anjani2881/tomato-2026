import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { keepAwake } from '../src/keep-awake.ts';

test('the server keeps calling its own address, until it is stopped', async () => {
  const calls: string[] = [];
  const server = createServer((request, response) => {
    calls.push(request.url!);
    response.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  const errors: unknown[] = [];
  const stop = keepAwake(`http://127.0.0.1:${port}`, (error) => errors.push(error), 20);
  await expect.poll(() => calls.length).toBeGreaterThanOrEqual(2);
  stop();
  await sleep(50); // Let a call that already started finish.
  const total = calls.length;
  await sleep(100);

  expect(calls.length).toBe(total);
  expect(new Set(calls)).toEqual(new Set(['/health']));
  expect(errors).toEqual([]);
  server.closeAllConnections();
  server.close();
});

test('a failed call is reported and does not crash the server', async () => {
  const errors: unknown[] = [];
  const stop = keepAwake('http://127.0.0.1:1', (error) => errors.push(error), 20);
  await expect.poll(() => errors.length).toBeGreaterThanOrEqual(1);
  stop();
});
