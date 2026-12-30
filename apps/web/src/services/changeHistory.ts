/**
 * Change history (epic #1146, docs/specs/CHANGE-HISTORY.md): who changed a
 * semantic model or the business layer of an ontology, and what. Both layers
 * have the same routes and answers, so every function takes the subject.
 */
import { ApiError, api } from './api';
import { MODEL_VERSION_STALE } from './errorCodes';
import type { HiddenSemanticModel, OntologyOutOfDate } from '../types';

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
  'data_connected',
  'mappings_connected',
  'seeded',
  'domain_assigned',
  'domain_renamed',
  'domain_removed',
  'domain_added',
  'domain_described',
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
  | 'number_format'
  | 'content'
  | 'domains'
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

/** Counts only: the history list never names a note or a file. */
export interface HistoryContextChange {
  notesAdded: number;
  notesChanged: number;
  notesRemoved: number;
  filesAdded: number;
  filesReplaced: number;
  filesRemoved: number;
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
  /** The semantic model a `data_connected` version gave the ontology; the name is the one it had then. */
  semanticModel: { id: string; name: string } | HiddenSemanticModel | null;
  /** The domains an `imported` version renamed: the first 3, and how many in all. Absent from an older API. */
  renamedDomains?: { total: number; domains: { from: string; to: string }[] } | null;
  /** What a change of the generation context did (#1341); absent when nothing is known of it, and from an older API. */
  contextChange?: HistoryContextChange | null;
  /** Which run made the version; absent when no run did, and in versions stored before it was recorded. */
  regenerationScope?: 'datasets' | 'context_change' | 'failed_tables' | 'new_tables';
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

// ---------------------------------------------------------------- restore (#1167 to #1169)

/** Why an older state cannot come back. The names in `details` depend on the code. */
export interface RestoreRefusal {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export type RestoreWarning = RestoreRefusal;

export interface RestoreCheck {
  type: 'relationship_proof' | 'metric_dry_run' | 'dataset_query' | 'catalog';
  status: 'passed' | 'failed' | 'inconclusive' | 'not_checked';
  reasonCode: string | null;
}

export type DependentEffect = 'rewritten' | 'check_reset' | 'needs_edit' | 'reference_rewritten' | 'restored';

/** What a restore touches besides the element itself. */
export interface RestoreImpact {
  /** The check that ran on the older version. Null: nothing was checked. */
  check: RestoreCheck | null;
  dependents: { kind: HistoryKind; key: string; effect: DependentEffect }[];
  /** They use the element. A restore never changes or validates them. */
  verifiedQueries: { ontologyId: string; id: string; question: string }[];
  concepts: { ontologyId: string; name: string; effect: 'mapping_affected' | 'not_connected' }[];
  ontologiesOutOfDate: OntologyOutOfDate[];
  warnings: RestoreWarning[];
  /** How many of each the person has no access to: they are not in the lists above. */
  hidden?: { verifiedQueries: number; concepts: number; ontologiesOutOfDate: number };
}

export interface RestoreChange {
  kind: HistoryKind;
  lineageId: string;
  parentLineageId: string | null;
  key: string;
  /** The name it has today, when the restore renames it. */
  previousKey: string | null;
  change: 'added' | 'removed' | 'changed';
  fields: ChangedField[];
  /** How it is now. */
  before: HistoryElementState | null;
  /** How it would be. */
  after: HistoryElementState | null;
}

interface Preview {
  canRestore: boolean;
  refusals: RestoreRefusal[];
  fromVersion: number;
  /** The number the restore would get: one more than the version that was previewed. */
  nextVersion: number;
  impact: RestoreImpact;
}

export interface ElementRestorePreview extends Preview {
  /** The restored element first, then its own parts, at most 200. */
  changes: RestoreChange[];
  changesTotal: number;
}

export interface ElementRestored {
  version: number;
  element: { lineageId: string; kind: HistoryKind; key: string } | null;
  impact: RestoreImpact;
}

export type RestoreCounts = Partial<Record<HistoryKind, { removed: number; changedBack: number; addedBack: number }>>;

export interface WholeRestorePreview extends Preview {
  /** The versions after the chosen one, newest first, at most 50. */
  undone: HistoryVersion[];
  undoneTotal: number;
  counts: RestoreCounts;
}

export interface WholeRestored {
  version: number;
  counts: RestoreCounts;
  impact: RestoreImpact;
}

/** The most characters of a reason. */
export const RESTORE_REASON_MAX = 500;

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

/** The same for a business concept, by its name: also one that was deleted. */
export function getTimelineOfConcept(ontologyId: string, name: string, paging: HistoryPaging = {}): Promise<HistoryTimeline> {
  return api.get<HistoryTimeline>(withQuery(`/ontologies/${ontologyId}/business/concepts/${encodeURIComponent(name)}/history`, paging));
}

/** Names a version, or gives it another name. A pinned version is never deleted by age. */
export function pinHistoryVersion(subject: HistorySubject, version: number, name: string): Promise<{ version: number; pin: HistoryPin }> {
  return api.put<{ version: number; pin: HistoryPin }>(`${base(subject)}/${version}/pin`, { name });
}

export function unpinHistoryVersion(subject: HistorySubject, version: number): Promise<void> {
  return api.delete<void>(`${base(subject)}/${version}/pin`);
}

const ifMatch = (version: number) => ({ headers: { 'If-Match': `"${version}"` } });
/** Of a business concept only: whether the relationships of other concepts that named it come back too (the API's default). */
export interface ElementRestoreOptions {
  includeReferences?: boolean;
}

const reasonOf = (reason: string) => (reason.trim() ? { reason: reason.trim() } : {});

/**
 * What a restore of one element would do. Writes nothing. With the version the
 * person has seen, an answer over another one is refused (`isStaleRestore`).
 */
export function previewElementRestore(subject: HistorySubject, version: number, lineageId: string, seen?: number, options: ElementRestoreOptions = {}): Promise<ElementRestorePreview> {
  return api.post<ElementRestorePreview>(`${base(subject)}/${version}/elements/${encodeURIComponent(lineageId)}/restore`, { dryRun: true, ...options }, seen === undefined ? undefined : ifMatch(seen));
}

/** Brings one element back as a new version. `previewed`: the version the preview was made over. */
export function restoreElement(subject: HistorySubject, version: number, lineageId: string, previewed: number, reason: string, options: ElementRestoreOptions = {}): Promise<ElementRestored> {
  return api.post<ElementRestored>(`${base(subject)}/${version}/elements/${encodeURIComponent(lineageId)}/restore`, { dryRun: false, ...reasonOf(reason), ...options }, ifMatch(previewed));
}

/** The same for the whole model or business layer. Writes nothing. */
export function previewWholeRestore(subject: HistorySubject, version: number, seen?: number): Promise<WholeRestorePreview> {
  return api.post<WholeRestorePreview>(`${base(subject)}/${version}/restore`, { dryRun: true }, seen === undefined ? undefined : ifMatch(seen));
}

export function restoreWhole(subject: HistorySubject, version: number, previewed: number, reason: string): Promise<WholeRestored> {
  return api.post<WholeRestored>(`${base(subject)}/${version}/restore`, { dryRun: false, ...reasonOf(reason) }, ifMatch(previewed));
}

/** Somebody changed the subject after the version that was sent. The business layer says it in `details.reason`. */
export function isStaleRestore(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 409) return false;
  const reason = (err.details as { reason?: unknown } | undefined)?.reason;
  return err.code === MODEL_VERSION_STALE || reason === 'stale' || reason === 'concurrent_write';
}
