/** OD.4 (#572): the type compatibility table of the Ontology Doctor, design record 6.5. */
import type { ColumnInfo } from '../../../connections/drivers/driver.interface';
import { classifyTypeChange, columnTypeLabel, ColumnType, TypeChange } from '../type-compatibility';

const live = (dataType: string, over: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name: 'c',
  dataType,
  nativeType: dataType,
  isNullable: true,
  isPrimaryKey: false,
  maxLength: undefined,
  numericPrecision: undefined,
  numericScale: undefined,
  ...over,
});
const varchar = (maxLength?: number) => live('character varying', { maxLength });

const CASES: [from: ColumnType, to: ColumnType, expected: TypeChange][] = [
  // integers
  ['integer', 'integer', 'compatible'],
  ['integer', 'bigint', 'compatible'],
  ['smallint', 'integer', 'compatible'],
  ['bigint', 'integer', 'breaking'],
  ['integer', 'ubigint', 'breaking'],
  ['uinteger', 'bigint', 'compatible'],
  // decimals and floats
  ['integer', 'numeric', 'compatible'],
  ['integer', 'numeric(5,2)', 'breaking'],
  ['numeric', 'integer', 'breaking'],
  ['numeric(10,2)', 'numeric(12,2)', 'compatible'],
  ['numeric(10,2)', 'numeric(10,4)', 'breaking'],
  ['numeric(18,2)', live('numeric', { nativeType: 'DECIMAL(10,2)' }), 'breaking'],
  ['NUMBER', live('NUMBER', { numericPrecision: 38, numericScale: 0 }), 'compatible'],
  ['integer', 'double precision', 'compatible'],
  ['bigint', 'double precision', 'unknown'],
  ['numeric', 'double precision', 'unknown'],
  ['real', 'double precision', 'compatible'],
  ['double precision', 'real', 'breaking'],
  // text
  ['numeric', 'text', 'breaking'],
  ['text', 'numeric', 'breaking'],
  ['character varying', 'text', 'compatible'],
  ['TEXT', live('TEXT', { maxLength: 16_777_216 }), 'compatible'],
  ['text', varchar(20), 'breaking'],
  ['text', varchar(), 'compatible'],
  ['varchar(20)', varchar(50), 'compatible'],
  ['varchar(20)', varchar(20), 'compatible'],
  ['varchar(50)', varchar(20), 'breaking'],
  ['character varying', varchar(20), 'compatible'],
  [varchar(), varchar(20), 'breaking'],
  ['varchar(5)', 'char(10)', 'unknown'],
  // dates and times
  ['date', 'text', 'breaking'],
  ['date', 'timestamp', 'unknown'],
  ['timestamp without time zone', 'date', 'breaking'],
  ['timestamp', 'timestamp without time zone', 'compatible'],
  ['timestamp without time zone', 'timestamp with time zone', 'unknown'],
  ['timestamptz', 'timestamp', 'breaking'],
  ['timestamp(3) with time zone', 'timestamp with time zone', 'compatible'],
  // other families
  ['boolean', 'integer', 'breaking'],
  ['uuid', 'text', 'breaking'],
  // types the table does not know
  ['ARRAY', 'ARRAY', 'compatible'],
  [live('ARRAY', { nativeType: '_int4' }), live('ARRAY', { nativeType: '_text' }), 'unknown'],
  ['struct(a integer)', 'struct(a bigint)', 'unknown'],
  ['VARIANT', 'TEXT', 'unknown'],
  ['constructor', 'text', 'unknown'],
  ['', 'text', 'unknown'],
  [null, 'text', 'unknown'],
];

describe('classifyTypeChange', () => {
  it.each(CASES.map(([from, to, expected]) => [JSON.stringify(from), JSON.stringify(to), expected, from, to] as const))(
    '%s -> %s is %s',
    (_a, _b, expected, from, to) => {
      expect(classifyTypeChange(from, to)).toBe(expected);
    },
  );
});

describe('columnTypeLabel', () => {
  it('states the length of a text and the precision and scale of a decimal', () => {
    expect(columnTypeLabel(varchar(20))).toBe('character varying(20)');
    expect(columnTypeLabel(live('numeric', { numericPrecision: 12, numericScale: 2 }))).toBe('numeric(12,2)');
    expect(columnTypeLabel(live('bigint', { numericPrecision: 64 }))).toBe('bigint');
    expect(columnTypeLabel(live('text'))).toBe('text');
  });
});
