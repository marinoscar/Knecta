import { describe, it, expect } from 'vitest';
import { diffCounts, diffLines, fragmentYaml, sideBySide } from '../fragmentDiff';

describe('fragmentDiff', () => {
  it('marks the lines that differ and keeps the common ones in order', () => {
    const before = fragmentYaml({ name: 'status', description: 'Order stage', label: 'Status' });
    const after = fragmentYaml({ name: 'status', description: 'Stage of the order: placed or shipped', label: 'Status' });
    const lines = diffLines(before, after);
    expect(lines).toEqual([
      { kind: 'same', text: 'name: status' },
      { kind: 'removed', text: 'description: Order stage' },
      { kind: 'added', text: 'description: \'Stage of the order: placed or shipped\'' },
      { kind: 'same', text: 'label: Status' },
    ]);
    expect(diffCounts(lines)).toEqual({ removed: 1, added: 1 });
    const sides = sideBySide(lines);
    expect(sides.current.map((l) => l.kind)).toEqual(['same', 'removed', 'same']);
    expect(sides.regenerated.map((l) => l.kind)).toEqual(['same', 'added', 'same']);
  });

  it('handles an empty side and identical fragments', () => {
    expect(fragmentYaml(null)).toBe('');
    expect(diffLines('', 'a: 1')).toEqual([{ kind: 'added', text: 'a: 1' }]);
    expect(diffLines('a: 1', '')).toEqual([{ kind: 'removed', text: 'a: 1' }]);
    expect(diffCounts(diffLines('a: 1\nb: 2', 'a: 1\nb: 2'))).toEqual({ removed: 0, added: 0 });
  });
});
