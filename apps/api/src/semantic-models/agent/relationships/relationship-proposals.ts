/**
 * Relationship proposals (SMQ.7, #315; docs/research/semantic-model-quality.md
 * §5.3 `propose_relationships`).
 *
 * Candidates are built in code (declared foreign keys, name and type
 * heuristics) and numbered (`c1`, `c2`, ...). One structured model call may
 * only pick candidate ids, or propose a new pair by exact dataset and field
 * names. Everything here is pure: the selection answer is sanitised (unknown
 * ids and invented names are dropped and counted, never guessed), and every
 * relationship that survives becomes a `ProposedRelationship` that
 * `prove_relationships` checks against the data, whatever its origin.
 */
import { z } from 'zod';
import type { OSIDataset, OSIRelationship } from '../osi/types';
import { candidateEnds, type CandidateSource, type RelationshipCandidate } from '../types/relationship-candidate';
import { TableKeys, datasetTable, isQueryDataset, type TableRef } from '../../sources/dataset-source';
import { extractFKSuffix, matchTableName } from '../utils/naming-heuristics';
import { knectaValue } from '../osi/knecta-extensions';
import { byUsage } from '../../evidence/observed-usage';
import { nullAsDefault } from '../../../common/schemas/null-as-default';

export type RelationshipOrigin = 'declared' | 'inferred' | 'model_suggested';

/** A relationship to prove: a candidate the model picked (or a declared key), or a pair it proposed. */
export interface ProposedRelationship {
  /** `c<n>` for a candidate, `m<n>` for a model proposal. */
  id: string;
  /** Name in the document (built in code, unique in the run). */
  name: string;
  /** Dataset names. */
  from: string;
  to: string;
  fromColumns: string[];
  toColumns: string[];
  fromSchema: string;
  fromTable: string;
  toSchema: string;
  toTable: string;
  origin: RelationshipOrigin;
  candidateSource?: CandidateSource;
  namingScore?: number;
  /** The column names support the join (declared, a name match). */
  nameEvidence: boolean;
  /** The `from` dataset is a junction (bridge) table. */
  junction?: boolean;
}

const ProposedPairSchema = z.object({
  from: z.string(),
  from_columns: z.array(z.string()),
  to: z.string(),
  to_columns: z.array(z.string()),
});

/** A property that is null or missing is left out; with neither there is no context (null), so the model gets the default one. */
const ModelAiContextSchema = z
  .object({
    instructions: z.string().nullish(),
    synonyms: z.array(z.string()).nullish(),
  })
  .transform(({ instructions, synonyms }): { instructions?: string; synonyms?: string[] } | null =>
    instructions == null && synonyms == null
      ? null
      : { ...(instructions != null ? { instructions } : {}), ...(synonyms != null ? { synonyms } : {}) },
  );

/** Model metrics and the model `ai_context` stay on this call until a later issue moves them. */
export const RelationshipSelectionSchema = z.object({
  selected_candidate_ids: nullAsDefault(z.array(z.string()), (): string[] => []),
  proposed_relationships: nullAsDefault(z.array(ProposedPairSchema), (): z.infer<typeof ProposedPairSchema>[] => []),
  model_ai_context: nullAsDefault(ModelAiContextSchema, () => null),
});

export type RelationshipSelection = z.infer<typeof RelationshipSelectionSchema>;

/** A candidate with its id, as the prompt shows it. */
export interface NumberedCandidate {
  id: string;
  candidate: RelationshipCandidate;
  from: string;
  to: string;
}

const norm = (s: unknown) => (typeof s === 'string' ? s.trim().toLowerCase() : '');

/**
 * The table of a dataset. A source that names none keeps its text, so a statement on it fails instead of reading
 * another table. A query dataset has no table: it goes by its own name, and its query never stands for a table name.
 */
export function tableOfDataset(dataset: (Pick<OSIDataset, 'source'> & { name?: string }) | undefined, name = ''): { schema: string; table: string } {
  if (isQueryDataset(dataset)) return { schema: '', table: name || dataset?.name || '' };
  return datasetTable(dataset) ?? { schema: '', table: String(dataset?.source ?? name) };
}

/**
 * Number the candidates that sit between two selected datasets: `c1`, `c2`, ...,
 * those that SQL joins most first (#1348), the others in input order.
 */
export function numberCandidates(candidates: RelationshipCandidate[], datasets: OSIDataset[]): NumberedCandidate[] {
  const out: NumberedCandidate[] = [];
  const keys = new TableKeys(datasets);
  const datasetAt = (end: TableRef) => {
    const key = keys.of(end);
    return key ? datasets.find((d) => keys.ofDataset(d) === key) : undefined;
  };
  for (const c of [...candidates].sort((a, b) => byUsage(a.usage, b.usage))) {
    if (c.isJunctionRelationship) continue; // never a many-to-many relationship (SMQ.7)
    const [from, to] = candidateEnds(c).map(datasetAt);
    if (!from || !to) continue;
    out.push({ id: `c${out.length + 1}`, candidate: c, from: from.name, to: to.name });
  }
  return out;
}

/**
 * The column names support the join (that SQL joins them says nothing of the names): a declared key, or a `from` column whose
 * name, without its key suffix, names the target table (`customer_id` →
 * `customers`), or a naming candidate with a table-name match, or one onto a
 * proven unique column of the same name.
 */
export function hasNameEvidence(input: {
  origin: RelationshipOrigin;
  candidateSource?: CandidateSource;
  namingScore?: number;
  fromColumns: string[];
  toColumns: string[];
  toTable: string;
}): boolean {
  if (input.origin === 'declared' || input.candidateSource === 'database_constraint') return true;
  // Found by its name: the words of both columns, and of the table, are the same
  if (input.candidateSource === 'proven_unique_column') return true;
  if (input.candidateSource === 'naming_pattern' && (input.namingScore ?? 0) >= 0.5) return true;
  return input.fromColumns.some((col, i) => {
    if (norm(col) === norm(input.toColumns[i]) && norm(col) !== 'id') return true;
    const suffix = extractFKSuffix(col);
    return !!suffix && matchTableName(suffix.prefix, [input.toTable]) !== null;
  });
}

/** A relationship name built in code: `<from>_to_<to>`, with the columns when the pair repeats. */
export function relationshipName(from: string, to: string, fromColumns: string[], used: Set<string>): string {
  const base = `${from}_to_${to}`;
  let name = used.has(base) ? `${from}_${fromColumns.join('_')}_to_${to}` : base;
  let n = 2;
  const stem = name;
  while (used.has(name)) name = `${stem}_${n++}`;
  used.add(name);
  return name;
}

export interface SanitisedSelection {
  relationships: ProposedRelationship[];
  /** Ids the model returned that are not candidates. */
  unknownIds: number;
  /** Proposed pairs dropped: a dataset or field name that does not exist, a malformed pair, or datasets of two sources. */
  droppedNames: number;
  /** Proposed pairs that were already a candidate (taken as picking it). */
  duplicateProposals: number;
  /** Non-declared candidates the model did not pick. */
  notPicked: number;
}

function findField(ds: OSIDataset, name: string): string | undefined {
  return (ds.fields ?? []).find((f) => norm(f.name) === norm(name))?.name;
}

function sameEnds(a: { from: string; to: string; fromColumns: string[]; toColumns: string[] }, b: typeof a): boolean {
  return (
    a.from === b.from &&
    a.to === b.to &&
    a.fromColumns.length === b.fromColumns.length &&
    a.fromColumns.every((c, i) => norm(c) === norm(b.fromColumns[i]) && norm(a.toColumns[i]) === norm(b.toColumns[i]))
  );
}

function fromCandidate(n: NumberedCandidate, used: Set<string>): ProposedRelationship {
  const c = n.candidate;
  const origin: RelationshipOrigin = c.source === 'database_constraint' ? 'declared' : 'inferred';
  return {
    id: n.id,
    name: relationshipName(n.from, n.to, c.fromColumns, used),
    from: n.from,
    to: n.to,
    fromColumns: [...c.fromColumns],
    toColumns: [...c.toColumns],
    fromSchema: c.fromSchema,
    fromTable: c.fromTable,
    toSchema: c.toSchema,
    toTable: c.toTable,
    origin,
    candidateSource: c.source,
    ...(typeof c.namingScore === 'number' ? { namingScore: c.namingScore } : {}),
    nameEvidence: hasNameEvidence({
      origin,
      candidateSource: c.source,
      namingScore: c.namingScore,
      fromColumns: c.fromColumns,
      toColumns: c.toColumns,
      toTable: c.toTable,
    }),
  };
}

/**
 * Turn the model's answer into relationships to prove. Declared keys always
 * go on (they are proven like the rest); a non-declared candidate only when
 * picked. A proposed pair must name existing datasets and fields exactly
 * (case aside) in one source, with the same number of columns on both sides; anything else
 * is dropped and counted. A `null` selection (the call failed) keeps the
 * declared keys only and leaves the other candidates unreviewed.
 */
export function sanitiseSelection(
  selection: Pick<RelationshipSelection, 'selected_candidate_ids' | 'proposed_relationships'> | null,
  numbered: NumberedCandidate[],
  datasets: OSIDataset[],
): SanitisedSelection {
  const keys = new TableKeys(datasets);
  const scopeOf = (d: OSIDataset) => keys.scopeOf(datasetTable(d) ?? {});
  const used = new Set<string>();
  const byId = new Map(numbered.map((n) => [n.id.toLowerCase(), n]));
  const picked = new Set<string>();
  let unknownIds = 0;
  for (const raw of selection?.selected_candidate_ids ?? []) {
    const n = byId.get(norm(raw));
    if (n) picked.add(n.id);
    else unknownIds += 1;
  }
  for (const n of numbered) if (n.candidate.source === 'database_constraint') picked.add(n.id);

  const relationships = numbered.filter((n) => picked.has(n.id)).map((n) => fromCandidate(n, used));

  let droppedNames = 0;
  let duplicateProposals = 0;
  let m = 0;
  for (const p of selection?.proposed_relationships ?? []) {
    const fromDs = datasets.find((d) => norm(d.name) === norm(p.from));
    const toDs = datasets.find((d) => norm(d.name) === norm(p.to));
    const fromCols = (p.from_columns ?? []).map((c) => (fromDs ? findField(fromDs, c) : undefined));
    const toCols = (p.to_columns ?? []).map((c) => (toDs ? findField(toDs, c) : undefined));
    if (
      !fromDs ||
      !toDs ||
      // Between two sources, or where that cannot be told: not proposed here (#645)
      scopeOf(fromDs) === null ||
      scopeOf(fromDs) !== scopeOf(toDs) ||
      fromCols.length === 0 ||
      fromCols.length !== toCols.length ||
      fromCols.some((c) => !c) ||
      toCols.some((c) => !c) ||
      (fromDs === toDs && fromCols.every((c, i) => norm(c) === norm(toCols[i])))
    ) {
      droppedNames += 1;
      continue;
    }
    const ends = { from: fromDs.name, to: toDs.name, fromColumns: fromCols as string[], toColumns: toCols as string[] };
    if (relationships.some((r) => sameEnds(r, ends))) {
      duplicateProposals += 1;
      continue;
    }
    const candidate = numbered.find((n) => sameEnds({ from: n.from, to: n.to, fromColumns: n.candidate.fromColumns, toColumns: n.candidate.toColumns }, ends));
    if (candidate) {
      duplicateProposals += 1;
      relationships.push(fromCandidate(candidate, used));
      continue;
    }
    const f = tableOfDataset(fromDs);
    const t = tableOfDataset(toDs);
    m += 1;
    relationships.push({
      id: `m${m}`,
      name: relationshipName(ends.from, ends.to, ends.fromColumns, used),
      ...ends,
      fromSchema: f.schema,
      fromTable: f.table,
      toSchema: t.schema,
      toTable: t.table,
      origin: 'model_suggested',
      nameEvidence: hasNameEvidence({ origin: 'model_suggested', fromColumns: ends.fromColumns, toColumns: ends.toColumns, toTable: t.table }),
    });
  }
  return {
    relationships,
    unknownIds,
    droppedNames,
    duplicateProposals,
    notPicked: numbered.filter((n) => !relationships.some((r) => r.id === n.id)).length,
  };
}

/** The data type of a field of a dataset (Knecta extension), or null. */
export function fieldDataType(ds: OSIDataset | undefined, field: string): string | null {
  const f = (ds?.fields ?? []).find((x) => norm(x.name) === norm(field));
  const v = f ? knectaValue(f, 'data_type') : undefined;
  return typeof v === 'string' && v ? v : null;
}

export type RelationshipCardinality = 'one_to_one' | 'many_to_one';

/**
 * The Ossie fragment of a relationship. Knecta values (where it came from,
 * the cardinality from the proof, the proof outcome) go in the Knecta
 * extension, not in `ai_context`; Ossie 0.1.1 has no cardinality field.
 */
export function relationshipFragment(
  r: ProposedRelationship,
  knecta: { cardinality?: RelationshipCardinality; checkStatus?: string; crossSource?: boolean } = {},
): OSIRelationship {
  const values: Record<string, unknown> = {
    source: r.origin === 'model_suggested' ? 'model_suggested' : r.candidateSource ?? r.origin,
  };
  if (knecta.cardinality) values.cardinality = knecta.cardinality;
  if (knecta.checkStatus) values.check_status = knecta.checkStatus;
  if (knecta.crossSource) values.cross_source = true;
  return {
    name: r.name,
    from: r.from,
    to: r.to,
    from_columns: [...r.fromColumns],
    to_columns: [...r.toColumns],
    custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) }],
  } as OSIRelationship;
}
