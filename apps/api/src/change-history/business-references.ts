/**
 * Change history (CH.8, #1169; CH.19, #1214): the relationships of other
 * concepts that named a concept before it was deleted, with their links to data.
 * A concept is deleted only when nothing names it, so a person removes them
 * first; the restore of the concept brings them back. One that an import, the
 * seed or a restore took away earlier was replaced, not a cost of the deletion.
 * Reads only, and no log line: relationships hold descriptions.
 */
import type { PrismaClient } from '@prisma/client';
import { usesRelationship } from '../ontologies/business/business-links';
import type { ConceptMapping } from '../ontologies/business/business.types';
import { mappingLineage } from './business-history';
import type { ChangeAction, ChangeItemData } from './change-types';
import { ITEM_SELECT, itemOfRow } from './history-view';

/** Versions before a deletion whose removed relationships come back with the concept; as many before a removal for its link. */
export const REFERENCE_VERSIONS = 10;

/** The writes in which a person takes out what names a concept, to delete it. Told by the action: an import has an author too. */
const BY_A_PERSON: readonly ChangeAction[] = ['concept_edited', 'concept_deleted', 'mapping_edited'];

export interface RemovedReference {
  version: number;
  item: ChangeItemData;
  /** The mapping of its concept before the relationship was taken out of it, and the version that did; null when it had no link. */
  mapping: { version: number; before: ConceptMapping } | null;
}

export interface ReferenceHistory {
  /** The version that deleted the concept, and its name then; null when no version lists that. */
  deleted: { version: number; key: string } | null;
  /** Relationships of other concepts removed in the versions looked at, newest first. */
  removed: RemovedReference[];
  /** Renames of concepts in those versions and after them. */
  renames: { version: number; from: string; to: string }[];
  /** Versions looked at, also for the links, that list no elements. */
  notListed: number[];
}

const SELECT = { ...ITEM_SELECT, version: { select: { version: true, action: true } } } as const;

type Removal = { version: number; action: string; item: ChangeItemData };

/** Newest first. */
const removalsOf = (rows: (Parameters<typeof itemOfRow>[0] & { version: { version: number; action: string } })[]): Removal[] =>
  rows
    .map(({ version, ...row }) => ({ ...version, item: itemOfRow(row) }))
    .sort((a, b) => b.version - a.version || a.item.key.localeCompare(b.item.key, 'en'));

/** Whether a removal was made for the deletion: in the version that has it, or by a person before it. */
const madeFor = ({ version, action }: Removal, withVersion: number) => version === withVersion || BY_A_PERSON.includes(action as ChangeAction);

/** What the history says about the relationships that named a concept, for a concept that is deleted now. */
export async function readReferenceHistory(
  db: Pick<PrismaClient, 'changeItem' | 'changeVersion'>,
  ontologyId: string,
  lineageId: string,
): Promise<ReferenceHistory> {
  const none: ReferenceHistory = { deleted: null, removed: [], renames: [], notListed: [] };
  const own = await db.changeItem.findMany({
    where: { lineageId, kind: 'concept', version: { ontologyId } },
    select: { key: true, change: true, version: { select: { version: true } } },
  });
  const last = own.sort((a, b) => b.version.version - a.version.version)[0];
  // It is gone, but its last version does not say so: the deletion is in a version that lists nothing
  if (last?.change !== 'removed') return none;

  const deletedIn = last.version.version;
  const from = deletedIn - REFERENCE_VERSIONS;
  const window = { gte: from, lte: deletedIn };
  const [relationships, renamed, versions] = await Promise.all([
    db.changeItem.findMany({ where: { kind: 'concept_relationship', change: 'removed', version: { ontologyId, version: window } }, select: SELECT }),
    db.changeItem.findMany({
      where: { kind: 'concept', previousKey: { not: null }, version: { ontologyId, version: { gte: from - REFERENCE_VERSIONS } } },
      select: { key: true, previousKey: true, version: { select: { version: true } } },
    }),
    db.changeVersion.findMany({
      where: { ontologyId, version: { gte: from - REFERENCE_VERSIONS, lte: deletedIn }, detailOmitted: true },
      select: { version: true },
    }),
  ]);

  // The last thing that happened to it decides: what came before was undone when it was added again
  const replaced = new Set<string>();
  const cost = removalsOf(relationships).filter((r) => {
    if (r.item.parentLineageId === lineageId || replaced.has(r.item.lineageId)) return false;
    if (madeFor(r, deletedIn)) return true;
    replaced.add(r.item.lineageId);
    return false;
  });
  const owners = [...new Set(cost.map((r) => mappingLineage(r.item.parentLineageId!)))];
  const mappings =
    owners.length === 0
      ? []
      : removalsOf(
          await db.changeItem.findMany({
            where: {
              kind: 'mapping',
              lineageId: { in: owners },
              change: { in: ['changed', 'removed'] },
              version: { ontologyId, version: { gte: from - REFERENCE_VERSIONS, lte: deletedIn } },
            },
            select: SELECT,
          }),
        );
  const removed = cost.map(({ version, item }) => ({ version, item, mapping: mappingBefore(mappings, version, item) }));
  const notListed = versions
    .map((v) => v.version)
    .filter((v) => v >= from || removed.some((r) => !r.mapping && v <= r.version && v >= r.version - REFERENCE_VERSIONS));
  return {
    deleted: { version: deletedIn, key: last.key },
    removed,
    renames: renamed.map((r) => ({ version: r.version.version, from: r.previousKey!, to: r.key })),
    notListed: notListed.sort((a, b) => a - b),
  };
}

/**
 * The link goes out of the mapping with the relationship or, since a mapping
 * must not name one that is gone, in a write before it.
 */
function mappingBefore(mappings: Removal[], removedIn: number, relationship: ChangeItemData): RemovedReference['mapping'] {
  const lineage = mappingLineage(relationship.parentLineageId!);
  const fragment = (side: ChangeItemData['before']) => (side?.fragment ?? null) as ConceptMapping | null;
  const uses = (mapping: ConceptMapping | null) => mapping !== null && usesRelationship(mapping, relationship.key);
  const taken = mappings.find(
    ({ version, item }) =>
      item.lineageId === lineage &&
      version <= removedIn &&
      version >= removedIn - REFERENCE_VERSIONS &&
      uses(fragment(item.before)) &&
      !uses(fragment(item.after)),
  );
  return taken && madeFor(taken, removedIn) ? { version: taken.version, before: fragment(taken.item.before)! } : null;
}
