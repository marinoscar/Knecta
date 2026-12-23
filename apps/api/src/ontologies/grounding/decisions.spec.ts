import {
  buildGroundingDecisions,
  MAX_DECISION_CONCEPTS,
  MAX_DECISION_METRICS,
  MAX_DECISION_OMITTED,
  type GroundingDecisionsInput,
} from './decisions';
import type { ContextPackDataset } from './grounding.types';

const packed = (name: string, reasons: ContextPackDataset['reasons'], role: 'candidate' | 'bridge' = 'candidate') => ({
  name,
  role,
  score: 0.02,
  reasons,
  matchedFields: ['id'],
});
const ranked = (...names: string[]) => names.map((name, i) => ({ name, score: 1 / (i + 3), hitCount: 1, matchedFields: [] }));
const hits = (n: number, prefix: string) =>
  Array.from({ length: n }, (_, i) => ({ key: `${prefix}${i}`, score: 1 / (i + 3), source: 'lexical' as const }));

const input = (over: Partial<GroundingDecisionsInput> = {}): GroundingDecisionsInput => ({
  datasets: [packed('orders', ['retrieved'])],
  ranked: ranked('orders'),
  known: new Set(['orders', 'customers', 'regions', 'stores']),
  selected: ['orders'],
  conceptDatasets: [],
  concepts: [],
  conceptCatalog: [],
  packConcepts: [],
  metrics: [],
  caps: { maxDatasets: 12, maxConcepts: 8, maxConceptDatasets: 4 },
  trimming: { applied: false, budgetTokens: 100, estimatedTokensBefore: 5, estimatedTokensAfter: 5, trimmedDatasets: [] },
  ...over,
});

describe('buildGroundingDecisions (DIAG2.1, #543)', () => {
  it('records name, role, score, reasons and matched fields of every pack dataset, and nothing else of it', () => {
    const full = { ...packed('orders', ['retrieved', 'concept:Order']), yaml: 'SECRET', description: 'SECRET', source: 's', trimmed: false };
    const d = buildGroundingDecisions(input({ datasets: [full, packed('stores', ['bridge'], 'bridge')], selected: ['orders', 'stores'] }));
    expect(d.datasets).toEqual([
      { name: 'orders', role: 'candidate', score: 0.02, reasons: ['retrieved', 'concept:Order'], matchedFields: ['id'] },
      { name: 'stores', role: 'bridge', score: 0.02, reasons: ['bridge'], matchedFields: ['id'] },
    ]);
    expect(JSON.stringify(d)).not.toContain('SECRET');
  });

  it('lists what matched and was left out, with its rank and why', () => {
    const d = buildGroundingDecisions(
      input({ ranked: ranked('orders', 'customers', 'ghost', 'regions', 'stores'), selected: ['orders', 'stores'], conceptDatasets: ['regions'] }),
    );
    expect(d.omittedDatasets).toEqual([
      { name: 'customers', score: 0.25, rank: 2, reason: 'over_dataset_cap' },
      // A metric or concept names it, the ontology does not hold it
      { name: 'ghost', score: 0.2, rank: 3, reason: 'not_found' },
      { name: 'regions', score: 0.166667, rank: 4, reason: 'over_concept_cap' },
      // Selected, but the graph returned no dataset for it
      { name: 'stores', score: 0.142857, rank: 5, reason: 'not_found' },
    ]);
  });

  it('a selected dataset that never matched and was not found has no rank', () => {
    const d = buildGroundingDecisions(input({ selected: ['orders', 'stores'] }));
    expect(d.omittedDatasets).toEqual([{ name: 'stores', score: 0, rank: null, reason: 'not_found' }]);
  });

  it('marks a matched concept the pack cut, with its status and datasets', () => {
    const d = buildGroundingDecisions(
      input({
        concepts: hits(2, 'c'),
        briefConcepts: new Set(['c1']),
        conceptCatalog: [
          { name: 'c0', status: 'mapped', mapsTo: ['orders'] },
          { name: 'c1', status: 'none', mapsTo: [] },
        ],
        packConcepts: ['c0'],
      }),
    );
    expect(d.concepts).toEqual([
      { name: 'c0', score: 0.333333, source: 'lexical', status: 'mapped', mapsTo: ['orders'], inPack: true },
      { name: 'c1', score: 0.25, source: 'brief', status: 'none', mapsTo: [], inPack: false },
    ]);
    expect(d.matchedConceptCount).toBe(2);
  });

  it('caps the lists and keeps the full concept count', () => {
    const many = Array.from({ length: 30 }, (_, i) => `d${i}`);
    const d = buildGroundingDecisions(
      input({ ranked: ranked('orders', ...many), known: new Set(['orders', ...many]), concepts: hits(35, 'c'), metrics: hits(15, 'm') }),
    );
    expect(d.omittedDatasets).toHaveLength(MAX_DECISION_OMITTED);
    expect(d.omittedDatasets[0]).toMatchObject({ name: 'd0', rank: 2 });
    expect(d.concepts).toHaveLength(MAX_DECISION_CONCEPTS);
    expect(d.matchedConceptCount).toBe(35);
    expect(d.metrics).toHaveLength(MAX_DECISION_METRICS);
  });

  it('copies: changing the decisions does not change its input', () => {
    const i = input();
    const before = structuredClone({ datasets: i.datasets, trimming: i.trimming });
    const d = buildGroundingDecisions(i);
    d.datasets[0].reasons.push('bridge');
    d.trimming.trimmedDatasets.push('x');
    expect({ datasets: i.datasets, trimming: i.trimming }).toEqual(before);
  });
});
