/**
 * Change history (CH.5, #1166): rows as the API returns them. Pure. What it
 * returns can hold descriptions, expressions, query text and context: never
 * log or audit it.
 */
import type { Prisma } from '@prisma/client';
import type { RegenerationScope } from '../semantic-models/regeneration/regeneration-types';
import type { ChangeAction, ChangeCounts, ChangedField, ChangeItemData, ChangeSummary, ConnectedModel, ContextChangeCounts, ElementSide, HistoryItemKind, RenamedDomains } from './change-types';
import { isAffectedOnly } from './diff';

const PERSON_SELECT = { select: { id: true, displayName: true, providerDisplayName: true } } as const;

/** A version without its elements and its state. */
export const VERSION_SELECT = {
  id: true,
  version: true,
  action: true,
  createdAt: true,
  summary: true,
  itemCount: true,
  reason: true,
  fileName: true,
  restoredFromVersion: true,
  untrackedBefore: true,
  detailOmitted: true,
  beforeImport: true,
  beforeRestore: true,
  builtOntology: true,
  pinName: true,
  pinnedAt: true,
  actorUser: PERSON_SELECT,
  pinnedByUser: PERSON_SELECT,
} satisfies Prisma.ChangeVersionSelect;
export type VersionRow = Prisma.ChangeVersionGetPayload<{ select: typeof VERSION_SELECT }>;

export const ITEM_SELECT = {
  kind: true,
  lineageId: true,
  parentLineageId: true,
  elementId: true,
  key: true,
  previousKey: true,
  change: true,
  fields: true,
  before: true,
  after: true,
} satisfies Prisma.ChangeItemSelect;
type ItemRow = Prisma.ChangeItemGetPayload<{ select: typeof ITEM_SELECT }>;

export const itemOfRow = (row: ItemRow): ChangeItemData => ({
  ...row,
  kind: row.kind as HistoryItemKind,
  change: row.change as ChangeItemData['change'],
  fields: row.fields as ChangedField[],
  before: row.before as unknown as ElementSide | null,
  after: row.after as unknown as ElementSide | null,
});

/** Never an email. */
export interface HistoryPerson {
  id: string;
  displayName: string | null;
}

export const personOf = (user: Prisma.UserGetPayload<typeof PERSON_SELECT> | null): HistoryPerson | null =>
  user && { id: user.id, displayName: user.displayName ?? user.providerDisplayName ?? null };

export const HISTORY_MARKS = ['before_import', 'before_restore', 'ontology_build'] as const;
export type HistoryMark = (typeof HISTORY_MARKS)[number];

export interface HistoryPin {
  name: string;
  /** Null when the person was deleted. */
  by: HistoryPerson | null;
  at: Date;
}

export const pinOf = (row: Pick<VersionRow, 'pinName' | 'pinnedAt' | 'pinnedByUser'>): HistoryPin | null =>
  row.pinnedAt && { name: row.pinName ?? '', by: personOf(row.pinnedByUser), at: row.pinnedAt };

export interface HistoryVersionView {
  version: number;
  action: ChangeAction;
  createdAt: Date;
  /** Null when no person did it, or when the person was deleted. */
  actor: HistoryPerson | null;
  counts: ChangeSummary['counts'];
  labels: ChangeSummary['labels'];
  /** Absent when the context did not change, and in versions stored before it was counted. */
  contextChange?: ContextChangeCounts;
  /** Absent when no run made the version, and in versions stored before it was recorded. */
  regenerationScope?: RegenerationScope;
  /** Added, changed and removed elements; without those only affected. */
  elementCount: number;
  reason: string | null;
  fileName: string | null;
  restoredFromVersion: number | null;
  semanticModel: ConnectedModel | null;
  renamedDomains: RenamedDomains | null;
  current: boolean;
  pin: HistoryPin | null;
  marks: HistoryMark[];
  untrackedBefore: boolean;
  detailOmitted: boolean;
}

export const changedIn = (counts: ChangeSummary['counts']): number =>
  Object.values(counts).reduce((sum, c: ChangeCounts) => sum + c.added + c.changed + c.removed, 0);

export function versionViewOf(row: VersionRow, currentVersion: number): HistoryVersionView {
  const { counts, labels, contextChange, regenerationScope, semanticModel, renamedDomains } = row.summary as unknown as ChangeSummary;
  const elementCount = changedIn(counts);
  return {
    version: row.version,
    action: row.action as ChangeAction,
    createdAt: row.createdAt,
    actor: personOf(row.actorUser),
    counts,
    // Changed elements come first: one that was only affected is named when nothing was changed
    labels: elementCount > 0 ? labels.slice(0, elementCount) : labels,
    ...(contextChange ? { contextChange } : {}),
    ...(regenerationScope ? { regenerationScope } : {}),
    elementCount,
    reason: row.reason,
    fileName: row.fileName,
    restoredFromVersion: row.restoredFromVersion,
    semanticModel: semanticModel ?? null,
    renamedDomains: renamedDomains ?? null,
    current: row.version === currentVersion,
    pin: pinOf(row),
    marks: HISTORY_MARKS.filter((m) => ({ before_import: row.beforeImport, before_restore: row.beforeRestore, ontology_build: row.builtOntology })[m]),
    untrackedBefore: row.untrackedBefore,
    detailOmitted: row.detailOmitted,
  };
}

/** How many use an element of today's model or layer. Null when that is not known, never 0 for it. */
export interface UsedBy {
  verifiedQueries: number | null;
  concepts: number | null;
  metrics: number | null;
}
export const NOT_KNOWN: Readonly<UsedBy> = { verifiedQueries: null, concepts: null, metrics: null };

export interface HistoryElementView extends ChangeItemData {
  /** Only its check status changed. */
  affectedOnly: boolean;
  usedBy: UsedBy;
}

export const elementViewOf = (item: ChangeItemData, usedBy: UsedBy): HistoryElementView => ({ ...item, affectedOnly: isAffectedOnly(item), usedBy });

/** Changed before affected, then by kind and name. */
export function inViewOrder(items: readonly ChangeItemData[]): ChangeItemData[] {
  const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return items
    .map((item) => ({ item, affected: Number(isAffectedOnly(item)) }))
    .sort((a, b) => a.affected - b.affected || text(a.item.kind, b.item.kind) || text(a.item.key, b.item.key) || text(a.item.lineageId, b.item.lineageId))
    .map(({ item }) => item);
}

export interface HistoryEntryView {
  version: number;
  action: ChangeAction;
  createdAt: Date;
  actor: HistoryPerson | null;
  key: string;
  previousKey: string | null;
  /** `unchanged`: how the element was when history starts. Always the last entry. */
  change: ChangeItemData['change'] | 'unchanged';
  fields: ChangedField[];
  after: ElementSide | null;
}

/** One change that a dry run of a restore shows. */
export type RestoreChange = Omit<ChangeItemData, 'elementId'>;

/** Most elements a dry run of one element shows; `changesTotal` counts all. */
export const MAX_SHOWN_CHANGES = 200;

/** The changes of a restore of one element, in both layers: its own first, then those of its parts. */
export function shownChanges(changes: readonly RestoreChange[], lineageId: string): RestoreChange[] {
  const rank = (c: RestoreChange) => (c.lineageId === lineageId ? 0 : c.parentLineageId === lineageId ? 1 : 2);
  return [...changes].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_SHOWN_CHANGES);
}
