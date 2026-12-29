/**
 * The business layer of an ontology in change history (CH.4, #1165;
 * docs/specs/CHANGE-HISTORY.md, "Business layer"): the state of a layer, the
 * documents of a state, and the version that every write stores.
 *
 * The items of a state:
 *
 *   root                  the ontology document without its concepts
 *   concept               the concept document without `relationships`, with `origin` and `reviewStatus`
 *   concept_relationship  the relationship document; the key is its name, unique in its concept
 *   mapping               the concept mapping; the key is the name of its concept
 *
 * The lists: `concepts`, and `relationships:<concept lineage>` for a concept
 * that has any.
 *
 * Lineage needs no lookup here. That of a concept is its row id, which a
 * rename keeps and which `conceptIds` gives back to a concept that was deleted
 * and is added again. Relationships and mappings get a new row at every change
 * of their concept, so theirs is computed from the concept and the name.
 *
 * Holds descriptions and expressions: no log line in this file.
 */
import { createHash, randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { yieldToEventLoop } from '../common/utils/yield-to-event-loop';
import {
  BusinessOntologyReadService,
  LAYER_PAGE_SIZE,
  type BusinessLayer,
  type StoredConcept,
} from '../ontologies/business/business-ontology-read.service';
import { businessModelRowToOntology } from '../ontologies/business/business-rows';
import type {
  BusinessModelRowData,
  ConceptDocument,
  ConceptMapping,
  OntologyDocument,
  RelationshipDocument,
} from '../ontologies/business/business.types';
import { insertVersion, lineagesFor } from './change-store';
import { emptyState, HistoryStateError, type ChangeAction, type ChangeMeta, type ElementSide, type HistoryItem, type HistoryState } from './change-types';
import { fullCopyEvery } from './history-settings';

/** What the caller of a business write says about it; the person is the user of the write. */
export type BusinessWriteHistory = Pick<ChangeMeta, 'action' | 'fileName' | 'restoredFromVersion' | 'reason' | 'semanticModel' | 'renamedDomains'>;

/** A concept as history holds it. */
export interface HistoryConcept {
  /** Also the id of its row, now or when it is added again. */
  lineageId: string;
  document: ConceptDocument;
  origin: StoredConcept['origin'];
  reviewStatus: StoredConcept['reviewStatus'];
  mapping: ConceptMapping | null;
}

type RootRow = { id: string } & Pick<BusinessModelRowData, 'name' | 'description' | 'aiContext' | 'prefixes' | 'requires' | 'annotations'> & { specVersion: string };
type ConceptPart = Pick<StoredConcept, 'id' | 'name' | 'origin' | 'reviewStatus' | 'document' | 'mapping'>;

export const CONCEPTS_ORDER = 'concepts';
export const relationshipsOrder = (conceptLineageId: string) => `relationships:${conceptLineageId}`;

/** A fixed UUID for a text. */
function uuidOf(text: string): string {
  const hex = createHash('sha256').update(text, 'utf8').digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export const relationshipLineage = (conceptLineageId: string, name: string) => uuidOf(`${conceptLineageId}:relationship:${name}`);
export const mappingLineage = (conceptLineageId: string) => uuidOf(`${conceptLineageId}:mapping`);

// ---------------------------------------------------------------- state of a layer

const side = (fragment: object): ElementSide => ({ fragment: fragment as Record<string, unknown>, row: null });

function putRoot(state: HistoryState, row: RootRow): void {
  const { concepts: _concepts, ...document } = businessModelRowToOntology(row, []);
  state.items.set(row.id, { kind: 'root', key: 'root', parentLineageId: null, elementId: row.id, side: side({ ...document, version: row.specVersion }) });
}

function putConcept({ items, order }: HistoryState, c: ConceptPart): void {
  const { relationships, ...own } = c.document;
  items.set(c.id, {
    kind: 'concept',
    key: c.name,
    parentLineageId: null,
    elementId: c.id,
    side: side({ ...own, origin: c.origin, reviewStatus: c.reviewStatus }),
  });
  if (relationships && relationships.length > 0) {
    order[relationshipsOrder(c.id)] = relationships.map((r) => {
      const lineageId = relationshipLineage(c.id, r.name);
      items.set(lineageId, { kind: 'concept_relationship', key: r.name, parentLineageId: c.id, elementId: null, side: side(r) });
      return lineageId;
    });
  }
  if (c.mapping) {
    items.set(mappingLineage(c.id), { kind: 'mapping', key: c.name, parentLineageId: c.id, elementId: null, side: side(c.mapping) });
  }
}

function dropConcept({ items, order }: HistoryState, lineageId: string): void {
  items.delete(lineageId);
  items.delete(mappingLineage(lineageId));
  for (const relationship of order[relationshipsOrder(lineageId)] ?? []) items.delete(relationship);
  delete order[relationshipsOrder(lineageId)];
}

/** The state of a layer as `loadLayer` returns it, with which it shares its objects: do not change them afterwards. */
export function businessStateOf(layer: Pick<BusinessLayer, 'model'> & { concepts: readonly ConceptPart[] }): HistoryState {
  const state = emptyState();
  if (layer.model) putRoot(state, layer.model);
  if (layer.model || layer.concepts.length > 0) state.order[CONCEPTS_ORDER] = layer.concepts.map((c) => c.id);
  for (const c of layer.concepts) putConcept(state, c);
  return state;
}

// ---------------------------------------------------------------- documents of a state

function itemOf(state: HistoryState, lineageId: string, kind: HistoryItem['kind']): HistoryItem {
  const item = state.items.get(lineageId);
  if (!item || item.kind !== kind || !item.side.fragment) throw new HistoryStateError('lists_and_items_differ');
  return item;
}

/** One concept of a state, or null when it is not in it. The caller may change it. */
export function conceptFromState(state: HistoryState, lineageId: string): HistoryConcept | null {
  if (state.items.get(lineageId)?.kind !== 'concept') return null;
  const { origin, reviewStatus, ...own } = itemOf(state, lineageId, 'concept').side.fragment as unknown as ConceptDocument &
    Pick<HistoryConcept, 'origin' | 'reviewStatus'>;
  const relationships = state.order[relationshipsOrder(lineageId)]?.map(
    (id) => itemOf(state, id, 'concept_relationship').side.fragment as unknown as RelationshipDocument,
  );
  const mapping = state.items.get(mappingLineage(lineageId))?.side.fragment as unknown as ConceptMapping | undefined;
  return structuredClone({
    lineageId,
    document: { ...own, ...(relationships ? { relationships } : {}) },
    origin,
    reviewStatus,
    mapping: mapping ?? null,
  });
}

/** The root of a state without its concepts, or null when it had none. The caller may change it. */
export function rootFromState(state: HistoryState): Omit<OntologyDocument, 'concepts'> | null {
  for (const item of state.items.values()) {
    if (item.kind === 'root') return structuredClone(item.side.fragment) as unknown as Omit<OntologyDocument, 'concepts'>;
  }
  return null;
}

/** The documents of a state as a write takes them; `ontology` is null for a state without a layer. The caller may change them. */
export function businessDocumentsOf(state: HistoryState): {
  ontology: OntologyDocument | null;
  mappings: ConceptMapping[];
  concepts: HistoryConcept[];
} {
  const root = rootFromState(state);
  const concepts = (state.order[CONCEPTS_ORDER] ?? []).map((id) => {
    const concept = conceptFromState(state, id);
    if (!concept) throw new HistoryStateError('lists_and_items_differ');
    return concept;
  });
  return {
    ontology: root && ({ ...root, concepts: concepts.map((c) => c.document) } as OntologyDocument),
    mappings: concepts.flatMap((c) => (c.mapping ? [c.mapping] : [])),
    concepts,
  };
}

// ---------------------------------------------------------------- recording

/** The version of a layer that has no record: 1, or the next number when its record was removed by hand and its history is still there. */
export async function firstLayerVersion(tx: Prisma.TransactionClient, ontologyId: string): Promise<number> {
  const last = await tx.changeVersion.findFirst({ where: { ontologyId }, orderBy: { version: 'desc' }, select: { version: true } });
  return (last?.version ?? 0) + 1;
}

/**
 * The row ids for concepts that a write adds: that of the concept of the same
 * name that was deleted last, so its history goes on; else a new one.
 */
export async function conceptIds(
  tx: Prisma.TransactionClient,
  ontologyId: string,
  layer: BusinessLayer,
  added: readonly string[],
): Promise<(name: string) => string> {
  // Without a layer there is no history
  if (!layer.model || added.length === 0) return () => randomUUID();
  const before = emptyState();
  for (const { id, name } of layer.concepts) {
    before.items.set(id, { kind: 'concept', key: name, parentLineageId: null, elementId: id, side: { fragment: null, row: null } });
  }
  const entryOf = (name: string) => ({ kind: 'concept' as const, key: name, elementId: null });
  const lineageOf = await lineagesFor(tx, { ontologyId }, before, added.map(entryOf));
  return (name) => lineageOf(entryOf(name));
}

/** A layer that has no history starts with a full copy at the version it has. No person made it. */
async function startHistory(tx: Prisma.TransactionClient, ontologyId: string, version: number, stateOf: () => Promise<HistoryState>): Promise<void> {
  if (await tx.changeVersion.findFirst({ where: { ontologyId }, select: { id: true } })) return;
  await insertVersion(tx, { ontologyId }, {
    version,
    meta: { action: 'baseline', actorUserId: null },
    before: null,
    after: await stateOf(),
    fullCopyEvery: await fullCopyEvery(),
  });
}

/**
 * Gives a layer without history its first version (`baseline`). Nothing
 * happens for an ontology that has history, has no layer, is being deleted or
 * does not exist. It waits for a write of the layer that is going on, and
 * holds up later ones until `tx` ends.
 */
export async function ensureBusinessHistory(tx: Prisma.TransactionClient, ontologyId: string): Promise<void> {
  // The rows a write locks, in the same order: the layer, then the ontology
  const [layer] = await tx.$queryRaw<{ version: number }[]>`
    SELECT version FROM ontology_business_models WHERE ontology_id = ${ontologyId}::uuid FOR UPDATE`;
  if (!layer) return;
  const [ontology] = await tx.$queryRaw<{ status: string }[]>`SELECT status::text AS status FROM ontologies WHERE id = ${ontologyId}::uuid FOR SHARE`;
  if (!ontology || ontology.status === 'deleting') return;
  await startHistory(tx, ontologyId, layer.version, async () =>
    businessStateOf(await new BusinessOntologyReadService(tx as PrismaService).loadLayer(ontologyId, { client: tx })),
  );
}

export interface BusinessWrite {
  ontologyId: string;
  /** The layer before the write, as read in the same transaction. */
  layer: BusinessLayer;
  /** The version after it. */
  version: number;
  /** The row ids of all concepts after it, in order. */
  conceptIds: readonly string[];
  /** Of these, the concepts that were added or changed. */
  touchedIds: readonly string[];
  meta: ChangeMeta;
}

/**
 * Stores the version of a write of a layer. Called last in its transaction,
 * which holds the row of the layer. The state after the write is the one
 * before it with the touched concepts read again: the layer is not.
 */
export async function recordBusinessWrite(
  tx: Prisma.TransactionClient,
  reader: Pick<BusinessOntologyReadService, 'loadConceptPage'>,
  { ontologyId, layer, version, conceptIds: ids, touchedIds, meta }: BusinessWrite,
): Promise<void> {
  const before = businessStateOf(layer);
  if (layer.model) await startHistory(tx, ontologyId, layer.model.version, async () => before);

  const after: HistoryState = { items: new Map(before.items), order: { ...before.order } };
  const kept = new Set(ids);
  for (const { id } of layer.concepts) if (!kept.has(id)) dropConcept(after, id);
  for (const id of touchedIds) dropConcept(after, id);
  for (let i = 0; i < touchedIds.length; i += LAYER_PAGE_SIZE) {
    await yieldToEventLoop();
    for (const c of await reader.loadConceptPage(tx, touchedIds.slice(i, i + LAYER_PAGE_SIZE))) putConcept(after, c);
  }
  putRoot(after, (await tx.ontologyBusinessModel.findUniqueOrThrow({ where: { ontologyId } })) as unknown as RootRow);
  after.order[CONCEPTS_ORDER] = [...ids];

  // Connecting data changes no element, also when the layer had no record and its first version is this one
  const recordOnly = meta.action === 'data_connected' && !layer.model;
  await insertVersion(tx, { ontologyId }, { version, meta, before: recordOnly ? after : before, after, fullCopyEvery: await fullCopyEvery() });
}

/**
 * Whether connecting a semantic model was the last thing done to the layer: a
 * layer without concepts then never had any, or lost them before it had data.
 */
export async function wasJustConnected(db: Pick<PrismaService, 'changeVersion'>, ontologyId: string): Promise<boolean> {
  const last = await db.changeVersion.findFirst({ where: { ontologyId }, orderBy: { version: 'desc' }, select: { action: true } });
  return last?.action === ('data_connected' satisfies ChangeAction);
}

/** The writes that leave a layer without concepts as one that was never seeded (#1291). */
const UNSEEDED_ACTIONS: ChangeAction[] = ['domain_added', 'domain_described', 'domain_renamed', 'domain_removed', 'data_connected'];

/**
 * Whether the layer has its whole history, one entry per version up to
 * `layerVersion`, and it holds domain and connection versions only. With an
 * entry gone (retention, or a write before there was history) nothing says the
 * layer never had concepts.
 */
export async function hasOnlyDomainVersions(db: Pick<PrismaService, 'changeVersion'>, ontologyId: string, layerVersion: number): Promise<boolean> {
  const select = { id: true } as const;
  if (layerVersion < 1 || (await db.changeVersion.count({ where: { ontologyId } })) !== layerVersion) return false;
  return !(await db.changeVersion.findFirst({ where: { ontologyId, action: { notIn: UNSEEDED_ACTIONS } }, select }));
}

/** Whether a semantic model was connected after a version: a restore to it does not undo that. */
export async function connectedAfter(db: Pick<PrismaService, 'changeVersion'>, ontologyId: string, version: number): Promise<boolean> {
  const connected = await db.changeVersion.findFirst({
    where: { ontologyId, version: { gt: version }, action: 'data_connected' satisfies ChangeAction },
    select: { id: true },
  });
  return connected !== null;
}
