import { foundNoData, type AnswerResultFacts } from '../found-data';

const result = (rowCount: unknown, rows?: unknown, periodOverlap?: unknown): AnswerResultFacts => ({ result: { rowCount, rows, periodOverlap } });

describe('foundNoData', () => {
  it.each<[string, AnswerResultFacts]>([
    ['the period of the answer and the data do not overlap', { periodOverlap: 'none', result: { rowCount: 3 } }],
    ['that, with no step result', { periodOverlap: 'none', result: null }],
    ['the period of the last statement and the data do not overlap', result(3, undefined, 'none')],
    ['that, although the answer says partial', { periodOverlap: 'partial', result: { rowCount: 1, rows: [[5]], periodOverlap: 'none' } }],
    ['no row', result(0)],
    ['no row, the count stored as text', result('0')],
    ['one row with a single null', result(1, [[null]])],
    ['one row of nulls', result(1, [[null, null, null]])],
    ['one row of nulls, the count stored as text', result('1', [[null]])],
  ])('true: %s', (_, facts) => {
    expect(foundNoData(facts)).toBe(true);
  });

  it.each<[string, AnswerResultFacts]>([
    ['nothing is recorded', {}],
    ['no coverage and no step result, as the SQL gives them', { periodOverlap: null, result: null }],
    ['the period is covered', { periodOverlap: 'full', result: { rowCount: 3, periodOverlap: 'full' } }],
    ['the period is partly covered', { periodOverlap: 'partial', result: { rowCount: 1, rows: [[5]], periodOverlap: 'partial' } }],
    ['the coverage is inconclusive', { periodOverlap: 'inconclusive', result: { rowCount: 3, periodOverlap: 'inconclusive' } }],
    ['several rows', result(3)],
    ['several rows of nulls', result(2, [[null], [null]])],
    ['one row without rows stored (an older message)', result(1)],
    ['one row, rows stored as null', result(1, null)],
    ['one row, rows that are not an array', result(1, 'NULL')],
    ['one row, an empty list of rows', result(1, [])],
    ['one row, more rows stored than counted', result(1, [[null], [null]])],
    ['one row without a cell', result(1, [[]])],
    ['one row that is not an array', result(1, [null])],
    ['one row holding a zero', result(1, [[0]])],
    ['one row holding an empty text', result(1, [['']])],
    ['one row holding false', result(1, [[false]])],
    ['one row with a null and a value', result(1, [[null, 7]])],
    ['a row count that is missing', result(undefined, [[null]])],
    ['a row count that is null', result(null)],
    ['a row count that is not a number', result('many')],
    ['a row count that is a boolean', result(false)],
  ])('false: %s', (_, facts) => {
    expect(foundNoData(facts)).toBe(false);
  });

  it.each([['a text', 'rows'], ['a number', 0], ['a boolean', true], ['undefined', undefined], ['an empty list', []]])(
    'false for a result that is %s',
    (_, stored) => {
      expect(foundNoData({ result: stored as never })).toBe(false);
    },
  );
});
