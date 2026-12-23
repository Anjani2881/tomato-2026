import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyRequest } from 'fastify';
import { AppError } from './errors.ts';

export type Role = 'customer' | 'restaurant' | 'rider' | 'admin';

export interface TokenUser {
  id: string;
  role: Role;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: TokenUser;
    user: TokenUser;
  }
}

// Use as an onRequest hook. It runs before the body is read or validated.
// With no roles listed, any logged-in user is allowed.
export function requireRole(...roles: Role[]) {
  return async (request: FastifyRequest) => {
    try {
      await request.jwtVerify();
    } catch {
      throw new AppError(401, 'UNAUTHORIZED', 'A valid login token is required');
    }
    if (roles.length > 0 && !roles.includes(request.user.role)) {
      throw new AppError(403, 'FORBIDDEN', `Only these roles can do this: ${roles.join(', ')}`);
    }
  };
}

const scryptAsync = promisify<string, Buffer, number, Buffer>(scrypt);

// Stored as "salt:hash". A new salt each time means equal passwords look different.
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt = '', hash = ''] = stored.split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = await scryptAsync(password, Buffer.from(salt, 'hex'), 64);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
