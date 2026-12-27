/**
 * Which versions of one subject retention deletes, and which of the others
 * need a full copy first (CH.10, #1171; docs/specs/CHANGE-HISTORY.md,
 * "Retention"). Pure.
 */

import type { ChangeAction } from '../change-types';

export interface RecordedVersion {
  id: string;
  version: number;
  action: string;
  createdAt: Date;
  pinnedAt: Date | null;
  builtOntology: boolean;
  beforeImport: boolean;
  beforeRestore: boolean;
  detailOmitted: boolean;
  itemCount: number;
  hasCopy: boolean;
}

/**
 * A person, an ontology, or a way back needs it: kept whatever its age. So is
 * the one that says who connected the data (#1236): it happens once, and a
 * restore to before it says that the connection stays.
 */
const isProtected = (v: RecordedVersion): boolean =>
  v.pinnedAt !== null || v.builtOntology || v.beforeImport || v.beforeRestore || v.action === ('data_connected' satisfies ChangeAction);

/**
 * The versions to delete, oldest first. `versions` are all of the subject, in
 * the order of their numbers. Kept are:
 *
 * - every one from the first that is not older than `cutoff`, so what is left
 *   ends in a run without a gap, also when two writes at midnight have their
 *   times in the other order; at least the newest one;
 * - the protected ones;
 * - the one just before a kept version that lists no elements
 *   (`detail_omitted`): only the two states together tell what that changed.
 */
export function expiredVersions(versions: readonly RecordedVersion[], cutoff: Date): RecordedVersion[] {
  const recent = versions.findIndex((v) => v.createdAt >= cutoff);
  const keepFrom = recent === -1 ? versions.length - 1 : recent;
  const kept = versions.map((v, i) => i >= keepFrom || isProtected(v));
  return versions.filter((v, i) => {
    const next = versions[i + 1];
    return !kept[i] && !(next && kept[i + 1] && next.detailOmitted && next.version === v.version + 1);
  });
}

/** The first ones of a list within the limits, at least one. */
export function firstOf(expired: readonly RecordedVersion[], limits: { versions: number; items: number }): RecordedVersion[] {
  let items = 0;
  const end = expired.findIndex((v, i) => {
    items += v.detailOmitted ? 0 : v.itemCount;
    return i >= limits.versions || (i > 0 && items > limits.items);
  });
  return end === -1 ? [...expired] : expired.slice(0, end);
}

/**
 * Calls `store` for each version that would lose its way to a full copy with
 * `removed`, oldest first: the first one after a removed one, unless it has a
 * copy. Those after it build on it. When `store` answers false (it has no copy
 * now), the next one is asked for. `hasCopy` of the stored ones is set.
 */
export async function coverChains(
  versions: readonly RecordedVersion[],
  removed: ReadonlySet<string>,
  store: (version: number) => Promise<boolean>,
): Promise<void> {
  let cut = false;
  for (const v of versions) {
    if (removed.has(v.id)) cut = true;
    else if (v.hasCopy) cut = false;
    else if (cut && (await store(v.version))) {
      v.hasCopy = true;
      cut = false;
    }
  }
}
