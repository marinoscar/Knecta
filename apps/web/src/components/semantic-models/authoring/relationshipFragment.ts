/**
 * One relationship as an Ossie 0.1.1 fragment (#624): read what the form
 * shows and write an edit into a copy. Pure.
 *
 * Ossie 0.1.1 has no key for two of the form's fields. The cardinality is a
 * Knecta extension value; the description is `ai_context.instructions`, the
 * note the review list and the AI runs read.
 */
import type { Fragment } from '../../../services/semanticModelAuthoring';
import { knectaValue, setKnectaValue } from '../review/datasetDocument';

type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.map(text) : []);

export type Cardinality = 'many_to_one' | 'one_to_one';

export interface ColumnPair {
  from: string;
  to: string;
}

/** A dataset a relationship can start or end at, with the names of its fields. */
export interface RelationshipDataset {
  name: string;
  fields: string[];
}

export interface RelationshipValues {
  name: string;
  from: string;
  to: string;
  /** Never empty: a relationship without columns shows one blank pair. */
  pairs: ColumnPair[];
  /** '' when the fragment does not say. */
  cardinality: Cardinality | '';
  description: string;
}

function descriptionOf(ctx: unknown): string {
  if (typeof ctx === 'string') return ctx;
  if (!isObj(ctx)) return '';
  return text(ctx.instructions) || text(ctx.notes);
}

export function relationshipValues(fragment: Fragment): RelationshipValues {
  const from = texts(fragment.from_columns);
  const to = texts(fragment.to_columns);
  const pairs = Array.from({ length: Math.max(from.length, to.length, 1) }, (_, i) => ({ from: from[i] ?? '', to: to[i] ?? '' }));
  const c = knectaValue(fragment, 'cardinality');
  return {
    name: text(fragment.name),
    from: text(fragment.from),
    to: text(fragment.to),
    pairs,
    cardinality: c === 'many_to_one' || c === 'one_to_one' ? c : '',
    description: descriptionOf(fragment.ai_context),
  };
}

/** A copy of the fragment with some values changed; every other key stays. */
export function withRelationshipValues(fragment: Fragment, change: Partial<RelationshipValues>): Fragment {
  const out = JSON.parse(JSON.stringify(fragment)) as Obj;
  if (change.name !== undefined) out.name = change.name;
  if (change.from !== undefined) out.from = change.from;
  if (change.to !== undefined) out.to = change.to;
  if (change.pairs !== undefined) {
    out.from_columns = change.pairs.map((p) => p.from);
    out.to_columns = change.pairs.map((p) => p.to);
  }
  if (change.cardinality !== undefined) setKnectaValue(out, 'cardinality', change.cardinality || undefined);
  if (change.description !== undefined) {
    const { notes: _notes, instructions: _instructions, ...rest } = isObj(out.ai_context) ? out.ai_context : {};
    const next = change.description === '' ? rest : { ...rest, instructions: change.description };
    if (Object.keys(next).length > 0) out.ai_context = next;
    else delete out.ai_context;
  }
  return out;
}

/** The draft of a new relationship, with what is known already filled in. */
export function newRelationshipFragment(values: Partial<RelationshipValues> = {}): Fragment {
  return withRelationshipValues(
    { name: '', from: '', to: '', from_columns: [''], to_columns: [''] },
    { cardinality: 'many_to_one', ...values },
  );
}

/** The datasets of a stored document; an unsaved one is added, or replaces the one of its name. */
export function relationshipDatasets(document: unknown, unsaved?: Fragment | null): RelationshipDataset[] {
  const def = isObj(document) && Array.isArray(document.semantic_model) ? document.semantic_model[0] : null;
  const stored: unknown[] = isObj(def) && Array.isArray(def.datasets) ? def.datasets : [];
  const own = text(unsaved?.name);
  return [...(unsaved && own ? [unsaved] : []), ...stored.filter((d) => isObj(d) && d.name !== own)]
    .filter((d): d is Obj => isObj(d) && text(d.name) !== '')
    .map((d) => ({ name: d.name as string, fields: (Array.isArray(d.fields) ? d.fields : []).map((f: unknown) => (isObj(f) ? text(f.name) : '')).filter(Boolean) }));
}

/** The names of the document's relationships. */
export function relationshipNames(document: unknown): string[] {
  const def = isObj(document) && Array.isArray(document.semantic_model) ? document.semantic_model[0] : null;
  const list: unknown[] = isObj(def) && Array.isArray(def.relationships) ? def.relationships : [];
  return list.map((r) => (isObj(r) ? text(r.name) : '')).filter(Boolean);
}

const lower = (s: string) => s.trim().toLowerCase();

/** `returns_to_orders`, or `returns_to_orders_2` when that name is taken; '' until both datasets are known. */
export function proposedName(from: string, to: string, taken: string[]): string {
  if (!from || !to) return '';
  const used = new Set(taken.map(lower));
  const base = `${from}_to_${to}`;
  if (!used.has(lower(base))) return base;
  let n = 2;
  while (used.has(lower(`${base}_${n}`))) n += 1;
  return `${base}_${n}`;
}

/** The name is still the proposal (or blank), so it may follow the datasets. */
export function isProposedName(v: Pick<RelationshipValues, 'name' | 'from' | 'to'>, taken: string[]): boolean {
  return v.name.trim() === '' || v.name === proposedName(v.from, v.to, taken);
}

/**
 * Change an end. Its columns that the new dataset does not have are cleared,
 * and with `rename` a name that is still the proposal follows.
 */
export function withEnds(fragment: Fragment, ends: { from?: string; to?: string }, datasets: RelationshipDataset[], taken: string[], rename: boolean): Fragment {
  const v = relationshipValues(fragment);
  const next = { from: ends.from ?? v.from, to: ends.to ?? v.to };
  const has = (dataset: string, column: string) => datasets.find((d) => d.name === dataset)?.fields.includes(column) ?? false;
  const keep = (side: 'from' | 'to', column: string) => (next[side] === v[side] || has(next[side], column) ? column : '');
  return withRelationshipValues(fragment, {
    ...next,
    pairs: v.pairs.map((p) => ({ from: keep('from', p.from), to: keep('to', p.to) })),
    ...(rename && isProposedName(v, taken) ? { name: proposedName(next.from, next.to, taken) } : {}),
  });
}

/** The two ends change places, with their columns. */
export function withEndsSwapped(fragment: Fragment, taken: string[], rename: boolean): Fragment {
  const v = relationshipValues(fragment);
  return withRelationshipValues(fragment, {
    from: v.to,
    to: v.from,
    pairs: v.pairs.map((p) => ({ from: p.to, to: p.from })),
    ...(rename && isProposedName(v, taken) ? { name: proposedName(v.to, v.from, taken) } : {}),
  });
}

/** What the draft still lacks, in a sentence; null when it can be saved. */
export function missingInRelationship(fragment: Fragment, taken: string[], fixed?: string): string | null {
  const v = relationshipValues(fragment);
  if (!v.from || !v.to) return 'Choose the two datasets to save.';
  if (fixed && v.from !== fixed && v.to !== fixed) return `One of the two datasets has to be ${fixed}.`;
  if (v.pairs.some((p) => !p.from || !p.to)) return 'Choose both columns of every pair to save.';
  if (v.name.trim() === '') return 'Give it a name to save.';
  if (taken.some((n) => lower(n) === lower(v.name))) return `Another relationship is named ${v.name}. Choose another name.`;
  return null;
}

/** Two fragments join the same columns the same way. */
export function sameJoin(a: Fragment, b: Fragment): boolean {
  const key = (f: Fragment) => {
    const v = relationshipValues(f);
    return JSON.stringify([v.from, v.to, v.pairs.map((p) => `${p.from}=${p.to}`).sort(), v.cardinality]);
  };
  return key(a) === key(b);
}

export const CARDINALITY_LABEL: Record<Cardinality, string> = { many_to_one: 'Many to one', one_to_one: 'One to one' };

/** `order_id = order_id · Many to one`. */
export function joinSummary(fragment: Fragment): { columns: string; cardinality: string } {
  const v = relationshipValues(fragment);
  return { columns: v.pairs.map((p) => `${p.from} = ${p.to}`).join(', '), cardinality: v.cardinality ? CARDINALITY_LABEL[v.cardinality] : 'Cardinality not set' };
}
