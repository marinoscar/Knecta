import { describe, expect, it } from 'vitest';
import { MAX_DIFF_CELLS, folded, lineDiff } from '../../../components/history/lineDiff';

const marks = (before: string[], after: string[]) => lineDiff(before, after).lines.map((l) => `${{ same: ' ', removed: '-', added: '+' }[l.kind]}${l.text}`);
const many = (n: number, word: string) => Array.from({ length: n }, (_, i) => `${word} ${i}`);

describe('lineDiff', () => {
  it('marks what was removed, added and kept', () => {
    expect(marks(['a', 'b', 'c'], ['a', 'x', 'c', 'd'])).toEqual([' a', '-b', '+x', ' c', '+d']);
    expect(marks([], ['a'])).toEqual(['+a']);
    expect(marks(['a'], [])).toEqual(['-a']);
    expect(marks([], [])).toEqual([]);
  });

  it('keeps empty lines, also as the only change', () => {
    expect(marks(['a', 'b'], ['a', '', 'b'])).toEqual([' a', '+', ' b']);
    expect(marks(['a', '', 'b'], ['a', 'x', 'b'])).toEqual([' a', '-', '+x', ' b']);
  });

  it('does not count a repeated line at both ends twice', () => {
    expect(marks(['a', 'a'], ['a', 'a', 'a'])).toEqual([' a', ' a', '+a']);
  });

  it('matches a small change in a very long text', () => {
    const before = many(50_000, 'line');
    const after = [...before.slice(0, 30_000), 'new', ...before.slice(30_001)];
    const { lines, matched } = lineDiff(before, after);
    expect(matched).toBe(true);
    expect(lines.filter((l) => l.kind !== 'same')).toEqual([{ kind: 'removed', text: 'line 30000' }, { kind: 'added', text: 'new' }]);
  });

  it('stops matching above its limit, says so, and loses no line', () => {
    const size = Math.sqrt(MAX_DIFF_CELLS) + 1;
    const { lines, matched } = lineDiff(['first', ...many(size, 'old')], ['first', ...many(size, 'new')]);
    expect(matched).toBe(false);
    expect(lines[0]).toEqual({ kind: 'same', text: 'first' });
    expect(lines.filter((l) => l.kind === 'removed')).toHaveLength(size);
    expect(lines.filter((l) => l.kind === 'added')).toHaveLength(size);
  });
});

describe('folded', () => {
  it('folds long runs without a change and keeps three lines beside each change', () => {
    const before = many(40, 'line');
    const after = before.map((l, i) => (i === 20 ? 'new' : l));
    const shown = folded(lineDiff(before, after).lines);
    expect(shown).toHaveLength(1 + 3 + 2 + 3 + 1);
    expect(shown[0]).toEqual({ folded: 17 });
    expect(shown[shown.length - 1]).toEqual({ folded: 16 });
  });

  it('leaves short runs and texts without a change alone', () => {
    const text = many(40, 'line');
    expect(folded(lineDiff(text, text).lines)).toHaveLength(40);
    const short = many(8, 'line');
    expect(folded(lineDiff(short, [...short, 'new']).lines)).toHaveLength(9);
  });
});
