/**
 * Closest-name suggestions for the SQL repair pass (DA3.5, issue #172).
 *
 * When a dry run fails because of an unknown table or column, the one repair
 * call gets the closest real names from the context pack, so the single
 * repair it is allowed is more likely to work.
 *
 * Idea ported from NVIDIA Auto Ontology (`auto_ontology/retrieval/text_to_sql/
 * react/run_sql.py`, `_suggest`; Apache-2.0, NVIDIA/auto-ontology commit
 * 6fd52f0). Reimplemented here, not copied: Damerau-Levenshtein on normalised
 * names, a token-overlap tie-break and per-dialect error matchers.
 *
 * Pure: no ontology read, no LLM, no I/O. Candidates come only from the
 * context pack already in state. Names may be logged; values never appear here.
 */
import { sourceNames } from '../../../semantic-models/sources/dataset-source';
import * as yaml from 'js-yaml';

/** Candidates below this similarity are not suggested. */
export const MIN_NAME_SIMILARITY = 0.6;

/** Lowercase, without `_`, spaces and identifier quotes. */
export function normaliseName(name: string): string {
  return name.toLowerCase().replace(/[_\s"`[\]]/g, '');
}

/** Damerau-Levenshtein distance (optimal string alignment: adjacent transpositions count 1). */
export function damerauLevenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const d: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) d[i][0] = i;
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

/** 1 - normalised edit distance of the normalised names (0..1). */
export function nameSimilarity(a: string, b: string): number {
  const x = normaliseName(a);
  const y = normaliseName(b);
  const longest = Math.max(x.length, y.length);
  if (longest === 0) return 0;
  return 1 - damerauLevenshtein(x, y) / longest;
}

/** Words of a name: split on `_`, spaces, dots, dashes and camelCase. */
function tokens(name: string): Set<string> {
  return new Set(
    name
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean),
  );
}

/** Jaccard overlap of the two names' words (0..1). */
export function tokenOverlap(a: string, b: string): number {
  const x = tokens(a);
  const y = tokens(b);
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const t of x) if (y.has(t)) shared++;
  return shared / (x.size + y.size - shared);
}

interface RankCandidate {
  /** What is compared with the unknown name. */
  key: string;
  /** What is suggested. */
  label: string;
}

/**
 * Rank candidates by similarity, then token overlap, then input order (stable).
 * Labels are de-duplicated case-insensitively; the first occurrence wins.
 */
function rank(unknown: string, candidates: RankCandidate[], max: number): string[] {
  const seen = new Set<string>();
  const scored: Array<{ label: string; sim: number; overlap: number; index: number }> = [];
  candidates.forEach((c, index) => {
    const id = c.label.toLowerCase();
    if (!c.label || seen.has(id)) return;
    seen.add(id);
    const sim = nameSimilarity(unknown, c.key);
    if (sim < MIN_NAME_SIMILARITY) return;
    scored.push({ label: c.label, sim, overlap: tokenOverlap(unknown, c.key), index });
  });
  scored.sort((p, q) => q.sim - p.sim || q.overlap - p.overlap || p.index - q.index);
  return scored.slice(0, Math.max(0, max)).map((s) => s.label);
}

/**
 * The closest candidate names to `unknown`, best first: Damerau-Levenshtein
 * on normalised names (lowercased, `_` and spaces removed), token overlap as
 * the tie-break, input order after that. Only candidates with a similarity
 * of at least 0.6 are returned.
 */
export function suggestNames(unknown: string, candidates: string[], max = 3): string[] {
  return rank(unknown, candidates.map((c) => ({ key: c, label: c })), max);
}

// ─── Unknown identifier in a warehouse error ───

export type UnknownNameKind = 'column' | 'table';

export interface UnknownName {
  /** The name as the warehouse reported it, without quotes (qualifiers kept for tables). */
  name: string;
  kind: UnknownNameKind;
}

interface ErrorPattern {
  dialects: string[];
  kind: UnknownNameKind;
  re: RegExp;
}

/**
 * Per-dialect "unknown name" errors of the drivers under
 * `apps/api/src/connections/drivers/`. Group 1 is the name. The dialect's own
 * patterns are tried first, then the others (a wrapped error may reach the
 * agent through another layer).
 */
const ERROR_PATTERNS: ErrorPattern[] = [
  // PostgreSQL
  { dialects: ['postgresql'], kind: 'column', re: /column "([^"]+)" does not exist/i },
  { dialects: ['postgresql'], kind: 'column', re: /column ([A-Za-z0-9_$.]+) does not exist/i },
  { dialects: ['postgresql'], kind: 'table', re: /relation "([^"]+)" does not exist/i },
  // Snowflake
  { dialects: ['snowflake'], kind: 'column', re: /invalid identifier '([^']+)'/i },
  { dialects: ['snowflake'], kind: 'table', re: /Object '([^']+)' does not exist/i },
  { dialects: ['snowflake'], kind: 'table', re: /Table '([^']+)' does not exist or not authorized/i },
  // MySQL
  { dialects: ['mysql'], kind: 'column', re: /Unknown column '([^']+)'/i },
  { dialects: ['mysql'], kind: 'table', re: /Table '([^']+)' doesn't exist/i },
  // SQL Server
  { dialects: ['sqlserver'], kind: 'column', re: /Invalid column name '([^']+)'/i },
  { dialects: ['sqlserver'], kind: 'table', re: /Invalid object name '([^']+)'/i },
  // Databricks (Spark SQL)
  { dialects: ['databricks'], kind: 'column', re: /with name [`']([^`']+)[`'] cannot be resolved/i },
  { dialects: ['databricks'], kind: 'column', re: /cannot resolve [`']([^`']+)[`']/i },
  { dialects: ['databricks'], kind: 'table', re: /The table or view ((?:`[^`]+`\.?)+|'[^']+') cannot be found/i },
  { dialects: ['databricks'], kind: 'table', re: /Table or view not found:\s*[`']?([A-Za-z0-9_$.`]+)/i },
  // DuckDB (S3 and Azure Blob data lakes)
  { dialects: ['s3', 'azure_blob', 'duckdb'], kind: 'column', re: /Referenced column "([^"]+)" not found/i },
  { dialects: ['s3', 'azure_blob', 'duckdb'], kind: 'column', re: /does not have a column named "([^"]+)"/i },
  { dialects: ['s3', 'azure_blob', 'duckdb'], kind: 'table', re: /Table with name "?([^"!\s]+)"? does not exist/i },
];

function unquote(name: string): string {
  return name.replace(/["`[\]]/g, '').trim();
}

/** The last dot-separated part of a name (`o.cust_name` → `cust_name`). */
export function lastPart(name: string): string {
  const parts = unquote(name).split('.').filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/**
 * The unknown table or column named by a warehouse error, or null when the
 * error is not an unknown-name error of any supported dialect.
 */
export function extractUnknownName(error: string, databaseType?: string | null): UnknownName | null {
  if (!error) return null;
  const dialect = (databaseType ?? '').toLowerCase();
  const ordered = [
    ...ERROR_PATTERNS.filter((p) => p.dialects.includes(dialect)),
    ...ERROR_PATTERNS.filter((p) => !p.dialects.includes(dialect)),
  ];
  for (const p of ordered) {
    const m = p.re.exec(error);
    if (!m) continue;
    const raw = unquote(m[1]);
    const name = p.kind === 'column' ? lastPart(raw) : raw;
    if (name) return { name, kind: p.kind };
  }
  return null;
}

// ─── Candidates from the context pack ───

/** A pack dataset as the repair sees it (the context pack, or the join plan's copy of it). */
export interface SuggestionDataset {
  name: string;
  source?: string | null;
  yaml?: string | null;
}

/** Field names of a dataset YAML (`fields[].name`); empty when it cannot be parsed. */
export function yamlFieldNames(datasetYaml: string | null | undefined): string[] {
  if (!datasetYaml) return [];
  try {
    const doc: any = yaml.load(datasetYaml);
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.fields)) return [];
    return doc.fields
      .map((f: any) => (f && typeof f === 'object' && typeof f.name === 'string' ? f.name : null))
      .filter((n: string | null): n is string => !!n);
  } catch {
    return [];
  }
}

export interface RepairNameSuggestions {
  unknown: string;
  kind: UnknownNameKind;
  /** Closest real names, best first; empty when none is similar enough. */
  suggestions: string[];
}

/**
 * Suggestions for the unknown name in a warehouse error, from the pack's
 * datasets only. Columns: the query's datasets first, then the whole pack
 * when none of those has a close name. Tables: dataset names and tables
 * (`source`), compared on the table part. Null when the error names no
 * unknown table or column (the repair prompt then stays as it was).
 */
export function suggestRepairNames(opts: {
  error: string;
  databaseType?: string | null;
  datasets: SuggestionDataset[];
  /** Datasets the failed query uses (names or sources). */
  datasetsUsed?: string[];
  max?: number;
}): RepairNameSuggestions | null {
  const unknown = extractUnknownName(opts.error, opts.databaseType);
  if (!unknown) return null;
  const max = opts.max ?? 3;

  if (unknown.kind === 'column') {
    const used = new Set((opts.datasetsUsed ?? []).map((d) => d.toLowerCase()));
    const isUsed = (d: SuggestionDataset) =>
      used.has(d.name.toLowerCase()) || (!!d.source && used.has(d.source.toLowerCase()));
    const columnsOf = (list: SuggestionDataset[]) => list.flatMap((d) => yamlFieldNames(d.yaml));
    const preferred = opts.datasets.filter(isUsed);
    let suggestions = preferred.length > 0 ? suggestNames(unknown.name, columnsOf(preferred), max) : [];
    if (suggestions.length === 0) suggestions = suggestNames(unknown.name, columnsOf(opts.datasets), max);
    return { unknown: unknown.name, kind: 'column', suggestions };
  }

  const target = lastPart(unknown.name);
  const candidates: RankCandidate[] = [];
  for (const d of opts.datasets) {
    if (d.source) candidates.push({ key: sourceNames(d.source)?.at(-1) ?? d.source, label: d.source });
    candidates.push({ key: d.name, label: d.name });
  }
  return { unknown: unknown.name, kind: 'table', suggestions: rank(target, candidates, max) };
}

/**
 * The repair prompt's section for an unknown name:
 * `Unknown name: <x>. Closest names in the ontology: a, b, c.` or, with no
 * close name, `No similar name exists in the ontology.` plus a rule not to
 * substitute an unrelated name.
 */
export function formatNameSuggestions(s: RepairNameSuggestions): string {
  if (s.suggestions.length > 0) {
    return `Unknown name: ${s.unknown}. Closest names in the ontology: ${s.suggestions.join(', ')}.`;
  }
  const what = s.kind === 'column' ? 'column' : 'table';
  return (
    `Unknown name: ${s.unknown}. No similar name exists in the ontology. ` +
    `Do not substitute an unrelated ${what}: use only names from the schemas.`
  );
}
