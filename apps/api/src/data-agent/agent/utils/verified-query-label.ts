import { normalizeSql } from '../../../ontologies/verified-queries/verified-query-match';
import type {
  VerifiedExample,
  VerifiedQueryUsed,
} from '../../../ontologies/verified-queries/verified-query.types';

/**
 * The "Based on a verified query" label (DA2.15).
 *
 * Compares the SQL the agent generated (and, after a repair, the SQL that
 * ran) with each retrieved verified example after normalization: whitespace,
 * case and comments ignored, every literal replaced by a placeholder. The
 * first example (best score first) that one of the statements matches is
 * returned; otherwise null. Only examples from the context pack are
 * considered, so the label can only name a verified query a person saved.
 */
export function detectVerifiedQueryUsed(
  examples: ReadonlyArray<Pick<VerifiedExample, 'id' | 'question' | 'sql'>> | null | undefined,
  generatedSql: ReadonlyArray<string | null | undefined>,
): VerifiedQueryUsed | null {
  if (!examples || examples.length === 0) return null;
  const generated = new Set(
    generatedSql.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map(normalizeSql),
  );
  generated.delete('');
  if (generated.size === 0) return null;
  for (const e of examples) {
    if (generated.has(normalizeSql(e.sql))) return { id: e.id, question: e.question };
  }
  return null;
}
