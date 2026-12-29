/** #1345: the sentences of the metric checks that count rows. */
import { describe, it, expect } from 'vitest';
import { reasonSentence } from '../reasonSentences';
import { metricCheckDetail, metricChecks, metricReasonCode, metricReasonParams } from '../metricEvidence';

const evidence = (checks: Record<string, string>, extra: Record<string, unknown> = {}) => ({ checks, ...extra });
const FAN_OUT = { fanOut: { outcome: 'failed', dataset: 'orders', measuredRows: 1200, joinedRows: 3400 } };
const UNKNOWN = { filterValues: { outcome: 'inconclusive', checked: 2, unknown: 1, fields: ['orders.status'] } };

const sentenceOf = (e: Record<string, unknown>, checkStatus: 'failed' | 'inconclusive') => {
  const element = { evidence: e, reasonCode: null, checkStatus };
  return reasonSentence(metricReasonCode(element), metricReasonParams(element));
};

describe('the metric checks that count rows (#1345)', () => {
  it('says which rows the joins repeat and how many', () => {
    expect(sentenceOf(evidence({ fan_out: 'failed' }, FAN_OUT), 'failed')).toBe(
      'Its joins repeat rows of orders: 1,200 rows become 3,400, so the result is too high or skewed.',
    );
    expect(reasonSentence('fan_out')).toBe('Its joins repeat rows, so the result is too high or skewed.');
  });

  it('names the column of a filter value that is not in the data, whether the check failed or could not tell', () => {
    for (const status of ['failed', 'inconclusive'] as const) {
      expect(sentenceOf(evidence({ filter_values: status }, UNKNOWN), status)).toBe(
        'It filters on a value that is not in the data (orders.status). Check the spelling before you accept it.',
      );
    }
    expect(reasonSentence('filter_value_unknown')).toBe('It filters on a value that is not in the data. Check the spelling before you accept it.');
  });

  it('says when a check could not run', () => {
    expect(sentenceOf(evidence({ fan_out: 'inconclusive' }), 'inconclusive')).toBe('It runs, but Knecta could not count whether its joins repeat rows.');
    expect(sentenceOf(evidence({ filter_values: 'inconclusive' }), 'inconclusive')).toBe(
      'It runs, but Knecta could not look up whether the values it filters on are in the data.',
    );
  });

  it('describes a passed check, and says how many values were not looked up', () => {
    const detail = (id: string, e: Record<string, unknown>) => metricCheckDetail(metricChecks(e).find((c) => c.id === id)!, e);
    expect(detail('fan_out', evidence({ fan_out: 'passed' }, { datasetsUsed: ['orders', 'lines'], fanOut: { dataset: 'lines' } }))).toBe(
      'The joins repeat no row of lines.',
    );
    expect(detail('filter_values', evidence({ filter_values: 'passed' }, { filterValues: { checked: 2 } }))).toBe(
      'Every value it filters on is in the data.',
    );
    expect(detail('filter_values', evidence({ filter_values: 'passed' }, { filterValues: { checked: 40, notChecked: 3 } }))).toBe(
      'Every value it filters on is in the data, except 3 not looked up.',
    );
  });
});
