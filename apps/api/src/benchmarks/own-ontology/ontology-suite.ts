/**
 * "Your ontology" suites (BM.20, #257; docs/specs/BENCHMARKS.md §4, §8.2):
 * the suite key `ontology:<ontologyId>`, its questions (the ontology's active
 * verified queries, category `verified`) and its version (a hash of the
 * selected queries). Pure: no Nest, no Prisma.
 *
 * Nothing here is ever logged: a question of a customer suite is the owner's
 * text, and its reference SQL can hold literals of their warehouse.
 */
import { createHash } from 'crypto';
import type { BenchmarkQuestion, Category } from '../suites/questions';

export const ONTOLOGY_SUITE_PREFIX = 'ontology:';
/** Active verified queries an ontology needs before it is listed as an available suite. */
export const MIN_VERIFIED_QUERIES = 5;
/**
 * Category of every question of an ontology suite. It is not one of the pack
 * categories (`CATEGORIES`): packs cannot use it, and the built-in counts and
 * the command-line runner's reports are unchanged.
 */
export const VERIFIED_CATEGORY = 'verified';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A built-in pack key (`knecta-fixture`) or `ontology:<uuid>`: the suite of a benchmark body. */
export const BENCHMARK_SUITE_KEY_PATTERN =
  /^(?:[a-z0-9][a-z0-9-]*|ontology:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;

/** `ontology:<id>` for an ontology id. */
export function ontologySuiteKey(ontologyId: string): string {
  return `${ONTOLOGY_SUITE_PREFIX}${ontologyId}`;
}

/** The key names an ontology suite (`ontology:` prefix), whatever follows. */
export function isOntologySuiteKey(key: string | null | undefined): boolean {
  return typeof key === 'string' && key.startsWith(ONTOLOGY_SUITE_PREFIX);
}

/** The ontology id of `ontology:<uuid>`; null for any other key. */
export function parseOntologySuiteKey(key: string | null | undefined): string | null {
  if (!isOntologySuiteKey(key)) return null;
  const id = key!.slice(ONTOLOGY_SUITE_PREFIX.length);
  return UUID.test(id) ? id.toLowerCase() : null;
}

/** What a verified query contributes to a suite. */
export interface SuiteVerifiedQuery {
  id: string;
  question: string;
  sql: string;
}

/** A verified query as a benchmark question: the approved SQL is the reference answer. */
export function toSuiteQuestion(vq: SuiteVerifiedQuery): BenchmarkQuestion {
  return {
    id: vq.id,
    question: vq.question,
    // Not a pack category (see VERIFIED_CATEGORY); stored and grouped as a string.
    category: VERIFIED_CATEGORY as unknown as Category,
    referenceSql: vq.sql.trim(),
  };
}

/**
 * Suite version: a SHA-256 over the selected queries (id, question, SQL),
 * sorted by id, so the same selection of unchanged queries gives the same
 * version and any edit gives another. `vq:` and 32 hex characters (fits
 * `benchmarks.suite_version`).
 */
export function ontologySuiteVersion(queries: readonly SuiteVerifiedQuery[]): string {
  const canonical = [...queries]
    .map((q) => ({ id: q.id, question: q.question, sql: q.sql.trim() }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return `vq:${createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 32)}`;
}

/**
 * A warehouse error of a customer suite, safe to store on a trial: an error
 * raised while the statement ran can quote a value it read (`invalid input
 * syntax for type integer: "abc"`), so quoted text and `(...)=(...)` details
 * are removed. A dry-run (validate) error comes from the SQL and the schema,
 * not from rows, and is kept as it is.
 */
export function redactExecutionError(message: string): string {
  return message
    .replace(/"(?:[^"\\]|\\.)*"/g, '"…"')
    .replace(/'(?:[^'\\]|\\.|'')*'/g, "'…'")
    .replace(/\)=\([^)]*\)/g, ')=(…)');
}
