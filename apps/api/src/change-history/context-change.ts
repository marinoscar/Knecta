/**
 * How many notes and files of the context a version changed (SCE.7, #1341).
 * Pure. Counts only: never a title or a text.
 */
import type { ChangeItemData, ContextChangeCounts, ElementSide } from './change-types';

const isNote = (side: ElementSide | null) => side?.fragment?.kind === 'text';
const nameOf = (side: ElementSide | null) => String(side?.fragment?.title ?? '').trim().toLowerCase();

/**
 * Undefined when no part changed. A file that was removed and one of the same
 * name, without case, that was added are one that was replaced, as the impact
 * of the change says it (`context-impact.ts`); so is a file whose name changed.
 */
export function contextChangeOf(items: readonly ChangeItemData[]): ContextChangeCounts | undefined {
  const counts: ContextChangeCounts = { notesAdded: 0, notesChanged: 0, notesRemoved: 0, filesAdded: 0, filesReplaced: 0, filesRemoved: 0 };
  const removedFiles: string[] = [];
  const addedFiles: string[] = [];
  for (const { kind, before, after } of items) {
    if (kind !== 'context') continue;
    if (before && after && isNote(before) === isNote(after)) {
      counts[isNote(after) ? 'notesChanged' : 'filesReplaced']++;
      continue;
    }
    if (before) {
      if (isNote(before)) counts.notesRemoved++;
      else removedFiles.push(nameOf(before));
    }
    if (after) {
      if (isNote(after)) counts.notesAdded++;
      else addedFiles.push(nameOf(after));
    }
  }
  for (const name of addedFiles) {
    const at = removedFiles.indexOf(name);
    if (at < 0) {
      counts.filesAdded++;
      continue;
    }
    removedFiles.splice(at, 1);
    counts.filesReplaced++;
  }
  counts.filesRemoved = removedFiles.length;
  return Object.values(counts).some((count) => count > 0) ? counts : undefined;
}
