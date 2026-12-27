/**
 * Change history (CH.8, #1169; docs/specs/CHANGE-HISTORY.md, "Restore of one
 * element", "Restore of a whole subject"): what a restore of a business layer
 * writes, worked out from the layer as it is and the state of an earlier
 * version. Pure: no database, and no log line, because the plans hold
 * descriptions and expressions.
 *
 * Concepts are named by name inside the documents and followed by lineage (the
 * row id) here. So an old document is first brought to the names its
 * neighbours have now; a neighbour that is gone refuses the restore.
 */
import {
  businessDocumentsOf,
  businessStateOf,
  conceptFromState,
  relationshipsOrder,
  rootFromState,
  type HistoryConcept,
} from '../../change-history/business-history';
import { HistoryStateError, type ChangeItemData, type HistoryItem, type HistoryState, type StateDiff } from '../../change-history/change-types';
import type { ReferenceHistory } from '../../change-history/business-references';
import { diffStatesYielding } from '../../change-history/diff';
import { shownChanges, type RestoreChange } from '../../change-history/history-view';
import { conceptReferences, renameConcept, type BusinessProblem, type LayerDiff } from './business-edit';
import { linksOf, withLink, type RelationshipLink } from './business-links';
import type { BusinessLayer, StoredConcept } from './business-ontology-read.service';
import { BUILT_IN_CONCEPTS, type ConceptDocument, type ConceptMapping, type OntologyDocument, type Problem, type RelationshipDocument } from './business.types';

export type RestoreRefusalCode =
  | 'RESTORE_ELEMENT_ABSENT'
  | 'RESTORE_NOTHING_TO_CHANGE'
  | 'RESTORE_REFERENCE_MISSING'
  | 'RESTORE_NAME_TAKEN'
  | 'RESTORE_INVALID'
  | 'ONTOLOGY_BUILDING'
  | 'ONTOLOGY_DELETING'
  | 'HISTORY_UNREADABLE';

/** Why a restore cannot be done: an entry of `refusals` in a dry run, else the body of the error. */
export interface RestoreRefusal {
  code: RestoreRefusalCode;
  message: string;
  details?: Record<string, unknown>;
}

export class RestoreRefused extends Error {
  constructor(readonly refusal: RestoreRefusal) {
    super(refusal.code);
    this.name = 'RestoreRefused';
  }
}

const refuse = (code: RestoreRefusalCode, message: string, details?: Record<string, unknown>): never => {
  throw new RestoreRefused({ code, message, ...(details ? { details } : {}) });
};

export interface RestoreWarning {
  code: 'MAPPING_TARGET_MISSING' | 'RELATIONSHIP_NOT_RESTORED' | 'LINK_MAPPING_NOT_RESTORED' | 'VERSION_NOT_LISTED' | 'CONNECTION_NOT_CHANGED';
  message: string;
  details?: Record<string, unknown>;
}

export interface RestoreDependent {
  kind: 'concept' | 'concept_relationship';
  /** The concept, or `Concept.relationship`. */
  key: string;
  /** `reference_rewritten`: it names the restored concept, which gets its old name back. `restored`: it came back with it. */
  effect: 'reference_rewritten' | 'restored';
}

/** The row a concept of the restored layer is written to. */
export interface RestoredRow {
  /** Its lineage: also the row id of a concept that is added again. */
  id: string;
  /** The row it has now; null when it is added again. */
  stored: StoredConcept | null;
  origin: StoredConcept['origin'];
  reviewStatus: StoredConcept['reviewStatus'];
}

export interface RestorePlan {
  ontology: OntologyDocument;
  mappings: ConceptMapping[];
  /** Every concept of `ontology`, by its name there. */
  rows: Map<string, RestoredRow>;
  layerDiff: LayerDiff;
  /** What the new version will list. */
  diff: StateDiff;
  after: HistoryState;
  /** Names that concepts lose: the projection still has them. */
  oldNames: string[];
  dependents: RestoreDependent[];
  warnings: RestoreWarning[];
}

// ---------------------------------------------------------------- names

type Renames = readonly (readonly [from: string, to: string])[];
type Part = { ontology: OntologyDocument; mappings: ConceptMapping[] };

const partOf = (concepts: ConceptDocument[], mappings: ConceptMapping[] = [], root: object = { name: '' }): Part => ({
  ontology: { ...root, concepts } as OntologyDocument,
  mappings,
});

/** Renames at the same time: `A` to `B` and `B` to `C` do not meet. */
function renameAll(part: Part, renames: Renames): Part {
  const used = renames.filter(([from, to]) => from !== to);
  const step = (p: Part, from: string, to: string): Part => renameConcept(p.ontology, p.mappings, from, to);
  const parked = used.reduce((p, [from], i) => step(p, from, temporary(i)), part);
  return used.reduce((p, [, to], i) => step(p, temporary(i), to), parked);
}
/** No name a person gives: it must read as one identifier in an expression. */
const temporary = (i: number) => `__knecta_restore_${i}__`;

/** The other concepts of a state that the part names, by the names they had. */
function namedConcepts({ ontology, mappings }: Part, state: HistoryState, own: string | null): { lineageId: string; name: string }[] {
  const text = JSON.stringify([ontology, mappings]);
  const named: { lineageId: string; name: string }[] = [];
  for (const [lineageId, item] of state.items) {
    if (item.kind !== 'concept' || lineageId === own || !text.includes(JSON.stringify(item.key).slice(1, -1))) continue;
    if (conceptReferences(ontology, mappings, item.key).length > 0 || ontology.concepts.some((c) => c.name === item.key) || mappings.some((m) => m.concept === item.key)) {
      named.push({ lineageId, name: item.key });
    }
  }
  return named;
}

/** An old part with the names its neighbours have now. Refused when it names a concept that is gone. */
function withNamesOfNow(part: Part, layer: BusinessLayer, state: HistoryState, own: string | null): Part {
  const liveById = new Map(layer.concepts.map((c) => [c.id, c.name]));
  const liveNames = new Set(layer.concepts.map((c) => c.name));
  const missing: string[] = [];
  const renames: [string, string][] = [];
  for (const { lineageId, name } of namedConcepts(part, state, own)) {
    const now = liveById.get(lineageId);
    if (now !== undefined) renames.push([name, now]);
    else if (!liveNames.has(name)) missing.push(name);
  }
  if (missing.length > 0) referenceMissing(missing.sort());
  return renameAll(part, renames);
}

const referenceMissing = (missing: string[]) =>
  refuse(
    'RESTORE_REFERENCE_MISSING',
    `It names ${missing.length === 1 ? 'a concept that does not exist' : 'concepts that do not exist'} any more: ${missing.join(', ')}. Restore ${missing.length === 1 ? 'it' : 'them'} first.`,
    { missing },
  );

// ---------------------------------------------------------------- the plan

interface Draft {
  ontology: OntologyDocument;
  mappings: ConceptMapping[];
  /** In the order of the concepts. */
  rows: RestoredRow[];
  /** The root record of the version, when it is restored too. */
  root?: HistoryItem;
}

const rowOf = (stored: StoredConcept): RestoredRow => ({ id: stored.id, stored, origin: stored.origin, reviewStatus: stored.reviewStatus });
const rootItemOf = (state: HistoryState): HistoryItem | undefined => [...state.items.values()].find((i) => i.kind === 'root');

async function planOf(layer: BusinessLayer, { ontology, mappings, rows, root }: Draft): Promise<RestorePlan> {
  const mappingOf = new Map(mappings.map((m) => [m.concept, m]));
  const after = businessStateOf({
    model: layer.model,
    concepts: ontology.concepts.map((document, i) => ({ ...rows[i], name: document.name, document, mapping: mappingOf.get(document.name) ?? null })),
  });
  if (root) {
    const id = layer.model?.id ?? root.elementId!;
    after.items.set(id, { ...root, elementId: id });
  }
  const diff = await diffStatesYielding(businessStateOf(layer), after);
  if (diff.items.length === 0 && diff.order === null) {
    refuse('RESTORE_NOTHING_TO_CHANGE', 'It is already as it was at that version.');
  }
  return {
    ontology,
    mappings,
    rows: new Map(ontology.concepts.map((c, i) => [c.name, rows[i]])),
    layerDiff: layerDiffOf(layer, ontology, rows, diff),
    diff,
    after,
    oldNames: ontology.concepts.flatMap((c, i) => (rows[i].stored && rows[i].stored!.name !== c.name ? [rows[i].stored!.name] : [])),
    dependents: [],
    warnings: [],
  };
}

/** The concepts to write: also one whose origin or review status alone differs. */
function layerDiffOf(layer: BusinessLayer, ontology: OntologyDocument, rows: RestoredRow[], diff: StateDiff): LayerDiff {
  const touched = new Set<string>();
  for (const item of diff.items) {
    if (item.kind === 'concept') touched.add(item.lineageId);
    else if (item.parentLineageId) touched.add(item.parentLineageId);
  }
  const reordered = new Set(Object.keys(diff.order ?? {}));
  const kept = new Set(rows.map((r) => r.id));
  const named = (which: (r: RestoredRow) => boolean) => ontology.concepts.flatMap((c, i) => (which(rows[i]) ? [c.name] : []));
  return {
    added: named((r) => r.stored === null),
    changed: named((r) => r.stored !== null && (touched.has(r.id) || reordered.has(relationshipsOrder(r.id)))),
    removed: layer.concepts.filter((c) => !kept.has(c.id)).map((c) => c.name),
  };
}

/** The whole layer: root record, concepts, relationships and mappings as after the version. */
export async function planLayerRestore(layer: BusinessLayer, state: HistoryState): Promise<RestorePlan> {
  const { ontology, mappings, concepts } = businessDocumentsOf(state);
  if (!ontology) throw new HistoryStateError('lists_and_items_differ');
  const byId = new Map(layer.concepts.map((c) => [c.id, c]));
  const byName = new Map(layer.concepts.map((c) => [c.name, c]));
  const wanted = new Set(concepts.map((c) => c.lineageId));
  const rows = concepts.map(({ lineageId, document, origin, reviewStatus }): RestoredRow => {
    // By lineage; else the concept that has the name now, unless it is itself another one of that version
    const same = byName.get(document.name);
    const stored = byId.get(lineageId) ?? (same && !wanted.has(same.id) ? same : null);
    return { id: stored?.id ?? lineageId, stored, origin, reviewStatus };
  });
  return planOf(layer, { ontology, mappings, rows, root: rootItemOf(state) });
}

export interface ElementRestoreInput {
  layer: BusinessLayer;
  state: HistoryState;
  lineageId: string;
  /** Given when relationships of other concepts come back too. */
  references?: ReferenceHistory;
  /** The errors of the whole layer, for the relationships that come back. */
  validate: (ontology: OntologyDocument, mappings: ConceptMapping[]) => Promise<Problem[]>;
}

/** One concept with its relationships and mapping, one relationship, one mapping, or the root record. */
export async function planElementRestore(input: ElementRestoreInput): Promise<RestorePlan> {
  const { layer, state, lineageId } = input;
  const target = state.items.get(lineageId) ?? (layer.model?.id === lineageId ? rootItemOf(state) : undefined);
  if (!target) {
    return refuse('RESTORE_ELEMENT_ABSENT', 'It did not exist at that version. To go back to that, delete it instead.');
  }
  if (target.kind === 'concept') return planConcept(input, conceptFromState(state, lineageId)!);
  if (target.kind === 'root') return planRoot(layer, state, target);
  return planPart(layer, state, lineageId, target);
}

async function planRoot(layer: BusinessLayer, state: HistoryState, target: HistoryItem): Promise<RestorePlan> {
  const old = withNamesOfNow(partOf([], [], rootFromState(state)!), layer, state, null).ontology;
  const { concepts: _none, ...fragment } = old;
  return planOf(layer, {
    ontology: { ...old, concepts: layer.document.concepts },
    mappings: layer.mappings,
    rows: layer.concepts.map(rowOf),
    root: { ...target, side: { fragment: fragment as unknown as Record<string, unknown>, row: null } },
  });
}

/** One relationship, or the mapping of a concept. */
async function planPart(layer: BusinessLayer, state: HistoryState, lineageId: string, target: HistoryItem): Promise<RestorePlan> {
  const was = conceptFromState(state, target.parentLineageId!);
  if (!was) throw new HistoryStateError('lists_and_items_differ');
  const owner = layer.concepts.find((c) => c.id === was.lineageId);
  if (!owner) return referenceMissing([was.document.name]);
  const { name, type } = was.document;
  let { ontology, mappings } = { ontology: layer.document, mappings: layer.mappings };
  if (target.kind === 'mapping') {
    const [mapping] = withNamesOfNow(partOf([], [was.mapping!]), layer, state, null).mappings;
    mappings = [...mappings.filter((m) => m.concept !== owner.name), mapping];
  } else {
    const old = was.document.relationships!.find((r) => r.name === target.key)!;
    const [{ relationships }] = withNamesOfNow(partOf([{ name, type, relationships: [old] }]), layer, state, null).ontology.concepts;
    const place = (state.order[relationshipsOrder(was.lineageId)] ?? []).indexOf(lineageId);
    ontology = withRelationship(ontology, owner.name, relationships![0], place);
  }
  return planOf(layer, { ontology, mappings, rows: layer.concepts.map(rowOf) });
}

/** The concept with the relationship in place of the one of its name, or inserted. */
function withRelationship(ontology: OntologyDocument, concept: string, relationship: RelationshipDocument, place = Infinity): OntologyDocument {
  const concepts = ontology.concepts.map((c) => {
    if (c.name !== concept) return c;
    const relationships = [...(c.relationships ?? [])];
    const at = relationships.findIndex((r) => r.name === relationship.name);
    if (at >= 0) relationships[at] = relationship;
    else relationships.splice(place, 0, relationship);
    return { ...c, relationships };
  });
  return { ...ontology, concepts };
}

async function planConcept({ layer, state, references, validate }: ElementRestoreInput, was: HistoryConcept): Promise<RestorePlan> {
  const { lineageId, origin, reviewStatus } = was;
  const name = was.document.name;
  const stored = layer.concepts.find((c) => c.id === lineageId) ?? null;
  if (layer.concepts.some((c) => c.name === name && c.id !== lineageId)) {
    refuse('RESTORE_NAME_TAKEN', `Another concept now has the name "${name}". Rename that one first.`, { name });
  }
  const old = withNamesOfNow(partOf([was.document], was.mapping ? [was.mapping] : []), layer, state, lineageId);
  const [document] = old.ontology.concepts;
  const row: RestoredRow = { id: lineageId, stored, origin, reviewStatus };

  if (stored) {
    const replaced: Part = {
      ontology: { ...layer.document, concepts: layer.document.concepts.map((c) => (c.name === stored.name ? document : c)) },
      mappings: [...layer.mappings.filter((m) => m.concept !== stored.name), ...old.mappings],
    };
    const renamed = stored.name === name ? { ...replaced, rewritten: [] } : renameConcept(replaced.ontology, replaced.mappings, stored.name, name);
    const plan = await planOf(layer, { ...renamed, rows: layer.concepts.map((c) => (c.id === lineageId ? row : rowOf(c))) });
    const dependents = renamed.rewritten.filter((n) => n !== name).map((key): RestoreDependent => ({ kind: 'concept', key, effect: 'reference_rewritten' }));
    return { ...plan, dependents };
  }

  const mappings = [...layer.mappings, ...old.mappings];
  const added: OntologyDocument = { ...layer.document, concepts: [...layer.document.concepts, document] };
  const back = references ? await bringBack(layer, added, mappings, name, references, validate) : { ontology: added, mappings, dependents: [], warnings: [] };
  const plan = await planOf(layer, { ontology: back.ontology, mappings: back.mappings, rows: [...layer.concepts.map(rowOf), row] });
  return { ...plan, dependents: back.dependents, warnings: back.warnings };
}

// ---------------------------------------------------------------- relationships of other concepts

/** The relationships of other concepts that named the deleted one, with their links to data, in the layer that has it back. */
async function bringBack(
  layer: BusinessLayer,
  added: OntologyDocument,
  mappings: ConceptMapping[],
  name: string,
  { deleted, removed, renames, notListed }: ReferenceHistory,
  validate: ElementRestoreInput['validate'],
): Promise<Part & { dependents: RestoreDependent[]; warnings: RestoreWarning[] }> {
  const warnings: RestoreWarning[] = [];
  if (!deleted || notListed.length > 0) {
    warnings.push({
      code: 'VERSION_NOT_LISTED',
      message: 'Some versions changed too many elements to list them, so relationships of other concepts that named this one, or their links to data, may be missing.',
      ...(notListed.length > 0 ? { details: { versions: notListed } } : {}),
    });
  }
  if (!deleted) return { ontology: added, mappings, dependents: [], warnings };

  const names = new Set(added.concepts.map((c) => c.name));
  const seen = new Set<string>();
  const back: { key: string; concept: string; relationship: RelationshipDocument }[] = [];
  const links = new LinksBack(mappings);
  let ontology = added;
  for (const { version, item, mapping } of removed) {
    if (seen.has(item.lineageId) || !item.before?.fragment) continue;
    const relationship = followed(item.before.fragment as unknown as RelationshipDocument, version, deleted, renames, name);
    if (!relationship) continue;
    seen.add(item.lineageId);
    const owner = layer.concepts.find((c) => c.id === item.parentLineageId);
    const lost = (relationship.roles ?? []).map((r) => r.concept).filter((c) => !names.has(c) && !isBuiltIn(c));
    const current = ontology.concepts.find((c) => c.name === owner?.name)?.relationships?.some((r) => r.name === relationship.name);
    if (!owner) warnings.push(notRestored(item.key, 'its concept no longer exists'));
    else if (current) warnings.push(notRestored(`${owner.name}.${item.key}`, 'its concept has a relationship with that name now'));
    else if (lost.length > 0) warnings.push(notRestored(`${owner.name}.${item.key}`, `it names concepts that no longer exist: ${lost.join(', ')}`));
    else {
      ontology = withRelationship(ontology, owner.name, relationship);
      const key = `${owner.name}.${relationship.name}`;
      back.push({ key, concept: owner.name, relationship });
      if (mapping) links.add(key, owner.name, relationship.name, mapping.version, followNames(partOf([], [mapping.before]), mapping.version, deleted, renames, name).mappings[0]);
    }
  }

  // What the rules of today refuse stays out; the concept still comes back
  const problems = back.length > 0 ? await validate(ontology, links.mappings()) : [];
  const invalid = invalidRelationships(problems, ontology);
  links.leaveOut(problems, invalid);
  const dependents: RestoreDependent[] = [];
  for (const { key, concept, relationship } of back) {
    if (!invalid.has(key)) dependents.push({ kind: 'concept_relationship', key, effect: 'restored' });
    else {
      warnings.push(notRestored(key, 'it is not valid in the business model as it is now'));
      ontology = withoutRelationship(ontology, concept, relationship.name);
    }
  }
  return { ontology, mappings: links.mappings(), dependents, warnings: [...warnings, ...links.warnings(invalid)] };
}

/** The links of the relationships that come back, in the mappings of now. All links of a relationship come back, or none. */
class LinksBack {
  private readonly links: { key: string; concept: string; relationship: string; version: number; link: RelationshipLink; before: ConceptMapping }[] = [];
  /** By relationship, why its links stay out. */
  private readonly out = new Map<string, string>();

  constructor(private readonly now: ConceptMapping[]) {}

  /** `before`: the mapping of the concept, with the names of now, before `version` took the relationship out of it. */
  add(key: string, concept: string, relationship: string, version: number, before: ConceptMapping): void {
    const found = linksOf(before, relationship);
    if (!this.now.some((m) => m.concept === concept)) this.out.set(key, 'its concept has no mapping now');
    else if (found.length === 0) this.out.set(key, 'the mapping of its concept found the objects with it');
    this.links.push(...found.map((link) => ({ key, concept, relationship, version, link, before })));
    // The last one taken out goes in first, and those of one version in their order: so each finds its old place
    this.links.sort((a, b) => b.version - a.version || comparePlaces(a.link.at, b.link.at));
  }

  mappings(): ConceptMapping[] {
    const mappings = [...this.now];
    for (const { key, concept, link, before } of this.links) {
      if (this.out.has(key)) continue;
      const at = mappings.findIndex((m) => m.concept === concept);
      const next = withLink(mappings[at], link, before);
      if (!next) {
        this.out.set(key, 'the mapping of its concept finds the objects in another way now');
        return this.mappings();
      }
      mappings[at] = next;
    }
    return mappings;
  }

  /** Leaves out the links that the validator refuses in `mappings()`, and those of relationships that stay out. */
  leaveOut(problems: Problem[], relationships: ReadonlySet<string>): void {
    const errors = problems.filter((p) => p.severity === 'error' && p.document === 'mapping').map((p) => p.path);
    const mappings = this.mappings();
    for (const { key, concept, relationship } of this.links) {
      const index = mappings.findIndex((m) => m.concept === concept);
      const refused = () =>
        linksOf(mappings[index], relationship).some(({ at }) => {
          const paths = at.map((_, depth) => `/concept_mappings/${index}/link_mappings/${at.slice(0, depth + 1).join('/children/')}`);
          const own = paths.at(-1)!;
          return errors.some((e) => e === own || e.startsWith(`${own}/relationship`) || paths.some((p) => e.startsWith(`${p}/object_mapping`)));
        });
      if (this.out.has(key)) continue;
      if (relationships.has(key) || refused()) this.out.set(key, 'it is not valid in the mapping as it is now');
    }
  }

  /** Not for a relationship that stays out itself. */
  warnings(relationships: ReadonlySet<string>): RestoreWarning[] {
    return [...this.out]
      .filter(([relationship]) => !relationships.has(relationship))
      .map(([relationship, why]) => ({
        code: 'LINK_MAPPING_NOT_RESTORED',
        message: `The relationship "${relationship}" was restored without its link to data: ${why}.`,
        details: { relationship },
      }));
  }
}

function comparePlaces(a: number[], b: number[]): number {
  const depth = a.findIndex((n, i) => n !== b[i]);
  return depth < 0 ? a.length - b.length : a[depth] - (b[depth] ?? -1);
}

const notRestored = (relationship: string, why: string): RestoreWarning => ({
  code: 'RELATIONSHIP_NOT_RESTORED',
  message: `The relationship "${relationship}" was not restored: ${why}.`,
  details: { relationship },
});

/** The value types of Ossie are no concepts of the layer. */
const isBuiltIn = (name: string) => BUILT_IN_CONCEPTS.includes(name);

/** While names are followed, the deleted concept. */
const RESTORED = '__knecta_restored__';

/**
 * A part of the history with the names of now. The names it holds are followed
 * through the renames since `version`, which changed it; from the deletion on,
 * that of the concept is its own.
 */
function followNames(part: Part, version: number, deleted: { version: number; key: string }, renames: ReferenceHistory['renames'], name: string): Part {
  return renameAll(toRestored(part, version, deleted, renames), [[RESTORED, name]]);
}

function toRestored(part: Part, version: number, deleted: { version: number; key: string }, renames: ReferenceHistory['renames']): Part {
  const byVersion = new Map<number, [string, string][]>([[deleted.version, [[deleted.key, RESTORED]]]]);
  for (const r of renames) if (r.version >= version) byVersion.set(r.version, [...(byVersion.get(r.version) ?? []), [r.from, r.to]]);
  const steps = [...byVersion].sort(([a], [b]) => a - b).map(([, pairs]) => pairs);
  return steps.reduce<Part>(renameAll, part);
}

/** A removed relationship with the names of now, or null when it did not name the deleted concept. */
function followed(
  relationship: RelationshipDocument,
  removedIn: number,
  deleted: { version: number; key: string },
  renames: ReferenceHistory['renames'],
  name: string,
): RelationshipDocument | null {
  const last = toRestored(partOf([{ name: '', type: 'EntityType', relationships: [relationship] }]), removedIn, deleted, renames);
  if (!last.ontology.concepts[0].relationships![0].roles?.some((r) => r.concept === RESTORED)) return null;
  return renameAll(last, [[RESTORED, name]]).ontology.concepts[0].relationships![0];
}

function invalidRelationships(problems: Problem[], ontology: OntologyDocument): Set<string> {
  const invalid = new Set<string>();
  for (const { severity, path, document } of problems) {
    const at = /^\/concepts\/(\d+)\/relationships\/(\d+)(\/|$)/.exec(path);
    if (severity !== 'error' || document !== 'ontology' || !at) continue;
    const concept = ontology.concepts[Number(at[1])];
    invalid.add(`${concept.name}.${concept.relationships![Number(at[2])].name}`);
  }
  return invalid;
}

const withoutRelationship = (ontology: OntologyDocument, concept: string, relationship: string): OntologyDocument => ({
  ...ontology,
  concepts: ontology.concepts.map((c) => {
    if (c.name !== concept) return c;
    const { relationships, ...rest } = c;
    const kept = relationships!.filter((r) => r.name !== relationship);
    return kept.length > 0 ? { ...rest, relationships: kept } : rest;
  }),
});

// ---------------------------------------------------------------- what else it touches

/** Most warnings about mappings in one answer; `concepts` names all of them. */
const MAX_MAPPING_WARNINGS = 50;

export interface RestoreImpact {
  /** A restore of a business layer runs no check on the warehouse. */
  check: null;
  dependents: RestoreDependent[];
  verifiedQueries: [];
  concepts: { ontologyId: string; name: string; effect: 'not_connected' }[];
  ontologiesOutOfDate: [];
  warnings: RestoreWarning[];
}

/** Of the concepts that the restore writes, those whose mapping names data that the semantic model does not have. */
export function impactOf(ontologyId: string, plan: RestorePlan, problems: BusinessProblem[]): RestoreImpact {
  const written = new Set([...plan.layerDiff.added, ...plan.layerDiff.changed]);
  const gone = new Set(
    problems
      .filter((p) => p.severity === 'warning' && p.code === 'unknown_mapping_target' && p.concept !== undefined && written.has(p.concept))
      .map((p) => p.concept!),
  );
  const names = [...gone].sort();
  return {
    check: null,
    dependents: plan.dependents,
    verifiedQueries: [],
    concepts: names.map((name) => ({ ontologyId, name, effect: 'not_connected' as const })),
    ontologiesOutOfDate: [],
    warnings: [
      ...plan.warnings,
      ...names.slice(0, MAX_MAPPING_WARNINGS).map((concept) => ({
        code: 'MAPPING_TARGET_MISSING' as const,
        message: `The mapping of "${concept}" names a dataset or field that the semantic model does not have.`,
        details: { concept },
      })),
    ],
  };
}

export type RestoreCounts = Partial<Record<HistoryItem['kind'], { removed: number; changedBack: number; addedBack: number }>>;

export const countsOf = ({ summary }: StateDiff): RestoreCounts =>
  Object.fromEntries(
    Object.entries(summary.counts).map(([kind, c]) => [kind, { removed: c.removed, changedBack: c.changed + c.affected, addedBack: c.added }]),
  );

/** The changes of a restore of one element that a dry run shows: its own first. */
export const changesOf = ({ diff }: RestorePlan, lineageId: string): RestoreChange[] =>
  shownChanges(diff.items.map(({ elementId: _row, ...item }) => item), lineageId);
