import { joinList, splitList } from '../cell-list';
import { readCellText, textForCell } from '../cell-text';

const ROUND_TRIPS: string[][] = [
  [],
  ['one'],
  ['order no', 'order ID'],
  ['net; after discounts', 'net'],
  ['say "hello"', '12" pipe'],
  ['"quoted"'],
  ['a "b"; c'],
  [';', '"', '""', '";"'],
  [''],
  ['', ''],
  ['  spaces  ', 'trailing ', '\ttab'],
  ['line\nbreak', 'ends with break\n'],
  ['¿Cuánto? 🚀', 'a,b'],
];

describe('a list in one cell', () => {
  it.each(ROUND_TRIPS.map((values) => [values]))('reads back %j', (values) => {
    expect(splitList(joinList(values))).toEqual(values);
    // Through a cell too
    expect(splitList(readCellText(textForCell(joinList(values))))).toEqual(values);
  });

  it('reads back any mix of the characters that matter', () => {
    const alphabet = ['a', 'b', ' ', ';', '"', '\n'];
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    for (let run = 0; run < 2000; run++) {
      const values = Array.from({ length: random(4) }, () =>
        Array.from({ length: random(6) }, () => alphabet[random(alphabet.length)]).join(''),
      );
      expect(splitList(joinList(values))).toEqual(values);
    }
  });

  it('joins with a semicolon and quotes only what needs it', () => {
    expect(joinList(['a', 'b; c', 'say "x"'])).toBe('a; "b; c"; say "x"');
  });

  it.each([
    ['a;b ; c', ['a', 'b', 'c']],
    ['a;;b;', ['a', 'b']],
    ['   ', []],
    [null, []],
    ['"a;b" ;c', ['a;b', 'c']],
    ['"a" and b; c', ['"a" and b', 'c']],
    ['"not closed; c', ['"not closed', 'c']],
  ])('is forgiving with %j', (text, values) => {
    expect(splitList(text)).toEqual(values);
  });
});
