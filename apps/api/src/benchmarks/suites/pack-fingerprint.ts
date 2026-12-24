/**
 * Content fingerprint of a suite pack (BM.3, #240).
 *
 * Covers everything that can change a benchmark result and lives in the pack:
 * the questions with their reference SQL and expectations, the verified
 * examples, the labelled value phrases, the DDL, the schema dump of the
 * control arm, the seeded data, the gold semantic model and the curated
 * business layer (when the pack has one). YAML comments and key order do not count. The grading rule
 * lives in code; a change to it raises the version by the changelog rule
 * (docs/specs/BENCHMARKS.md §4.1), not through this hash.
 */
import { createHash } from 'crypto';
import type { BenchmarkPackManifest, LoadedSuite } from './suite.types';

/** JSON with object keys sorted, so the hash does not depend on key order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Hash of each part, then of all parts together (`sha256:<hex>`). */
export function computePackFingerprint(
  manifest: BenchmarkPackManifest,
  suite: Pick<LoadedSuite, 'questions' | 'verifiedQueries' | 'valuePhrases' | 'schemaSql' | 'schemaDump' | 'businessLayer'>,
): { fingerprint: string; parts: Record<string, string> } {
  const data = manifest.buildData();
  const parts: Record<string, string> = {
    questions: sha256(canonicalJson(suite.questions)),
    verifiedQueries: sha256(canonicalJson(suite.verifiedQueries)),
    valuePhrases: sha256(canonicalJson(suite.valuePhrases)),
    schema: sha256(suite.schemaSql.replace(/\r\n/g, '\n')),
    // What the schema-only control arm is told (BM.18): part of the suite.
    schemaDump: sha256(suite.schemaDump.replace(/\r\n/g, '\n')),
    data: sha256(canonicalJson(manifest.tableOrder.map((t) => data[t]))),
    semanticModel: sha256(canonicalJson(manifest.buildSemanticModel())),
  };
  // DA4.17: the curated business layer, when the pack has one (a pack without
  // it keeps the fingerprint it had).
  if (suite.businessLayer) parts.businessLayer = sha256(canonicalJson(suite.businessLayer));
  // #649: likewise, which connection holds what
  if (manifest.sources) parts.sources = sha256(canonicalJson(manifest.sources));
  return { fingerprint: `sha256:${sha256(canonicalJson(parts))}`, parts };
}
