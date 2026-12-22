const port = Number(process.env.PORT ?? 3000);

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error(`PORT must be a number from 0 to 65535, got "${process.env.PORT}"`);
}

export const config = { port };
