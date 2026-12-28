import { closestName, MAX_SUGGESTIONS_PER_FILE, nameSuggester, rankByCloseness } from '../closest-name';

const NAMES = ['Customer', 'Customers', 'Order line', 'Product'];

it('gives the closest name, the first of two that are as close, and none when too far', () => {
  expect(closestName('custmer', NAMES)).toBe('Customer');
  expect(closestName('PRODUCT ', NAMES)).toBe('Product');
  expect(closestName('cat', ['bat', 'hat'])).toBe('bat');
  expect(closestName('warehouse', NAMES)).toBeUndefined();
});

it('gives no suggestion for an over long value or name, and costs no time for it', () => {
  const long = Array.from({ length: 200 }, (_, i) => `${'n'.repeat(116)}${i}`);
  const started = Date.now();

  expect(closestName('x'.repeat(32_000), long)).toBeUndefined();
  expect(closestName('x'.repeat(200), ['x'.repeat(32_000)])).toBeUndefined();

  expect(Date.now() - started).toBeLessThan(1_000);
  // The ranking of the Ontology Doctor is not limited
  expect(rankByCloseness('a'.repeat(300), ['a'.repeat(300)])).toHaveLength(1);
});

it('asks once for each unknown name, and stops after the most one file gets', () => {
  const suggest = nameSuggester();
  const candidates = jest.fn(() => NAMES);

  for (let row = 0; row < 1_000; row++) expect(suggest('datasets', 'custmer', candidates)).toBe('Customer');
  expect(candidates).toHaveBeenCalledTimes(1);

  for (let i = 1; i < MAX_SUGGESTIONS_PER_FILE; i++) suggest('datasets', `unknown ${i}`, candidates);
  expect(suggest('datasets', 'produkt', candidates)).toBeUndefined();
  expect(candidates).toHaveBeenCalledTimes(MAX_SUGGESTIONS_PER_FILE);
});

/** 256 characters, all candidates of one length, so that none is skipped (#1282). */
const long = (mark: string, i: number) => 'a'.repeat(240) + String(i).padStart(16, mark);

it('bounds the work of all the suggestions of one file, however many names there are', () => {
  const names = Array.from({ length: 19_000 }, (_, i) => long('b', i));
  const suggest = nameSuggester();
  const candidates = jest.fn(() => names);
  const started = Date.now();

  for (let i = 0; i < MAX_SUGGESTIONS_PER_FILE; i++) suggest('datasets', long('c', i), candidates);

  // Under jest a few seconds; without the budget it is well over a minute
  expect(Date.now() - started).toBeLessThan(20_000);
  // Once the work is used up, the list is not even built
  expect(candidates.mock.calls.length).toBeLessThan(10);
  expect(suggest('datasets', long('d', 1), candidates)).toBeUndefined();
  // The function without a budget finds what it found before
  expect(closestName(long('b', 7), names)).toBe(long('b', 7));
});

it('still suggests for every wrong name of a file of ordinary size', () => {
  const names = Array.from({ length: 2_000 }, (_, i) => `customer_table_${i}`);
  const suggest = nameSuggester();

  for (let i = 0; i < MAX_SUGGESTIONS_PER_FILE; i++) {
    expect(suggest('datasets', `custmer_table_${i}`, () => names)).toBe(`customer_table_${i}`);
  }
});
