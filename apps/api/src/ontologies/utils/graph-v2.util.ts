import { sourceNames } from '../../semantic-models/sources/dataset-source';
import type {
  OSIAIContextValue,
  OSIDataset,
  OSIExpression,
} from '../../semantic-models/agent/osi/types';
import { portableMetricExpression } from '../../semantic-models/agent/metrics/portable-expression';

/**
 * Version of the ontology graph model written by `NeoOntologyService.createGraph`.
 * Version 2 adds Metric nodes, USES edges, OntologyMeta and the extra
 * Dataset / Field / RELATES_TO properties (epic #108, section 6.2).
 * A graph without an `OntologyMeta` node with this version is a version 1 graph.
 */
export const ONTOLOGY_GRAPH_VERSION = 2;

/**
 * Flatten an OSI `ai_context` value (string or structured object) into one
 * string: the instructions followed by the examples. Synonyms are stored
 * separately (see `extractSynonyms`) and sample data is left out.
 */
export function flattenAiContext(value: OSIAIContextValue | undefined | null): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value !== 'object') return '';

  const parts: string[] = [];
  if (typeof value.instructions === 'string' && value.instructions.trim()) {
    parts.push(value.instructions.trim());
  }
  if (Array.isArray(value.examples)) {
    const examples = value.examples
      .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
      .map((e) => `- ${e.trim()}`);
    if (examples.length > 0) {
      parts.push(`Examples:\n${examples.join('\n')}`);
    }
  }
  return parts.join('\n\n');
}

/**
 * Synonyms declared in an OSI `ai_context` object (empty for a plain string).
 */
export function extractSynonyms(value: OSIAIContextValue | undefined | null): string[] {
  if (!value || typeof value !== 'object' || !Array.isArray(value.synonyms)) return [];
  return value.synonyms
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .map((s) => s.trim());
}

/**
 * Map of dialect → expression for an OSI expression (first wins per dialect).
 */
export function expressionsByDialect(expression: OSIExpression | undefined | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of expression?.dialects ?? []) {
    if (d && typeof d.dialect === 'string' && typeof d.expression === 'string' && !(d.dialect in out)) {
      out[d.dialect] = d.expression;
    }
  }
  return out;
}

/**
 * Map a connection's database type to the OSI dialect its expressions use.
 */
export function osiDialectForDatabaseType(databaseType: string | null | undefined): string {
  switch ((databaseType ?? '').toLowerCase()) {
    case 'snowflake':
      return 'SNOWFLAKE';
    case 'databricks':
      return 'DATABRICKS';
    default:
      return 'ANSI_SQL';
  }
}

/**
 * Pick the expression for a dialect: the dialect itself, then ANSI_SQL, then
 * the first one defined. Empty string when the metric has none.
 *
 * The answer is in the portable form (#563): `AGG(x) FILTER (WHERE c)` becomes
 * `AGG(CASE WHEN c THEN x END)`, which every warehouse runs, so an ontology
 * built from an older model needs no rebuild. What is stored does not change.
 */
export function pickExpression(expressions: Record<string, string>, dialect: string): string {
  const picked = expressions[dialect] || expressions.ANSI_SQL || Object.values(expressions)[0];
  return portableMetricExpression(picked ?? '');
}

const QUOTE_CHARS = /["`[\]]/g;
// Identifier chains such as a.b, schema.table.column, db.schema.table.column
const QUALIFIED_IDENT = /\b[A-Za-z_][\w$]*(?:\s*\.\s*[A-Za-z_][\w$]*)+\b/g;
const BARE_IDENT = /\b[A-Za-z_][\w$]*\b/g;

/**
 * Resolve which datasets a metric's expressions reference.
 *
 * 1. Qualified references: an identifier chain whose qualifier (everything
 *    before the last part) matches a dataset's name, its source, or a suffix of
 *    its source (`schema.table`, `table`). An exact dataset name wins over a
 *    source suffix; a qualifier that matches several datasets is ambiguous and
 *    ignored.
 * 2. Unqualified references: a bare identifier (not a function call, not part
 *    of a chain) that is a field name of exactly one dataset.
 *
 * Matching is case-insensitive and ignores identifier quotes. Returns dataset
 * names in model order; an empty list means the metric is unresolved.
 */
export function resolveMetricDatasets(expressions: string[], datasets: OSIDataset[]): string[] {
  const nameToDataset = new Map<string, string>();
  const aliasToDatasets = new Map<string, Set<string>>();
  const fieldToDatasets = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, key: string, name: string) => {
    if (!key) return;
    const k = key.toLowerCase();
    if (!map.has(k)) map.set(k, new Set());
    map.get(k)!.add(name);
  };

  for (const ds of datasets) {
    if (!ds?.name) continue;
    nameToDataset.set(ds.name.toLowerCase(), ds.name);
    const sourceParts = sourceNames(ds.source) ?? [];
    for (let i = 0; i < sourceParts.length; i++) {
      add(aliasToDatasets, sourceParts.slice(i).join('.'), ds.name);
    }
    for (const f of ds.fields ?? []) {
      if (f?.name) add(fieldToDatasets, f.name, ds.name);
    }
  }

  const found = new Set<string>();

  for (const raw of expressions) {
    if (!raw) continue;
    const text = raw.replace(QUOTE_CHARS, '');

    // 1. Qualified references
    for (const match of text.matchAll(QUALIFIED_IDENT)) {
      const parts = match[0].split('.').map((p) => p.trim());
      // Try the longest qualifier first: a.b.c.d → a.b.c, then b.c, then c
      const qualifier = parts.slice(0, -1);
      for (let i = 0; i < qualifier.length; i++) {
        const key = qualifier.slice(i).join('.').toLowerCase();
        const byName = nameToDataset.get(key);
        if (byName) {
          found.add(byName);
          break;
        }
        const candidates = aliasToDatasets.get(key);
        if (candidates && candidates.size === 1) {
          found.add([...candidates][0]);
          break;
        }
        if (candidates && candidates.size > 1) break; // ambiguous
      }
    }

    // 2. Unqualified field names (strip qualified chains first)
    const bare = text.replace(QUALIFIED_IDENT, ' ');
    for (const match of bare.matchAll(BARE_IDENT)) {
      const after = bare.slice((match.index ?? 0) + match[0].length);
      if (/^\s*\(/.test(after)) continue; // function call
      const candidates = fieldToDatasets.get(match[0].toLowerCase());
      if (candidates && candidates.size === 1) {
        found.add([...candidates][0]);
      }
    }
  }

  return datasets.map((d) => d.name).filter((n) => found.has(n));
}
