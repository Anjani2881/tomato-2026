export interface Config {
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  paymentWebhookSecret: string;
  evalEnabled: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`PORT must be a number from 0 to 65535, got "${env.PORT}"`);
  }

  const jwtSecret = required(env, 'JWT_SECRET');
  if (jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters');
  }

  return {
    port,
    databaseUrl: required(env, 'DATABASE_URL'),
    jwtSecret,
    paymentWebhookSecret: required(env, 'PAYMENT_WEBHOOK_SECRET'),
    evalEnabled: env.EVAL_ENABLED === 'true',
  };
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set. See .env.example`);
  return value;
}
