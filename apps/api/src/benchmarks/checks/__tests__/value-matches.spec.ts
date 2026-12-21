import type { ValueMatch } from '../../../ontologies/value-index/value-index.types';
import type { BenchmarkValuePhrase } from '../../suites/value-phrases';
import { gradeValuePhrase, summarizeValueMatches } from '../value-matches';

const phrase = (id: string, dataset: string, field: string, value: string): BenchmarkValuePhrase => ({
  id,
  question: `Question about ${value}`,
  phrase: value,
  dataset,
  field,
  value,
});
const m = (dataset: string, field: string, value: string, matchType: ValueMatch['matchType'] = 'exact'): ValueMatch => ({
  phrase: value.toLowerCase(),
  dataset,
  field,
  value,
  matchType,
});

describe('value index match grader (BM.7)', () => {
  const ca = phrase('vp_ca', 'states', 'state_name', 'California');

  it('passes when the labelled dataset, field and value is among the matches', () => {
    const r = gradeValuePhrase({ phrase: ca, matches: [m('states', 'state_name', 'California'), m('customers', 'city', 'California City', 'prefix')] });
    expect(r.outcome).toBe('passed');
    expect(r.data).toMatchObject({ expected: 'states.state_name', matches: 2, correctMatches: 1, matchType: 'exact' });
  });

  it('fails on the right value in the wrong field, and on no match', () => {
    expect(gradeValuePhrase({ phrase: ca, matches: [m('customers', 'state_name', 'California')] }).outcome).toBe('failed');
    expect(gradeValuePhrase({ phrase: ca, matches: [] })).toMatchObject({ outcome: 'failed', detail: expect.stringContaining('No match') });
  });

  it('never puts the stored value in the result', () => {
    const r = gradeValuePhrase({ phrase: ca, matches: [m('states', 'state_name', 'California')] });
    expect(JSON.stringify(r)).not.toContain('California');
  });

  it('is inconclusive when matchQuestion threw', () => {
    expect(gradeValuePhrase({ phrase: ca, matches: null, error: 'db' }).outcome).toBe('inconclusive');
  });

  it('computes precision over all matches and recall over phrases', () => {
    const tx = phrase('vp_tx', 'states', 'state_name', 'Texas');
    const west = phrase('vp_west', 'regions', 'region_name', 'West');
    const q = [
      // 1 correct of 2
      gradeValuePhrase({ phrase: ca, matches: [m('states', 'state_name', 'California'), m('stores', 'store_name', 'California Mall')] }),
      // 1 correct of 1
      gradeValuePhrase({ phrase: tx, matches: [m('states', 'state_name', 'Texas')] }),
      // 0 correct of 1
      gradeValuePhrase({ phrase: west, matches: [m('regions', 'region_name', 'Westside')] }),
    ];
    const s = summarizeValueMatches(q);
    expect(s).toMatchObject({ name: 'value_index_matches', outcome: 'failed', total: 3, passed: 2 });
    // recall 2/3; precision 2 correct / 4 matches
    expect(s.metrics).toEqual({ phrases: 3, recall: 0.6667, precision: 0.5, matches: 4, correctMatches: 2, inconclusive: 0 });
  });

  it('has null precision when nothing matched', () => {
    expect(summarizeValueMatches([gradeValuePhrase({ phrase: ca, matches: [] })]).metrics!.precision).toBeNull();
  });
});
