/**
 * Mapping status of the business layer (epic #202, 4.5). Pure: derived in
 * code from a concept, its mapping and the stored semantic model. Nobody
 * types a status (invariant 4 of epic 4.1).
 *
 * | Status        | Label             | Rule |
 * |---------------|-------------------|------|
 * | `none`        | No data yet       | No object mapping (a relationship: no link mapping). |
 * | `conflicting` | Sources disagree  | Several object mappings on different datasets, and `knecta:preferred_source` names none of them. |
 * | `partial`     | Partly mapped     | An attribute or link has no mapping, or an expression names a dataset or field the semantic model lacks. |
 * | `mapped`      | Mapped            | Everything else. |
 *
 * Value types and calculated concepts and relationships take no status (null).
 */
import { expressionFieldRefs, indexSemanticModel, type SemanticModelIndex } from './business-expressions';
import type {
  ConceptDocument,
  ConceptMapping,
  LinkMapping,
  ObjectMapping,
  ReferentMapping,
  RelationshipDocument,
  RelationshipKind,
} from './business.types';
import { classifyRelationship, knectaAnnotations } from './business-validator';

export type MappingStatus = 'none' | 'partial' | 'conflicting' | 'mapped';

/**
 * Why a status is not `mapped`.
 * - `no_object_mapping`: the concept has no object mapping (status `none`).
 * - `no_link_mapping`: the relationship is not populated by the mapping (status `none`).
 * - `unmapped_members`: the concept is mapped, but an attribute or link is not (`partial`).
 * - `unknown_dataset`: an expression names a dataset the semantic model lacks (`partial`).
 * - `unknown_field`: an expression names a field its dataset lacks (`partial`).
 * - `several_sources`: object mappings draw on different datasets with no preferred source (`conflicting`).
 */
export type MappingStatusReason =
  | 'no_object_mapping'
  | 'no_link_mapping'
  | 'unmapped_members'
  | 'unknown_dataset'
  | 'unknown_field'
  | 'several_sources';

/** UI labels; colour is never the only signal. */
export const MAPPING_STATUS_LABELS: Record<MappingStatus, string> = {
  none: 'No data yet',
  partial: 'Partly mapped',
  conflicting: 'Sources disagree',
  mapped: 'Mapped',
};

export interface StatusOf {
  /** Null for value types and calculated concepts or relationships. */
  status: MappingStatus | null;
  /** The first of `reasons`; null when mapped or without status. */
  reason: MappingStatusReason | null;
  /** Every reason that applies, most important first. */
  reasons: MappingStatusReason[];
}

export interface RelationshipStatus extends StatusOf {
  /** Relationship name (unqualified). */
  name: string;
  kind: RelationshipKind;
}

/** A dataset the mapping reads, with what reads it (`object` or relationship names). */
export interface MappedSource {
  /** The dataset name as the semantic model spells it (as written when unknown to the model). */
  dataset: string;
  via: string[];
  /** False when the semantic model has no such dataset (no MAPS_TO edge is drawn). */
  known: boolean;
}

export interface ConceptStatus extends StatusOf {
  /** One entry per relationship of the concept, in document order. */
  relationships: RelationshipStatus[];
  /** Datasets referenced by the mapping, in first-seen order. */
  sources: MappedSource[];
}

const NO_STATUS: StatusOf = { status: null, reason: null, reasons: [] };

function done(status: MappingStatus, reasons: MappingStatusReason[]): StatusOf {
  return { status, reason: reasons[0] ?? null, reasons };
}

function toIndex(semanticModel: unknown): SemanticModelIndex | null {
  if (semanticModel instanceof Map) return semanticModel as SemanticModelIndex;
  return indexSemanticModel(semanticModel);
}

/**
 * How many concepts can have data, and how many have it (OSL.1, #1504): the
 * one count behind the ontology page and `GET /semantic-models/:id/ontologies`.
 * Takes the status of each entity concept; null (value types and calculated
 * concepts) is not counted, as in `BusinessSummary.status`.
 */
export function conceptDataCounts(statuses: Iterable<MappingStatus | null>): { total: number; withData: number } {
  let total = 0;
  let withData = 0;
  for (const status of statuses) {
    if (status === null) continue;
    total += 1;
    if (status === 'mapped' || status === 'partial') withData += 1;
  }
  return { total, withData };
}

// ---------------------------------------------------------------------------
// Walking a concept mapping
// ---------------------------------------------------------------------------

/** One expression of the mapping and what it populates. */
interface ExpressionUse {
  expression: string;
  /** `object` (finds the concept's objects) or the unqualified relationship name. */
  via: string;
  /** Index of the object mapping it belongs to, for `several_sources`. */
  objectMapping?: number;
}

function referentExpressions(rm: ReferentMapping): string[] {
  const out: string[] = [];
  if (typeof rm.expression === 'string') out.push(rm.expression);
  for (const nested of rm.referent_mappings ?? []) if (nested) out.push(...referentExpressions(nested));
  return out;
}

function objectExpressions(om: ObjectMapping | undefined): string[] {
  if (!om) return [];
  const out: string[] = [];
  if (typeof om.expression === 'string') out.push(om.expression);
  for (const rm of om.referent_mappings ?? []) if (rm) out.push(...referentExpressions(rm));
  return out;
}

/** The relationship of `concept` a mapping name refers to (bare or `Concept.name`), or null. */
function ownRelationship(ref: string | undefined, concept: string, names: Set<string>): string | null {
  if (typeof ref !== 'string' || ref.length === 0) return null;
  if (names.has(ref)) return ref;
  const prefix = `${concept}.`;
  if (ref.startsWith(prefix) && names.has(ref.slice(prefix.length))) return ref.slice(prefix.length);
  return null;
}

interface MappingWalk {
  uses: ExpressionUse[];
  /** Relationships of the concept the mapping populates. */
  mapped: Set<string>;
  objectMappingCount: number;
}

function walkMapping(concept: ConceptDocument, mapping: ConceptMapping | null): MappingWalk {
  const names = new Set((concept.relationships ?? []).map((r) => r.name));
  const walk: MappingWalk = { uses: [], mapped: new Set(), objectMappingCount: 0 };
  if (!mapping) return walk;

  // Referent mappings at the top of an object mapping name identifying
  // relationships of the concept: they populate those relationships too.
  const topReferents = (om: ObjectMapping | undefined, objectMapping?: number) => {
    for (const rm of om?.referent_mappings ?? []) {
      if (!rm) continue;
      const rel = ownRelationship(rm.relationship, concept.name, names);
      if (rel) walk.mapped.add(rel);
      for (const expression of referentExpressions(rm)) {
        walk.uses.push({ expression, via: rel ?? 'object', objectMapping });
      }
    }
    if (om && typeof om.expression === 'string') walk.uses.push({ expression: om.expression, via: 'object', objectMapping });
  };

  (mapping.object_mappings ?? []).forEach((om, i) => {
    if (!om) return;
    walk.objectMappingCount += 1;
    topReferents(om, i);
  });

  const visitLink = (lm: LinkMapping, topLevel: boolean) => {
    if (!lm) return;
    const rel = ownRelationship(lm.relationship, concept.name, names);
    if (rel) {
      walk.mapped.add(rel);
      for (const expression of objectExpressions(lm.object_mapping)) walk.uses.push({ expression, via: rel });
    } else if (topLevel) {
      // The subject of the link mapping: identifying relationships of the concept.
      topReferents(lm.object_mapping);
    } else {
      for (const expression of objectExpressions(lm.object_mapping)) walk.uses.push({ expression, via: 'object' });
    }
    for (const child of lm.children ?? []) visitLink(child, false);
  };
  for (const lm of mapping.link_mappings ?? []) visitLink(lm, true);
  return walk;
}

type RefProblem = 'unknown_dataset' | 'unknown_field';

/** Problems of one expression against the semantic model (none when there is no model). */
function expressionProblems(expression: string, index: SemanticModelIndex | null): Set<RefProblem> {
  const out = new Set<RefProblem>();
  if (!index) return out;
  for (const ref of expressionFieldRefs(expression)) {
    const ds = index.get(ref.dataset.toLowerCase());
    if (!ds) out.add('unknown_dataset');
    else if (!ds.fields.has(ref.field.toLowerCase())) out.add('unknown_field');
  }
  return out;
}

function datasetsOf(expression: string, index: SemanticModelIndex | null): Array<{ name: string; known: boolean }> {
  return expressionFieldRefs(expression).map((ref) => {
    const ds = index?.get(ref.dataset.toLowerCase());
    return ds ? { name: ds.name, known: true } : { name: ref.dataset, known: !index };
  });
}

function orderedProblems(problems: Set<RefProblem>): MappingStatusReason[] {
  const out: MappingStatusReason[] = [];
  if (problems.has('unknown_dataset')) out.push('unknown_dataset');
  if (problems.has('unknown_field')) out.push('unknown_field');
  return out;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * The status of a concept, of each of its relationships, and the datasets its
 * mapping reads.
 *
 * @param concept the concept in the Ossie shape
 * @param mapping its concept mapping, or null
 * @param semanticModel the stored semantic model JSON (or an index of it);
 *   null skips the dataset and field checks (they cannot run)
 * @param concepts the ontology's concepts, to tell attributes from links
 *   (without it, a role played by an undeclared concept counts as an attribute);
 *   a map from name to type is the fast form for a whole layer
 */
export function deriveStatus(
  concept: ConceptDocument,
  mapping: ConceptMapping | null | undefined,
  semanticModel: unknown,
  concepts: Parameters<typeof classifyRelationship>[1] = [concept],
): ConceptStatus {
  const index = toIndex(semanticModel);
  const walk = walkMapping(concept, mapping ?? null);

  // Datasets read, for MAPS_TO.
  const sources = new Map<string, MappedSource>();
  for (const use of walk.uses) {
    for (const ds of datasetsOf(use.expression, index)) {
      const key = ds.name.toLowerCase();
      const entry = sources.get(key) ?? { dataset: ds.name, via: [], known: ds.known };
      if (!entry.via.includes(use.via)) entry.via.push(use.via);
      sources.set(key, entry);
    }
  }

  const noStatus = concept.type === 'ValueType' || (concept.derived_by ?? []).length > 0;

  const relationships: RelationshipStatus[] = (concept.relationships ?? []).map((rel: RelationshipDocument) => {
    const kind = classifyRelationship(rel, concepts);
    if (noStatus || (rel.derived_by ?? []).length > 0) return { name: rel.name, kind, ...NO_STATUS };
    if (!walk.mapped.has(rel.name)) return { name: rel.name, kind, ...done('none', ['no_link_mapping']) };
    const problems = new Set<RefProblem>();
    for (const use of walk.uses) {
      if (use.via === rel.name) for (const p of expressionProblems(use.expression, index)) problems.add(p);
    }
    const reasons = orderedProblems(problems);
    return { name: rel.name, kind, ...done(reasons.length > 0 ? 'partial' : 'mapped', reasons) };
  });

  const sourceList = [...sources.values()];
  if (noStatus) return { ...NO_STATUS, relationships, sources: sourceList };
  if (walk.objectMappingCount === 0) {
    return { ...done('none', ['no_object_mapping']), relationships, sources: sourceList };
  }

  const reasons: MappingStatusReason[] = [];

  // Several object mappings on different datasets, no preferred source among them.
  if (walk.objectMappingCount > 1) {
    const perMapping = new Map<number, Set<string>>();
    for (const use of walk.uses) {
      if (use.objectMapping === undefined) continue;
      const set = perMapping.get(use.objectMapping) ?? new Set<string>();
      for (const ds of datasetsOf(use.expression, index)) set.add(ds.name.toLowerCase());
      perMapping.set(use.objectMapping, set);
    }
    const keys = [...perMapping.values()].map((s) => [...s].sort().join('\u0000'));
    const union = new Set([...perMapping.values()].flatMap((s) => [...s]));
    if (new Set(keys).size > 1 && union.size > 1) {
      const preferred = knectaAnnotations(concept).preferredSource?.toLowerCase();
      if (!preferred || !union.has(preferred)) reasons.push('several_sources');
    }
  }

  const problems = new Set<RefProblem>();
  for (const use of walk.uses) for (const p of expressionProblems(use.expression, index)) problems.add(p);
  reasons.push(...orderedProblems(problems));

  if (relationships.some((r) => r.kind !== 'flag' && r.status === 'none')) reasons.push('unmapped_members');

  if (reasons.includes('several_sources')) return { ...done('conflicting', reasons), relationships, sources: sourceList };
  return { ...done(reasons.length > 0 ? 'partial' : 'mapped', reasons), relationships, sources: sourceList };
}
