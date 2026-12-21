import {
  EXTRA_HIT_BONUS,
  MAX_EXTRA_HITS,
  RRF_K,
  reciprocalRankFusion,
  rollUpToDatasets,
  selectCandidates,
} from './fusion';

const rrf = (rank: number) => 1 / (RRF_K + rank);

describe('reciprocalRankFusion', () => {
  it('sums 1/(k + rank) over both rankings and labels the source', () => {
    const fused = reciprocalRankFusion(['a', 'b', 'c'], ['b', 'd']);
    const byKey = new Map(fused.map((h) => [h.key, h]));
    expect(byKey.get('b')!.score).toBeCloseTo(rrf(2) + rrf(1));
    expect(byKey.get('b')!.source).toBe('both');
    expect(byKey.get('a')!.source).toBe('vector');
    expect(byKey.get('d')!.source).toBe('lexical');
    expect(byKey.get('d')!.score).toBeCloseTo(rrf(2));
    expect(fused[0].key).toBe('b');
  });

  it('breaks ties by key and ignores duplicates within one ranking', () => {
    const fused = reciprocalRankFusion(['y', 'y', 'x'], ['x', 'y']);
    // y: rank 1 vector + rank 2 lexical; x: rank 2 vector + rank 1 lexical → tie, x first
    expect(fused.map((h) => h.key)).toEqual(['x', 'y']);
    expect(fused[0].score).toBeCloseTo(fused[1].score);
  });

  it('returns an empty list for empty rankings', () => {
    expect(reciprocalRankFusion([], [])).toEqual([]);
  });
});

describe('rollUpToDatasets', () => {
  it('scores a dataset by its best hit plus a small bonus per extra hit', () => {
    const rolled = rollUpToDatasets({
      datasets: [{ key: 'orders', score: rrf(3), source: 'vector' }],
      fields: [
        { key: 'orders/amount', score: rrf(1), source: 'both', dataset: 'orders', field: 'amount' },
        { key: 'orders/order_date', score: rrf(4), source: 'vector', dataset: 'orders', field: 'order_date' },
        { key: 'stores/name', score: rrf(2), source: 'vector', dataset: 'stores', field: 'name' },
      ],
      metrics: [],
    });
    const orders = rolled.find((r) => r.name === 'orders')!;
    expect(orders.score).toBeCloseTo(rrf(1) + 2 * EXTRA_HIT_BONUS);
    expect(orders.hitCount).toBe(3);
    expect(orders.matchedFields).toEqual(['amount', 'order_date']);
    expect(rolled.map((r) => r.name)).toEqual(['orders', 'stores']);
  });

  it('rolls a metric hit up to every dataset it uses', () => {
    const rolled = rollUpToDatasets({
      datasets: [],
      fields: [],
      metrics: [{ key: 'gross_margin', score: rrf(1), source: 'lexical', datasets: ['order_items', 'products'] }],
    });
    expect(rolled.map((r) => [r.name, r.score])).toEqual([
      ['order_items', rrf(1)],
      ['products', rrf(1)],
    ]);
    expect(rolled[0].matchedFields).toEqual([]);
  });

  it('caps the bonus so a wide table is not favoured for being wide', () => {
    const fields = Array.from({ length: 20 }, (_, i) => ({
      key: `wide/f${i}`,
      score: rrf(10 + i),
      source: 'vector' as const,
      dataset: 'wide',
      field: `f${i}`,
    }));
    const [wide] = rollUpToDatasets({ datasets: [], fields, metrics: [] });
    expect(wide.score).toBeCloseTo(rrf(10) + MAX_EXTRA_HITS * EXTRA_HIT_BONUS);
    expect(wide.hitCount).toBe(20);
  });
});

describe('selectCandidates', () => {
  const ranked = ['a', 'b', 'c', 'd', 'e'].map((name, i) => ({
    name,
    score: 1 - i * 0.1,
    hitCount: 1,
    matchedFields: [],
  }));
  const known = new Set(['a', 'b', 'c', 'd', 'e', 'm1', 'm2', 'prev']);

  it('caps retrieved datasets at maxDatasets', () => {
    const out = selectCandidates({ ranked, maxDatasets: 3, metricDatasets: [], lineageDatasets: [], known });
    expect(out.map((c) => c.name)).toEqual(['a', 'b', 'c']);
    expect(out.every((c) => c.reasons.join() === 'retrieved')).toBe(true);
  });

  it('adds metric-linked and lineage datasets beyond the cap', () => {
    const out = selectCandidates({
      ranked,
      maxDatasets: 2,
      metricDatasets: ['m2', 'm1', 'a'],
      lineageDatasets: ['prev', 'm1'],
      known,
    });
    expect(out.map((c) => c.name)).toEqual(['a', 'b', 'm1', 'm2', 'prev']);
    expect(out.find((c) => c.name === 'a')!.reasons).toEqual(['retrieved', 'metric']);
    expect(out.find((c) => c.name === 'm1')!.reasons).toEqual(['metric', 'lineage']);
    expect(out.find((c) => c.name === 'prev')!.reasons).toEqual(['lineage']);
  });

  it('ignores datasets that are not in the ontology', () => {
    const out = selectCandidates({
      ranked: [{ name: 'ghost', score: 9, hitCount: 1, matchedFields: [] }, ...ranked],
      maxDatasets: 2,
      metricDatasets: ['nope'],
      lineageDatasets: ['gone'],
      known,
    });
    expect(out.map((c) => c.name)).toEqual(['a', 'b']);
  });

  it('adds required research datasets beyond every cap, with their reasons (#343)', () => {
    const out = selectCandidates({
      ranked,
      maxDatasets: 1,
      metricDatasets: [],
      lineageDatasets: [],
      requiredDatasets: [
        { dataset: 'm1', reasons: ['concept:Revenue'] },
        { dataset: 'a', reasons: ['concept:Revenue'] },
        { dataset: 'prev', reasons: ['dependency'] },
        { dataset: 'ghost', reasons: ['dependency'] },
      ],
      conceptDatasets: [],
      maxConceptDatasets: 0,
      known,
    });
    expect(out.map((c) => c.name)).toEqual(['a', 'm1', 'prev']);
    expect(out.find((c) => c.name === 'a')!.reasons).toEqual(['retrieved', 'concept:Revenue']);
    expect(out.find((c) => c.name === 'prev')!.reasons).toEqual(['dependency']);
  });
});
