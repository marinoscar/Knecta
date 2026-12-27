import type { Prisma, PrismaClient } from '@prisma/client';

/** Longest wait for a free connection, and longest time of the work itself. Together below the 2 seconds a caller waits. */
export const SHORT_TRANSACTION = { maxWait: 300, timeout: 800 };

/** The connection pool had no free connection in time. */
export class PoolBusyError extends Error {}
/** The work did not end in time: the database stopped a statement, or no time was left for the next one. */
export class TimeLimitError extends Error {}

/** `P2028`: a transaction that did not start in time, or one past its time. `57014`: a statement the server stopped. */
function limitOf(error: unknown, started: boolean): Error | null {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  if (code === 'P2024' || (code === 'P2028' && !started)) return new PoolBusyError();
  return code === 'P2028' || (typeof message === 'string' && message.includes('57014')) ? new TimeLimitError() : null;
}

/** Runs one step of the work with the time that is left as its limit; refuses to start one too late. */
export type LimitedStep = <R>(step: () => Promise<R>) => Promise<R>;

/**
 * Work beside an answer in one short transaction (#1233). The database keeps
 * the limit, not the caller: each step gets the time that is left as its
 * `statement_timeout`, so nothing goes on on the server after `timeout`, what
 * was written is undone, and the connection is free again. A pool without a
 * free connection within `maxWait` is not waited for.
 */
export async function shortTransaction<T>(
  prisma: PrismaClient,
  work: (tx: Prisma.TransactionClient, limited: LimitedStep) => Promise<T>,
): Promise<T> {
  let started = false;
  try {
    return await prisma.$transaction(
      async (tx) => {
        started = true;
        const end = Date.now() + SHORT_TRANSACTION.timeout;
        return work(tx, async (step) => {
          const left = end - Date.now();
          if (left <= 0) throw new TimeLimitError();
          await tx.$executeRaw`SELECT set_config('statement_timeout', ${String(left)}, true)`;
          return step();
        });
      },
      SHORT_TRANSACTION,
    );
  } catch (error) {
    throw limitOf(error, started) ?? error;
  }
}

/**
 * For the rest of the transaction, sets are joined as sets, never row by row,
 * also before the tables have statistics. That makes every plan look dear, and
 * compiling one takes longer than running it, so it is not compiled.
 */
export async function joinSets(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`SELECT set_config('enable_nestloop', 'off', true), set_config('jit', 'off', true)`;
}
