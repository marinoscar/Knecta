/**
 * What a workbook of an older version is told (XL.5, XL.8;
 * `docs/specs/EXCEL-WORKBOOKS.md` section 6): who changed the subject since,
 * and which elements. Reads change history only. The answer holds names of
 * people: it goes into a job's report, never into a log line, an audit row,
 * steps or counts.
 */
import { compareVersions, versionsAfter, type HistoryReadDb } from '../change-history/change-reads';
import { HistoryUnreadableError, HistoryVersionNotFoundError } from '../change-history/change-store';
import type { ChangeItemData, HistorySubject } from '../change-history/change-types';
import { personOf } from '../change-history/history-view';

/** Most people a report names. */
export const MAX_NAMED = 5;
/** More versions after the file's than these are not asked who made them. */
const MAX_VERSIONS = 10_000;
const PAGE_SIZE = 5000;

export interface Outdated {
  fileVersion: number;
  currentVersion: number;
  changedBy: { displayName: string | null; at: string }[];
  changedByTotal: number;
  /** False: which elements changed is not known, so no row is marked. */
  marked: boolean;
}

/**
 * The people and, through `collect`, the changed elements between the file's
 * version and `currentVersion`. A version after `currentVersion` (the import
 * that asks) is left out.
 */
export async function outdatedSince(
  db: HistoryReadDb,
  subject: HistorySubject,
  fileVersion: number,
  currentVersion: number,
  collect: (item: ChangeItemData) => void,
): Promise<Outdated> {
  const { rows } = await versionsAfter(db, subject, fileVersion, MAX_VERSIONS);
  // Newest first, so the first of each person is their latest change
  const people = new Map<string | null, { displayName: string | null; at: string }>();
  for (const row of rows) {
    if (row.version > currentVersion) continue;
    const person = personOf(row.actorUser);
    const id = person?.id ?? null;
    if (!people.has(id)) people.set(id, { displayName: person?.displayName ?? null, at: row.createdAt.toISOString() });
  }

  let marked = true;
  try {
    for (let page = 1, seen = 0, total = 1; seen < total; page++) {
      const found = await compareVersions(db, subject, { from: fileVersion, to: currentVersion, page, pageSize: PAGE_SIZE });
      total = found.total;
      seen += found.items.length;
      if (found.items.length === 0) break;
      for (const item of found.items) collect(item);
    }
  } catch (error) {
    if (!(error instanceof HistoryVersionNotFoundError) && !(error instanceof HistoryUnreadableError)) throw error;
    marked = false;
  }

  return { fileVersion, currentVersion, changedBy: [...people.values()].slice(0, MAX_NAMED), changedByTotal: people.size, marked };
}
