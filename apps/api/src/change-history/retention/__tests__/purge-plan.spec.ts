import { coverChains, expiredVersions, firstOf, type RecordedVersion } from '../purge-plan';

/** #1171: what is deleted, and which versions need a full copy before that. */

const DAY = (day: number) => new Date(Date.UTC(2026, 0, day, 12));
const CUTOFF = new Date(Date.UTC(2026, 0, 10));
const v = (version: number, day: number, extra: Partial<RecordedVersion> = {}): RecordedVersion => ({
  id: `v${version}`, version, action: 'concept_edited', createdAt: DAY(day), pinnedAt: null, builtOntology: false, beforeImport: false, beforeRestore: false, detailOmitted: false, itemCount: 1, hasCopy: false, ...extra,
});
const numbers = (versions: readonly RecordedVersion[]) => versions.map((x) => x.version);
const expired = (versions: RecordedVersion[]) => numbers(expiredVersions(versions, CUTOFF));

describe('expiredVersions', () => {
  it('takes what is older than the cut-off, to the millisecond', () => {
    expect(expired([v(1, 1), v(2, 1, { createdAt: new Date(CUTOFF.getTime() - 1) }), v(3, 1, { createdAt: CUTOFF }), v(4, 11)])).toEqual([1, 2]);
  });

  it('keeps the newest version, whatever its age', () => {
    expect(expired([v(1, 1), v(2, 2), v(3, 3)])).toEqual([1, 2]);
    expect(expired([v(1, 1)])).toEqual([]);
    expect(expired([])).toEqual([]);
  });

  it.each([[{ pinnedAt: DAY(1) }], [{ builtOntology: true }], [{ beforeImport: true }], [{ beforeRestore: true }], [{ action: 'data_connected' }]])('keeps one with %p', (mark) => {
    expect(expired([v(1, 1), v(2, 2, mark), v(3, 3), v(4, 11)])).toEqual([1, 3]);
  });

  it('leaves no gap in what is recent, when two times are in the other order', () => {
    expect(expired([v(1, 1), v(2, 10), v(3, 9), v(4, 11)])).toEqual([1]);
  });

  it('keeps the version before a kept one that lists no elements, and not the one before that', () => {
    const omitted = { detailOmitted: true };
    expect(expired([v(1, 1), v(2, 2, omitted), v(3, 11, omitted)])).toEqual([1]);
    expect(expired([v(1, 1), v(2, 2), v(3, 3, { ...omitted, pinnedAt: DAY(4) }), v(4, 5), v(5, 11)])).toEqual([1, 4]);
    // One that goes itself keeps none
    expect(expired([v(1, 1), v(2, 2, omitted), v(3, 11)])).toEqual([1, 2]);
    // Nor does one whose own predecessor was never recorded
    expect(expired([v(1, 1), v(3, 11, omitted)])).toEqual([1]);
  });
});

describe('firstOf', () => {
  const list = [v(1, 1, { itemCount: 5 }), v(2, 1, { itemCount: 900, detailOmitted: true }), v(3, 1, { itemCount: 5 }), v(4, 1, { itemCount: 5 })];

  it.each([
    [{ versions: 9, items: 99 }, [1, 2, 3, 4]],
    [{ versions: 2, items: 99 }, [1, 2]],
    [{ versions: 9, items: 10 }, [1, 2, 3]],
    [{ versions: 9, items: 1 }, [1]],
  ])('with %p', (limits, want) => {
    expect(numbers(firstOf(list, limits))).toEqual(want);
  });
});

describe('coverChains', () => {
  const asked = async (versions: RecordedVersion[], removed: number[], fails: number[] = []) => {
    const calls: number[] = [];
    await coverChains(versions, new Set(removed.map((n) => `v${n}`)), async (version) => {
      calls.push(version);
      return !fails.includes(version);
    });
    return calls;
  };
  const copyAt = (...at: number[]) => [1, 2, 3, 4, 5, 6].map((n) => v(n, n, { hasCopy: at.includes(n) }));

  it('asks for the first version after each deleted one, and not for one with a copy', async () => {
    expect(await asked(copyAt(1), [1, 2])).toEqual([3]);
    expect(await asked(copyAt(1, 3), [1, 2])).toEqual([]);
    expect(await asked(copyAt(1), [1, 3, 5])).toEqual([2, 4, 6]);
    expect(await asked(copyAt(1, 5), [1, 2, 4])).toEqual([3]);
    expect(await asked(copyAt(1), [])).toEqual([]);
  });

  it('goes on with the next one when that one cannot have a copy', async () => {
    expect(await asked(copyAt(1, 6), [1, 2], [3, 4])).toEqual([3, 4, 5]);
  });

  it('remembers the copies for a second look', async () => {
    const versions = copyAt(1);
    expect(await asked(versions, [1, 2, 3, 4])).toEqual([5]);
    expect(await asked(versions, [1, 2])).toEqual([3]);
    expect(numbers(versions.filter((x) => x.hasCopy))).toEqual([1, 3, 5]);
  });
});
