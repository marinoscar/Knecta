/**
 * Why a deletion stopped (#747), and whether another try can help (#748).
 * Both come from the class and the code of the error. Its message is never
 * stored, logged or returned: it can quote a statement or a value.
 */
export const DELETION_ERROR_CODES = ['graph_unavailable', 'database_error', 'internal'] as const;
export type DeletionErrorCode = (typeof DELETION_ERROR_CODES)[number];

export const isDeletionErrorCode = (value: unknown): value is DeletionErrorCode =>
  DELETION_ERROR_CODES.includes(value as DeletionErrorCode);

export interface DeletionFailure {
  code: DeletionErrorCode;
  /** A lost connection, a timeout or a deadlock: trying again can work. */
  transient: boolean;
}

const MAX_CAUSES = 5;
/** Server unreachable or gone, timeouts, no free connection, transaction limit, deadlock or write conflict. */
const TRANSIENT_PRISMA = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2028', 'P2034']);
/** SQLSTATE: connection exceptions, serialization, deadlock, lock timeout, cancelled statement, shutdown, too many connections. */
const TRANSIENT_SQLSTATE = /\b(08\d{3}|40001|40P01|55P03|57014|57P0[1-3]|53300)\b/;
/** What the driver itself reports; `N/A` is a connection it could not get in time. */
const TRANSIENT_GRAPH = /^(ServiceUnavailable|SessionExpired|N\/A)$|^Neo\.TransientError\.|TimedOut|Timeout|LockClientStopped|AuthorizationExpired|NotALeader|DatabaseUnavailable/;
const NETWORK = /^(ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH)$/;

interface ErrorShape {
  name?: unknown;
  code?: unknown;
  meta?: { code?: unknown };
  message?: unknown;
  cause?: unknown;
}

function ownFailure(error: ErrorShape): DeletionFailure | null {
  const code = typeof error.code === 'string' ? error.code : '';
  const name = typeof error.name === 'string' ? error.name : '';
  if (name === 'Neo4jError' || code === 'ServiceUnavailable' || code === 'SessionExpired' || code.startsWith('Neo.')) {
    return { code: 'graph_unavailable', transient: TRANSIENT_GRAPH.test(code) };
  }
  if (name === 'PrismaClientInitializationError') return { code: 'database_error', transient: true };
  if (/^P\d{4}$/.test(code)) {
    // P2010: a raw statement failed, with the SQLSTATE beside it
    return { code: 'database_error', transient: TRANSIENT_PRISMA.has(code) || TRANSIENT_SQLSTATE.test(String(error.meta?.code ?? '')) };
  }
  if (name === 'PrismaClientUnknownRequestError') {
    // The engine names the SQLSTATE nowhere else; only the pattern is read
    return { code: 'database_error', transient: TRANSIENT_SQLSTATE.test(String(error.message ?? '')) };
  }
  if (name === 'PrismaClientRustPanicError') return { code: 'database_error', transient: false };
  if (NETWORK.test(code)) return { code: 'internal', transient: true };
  return null;
}

export function classifyDeletionError(error: unknown): DeletionFailure {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSES && typeof current === 'object' && current !== null; depth++) {
    const failure = ownFailure(current as ErrorShape);
    if (failure) return failure;
    current = (current as ErrorShape).cause;
  }
  return { code: 'internal', transient: false };
}
