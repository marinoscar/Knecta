import { placeholderToNull } from '../placeholder-text';

describe('placeholderToNull (#952)', () => {
  it.each(['', '   ', '\n', ',', '/', '-', '—', '...', '""', '[]', '{}', '?'])('%j has no letter or digit: null', (text) => {
    expect(placeholderToNull(text)).toBeNull();
  });

  it.each(['null', 'NULL', 'Null', 'none', 'None', 'n/a', 'N/A', 'na', 'NA', 'undefined', 'nil', ' null '])('%j is a placeholder word: null', (text) => {
    expect(placeholderToNull(text)).toBeNull();
  });

  it.each(["'null'", '"None"', '`null`', '<none>', '(N/A)', '[null]', '"<none>"', 'null,', 'N/A.'])('%j is a wrapped placeholder word: null', (text) => {
    expect(placeholderToNull(text)).toBeNull();
  });

  it.each([
    '2025',
    'Q3 2025',
    'last quarter',
    'all time',
    '2024-01-01 to 2024-03-31',
    '<= 2024',
    ' 2025 ',
    'none of 2024',
    'nullable_flag',
    'NASA',
    'region_name',
    '0',
    'último año',
    '2025年',
    '昨年',
  ])('%j is a value: returned as written', (text) => {
    expect(placeholderToNull(text)).toBe(text);
  });

  it.each([null, undefined, 0, 2025, {}, ['2025']])('%p is not text: null', (value) => {
    expect(placeholderToNull(value)).toBeNull();
  });
});
