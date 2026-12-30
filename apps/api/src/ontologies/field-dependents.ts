/**
 * OD.16 (#584): what depends on a field of a semantic model, over the model
 * and every ontology built on it. Reads only. A plain function and not a
 * service, because `OntologiesModule` imports `SemanticModelsModule`, which
 * uses it.
 *
 * CH.5 (#1166): and how many use an element, which change history shows.
 *
 * Verified-query SQL is read here and never returned.
 */
import type { PrismaService } from '../prisma/prisma.service';
import { sqlDialectOf } from '../common/sql/sql-analysis';
import type { OSISemanticModel } from '../semantic-models/agent/osi/types';
import { extractElements, type DocElement } from '../semantic-models/elements/element-document';
import { mentions } from '../semantic-models/elements/field-remap';
import { sourceNames } from '../semantic-models/sources/dataset-source';
import type { ModelSource } from '../semantic-models/sources/source-rows';
import { mappingFieldRefs } from './business/business-seed';
import type { ConceptMapping } from './business/business.types';
import { buildDependencyIndex, type DependencyIndex, type DependencyInput } from './doctor/dependency-index';
import { decideQuerySource } from './verified-queries/verified-query-source';

export interface FieldDependents {
  /** Element keys, sorted. */
  relationships: string[];
  metrics: string[];
  /** Computed fields, by element key. */
  fields: string[];
  concepts: { id: string; ontologyId: string; name: string }[];
  /** `unread`: the SQL could not be read with certainty, and it holds the column's name. */
  verifiedQueries: { id: string; ontologyId: string; question: string; unread?: true }[];
}

/** Every ontology on a semantic model, with its concept mappings and verified queries. The one read of this file. */
const readOntologies = (prisma: Pick<PrismaService, 'ontology'>, semanticModelId: string) =>
  prisma.ontology.findMany({
    where: { semanticModelId },
    select: {
      id: true,
      concepts: { select: { id: true, name: true, mapping: { select: { objectMappings: true, linkMappings: true } } }, orderBy: { name: 'asc' } },
      verifiedQueries: { select: { id: true, question: true, sql: true, status: true, sourceKey: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
type Client = Parameters<typeof readOntologies>[0];
type OntologyUses = Pick<Awaited<ReturnType<typeof readOntologies>>[number], 'concepts' | 'verifiedQueries'>;

const conceptMappingsOf = (ontology: Pick<OntologyUses, 'concepts'>): DependencyInput['conceptMappings'] =>
  ontology.concepts.flatMap((c) => {
    if (!c.mapping) return [];
    const mapping = { concept: c.name, object_mappings: c.mapping.objectMappings, link_mappings: c.mapping.linkMappings };
    const fields = mappingFieldRefs(mapping as unknown as ConceptMapping);
    return [{ concept: c.name, domain: null, datasets: [...new Set(fields.map((f) => f.dataset))], fields }];
  });

export async function readFieldDependents(
  db: Client,
  target: { semanticModelId: string; model: unknown; databaseType: string | null; dataset: string; field: string; column: string },
): Promise<FieldDependents> {
  const ontologies = await readOntologies(db, target.semanticModelId);

  const impactIn = (ontology: OntologyUses) => {
    const index = buildDependencyIndex({
      model: target.model as OSISemanticModel,
      dialect: sqlDialectOf(target.databaseType),
      conceptMappings: conceptMappingsOf(ontology),
      verifiedQueries: ontology.verifiedQueries,
      valueIndexFields: [],
    });
    const unresolved = new Set(index.unresolved.filter((u) => u.kind === 'verified_query').map((u) => u.key));
    return { affects: index.impactOfField(target.dataset, target.field), unresolved };
  };

  // The model part is the same in every ontology, and is wanted without one too
  const { affects } = impactIn({ concepts: [], verifiedQueries: [] });
  const out: FieldDependents = {
    relationships: affects.relationships.map((r) => r.key),
    metrics: affects.metrics.map((r) => r.key),
    fields: affects.fields.map((r) => r.key),
    concepts: [],
    verifiedQueries: [],
  };
  for (const ontology of ontologies) {
    if (ontology.concepts.length === 0 && ontology.verifiedQueries.length === 0) continue;
    const { affects: here, unresolved } = impactIn(ontology);
    const concepts = new Set(here.concepts.map((c) => c.key));
    const queries = new Set(here.verifiedQueries.map((q) => q.key));
    for (const c of ontology.concepts) if (concepts.has(c.name)) out.concepts.push({ id: c.id, ontologyId: ontology.id, name: c.name });
    for (const q of ontology.verifiedQueries) {
      const { id, question } = q;
      if (queries.has(id)) out.verifiedQueries.push({ id, ontologyId: ontology.id, question });
      else if (unresolved.has(id) && mentions(q.sql, target.column)) out.verifiedQueries.push({ id, ontologyId: ontology.id, question, unread: true });
    }
  }
  return out;
}

/** How many use an element. Null when that cannot be told: never 0 for something that was not read. */
export interface ElementUses {
  /** Active verified queries, over every ontology on the model. */
  verifiedQueries: number | null;
  concepts: number | null;
  metrics: number | null;
}

export const UNKNOWN_USES: Readonly<ElementUses> = { verifiedQueries: null, concepts: null, metrics: null };

type Starts = (index: DependencyIndex) => ReturnType<DependencyIndex['impactOfDataset']>[];

type UsesTarget = { semanticModelId: string; model: unknown; sources: readonly ModelSource[] };

const usesCanBeTold = (w: { kind: string }): boolean => w.kind === 'dataset' || w.kind === 'field' || w.kind === 'metric';

/** The model and each of its ontologies as dependency indexes, with the active verified queries that could not be read. */
async function readUses(db: Client, { semanticModelId, model, sources }: UsesTarget) {
  const elements = new Map(extractElements(model).map((e) => [`${e.kind}:${e.key}`, e]));
  const indexOf = (ontology: OntologyUses) =>
    buildDependencyIndex({
      model: model as OSISemanticModel,
      dialect: sqlDialectOf(sources[0]?.dbType ?? null),
      conceptMappings: conceptMappingsOf(ontology),
      verifiedQueries: ontology.verifiedQueries.map(({ id, sql, status, sourceKey }) => {
        if (sources.length < 2) return { id, sql, status };
        const decision = decideQuerySource(model, sources, sql, sourceKey);
        return { id, sql, status, source: decision.status === 'source' ? { key: decision.source.key, dialect: sqlDialectOf(decision.source.dbType) } : null };
      }),
      valueIndexFields: [],
      sources,
    });
  // The model part is the same in every ontology, and is wanted without one too
  const own = indexOf({ concepts: [], verifiedQueries: [] });
  const ontologies = (await readOntologies(db, semanticModelId))
    .filter((o) => o.concepts.length > 0 || o.verifiedQueries.length > 0)
    .map((ontology) => {
      const index = indexOf(ontology);
      const active = ontology.verifiedQueries.filter((q) => q.status === 'active');
      const unread = new Set(index.unresolved.filter((u) => u.kind === 'verified_query').map((u) => u.key));
      return { id: ontology.id, concepts: ontology.concepts, index, active, unread: active.filter((q) => unread.has(q.id)) };
    });
  return { elements, own, ontologies };
}

/**
 * What of the current model and its ontologies uses each of the elements
 * (`kind` and `key` as in `semantic_model_elements`). Of a dataset or a field:
 * what reads it, directly or through a computed field. Of a metric: the
 * concepts and the verified queries over the fields it reads, since neither
 * names a metric. `UNKNOWN_USES` for any other kind and for an element that
 * the model does not have.
 */
export async function readElementUses(db: Client, target: UsesTarget, wanted: readonly { kind: string; key: string }[]): Promise<ElementUses[]> {
  if (!wanted.some(usesCanBeTold)) return wanted.map(() => UNKNOWN_USES);
  const { elements, own, ontologies } = await readUses(db, target);
  const unreadFormulas = own.unresolved.flatMap((u) => {
    const e = u.kind === 'verified_query' ? undefined : elements.get(`${u.kind === 'metric' ? 'metric' : 'field'}:${u.key}`);
    return e ? [{ key: e.key, text: expressionText(e.fragment) }] : [];
  });

  return wanted.map(({ kind, key }) => {
    const element = elements.get(`${kind}:${key}`);
    const uses = element && startsOf(element, own);
    if (!uses) return UNKNOWN_USES;
    const { starts, names } = uses;
    let concepts = 0;
    let queries: number | null = 0;
    for (const { index, active, unread } of ontologies) {
      const affects = starts(index);
      concepts += new Set(affects.flatMap((a) => a.concepts.map((c) => c.key))).size;
      const reading = new Set(affects.flatMap((a) => a.verifiedQueries.map((q) => q.key)));
      if (unread.some((q) => !reading.has(q.id) && names.some((n) => mentions(q.sql, n)))) queries = null;
      if (queries !== null) queries += active.filter((q) => reading.has(q.id)).length;
    }
    if (kind === 'metric') return { verifiedQueries: queries, concepts, metrics: 0 };
    const metrics = new Set(starts(own).flatMap((a) => a.metrics.map((m) => m.key)));
    const unread = unreadFormulas.some((f) => f.key !== key && !metrics.has(f.key) && names.some((n) => mentions(f.text, n)));
    return { verifiedQueries: queries, concepts, metrics: unread ? null : metrics.size };
  });
}

/** What names an element or reads what it reads, over every ontology on the model. */
export interface ElementUsers {
  /** Active ones only. */
  verifiedQueries: { ontologyId: string; id: string; question: string }[];
  concepts: { ontologyId: string; name: string }[];
}

/**
 * CH.6 (#1167): which verified queries and concepts use an element of `model`,
 * by the rules of `readElementUses`. A query that cannot be read and mentions
 * the element is listed too: it may use it. Empty for a kind that has none.
 */
export async function readElementUsers(db: Client, target: UsesTarget, wanted: { kind: string; key: string }): Promise<ElementUsers> {
  const out: ElementUsers = { verifiedQueries: [], concepts: [] };
  if (!usesCanBeTold(wanted)) return out;
  const uses = await readUses(db, target);
  for (const { ontology, affects, queries } of usersIn(uses, [wanted])) {
    for (const name of new Set(affects.flatMap((a) => a.concepts.map((c) => c.key)))) out.concepts.push({ ontologyId: ontology.id, name });
    out.verifiedQueries.push(...queries);
  }
  return out;
}

/** What the mapping of one concept names that the changed model does not have. */
export interface LostMapping {
  ontologyId: string;
  concept: string;
  refs: { dataset: string; field: string }[];
}

/**
 * CH.7 (#1168): what stops working, or may, when `model` becomes `after`. The
 * verified queries that use one of the `touched` datasets and fields of
 * `model`, by the same rules; and the concepts whose mapping names a dataset
 * or a field that `model` has and `after` does not. `renamedAway` (OSL.9,
 * #1512): names, without letter case, that are gone even when `after` has them
 * again for something else, as two swapped names.
 */
export async function readUsersOfChange(
  db: Client,
  target: UsesTarget,
  {
    after,
    touched,
    renamedAway,
  }: { after: unknown; touched: readonly { kind: 'dataset' | 'field'; key: string }[]; renamedAway?: ReadonlySet<string> },
): Promise<ElementUsers & { lost: LostMapping[] }> {
  const out: ElementUsers & { lost: LostMapping[] } = { verifiedQueries: [], concepts: [], lost: [] };
  const uses = await readUses(db, target);
  if (uses.ontologies.length === 0) return out;
  const [now, then] = [mappableNames(target.model), mappableNames(after)];
  const lost = (name: string) => now.has(name) && (!then.has(name) || (renamedAway?.has(name) ?? false));
  for (const { ontology, queries } of usersIn(uses, touched)) {
    out.verifiedQueries.push(...queries);
    for (const { concept, fields } of conceptMappingsOf(ontology)) {
      const refs = fields.filter((f) => lost(`${f.dataset}.${f.field}`.toLowerCase()) || lost(f.dataset.toLowerCase()));
      if (refs.length === 0) continue;
      out.concepts.push({ ontologyId: ontology.id, name: concept });
      out.lost.push({ ontologyId: ontology.id, concept, refs: refs.map(({ dataset, field }) => ({ dataset, field })) });
    }
  }
  return out;
}

/** The names of the datasets and fields that a concept mapping can use, without letter case. */
export const mappableNames = (model: unknown): Set<string> =>
  new Set(extractElements(model).flatMap((e) => (e.kind === 'dataset' || e.kind === 'field' ? [e.key.toLowerCase()] : [])));

/** Per ontology: what the elements affect there, and the active verified queries that use one of them. */
function usersIn({ elements, own, ontologies }: Awaited<ReturnType<typeof readUses>>, wanted: readonly { kind: string; key: string }[]) {
  const uses = wanted.flatMap(({ kind, key }) => {
    const element = elements.get(`${kind}:${key}`);
    return (element && startsOf(element, own)) ?? [];
  });
  return ontologies.map((ontology) => {
    const affects = uses.flatMap((u) => u.starts(ontology.index));
    const reading = new Set(affects.flatMap((a) => a.verifiedQueries.map((q) => q.key)));
    for (const q of ontology.unread) if (uses.some((u) => u.names.some((n) => mentions(q.sql, n)))) reading.add(q.id);
    const queries = ontology.active.flatMap(({ id, question }) => (reading.has(id) ? [{ ontologyId: ontology.id, id, question }] : []));
    return { ontology, affects, queries };
  });
}

/** Where to look for what uses an element, and the names under which a text that could not be read may use it. Null when that cannot be told. */
function startsOf(element: DocElement, own: DependencyIndex): { starts: Starts; names: string[] } | null {
  const { kind, key, name, dataset, fragment } = element;
  if (kind === 'dataset') {
    return { starts: (index) => [index.impactOfDataset(name)], names: [name, sourceNames(fragment.source)?.at(-1) ?? name] };
  }
  if (kind === 'field') {
    if (!dataset || own.unresolved.some((u) => u.kind === 'computed_field' && u.key === key)) return null;
    // The words of the expression: the column, or all that a computed field may name
    const words = expressionText(fragment).match(/[\p{L}_][\p{L}\p{N}_$]*/gu) ?? [];
    const names = [...new Set([name, ...words])];
    return { starts: (index) => [index.impactOfField(dataset, name)], names };
  }
  if (kind !== 'metric') return null;
  const refs = own.referencesOfMetric(key);
  if (!refs || own.unresolved.some((u) => u.kind === 'metric' && u.key === key)) return null;
  return {
    starts: (index) => [
      ...refs.columns.map((c) => index.impactOfColumn(c.dataset, c.column)),
      ...refs.fields.map((f) => index.impactOfField(f.dataset, f.field)),
    ],
    names: [...new Set([...refs.columns.map((c) => c.column), ...refs.fields.map((f) => f.field)])],
  };
}

/** The formulas of a field or a metric, one after the other. */
function expressionText(fragment: Record<string, unknown>): string {
  const { dialects } = (fragment.expression ?? {}) as { dialects?: unknown };
  return (Array.isArray(dialects) ? dialects : []).map((d) => (typeof d?.expression === 'string' ? d.expression : '')).join('\n');
}
