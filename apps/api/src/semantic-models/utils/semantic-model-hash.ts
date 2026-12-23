/**
 * Canonical JSON and SHA-256 of a semantic model (BM.6, #243;
 * docs/specs/BENCHMARKS.md §5).
 *
 * Two models that mean the same thing hash the same:
 * - object keys are sorted; `undefined` members are dropped;
 * - arrays whose order carries no meaning are sorted: `semantic_model`,
 *   `datasets`, `fields`, `relationships` and `metrics` (by `name`),
 *   `custom_extensions` (by vendor and data), `dialects` (by dialect),
 *   `synonyms` (as strings) and the outer list of `unique_keys`;
 * - every other array keeps its order (`primary_key`, `from_columns`,
 *   `to_columns`, `examples`, `sample_data`): there the position matters.
 *
 * Used for the factory hash of a benchmark suite, for the model hash stored on
 * an ontology at each build (`ontologies.source_model_hash`, "ontology out of
 * date"), and for the factory and current hashes of verified examples.
 */
import { createHash } from 'crypto';
import { inlineKnectaDocument } from '../agent/osi/knecta-extensions';

/** Arrays sorted by the `name` of their items. */
const SORT_BY_NAME = new Set(['semantic_model', 'datasets', 'fields', 'relationships', 'metrics']);
/** Arrays sorted by the canonical JSON of their items. */
const SORT_BY_VALUE = new Set(['custom_extensions', 'dialects', 'synonyms', 'unique_keys']);

/** Plain JSON value with keys sorted and unordered arrays sorted (see above). */
export function canonicalize(value: unknown, key?: string): unknown {
  if (Array.isArray(value)) {
    const items = value.filter((v) => v !== undefined).map((v) => canonicalize(v));
    if (key && SORT_BY_NAME.has(key)) {
      return [...items].sort((a, b) => compare(sortName(a), sortName(b)) || compare(stringify(a), stringify(b)));
    }
    if (key && SORT_BY_VALUE.has(key)) {
      return [...items].sort((a, b) => compare(stringify(a), stringify(b)));
    }
    return items;
  }
  if (value && typeof value === 'object') {
    if (value instanceof Date) return value.toISOString();
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v === undefined || typeof v === 'function') continue;
      out[k] = canonicalize(v, k);
    }
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  return value === undefined ? null : value;
}

/** JSON text of an already canonical value (keys in insertion order, which is sorted). */
function stringify(value: unknown): string {
  return JSON.stringify(value);
}

/** Canonical JSON text of any value. */
export function canonicalJson(value: unknown): string {
  return stringify(canonicalize(value));
}

/** `sha256:<hex>` of the canonical JSON of a value. */
export function canonicalHash(value: unknown): string {
  return `sha256:${createHash('sha256').update(canonicalJson(value)).digest('hex')}`;
}

/**
 * `sha256:<hex>` of the canonical JSON of a semantic model (the OSI document).
 * Where Knecta values are stored (the Knecta extension since SMQ.4, or
 * `ai_context` before) and the root `version` do not change the hash: the
 * document is hashed in the pre-SMQ.4 shape (`inlineKnectaDocument`), so the
 * hashes stored before SMQ.4 stay valid.
 */
export function hashSemanticModel(model: unknown): string {
  return canonicalHash(inlineKnectaDocument(model ?? null));
}

/**
 * "Ontology out of date": the model changed since the graph was built from it.
 * Shared by home, the ontology benchmark suites and the Ontology Doctor. False
 * when no hash was recorded (an ontology built before hashes were): unknown.
 */
export function isOutOfDate(sourceModelHash: string | null, model: unknown): boolean {
  return !!sourceModelHash && sourceModelHash !== hashSemanticModel(model);
}

/** A verified example as hashed and compared: question, SQL, notes and status. */
export interface HashableVerifiedExample {
  question: string;
  sql: string;
  notes?: string | null;
  status?: string;
}

/** The comparable form of a verified example (trimmed text, `active` by default). */
export function normalizeVerifiedExample(e: HashableVerifiedExample): Required<HashableVerifiedExample> {
  return {
    question: e.question.trim(),
    sql: e.sql.trim().replace(/;+\s*$/, ''),
    notes: e.notes?.trim() || null,
    status: e.status ?? 'active',
  };
}

/** `sha256:<hex>` of a set of verified examples; their order has no meaning. */
export function hashVerifiedExamples(examples: HashableVerifiedExample[]): string {
  const items = examples
    .map(normalizeVerifiedExample)
    .map((e) => canonicalJson(e))
    .sort();
  return `sha256:${createHash('sha256').update(JSON.stringify(items)).digest('hex')}`;
}

function sortName(v: unknown): string {
  return v && typeof v === 'object' && typeof (v as { name?: unknown }).name === 'string'
    ? ((v as { name: string }).name)
    : '';
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
