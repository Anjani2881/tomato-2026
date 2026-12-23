import { createHmac, timingSafeEqual } from 'node:crypto';

// A signature older than this is refused, so a stolen request soon stops working.
export const TOLERANCE_SECONDS = 300;

export function sign(secret: string, timestamp: number | string, rawBody: Buffer | string): string {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
}

// Checks a header like "t=1766480000,v1=5257a8...". It must cover the exact
// bytes received: parsing the JSON and writing it out again could change them.
export function isValidSignature(
  header: string | undefined,
  rawBody: Buffer,
  secret: string,
  now = Date.now() / 1000,
): boolean {
  const match = /^t=(\d{1,12}),\s*v1=([0-9a-f]{64})$/i.exec(header ?? '');
  if (!match) return false;
  const [, timestamp = '', signature = ''] = match;

  if (Math.abs(now - Number(timestamp)) > TOLERANCE_SECONDS) return false;

  // Takes the same time however much of the signature is right, so an attacker
  // cannot guess it one character at a time.
  const expected = Buffer.from(sign(secret, timestamp, rawBody), 'hex');
  return timingSafeEqual(Buffer.from(signature, 'hex'), expected);
}
