/**
 * Line diff of two YAML fragments (SMQ.16 compare view): the element as it
 * is in the model against the version a regeneration produced. Pure, so it
 * is tested on its own. Longest common subsequence over lines; fragments are
 * small (one field, relationship, metric or dataset without its fields).
 */
import * as jsYaml from 'js-yaml';

export type DiffKind = 'same' | 'removed' | 'added';

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

/** A fragment as YAML text; an empty string for none. */
export function fragmentYaml(fragment: unknown): string {
  if (fragment === null || fragment === undefined) return '';
  return jsYaml.dump(fragment, { indent: 2, lineWidth: 100, noRefs: true, sortKeys: false }).trimEnd();
}

/** Lines above this count are compared without the LCS table (all removed, then all added). */
const MAX_LINES = 1500;

/** The lines of `before` and `after` in order, each marked same, removed or added. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  return a.length * b.length > MAX_LINES * MAX_LINES ? replacedLines(a, b) : matchedLines(a, b);
}

/** Everything removed, then everything added. */
export function replacedLines(a: readonly string[], b: readonly string[]): DiffLine[] {
  return [...a.map((text) => ({ kind: 'removed' as const, text })), ...b.map((text) => ({ kind: 'added' as const, text }))];
}

/** By the longest common subsequence: work and memory grow with `a.length * b.length`, which the caller bounds. */
export function matchedLines(a: readonly string[], b: readonly string[]): DiffLine[] {
  // lcs[i][j]: length of the common subsequence of a[i..] and b[j..]
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push({ kind: 'removed', text: a[i++] });
    } else {
      out.push({ kind: 'added', text: b[j++] });
    }
  }
  while (i < a.length) out.push({ kind: 'removed', text: a[i++] });
  while (j < b.length) out.push({ kind: 'added', text: b[j++] });
  return out;
}

/** Counts of removed and added lines. */
export function diffCounts(lines: DiffLine[]): { removed: number; added: number } {
  return {
    removed: lines.filter((l) => l.kind === 'removed').length,
    added: lines.filter((l) => l.kind === 'added').length,
  };
}

/** The two sides for a side-by-side view: each side's lines with its own marks. */
export function sideBySide(lines: DiffLine[]): { current: DiffLine[]; regenerated: DiffLine[] } {
  return {
    current: lines.filter((l) => l.kind !== 'added'),
    regenerated: lines.filter((l) => l.kind !== 'removed'),
  };
}
