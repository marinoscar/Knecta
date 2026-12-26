import { batches, decode, records, SampleRowsError, valueOf } from '../rows';
import type { SampleTable } from '../tables';

const table = (values: Partial<SampleTable> = {}): SampleTable => ({
  name: 'Product',
  file: 'Product.csv',
  sha256: '',
  rows: 3,
  key: ['id'],
  columns: [{ name: 'id', type: 'integer' }, { name: 'guid', skip: true }, { name: 'name', type: 'text' }],
  ...values,
});
const TEXT = '1\tx\tAna\r\n2\tx\t\r\n3\tx\tJosé\r\n';

describe('rows of the sample', () => {
  it('gives the loaded columns in batches, with null for an empty value', () => {
    expect([...batches(table(), TEXT, 2)]).toEqual([
      [['1', '2'], ['Ana', null]],
      [['3'], ['José']],
    ]);
    expect([...batches(table(), TEXT, 3)]).toHaveLength(1);
  });

  it('refuses another number of rows', () => {
    expect(() => [...batches(table({ rows: 4 }), TEXT)]).toThrow(SampleRowsError);
  });

  it.each([
    ['too few fields', '1\tx'],
    ['too many fields', '1\tx\ta\tb'],
    ['a line that ends early', '1\n2\tx\ta'],
  ])('refuses %s', (_, text) => {
    expect(() => [...records(table(), text)]).toThrow(SampleRowsError);
  });

  it('names the column of a wrong value and not the value', () => {
    const read = () => valueOf({ name: 'id', type: 'integer' }, 'secret');
    expect(read).toThrow(SampleRowsError);
    expect(read).not.toThrow(/secret/);
  });

  it('decodes both encodings and refuses broken text', () => {
    expect(decode(table({ utf16: true }), Buffer.from('ñ', 'utf16le'))).toBe('ñ');
    expect(decode(table(), Buffer.from('ñ'))).toBe('ñ');
    expect(() => decode(table(), Buffer.from([0xff]))).toThrow();
  });
});
