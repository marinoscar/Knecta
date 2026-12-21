/**
 * Reading `dataset.field` references out of Ossie mapping expressions, and the
 * dataset/field index of a stored semantic model. Pure; no expression is
 * evaluated (epic #202, 4.10).
 */
import type { SemanticModelLike } from './business.types';

export interface FieldReference {
  dataset: string;
  field: string;
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const CHAIN = new RegExp(String.raw`${IDENT}(?:\s*\.\s*${IDENT})+`, 'g');

function unquote(identifier: string): string {
  if (identifier.startsWith('"') && identifier.endsWith('"')) {
    return identifier.slice(1, -1).replace(/""/g, '"');
  }
  return identifier;
}

function splitChain(chain: string): string[] {
  const parts: string[] = [];
  const re = new RegExp(IDENT, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(chain)) !== null) parts.push(unquote(m[0]));
  return parts;
}

/**
 * Every `dataset.field` reference of a SQL expression, in order, without
 * duplicates. String literals ('...') are skipped; double-quoted identifiers
 * are unquoted. In a longer chain (`a.b.c`) the first two parts are taken.
 */
export function expressionFieldRefs(expression: string): FieldReference[] {
  if (typeof expression !== 'string' || expression.length === 0) return [];
  // Blank out single-quoted string literals ('' escapes a quote).
  const code = expression.replace(/'(?:[^']|'')*'/g, (s) => ' '.repeat(s.length));
  const seen = new Set<string>();
  const refs: FieldReference[] = [];
  let m: RegExpExecArray | null;
  CHAIN.lastIndex = 0;
  while ((m = CHAIN.exec(code)) !== null) {
    // A chain that continues a number (1.5) or follows a dot is not a reference.
    const before = code[m.index - 1];
    if (before !== undefined && /[0-9.]/.test(before)) continue;
    const parts = splitChain(m[0]);
    if (parts.length < 2) continue;
    const ref = { dataset: parts[0], field: parts[1] };
    const key = `${ref.dataset}\u0000${ref.field}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push(ref);
  }
  return refs;
}

/** Datasets of a semantic model, keyed by lower-cased name, with lower-cased field names. */
export type SemanticModelIndex = Map<string, { name: string; fields: Map<string, string> }>;

/**
 * Index the dataset and field names of a semantic model. Accepts the stored
 * Knecta 0.1.1 shape (`{ semantic_model: [{ datasets }] }`) and a bare
 * `{ datasets }`. Returns null when the input has no readable datasets.
 * Names compare case-insensitively (SQL identifiers).
 */
export function indexSemanticModel(model: unknown): SemanticModelIndex | null {
  if (!model || typeof model !== 'object') return null;
  const m = model as SemanticModelLike;
  const datasets: NonNullable<SemanticModelLike['datasets']> = [];
  if (Array.isArray(m.semantic_model)) {
    for (const def of m.semantic_model) {
      if (def && Array.isArray(def.datasets)) datasets.push(...def.datasets);
    }
  }
  if (Array.isArray(m.datasets)) datasets.push(...m.datasets);
  if (datasets.length === 0 && !Array.isArray(m.semantic_model) && !Array.isArray(m.datasets)) {
    return null;
  }
  const index: SemanticModelIndex = new Map();
  for (const ds of datasets) {
    if (!ds || typeof ds.name !== 'string') continue;
    const fields = new Map<string, string>();
    for (const f of Array.isArray(ds.fields) ? ds.fields : []) {
      if (f && typeof f.name === 'string') fields.set(f.name.toLowerCase(), f.name);
    }
    index.set(ds.name.toLowerCase(), { name: ds.name, fields });
  }
  return index;
}
