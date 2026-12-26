import { csvCell } from '../csv';

describe('csvCell', () => {
  it('quotes, escapes and neutralises formulas', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(0.5)).toBe('0.5');
    expect(csvCell(Number.NaN)).toBe('');
    expect(csvCell(true)).toBe('true');
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\r\nlines')).toBe('"two\r\nlines"');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('-1+2')).toBe("'-1+2");
    expect(csvCell('@x,y')).toBe(`"'@x,y"`);
  });

  it('neutralises a formula where another separator or a line break would start a cell (#1040)', () => {
    expect(csvCell('total;=1+1')).toBe("total;'=1+1");
    expect(csvCell('a; +1;  -2;@x')).toBe("a; '+1;  '-2;'@x");
    expect(csvCell('a\t=1')).toBe("a\t'=1");
    expect(csvCell('a\r\n=1\n- b')).toBe(`"a\r\n'=1\n'- b"`);
    // A quote opens the cell when it is split there
    expect(csvCell('a;"=1+1;b')).toBe(`"a;""'=1+1;b"`);
    expect(csvCell('=1;=2')).toBe("'=1;'=2");
  });

  it('leaves other formula characters inside a text, and numbers, as they are', () => {
    for (const text of ['a = b', 'a, -1', 'ana@example.com', '2026-01-05', 'x;y=1', 'a;b -1']) {
      expect(csvCell(text).replace(/^"|"$/g, '')).toBe(text);
    }
    expect(csvCell(-1.5)).toBe('-1.5');
  });
});
