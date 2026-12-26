/**
 * Change history (CH.8, #1169): the relationships of other concepts that named
 * a concept before it was deleted. A concept is deleted only when nothing names
 * it, so a person removes them first; the restore of the concept brings them
 * back. Reads only, and no log line: relationships hold descriptions.
 */
import type { PrismaClient } from '@prisma/client';
import type { ChangeItemData } from './change-types';
import { ITEM_SELECT, itemOfRow } from './history-view';

/** Versions before a deletion whose removed relationships come back with the concept. */
export const REFERENCE_VERSIONS = 10;

export interface ReferenceHistory {
  /** The version that deleted the concept, and its name then; null when no version lists that. */
  deleted: { version: number; key: string } | null;
  /** Relationships of other concepts removed in the versions looked at, newest first. */
  removed: { version: number; item: ChangeItemData }[];
  /** Renames of concepts in those versions and after them. */
  renames: { version: number; from: string; to: string }[];
  /** Versions looked at that list no elements. */
  notListed: number[];
}

const SELECT = { ...ITEM_SELECT, version: { select: { version: true } } } as const;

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
  const window = { gte: deletedIn - REFERENCE_VERSIONS, lte: deletedIn };
  const [removed, renamed, versions] = await Promise.all([
    db.changeItem.findMany({ where: { kind: 'concept_relationship', change: 'removed', version: { ontologyId, version: window } }, select: SELECT }),
    db.changeItem.findMany({
      where: { kind: 'concept', previousKey: { not: null }, version: { ontologyId, version: { gte: window.gte } } },
      select: { key: true, previousKey: true, version: { select: { version: true } } },
    }),
    db.changeVersion.findMany({ where: { ontologyId, version: window, detailOmitted: true }, select: { version: true } }),
  ]);
  return {
    deleted: { version: deletedIn, key: last.key },
    removed: removed
      .filter((r) => r.parentLineageId !== lineageId)
      .map(({ version: { version }, ...row }) => ({ version, item: itemOfRow(row) }))
      .sort((a, b) => b.version - a.version || a.item.key.localeCompare(b.item.key, 'en')),
    renames: renamed.map((r) => ({ version: r.version.version, from: r.previousKey!, to: r.key })),
    notListed: versions.map((v) => v.version).sort((a, b) => a - b),
  };
}
