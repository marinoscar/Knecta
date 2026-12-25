import { HttpException, HttpStatus } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { commitWithinBudget, transactionLimits } from '../../common/request-budget';

/**
 * #533: writes whose size grows with the model (a bulk accept of thousands of
 * elements, a reconcile after an import) run in one transaction with these
 * limits and write rows in sets, never one statement per row where the rows
 * share their data.
 */

/**
 * Options of every transaction whose work grows with the model size. Prisma's
 * defaults (5 s to finish, 2 s to get a connection) are too short for a model
 * with thousands of elements. 60 s stays under the read timeout of the `/api`
 * proxy (65 s, `infra/nginx/nginx.conf`): a transaction that ran longer would
 * answer nobody. In a route with a request budget, which has spent part of
 * that time before it writes, the limits are what is left (#828).
 */
export const BULK_TRANSACTION_OPTIONS = { timeout: 60_000, maxWait: 10_000 } as const;

/**
 * Most ids in one `in (...)` list. PostgreSQL takes at most 32,767 bind
 * parameters per statement; 5,000 leaves room for the other values.
 */
export const ID_CHUNK_SIZE = 5000;

/** Most rows in one `createMany` (a row binds about a dozen values). */
export const CREATE_CHUNK_SIZE = 1000;

export function chunked<T>(items: readonly T[], size: number = ID_CHUNK_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Sets of ids whose rows take the same data, in order of first appearance,
 * so that each set is one `updateMany`. `Prisma.DbNull` and dates are part of
 * the comparison.
 */
export function groupByData<D extends Record<string, unknown>>(changes: readonly { id: string; data: D }[]): { ids: string[]; data: D }[] {
  const groups = new Map<string, { ids: string[]; data: D }>();
  for (const c of changes) {
    const key = JSON.stringify(c.data, (_k, v) => (v === Prisma.DbNull ? '\u0000DbNull' : v === Prisma.JsonNull ? '\u0000JsonNull' : v));
    const group = groups.get(key);
    if (group) group.ids.push(c.id);
    else groups.set(key, { ids: [c.id], data: c.data });
  }
  return [...groups.values()];
}

/** Prisma's transaction API error: the transaction ran out of time, or none could start in time. */
export function isTransactionTimeout(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2028';
}

/** 503 BULK_TIMEOUT: the write was rolled back whole because it ran out of time. */
export function bulkTimeout(): HttpException {
  return new HttpException(
    {
      code: 'BULK_TIMEOUT',
      message: 'The change took too long and was not applied; nothing was changed. Try again, or change fewer elements at a time',
    },
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

interface TransactionRunner {
  $transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>, options?: { timeout?: number; maxWait?: number }): Promise<T>;
}

/**
 * One all-or-nothing transaction with `BULK_TRANSACTION_OPTIONS`. A
 * transaction that runs out of time is rolled back by Prisma and answers 503
 * `BULK_TIMEOUT`, never a bare 500. In a route with a request budget it does
 * not start once the budget has ended.
 */
export async function runBulkTransaction<T>(prisma: TransactionRunner, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  try {
    return await commitWithinBudget(() => prisma.$transaction(fn, transactionLimits(BULK_TRANSACTION_OPTIONS)));
  } catch (error) {
    if (isTransactionTimeout(error)) throw bulkTimeout();
    throw error;
  }
}
