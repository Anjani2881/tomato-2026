const EVERY_MS = 10 * 60 * 1000;

// Render's free plan stops a server after 15 minutes without a request, which
// would also stop dispatch. Calling our own public address counts as a request.
// Returns a function that stops it.
export function keepAwake(url: string, onError: (error: unknown) => void, everyMs = EVERY_MS) {
  const timer = setInterval(() => {
    fetch(`${url}/health`, { signal: AbortSignal.timeout(30_000) })
      .then((response) => response.text())
      .catch(onError);
  }, everyMs);
  return () => clearInterval(timer);
}
