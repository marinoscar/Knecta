/**
 * Change history (CH.2, #1163; docs/specs/CHANGE-HISTORY.md): the shapes that
 * the recorder, the readers and the restores of both layers share. Everything
 * here can hold descriptions, expressions, query text and context: never log,
 * audit or copy it anywhere else.
 */
import type { RegenerationScope } from '../semantic-models/regeneration/regeneration-types';

export const CHANGE_ACTIONS = [
  'baseline',
  'created',
  'element_added',
  'element_edited',
  'element_reviewed',
  'bulk_reviewed',
  'rejected_deleted',
  'synonyms_added',
  'proposal_applied',
  'proposal_dismissed',
  'model_edited',
  'imported',
  'domains_changed',
  'context_updated',
  'field_remapped',
  'relationship_checked',
  'metric_checked',
  'regenerated',
  'maintenance',
  'suite_reinstalled',
  'concept_added',
  'concept_edited',
  'concept_deleted',
  'mapping_edited',
  'seeded',
  'domain_assigned',
  'domain_renamed',
  'domain_removed',
  'domain_added',
  'domain_described',
  'domains_filled',
  'data_connected',
  'mappings_connected',
  'restored',
] as const;
export type ChangeAction = (typeof CHANGE_ACTIONS)[number];

export const MODEL_ITEM_KINDS = ['dataset', 'field', 'relationship', 'metric', 'model', 'domains', 'context'] as const;
export type ModelItemKind = (typeof MODEL_ITEM_KINDS)[number];

export const BUSINESS_ITEM_KINDS = ['root', 'concept', 'concept_relationship', 'mapping'] as const;
export type BusinessItemKind = (typeof BUSINESS_ITEM_KINDS)[number];

export type HistoryItemKind = ModelItemKind | BusinessItemKind;

/** The review state of an element: its `semantic_model_elements` row. Times are ISO 8601. */
export interface ElementRowSide {
  origin: string;
  reviewStatus: string;
  checkStatus: string;
  reasonCode: string | null;
  inModel: boolean;
  editedByUser: boolean;
  proposal: unknown | null;
  /** Stored, but not part of a change or of the state hash; so are the two below. */
  evidence: Record<string, unknown>;
  decidedByUserId: string | null;
  decidedAt: string | null;
}

/** One element at one moment. */
export interface ElementSide {
  /** The element's own object. A dataset without its fields and metrics. Null when out of the document. */
  fragment: Record<string, unknown> | null;
  /** Null for the model root, domains, context parts and every element of a business layer. */
  row: ElementRowSide | null;
}

export interface HistoryItem {
  kind: HistoryItemKind;
  key: string;
  parentLineageId: string | null;
  /** Row id of the element when it was read; it can change while the element stays the same. */
  elementId: string | null;
  side: ElementSide;
}

/** The whole state of a subject. The order of `items` has no meaning. */
export interface HistoryState {
  /** By lineage id. */
  items: Map<string, HistoryItem>;
  /** The members of each list, in order: lineage ids. The list names of a model are in `model-state.ts`. */
  order: Record<string, string[]>;
}

export const emptyState = (): HistoryState => ({ items: new Map(), order: {} });

/** What a version changed in the lists: the new members of each changed list; null for a list that is gone. */
export type OrderChange = Record<string, string[] | null>;

/** Names of what differs in an element. */
export const CHANGED_FIELDS = [
  'name',
  'expression',
  'description',
  'synonyms',
  'source',
  'primary_key',
  'unique_keys',
  'from_columns',
  'to_columns',
  'relationship_note',
  'dimension',
  'number_format',
  'content',
  'domains',
  'other',
  'review_status',
  'check_status',
] as const;
export type ChangedField = (typeof CHANGED_FIELDS)[number];

/** One element touched by a version: a row of `change_items`. */
export interface ChangeItemData {
  kind: HistoryItemKind;
  lineageId: string;
  parentLineageId: string | null;
  elementId: string | null;
  key: string;
  /** Set when the key changed, null otherwise. */
  previousKey: string | null;
  change: 'added' | 'removed' | 'changed';
  /** Of a `changed` item. Empty when only the key changed: a field whose dataset was renamed. */
  fields: ChangedField[];
  /** Null for an added item. */
  before: ElementSide | null;
  /** Null for a removed item. */
  after: ElementSide | null;
}

export interface ChangeCounts {
  added: number;
  changed: number;
  removed: number;
  /** Changed in nothing but the check status (`isAffectedOnly`); not in `changed`. */
  affected: number;
}

/** The semantic model an ontology was connected to, with the name it had then. */
export interface ConnectedModel {
  id: string;
  name: string;
}

/** The domains the workbook of an `imported` version of a business layer renamed: names only, never a description. */
export interface RenamedDomains {
  /** All of them. */
  total: number;
  /** The first ones, at most `MAX_NAMED_RENAMES`. */
  domains: { from: string; to: string }[];
}
export const MAX_NAMED_RENAMES = 3;

/** Parts of the generation context that a version changed. A file read again under its name is replaced. */
export interface ContextChangeCounts {
  notesAdded: number;
  notesChanged: number;
  notesRemoved: number;
  filesAdded: number;
  filesReplaced: number;
  filesRemoved: number;
}

/** `change_versions.summary`: names, counts, codes and one id only. */
export interface ChangeSummary {
  counts: Partial<Record<HistoryItemKind, ChangeCounts>>;
  /** At most 3 elements. */
  labels: { kind: HistoryItemKind; key: string; fields: ChangedField[] }[];
  /** Of a version that changed the context; absent in versions stored before #1341, whose `counts.context` say how many parts. */
  contextChange?: ContextChangeCounts;
  /** Of `regenerated`; absent in versions stored before #1341. */
  regenerationScope?: RegenerationScope;
  /** Of `data_connected` only, which changes no element. */
  semanticModel?: ConnectedModel;
  /** Of an `imported` version of a business layer whose workbook renamed domains. */
  renamedDomains?: RenamedDomains;
}

export interface StateDiff {
  items: ChangeItemData[];
  /** Null when no list changed. */
  order: OrderChange | null;
  summary: ChangeSummary;
}

export interface ChangeMeta {
  action: ChangeAction;
  actorUserId: string | null;
  runId?: string | null;
  fileName?: string | null;
  restoredFromVersion?: number | null;
  reason?: string | null;
  /** Of `regenerated`. */
  regenerationScope?: RegenerationScope;
  /** Of `data_connected`. */
  semanticModel?: ConnectedModel;
  /** Of `imported`, for a business layer. */
  renamedDomains?: RenamedDomains;
  /**
   * Not stored: elements that come back in this write and the lineage each had,
   * by `lineageKey`. A restore knows it also when the element was renamed before
   * it was removed, which its kind and key do not tell (CH.6, #1167).
   */
  lineages?: ReadonlyMap<string, string>;
}

/** A semantic model, or the business layer of an ontology. */
export type HistorySubject = { semanticModelId: string } | { ontologyId: string };

/** A state that breaks the rules of a state: a list that names an element that is not there, for example. */
export class HistoryStateError extends Error {
  constructor(readonly reason: 'document_not_an_object' | 'lists_and_items_differ' | 'snapshot_unreadable') {
    super(`Change history: ${reason}`);
    this.name = 'HistoryStateError';
  }
}
