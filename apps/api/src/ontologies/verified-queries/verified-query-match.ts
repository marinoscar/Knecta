/**
 * Pure helpers for verified queries (DA2.15): SQL normalization for the
 * "based on a verified query" label, cosine similarity for retrieval, and the
 * datasets a verified SQL statement references.
 */
import { sourceNames } from '../../semantic-models/sources/dataset-source';
import {
  LexicalRules,
  SqlDialect,
  STANDARD_RULES,
  tokenizeSql,
} from '../../connections/drivers/read-only-sql';

/** Placeholder every literal becomes in a normalized statement. */
export const LITERAL_PLACEHOLDER = '?';

/** Read-only validator dialect for a connection's database type. */
export function sqlDialectForDatabaseType(dbType: string | null | undefined): SqlDialect {
  switch ((dbType ?? '').toLowerCase()) {
    case 'postgresql':
      return 'postgresql';
    case 'snowflake':
      return 'snowflake';
    case 's3':
    case 'azure_blob':
    case 'duckdb':
      return 'duckdb';
    case 'mysql':
      return 'mysql';
    case 'sqlserver':
      return 'sqlserver';
    case 'databricks':
      return 'databricks';
    default:
      return 'generic';
  }
}

/** Lexical rules good enough to compare statements: `$$` strings and backticks are recognised. */
const NORMALIZE_RULES: LexicalRules = { ...STANDARD_RULES, dollarQuotes: true, backtickIdentifiers: true };

/**
 * Normalize a SQL statement for comparison: comments dropped, whitespace
 * collapsed, words and quoted identifiers lower-cased, every string and number
 * literal replaced by `?`, a trailing `;` removed. Two statements that differ
 * only in literals (a year, a region name, a LIMIT) or in layout normalize to
 * the same text.
 *
 * Text that cannot be tokenized (an unterminated literal) falls back to a
 * plain whitespace and case normalization, so the function never throws.
 */
export function normalizeSql(sql: string): string {
  if (typeof sql !== 'string') return '';
  let tokens;
  try {
    tokens = tokenizeSql(sql, NORMALIZE_RULES);
  } catch {
    return sql.replace(/\s+/g, ' ').trim().replace(/;$/, '').trim().toLowerCase();
  }
  const parts: string[] = [];
  for (const t of tokens) {
    switch (t.type) {
      case 'comment':
        break;
      case 'string':
      case 'number':
        parts.push(LITERAL_PLACEHOLDER);
        break;
      case 'quoted_identifier':
        // "Name" and name are the same column for the purpose of the label
        parts.push(t.value.slice(1, -1).toLowerCase());
        break;
      default:
        parts.push(t.value.toLowerCase());
    }
  }
  while (parts.length > 0 && parts[parts.length - 1] === ';') parts.pop();
  // A unary minus before a number is part of the literal
  return parts
    .join(' ')
    .replace(/- \?/g, '?')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when two statements are the same after `normalizeSql`. */
export function sqlMatchesNormalized(a: string, b: string): boolean {
  const na = normalizeSql(a);
  return na.length > 0 && na === normalizeSql(b);
}

/**
 * Cosine similarity of two vectors. Returns 0 for empty vectors, vectors of
 * different lengths (an embedding from another model) or a zero vector.
 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * Datasets of the ontology a SQL statement references: a dataset matches when
 * its source (`schema.table`, any suffix of its dotted parts of length 2 or
 * more, or the bare table name) or its name appears as an identifier sequence
 * in the statement. Quoting and case are ignored.
 */
export function datasetsReferencedBySql(
  sql: string,
  datasets: ReadonlyArray<{ name: string; source: string }>,
): string[] {
  let tokens;
  try {
    tokens = tokenizeSql(sql, NORMALIZE_RULES);
  } catch {
    return [];
  }
  // Dotted identifier chains: a.b.c
  const chains: string[] = [];
  let current: string[] = [];
  let expectPart = true;
  const flush = () => {
    if (current.length > 0) chains.push(current.join('.'));
    current = [];
    expectPart = true;
  };
  for (const t of tokens) {
    if ((t.type === 'word' || t.type === 'quoted_identifier') && expectPart) {
      current.push(t.type === 'quoted_identifier' ? t.value.slice(1, -1).toLowerCase() : t.value.toLowerCase());
      expectPart = false;
    } else if (t.type === 'dot' && !expectPart && current.length > 0) {
      expectPart = true;
    } else {
      flush();
      if (t.type === 'word' || t.type === 'quoted_identifier') {
        current.push(t.type === 'quoted_identifier' ? t.value.slice(1, -1).toLowerCase() : t.value.toLowerCase());
        expectPart = false;
      }
    }
  }
  flush();

  const chainSet = new Set<string>();
  for (const c of chains) {
    const parts = c.split('.');
    for (let i = 0; i < parts.length; i++) chainSet.add(parts.slice(i).join('.'));
  }

  const out: string[] = [];
  for (const d of datasets) {
    const sourceParts = (sourceNames(d.source) ?? []).map((p) => p.toLowerCase());
    const keys = new Set<string>();
    for (let i = 0; i < sourceParts.length; i++) keys.add(sourceParts.slice(i).join('.'));
    if (d.name) keys.add(d.name.toLowerCase());
    // A bare table name is only used when the source has no schema part to match
    const matched = [...keys].some((k) => chainSet.has(k) && (k.includes('.') || chains.some((c) => c === k)));
    if (matched) out.push(d.name);
  }
  return out;
}
