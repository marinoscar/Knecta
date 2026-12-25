import { TOKEN_BUDGET_EXCEEDED, TokenBudgetExceededException } from '../../ai-usage/token-budget.exception';

/**
 * Reason codes of an ontology build step (OB.4, #694). A code is derived from
 * the class or the code of the error; its message is never read, stored or
 * returned, because it can hold provider text, a description or a value.
 */
export const BUILD_ERROR_CODES = [
  'graph_out_of_memory',
  'graph_unavailable',
  'embedding_failed',
  'timeout',
  'invalid_model',
  'interrupted',
  'internal',
  /** The person who started the build reached their daily cap (#991); a retry goes on from here. */
  TOKEN_BUDGET_EXCEEDED,
] as const;
export type BuildErrorCode = (typeof BUILD_ERROR_CODES)[number];

/** Why a step was skipped. */
export const BUILD_SKIP_CODES = ['no_embedding_provider', 'no_datasets'] as const;
export type BuildSkipCode = (typeof BUILD_SKIP_CODES)[number];

/** What `errorCode` of a step can hold. */
export type BuildStepCode = BuildErrorCode | BuildSkipCode;

const STEP_CODES: ReadonlySet<unknown> = new Set([...BUILD_ERROR_CODES, ...BUILD_SKIP_CODES]);
export const isBuildStepCode = (value: unknown): value is BuildStepCode => STEP_CODES.has(value);

/** Class name of an error, for the log: never its message. */
export const errorClass = (error: unknown): string =>
  error instanceof Error ? error.constructor?.name || error.name : typeof error;

const MAX_CAUSES = 5;
/** P1002, P1008: database timeouts. P2024: no free connection in time. P2028: transaction time limit. */
const PRISMA_TIMEOUTS = new Set(['P1002', 'P1008', 'P2024', 'P2028']);
const NETWORK_TIMEOUTS = /^(ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_(CONNECT|HEADERS|BODY)_TIMEOUT)$/;

interface ErrorShape {
  name?: unknown;
  code?: unknown;
  status?: unknown;
  cause?: unknown;
  getStatus?: unknown;
}

function graphCode(code: string): BuildErrorCode | null {
  if (code === 'ServiceUnavailable' || code === 'SessionExpired') return 'graph_unavailable';
  if (!code.startsWith('Neo.')) return null;
  if (/OutOfMemory|MemoryLimit|StackOverFlow/i.test(code)) return 'graph_out_of_memory';
  if (/TimedOut|Timeout/i.test(code)) return 'timeout';
  if (/Unavailable|\.Security\.|DatabaseNotFound|NotALeader/.test(code)) return 'graph_unavailable';
  return 'internal';
}

/** The code this one error shows on its own; null when it says nothing. */
function ownCode(error: ErrorShape, embedding: boolean): BuildErrorCode | null {
  if (error instanceof TokenBudgetExceededException) return TOKEN_BUDGET_EXCEEDED;
  const code = typeof error.code === 'string' ? error.code : '';
  const names = [error.name, (error as object).constructor?.name].filter((n): n is string => typeof n === 'string');

  const graph = graphCode(code);
  if (graph) return graph;
  if (/^P\d{4}$/.test(code)) return PRISMA_TIMEOUTS.has(code) ? 'timeout' : 'internal';
  if (NETWORK_TIMEOUTS.test(code) || names.some((n) => /Timeout(Error|Exception)?$/.test(n))) return 'timeout';
  if (names.some((n) => /^(API(User)?)?AbortError$/.test(n))) return 'interrupted';

  const status = typeof error.status === 'number' ? error.status : null;
  if (status === 408 || status === 504) return 'timeout';
  if (embedding) return status === null ? null : 'embedding_failed';
  // The API's own refusal of a model or a document (Nest), not a provider's answer.
  if (typeof error.getStatus === 'function') return status === 400 || status === 422 ? 'invalid_model' : 'internal';
  // Only the embedding client answers with an HTTP status during a build.
  return status === null ? null : 'embedding_failed';
}

/**
 * The reason code of a build error. `step` is the step that failed: in the two
 * embedding steps an error that says nothing about itself is `embedding_failed`.
 */
export function buildErrorCode(error: unknown, step?: string): BuildErrorCode {
  const embedding = step === 'embed_graph' || step === 'embed_concepts';
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSES && typeof current === 'object' && current !== null; depth++) {
    const code = ownCode(current as ErrorShape, embedding);
    // `internal` can still have a cause that says more.
    if (code && code !== 'internal') return code;
    if (code === 'internal' && !(current as ErrorShape).cause) return code;
    current = (current as ErrorShape).cause;
  }
  return embedding ? 'embedding_failed' : 'internal';
}
