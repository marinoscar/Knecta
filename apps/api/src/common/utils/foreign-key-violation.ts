import { Prisma } from '@prisma/client';

/** P2003; PostgreSQL 18 reports a RESTRICT violation as 23001, which Prisma has no code for. */
export function isForeignKeyViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2003';
  return error instanceof Prisma.PrismaClientUnknownRequestError && /\b23001\b/.test(error.message);
}
