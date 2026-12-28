/**
 * What a workbook of an older version is told (XL.5, #1262;
 * `docs/specs/EXCEL-WORKBOOKS.md` section 6): who changed the model since, and
 * which elements. Reads change history only. The answer holds names of people:
 * it goes into a job's report, never into a log line, an audit row, steps or
 * counts.
 */
import type { HistoryReadDb } from '../../change-history/change-reads';
import type { ChangeItemData } from '../../change-history/change-types';
import type { RowChange } from '../../common/excel/row-types';
import { MAX_NAMED, outdatedSince, type Outdated } from '../../excel-jobs/outdated';

export { MAX_NAMED, type Outdated };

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
  // By `<kind>|<key>`: the keys of now, and of the file's version for what was renamed
  const now = new Set<string>();
  const then = new Set<string>();
  const outdated = await outdatedSince(db, { semanticModelId }, fileVersion, currentVersion, (item) => {
    // A check that ran again changed nothing a person wrote
    if (item.change === 'changed' && !item.previousKey && item.fields.length > 0 && item.fields.every((f) => f === 'check_status')) return;
    if (item.kind === 'domains') {
      const { domains, datasets } = domainChanges(item);
      domains.forEach((name) => now.add(`domain|${name}`));
      datasets.forEach((name) => now.add(`dataset|${name}`));
      return;
    }
    now.add(`${item.kind}|${item.key}`);
    if (item.previousKey) then.add(`${item.kind}|${item.previousKey}`);
  });

  return {
    outdated,
    touches(change) {
      if (!outdated.marked) return false;
      // The key the element has in Knecta now
      const key = `${change.kind}|${change.previousKey ?? change.key}`;
      // An added row whose element was renamed or removed in Knecta since
      return now.has(key) || (change.change === 'added' && then.has(`${change.kind}|${change.key}`));
    },
  };
}
