/** #962: what period a question names, and the last complete month the stored ranges cover. */
import type { FieldTimeRange } from '../../../../ontologies/value-index/value-index.types';
import {
  NO_PERIOD_ASSUMPTION,
  lastCompleteMonth,
  monthScope,
  questionPeriod,
  recencyAssumption,
  recencyUnresolvedAssumption,
  statesWindow,
} from '../question-period';

describe('questionPeriod', () => {
  it.each([
    'Which wells are underperforming?',
    'Which wells are underperforming their peers, and is it explained by downtime or water cut?',
    'Now show it by region',
    'ok, now by region',
    'What is the production to date?',
    'How much have we sold so far?',
    '',
  ])('%j names no period', (question) => {
    expect(questionPeriod(question)).toEqual({ kind: 'none' });
  });

  it.each([
    'Which wells underperformed last quarter?',
    'Downtime hours last month',
    'Revenue this year',
    'Oil production in October',
    'Oil production in 2025',
    'Water cut in Q3 2025',
    'Downtime over the last 12 months',
    'Sales of the current month',
    'Sales of the most recent month',
    'Downtime in recent weeks',
    'Revenue year to date',
    'Production per month',
    // A stated period beside a recency word wins
    'Which wells are currently below their 2025 average?',
  ])('%j states a period (never changed)', (question) => {
    expect(questionPeriod(question)).toEqual({ kind: 'stated' });
  });

  it.each([
    ['Which wells had recent downtime?', 'recent'],
    ['Which wells were recently shut in?', 'recently'],
    ['What is the latest water cut per well?', 'latest'],
    ['What is the current production per well?', 'current'],
    ['Which wells are currently down?', 'currently'],
    ['Which wells are down now?', 'now'],
    ['Which wells are down right now?', 'right now'],
    ['The most recent test of each well', 'most recent'],
  ])('%j asks for what is recent (%s)', (question, word) => {
    expect(questionPeriod(question)).toEqual({ kind: 'recency', word });
  });
});

const TODAY = '2026-12-25';
const range = (max: string, over: Partial<FieldTimeRange> = {}): FieldTimeRange => ({
  dataset: 'orders',
  field: 'order_date',
  min: '2023-01-02',
  max,
  refreshedAt: '2026-12-24T03:00:00.000Z',
  ...over,
});
const May = { from: '2026-05-01', to: '2026-05-31', label: 'May 2026' };

describe('lastCompleteMonth', () => {
  it('a latest date that is the end of its month: that month', () => {
    expect(lastCompleteMonth([range('2026-05-31')], TODAY)).toEqual(May);
  });

  it('a latest date in the middle of a month: the month before', () => {
    expect(lastCompleteMonth([range('2026-06-17')], TODAY)).toEqual(May);
  });

  it.each(['2026-12-31', '2026-12-25', '2027-03-31'])('a month that has not ended today is never returned (data up to %s)', (max) => {
    expect(lastCompleteMonth([range(max)], TODAY)).toEqual({ from: '2026-11-01', to: '2026-11-30', label: 'November 2026' });
  });

  it('a column of first days of the month stands for whole months', () => {
    expect(lastCompleteMonth([range('2026-05-01', { min: '2023-01-01', field: 'month' })], TODAY)).toEqual(May);
  });

  it('takes the latest of the business time fields', () => {
    expect(lastCompleteMonth([range('2026-02-28'), range('2026-05-31', { field: 'ship_date' })], TODAY)).toEqual(May);
  });

  it('technical audit columns count only when nothing else has a range', () => {
    const audit = range('2026-08-31', { field: 'created_at' });
    expect(lastCompleteMonth([range('2026-05-31'), audit], TODAY)).toEqual(May);
    expect(lastCompleteMonth([audit], TODAY)).toEqual({ from: '2026-08-01', to: '2026-08-31', label: 'August 2026' });
  });

  it.each([
    ['no ranges', []],
    ['null', null],
    ['undefined', undefined],
    ['a placeholder end', [range('9999-12-31')]],
    ['data that starts after the first day of the month', [range('2026-05-31', { min: '2026-05-10' })]],
  ])('%s: null', (_name, ranges) => {
    expect(lastCompleteMonth(ranges as FieldTimeRange[] | null | undefined, TODAY)).toBeNull();
  });
});

describe('statesWindow', () => {
  it.each([
    'Use November 2026 as a recent complete comparison window because no period was specified.',
    'The analysis covers 2025.',
    'Downtime is compared over the last 90 days.',
    'No period was specified.',
    'The time frame is Q3.',
    'The latest data is used.',
  ])('%j states a window', (line) => {
    expect(statesWindow(line)).toBe(true);
  });

  it.each([
    'Net revenue leaves out cancelled orders.',
    'Peers are wells of the same field.',
    'Production is measured per month.',
    'Read as: oil volume per producing day',
  ])('%j states none', (line) => {
    expect(statesWindow(line)).toBe(false);
  });
});

describe('the assumption sentences', () => {
  it('say what code did', () => {
    expect(NO_PERIOD_ASSUMPTION).toBe('No period was named, so all available data is used.');
    expect(recencyAssumption('recent', May)).toBe('Recent was read as May 2026, the last complete month the data covers.');
    expect(recencyUnresolvedAssumption('latest')).toBe(
      'Latest could not be read as a period, because the dates the data covers are not known; all available data is used.',
    );
    expect(monthScope(May)).toBe('May 2026 (2026-05-01 to 2026-05-31)');
  });
});
