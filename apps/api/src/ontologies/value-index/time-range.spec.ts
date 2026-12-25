import { normalizeTimeValue, toTimeRange } from './time-range';

describe('normalizeTimeValue (#854)', () => {
  it.each([
    // Dates
    ['2024-01-31', '2024-01-31'],
    [' 2024-01-31 ', '2024-01-31'],
    // DuckDB: a `Date`, at midnight UTC for a date
    [new Date('2024-01-31T00:00:00Z'), '2024-01-31'],
    [new Date('2024-01-31T08:30:00.250Z'), '2024-01-31T08:30:00.25Z'],
    // PostgreSQL text
    ['2024-01-31 08:30:00', '2024-01-31T08:30:00'],
    ['2024-01-31 08:30:00.123456', '2024-01-31T08:30:00.123456'],
    ['2024-01-31 08:30:00+00', '2024-01-31T08:30:00Z'],
    ['2024-01-31 23:30:00-06', '2024-02-01T05:30:00Z'],
    ['2024-03-01 01:00:00+05:30', '2024-02-29T19:30:00Z'],
    // Snowflake text: the zone after a space, always a fraction
    ['2024-01-31 08:30:00.000', '2024-01-31T08:30:00'],
    ['2024-01-31 08:30:00.500 -0800', '2024-01-31T16:30:00.5Z'],
    // Other ISO spellings
    ['2024-01-31T08:30', '2024-01-31T08:30:00'],
    ['2024-01-31T08:30:00z', '2024-01-31T08:30:00Z'],
    ['2024-01-31 08:30:00 UTC', '2024-01-31T08:30:00Z'],
    ['0050-01-01', '0050-01-01'],
  ])('%p is %s', (value, expected) => {
    expect(normalizeTimeValue(value)).toBe(expected);
  });

  it.each([
    [null], [undefined], [''], ['n/a'], ['infinity'], ['-infinity'], ['31/01/2024'], ['01-31-2024'], ['20240131'], ['2024-01'],
    ['08:30:00'], ['2024-02-30'], ['2023-02-29'], ['2024-13-01'], ['2024-01-31 24:00:00'], ['0044-03-15 BC'], ['10000-01-01'],
    ['9999-12-31 23:59:59-06'], [20240131], [1706659200000], [new Date('nope')], [{}],
  ])('%p is not a date', (value) => {
    expect(normalizeTimeValue(value)).toBeNull();
  });
});

describe('toTimeRange (#854)', () => {
  it('normalises both ends', () => {
    expect(toTimeRange('2024-01-01', '2026-05-31')).toEqual({ min: '2024-01-01', max: '2026-05-31' });
    expect(toTimeRange('2024-01-01', '2024-01-01')).toEqual({ min: '2024-01-01', max: '2024-01-01' });
    expect(toTimeRange('2024-01-01 08:30:00+00', '2024-01-01 08:30:00.5+00')).toEqual({ min: '2024-01-01T08:30:00Z', max: '2024-01-01T08:30:00.5Z' });
  });

  it('a column without a value has an empty range, which is not a failure', () => {
    expect(toTimeRange(null, undefined)).toEqual({ min: null, max: null });
  });

  it.each([
    ['one end is not a date', '2024-01-01', 'infinity'],
    ['one end is missing', '2024-01-01', null],
    ['the ends are not in order', '2026-05-31', '2024-01-01'],
  ])('is not known when %s', (_name, min, max) => {
    expect(toTimeRange(min, max)).toBeNull();
  });
});
