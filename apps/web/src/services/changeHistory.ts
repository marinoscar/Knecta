/**
 * Change history (epic #1146, docs/specs/CHANGE-HISTORY.md): who changed a
 * semantic model or the business layer of an ontology, and what. Both layers
 * have the same routes and answers, so every function takes the subject.
 */
import { api } from './api';

export type HistoryLayer = 'model' | 'business';

/** What the history is of: a semantic model (its id) or a business layer (the id of its ontology). */
export interface HistorySubject {
  layer: HistoryLayer;
  id: string;
}

export const MODEL_KINDS = ['dataset', 'field', 'relationship', 'metric', 'model', 'domains', 'context'] as const;
export const BUSINESS_KINDS = ['root', 'concept', 'concept_relationship', 'mapping'] as const;
export type HistoryKind = (typeof MODEL_KINDS)[number] | (typeof BUSINESS_KINDS)[number];

/** Every action code of a version (`change-types.ts` of the API). */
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
  'domains_filled',
  'restored',
] as const;
export type ChangeAction = (typeof CHANGE_ACTIONS)[number];

export const HISTORY_TYPES = ['edit', 'review', 'import', 'generation', 'check', 'restore', 'pinned'] as const;
export type HistoryType = (typeof HISTORY_TYPES)[number];

export type ChangedField =
  | 'name'
  | 'expression'
  | 'description'
  | 'synonyms'
  | 'source'
  | 'primary_key'
  | 'unique_keys'
  | 'from_columns'
  | 'to_columns'
  | 'relationship_note'
  | 'dimension'
  | 'content'
  | 'other'
  | 'review_status'
  | 'check_status';

export interface HistoryPerson {
  id: string;
  displayName: string | null;
}

export interface ChangeCounts {
  added: number;
  changed: number;
  removed: number;
  /** Only its check status changed; not in `changed`. */
  affected: number;
}

export type HistoryCounts = Partial<Record<HistoryKind, ChangeCounts>>;

export interface HistoryLabel {
  kind: HistoryKind;
  key: string;
  fields: ChangedField[];
}

export type HistoryMark = 'before_import' | 'before_restore' | 'ontology_build';

export interface HistoryPin {
  name: string;
  /** Null when the person was deleted. */
  by: HistoryPerson | null;
  at: string;
}

/** One recorded version, without its elements. */
export interface HistoryVersion {
  version: number;
  action: ChangeAction;
  createdAt: string;
  /** Null when no person did it, or the person was deleted. */
  actor: HistoryPerson | null;
  counts: HistoryCounts;
  /** The first elements, at most 3. */
  labels: HistoryLabel[];
  /** Added, changed and removed elements, without the affected ones. */
  elementCount: number;
  reason: string | null;
  fileName: string | null;
  restoredFromVersion: number | null;
  current: boolean;
  pin: HistoryPin | null;
  marks: HistoryMark[];
  untrackedBefore: boolean;
  detailOmitted: boolean;
}

interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface HistoryPage extends Paged<HistoryVersion> {
  /** 0 for an ontology without a business layer. */
  currentVersion: number;
  historyStartsAt: string | null;
  /** 0: versions are kept for good. */
  retentionDays: number;
}

/** One side of a change. `fragment` is the element as Ossie writes it, `row` its review state. */
export interface HistoryElementState {
  fragment: Record<string, unknown> | null;
  row: Record<string, unknown> | null;
}

export interface HistoryElement {
  /** Follows the element through renames, and through removal and return. */
  lineageId: string;
  parentLineageId: string | null;
  elementId: string | null;
  kind: HistoryKind;
  key: string;
  previousKey: string | null;
  change: 'added' | 'removed' | 'changed';
  fields: ChangedField[];
  affectedOnly: boolean;
  before: HistoryElementState | null;
  after: HistoryElementState | null;
  /** How many use it today; null when that is not known. */
  usedBy: { verifiedQueries: number | null; concepts: number | null; metrics: number | null };
}

export interface HistoryVersionDetail extends HistoryVersion, Paged<HistoryElement> {
  previousVersion: number | null;
  restorableWhole: boolean;
}

export interface HistoryComparison extends Paged<HistoryElement> {
  from: number;
  to: number;
  counts: HistoryCounts;
}

export interface HistoryTimelineEntry {
  version: number;
  action: ChangeAction;
  createdAt: string;
  actor: HistoryPerson | null;
  key: string;
  previousKey: string | null;
  /** `unchanged`: how it was when history starts, always the last entry. */
  change: 'added' | 'removed' | 'changed' | 'unchanged';
  fields: ChangedField[];
  after: HistoryElementState | null;
}

export interface HistoryTimeline extends Paged<HistoryTimelineEntry> {
  lineageId: string;
  kind: HistoryKind;
  key: string;
  currentVersion: number;
  exists: boolean;
  /** Versions that do not list their elements: this one can have changed in them. */
  omittedVersions: number[];
}

export interface HistoryPaging {
  page?: number;
  pageSize?: number;
}

export interface HistoryQuery extends HistoryPaging {
  userId?: string;
  type?: HistoryType;
  /** Instants, `to` not included. */
  from?: string;
  to?: string;
  /** Part of the name of an element, 1 to 200 characters. */
  q?: string;
}

/** The most characters of a pin name. */
export const PIN_NAME_MAX = 120;
export const HISTORY_PAGE_SIZE = 25;
export const HISTORY_MAX_QUERY = 200;

const base = ({ layer, id }: HistorySubject) => (layer === 'model' ? `/semantic-models/${id}/history` : `/ontologies/${id}/business/history`);

function withQuery(path: string, query: object): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}

/** The recorded versions, newest first. */
export function listHistory(subject: HistorySubject, query: HistoryQuery = {}): Promise<HistoryPage> {
  return api.get<HistoryPage>(withQuery(base(subject), { pageSize: HISTORY_PAGE_SIZE, ...query }));
}

/** The people who made a version. */
export function listHistoryAuthors(subject: HistorySubject): Promise<{ items: HistoryPerson[] }> {
  return api.get<{ items: HistoryPerson[] }>(`${base(subject)}/authors`);
}

/** One version with its elements, before and after. */
export function getHistoryVersion(subject: HistorySubject, version: number, paging: HistoryPaging = {}): Promise<HistoryVersionDetail> {
  return api.get<HistoryVersionDetail>(withQuery(`${base(subject)}/${version}`, paging));
}

/** What differs between two versions. */
export function compareHistoryVersions(subject: HistorySubject, from: number, to: number, paging: HistoryPaging = {}): Promise<HistoryComparison> {
  return api.get<HistoryComparison>(withQuery(`${base(subject)}/compare`, { from, to, ...paging }));
}

/** One element through time. */
export function getElementTimeline(subject: HistorySubject, lineageId: string, paging: HistoryPaging = {}): Promise<HistoryTimeline> {
  return api.get<HistoryTimeline>(withQuery(`${base(subject)}/elements/${encodeURIComponent(lineageId)}`, paging));
}

/**
 * The same for an element of a semantic model, by the id of its row: what the
 * panels of the Datasets, Relationships and Metrics tabs know.
 */
export function getTimelineOfElement(modelId: string, elementId: string, paging: HistoryPaging = {}): Promise<HistoryTimeline> {
  return api.get<HistoryTimeline>(withQuery(`/semantic-models/${modelId}/elements/${encodeURIComponent(elementId)}/history`, paging));
}

/** Names a version, or gives it another name. A pinned version is never deleted by age. */
export function pinHistoryVersion(subject: HistorySubject, version: number, name: string): Promise<{ version: number; pin: HistoryPin }> {
  return api.put<{ version: number; pin: HistoryPin }>(`${base(subject)}/${version}/pin`, { name });
}

export function unpinHistoryVersion(subject: HistorySubject, version: number): Promise<void> {
  return api.delete<void>(`${base(subject)}/${version}/pin`);
}
