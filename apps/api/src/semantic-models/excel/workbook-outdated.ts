/**
 * What a workbook of an older version is told (XL.5, #1262;
 * `docs/specs/EXCEL-WORKBOOKS.md` section 6): who changed the model since, and
 * which elements. Reads change history only. The answer holds names of people:
 * it goes into a job's report, never into a log line, an audit row, steps or
 * counts.
 */
import { compareVersions, versionsAfter, type HistoryReadDb } from '../../change-history/change-reads';
import { HistoryUnreadableError, HistoryVersionNotFoundError } from '../../change-history/change-store';
import type { ChangeItemData } from '../../change-history/change-types';
import { personOf } from '../../change-history/history-view';
import type { RowChange } from '../../common/excel/row-types';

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

export interface ChangedSince {
  outdated: Outdated;
  /** Was the element of this change also changed in Knecta since the file's version? */
  touches(change: RowChange): boolean;
}

/** What a domains item changed: the domains and the datasets whose domain it is. */
function domainChanges(item: ChangeItemData): { domains: string[]; datasets: string[] } {
  const read = (side: ChangeItemData['before']) => {
    const fragment = (side?.fragment ?? {}) as { domains?: { name: string }[]; assignments?: { dataset: string; domain: string }[] };
    return {
      domains: new Map((fragment.domains ?? []).map((d) => [d.name, JSON.stringify(d)])),
      datasets: new Map((fragment.assignments ?? []).map((a) => [a.dataset, a.domain])),
    };
  };
  const [before, after] = [read(item.before), read(item.after)];
  const differ = (a: Map<string, string>, b: Map<string, string>) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k));
  return { domains: differ(before.domains, after.domains), datasets: differ(before.datasets, after.datasets) };
}

export async function changedSince(db: HistoryReadDb, semanticModelId: string, fileVersion: number, currentVersion: number): Promise<ChangedSince> {
  const subject = { semanticModelId };
  const { rows } = await versionsAfter(db, subject, fileVersion, MAX_VERSIONS);
  // Newest first, so the first of each person is their latest change
  const people = new Map<string | null, { displayName: string | null; at: string }>();
  for (const row of rows) {
    const person = personOf(row.actorUser);
    const id = person?.id ?? null;
    if (!people.has(id)) people.set(id, { displayName: person?.displayName ?? null, at: row.createdAt.toISOString() });
  }

  // By `<kind>|<key>`: the keys of now, and of the file's version for what was renamed
  const now = new Set<string>();
  const then = new Set<string>();
  let marked = true;
  try {
    for (let page = 1, seen = 0, total = 1; seen < total; page++) {
      const found = await compareVersions(db, subject, { from: fileVersion, to: currentVersion, page, pageSize: PAGE_SIZE });
      total = found.total;
      seen += found.items.length;
      if (found.items.length === 0) break;
      for (const item of found.items) {
        // A check that ran again changed nothing a person wrote
        if (item.change === 'changed' && !item.previousKey && item.fields.length > 0 && item.fields.every((f) => f === 'check_status')) continue;
        if (item.kind === 'domains') {
          const { domains, datasets } = domainChanges(item);
          domains.forEach((name) => now.add(`domain|${name}`));
          datasets.forEach((name) => now.add(`dataset|${name}`));
          continue;
        }
        now.add(`${item.kind}|${item.key}`);
        if (item.previousKey) then.add(`${item.kind}|${item.previousKey}`);
      }
    }
  } catch (error) {
    if (!(error instanceof HistoryVersionNotFoundError) && !(error instanceof HistoryUnreadableError)) throw error;
    marked = false;
  }

  return {
    outdated: {
      fileVersion,
      currentVersion,
      changedBy: [...people.values()].slice(0, MAX_NAMED),
      changedByTotal: people.size,
      marked,
    },
    touches(change) {
      if (!marked) return false;
      // The key the element has in Knecta now
      const key = `${change.kind}|${change.previousKey ?? change.key}`;
      // An added row whose element was renamed or removed in Knecta since
      return now.has(key) || (change.change === 'added' && then.has(`${change.kind}|${change.key}`));
    },
  };
}
