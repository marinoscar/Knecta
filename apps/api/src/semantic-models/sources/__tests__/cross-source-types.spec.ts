/**
 * #676: how a column of a table on PostgreSQL crosses into DuckDB. The joined
 * result has to be what one database would return: a type is loaded exactly,
 * or the input is refused (`input_type_not_supported`), never loaded as
 * something that compares, sorts or adds up differently.
 */
import { sqlLiteral } from '../../../connections/drivers/duckdb-tables';
import { inferColumnType } from '../../../data-agent/agent/combine/locked-combine';
import { InputTypeNotSupportedError, inputKindOf, loadColumn, selectExpression } from '../cross-source-types';

const col = (dataType: string, extra: Record<string, unknown> = {}) => ({ name: 'c', dataType, ...extra });
const kind = (dataType: string, extra: Record<string, unknown> = {}) => inputKindOf('postgresql', col(dataType, extra));
const load = (dataType: string, values: unknown[], extra: Record<string, unknown> = {}) => {
  const column = col(dataType, extra);
  const loaded = loadColumn(inputKindOf('postgresql', column), column, values);
  return { type: loaded.type, cells: loaded.cells.map((c) => sqlLiteral(c)) };
};
const refused = (dataType: string, values: unknown[], extra: Record<string, unknown> = {}) => {
  try {
    load(dataType, values, extra);
    return false;
  } catch (error) {
    if (!(error instanceof InputTypeNotSupportedError)) throw error;
    // The column, never a value
    expect(error.column).toBe('c');
    for (const v of values) if (typeof v === 'string' && v.length > 3) expect(error.message).not.toContain(v);
    return true;
  }
};

describe('the kind a PostgreSQL column is read as', () => {
  it.each([
    ['boolean', 'boolean'],
    ['smallint', 'integer'],
    ['integer', 'integer'],
    ['bigint', 'integer'],
    ['real', 'float4'],
    ['double precision', 'float8'],
    ['numeric', 'decimal'],
    ['numeric(10,2)', 'decimal'],
    ['date', 'date'],
    ['timestamp without time zone', 'timestamp'],
    ['timestamp with time zone', 'timestamptz'],
    ['time without time zone', 'time'],
    ['character varying', 'text'],
    ['text', 'text'],
    ['character', 'char'],
    ['character(5)', 'char'],
    ['uuid', 'uuid'],
    ['bytea', 'bytes'],
    ['json', 'json'],
    ['jsonb', 'json'],
  ])('%s is %s', (type, expected) => expect(kind(type)).toBe(expected));

  it('an array is read by its element type; others are not supported', () => {
    expect(kind('ARRAY', { nativeType: '_int4' })).toBe('integer_array');
    expect(kind('ARRAY', { nativeType: '_text' })).toBe('text_array');
    expect(kind('ARRAY', { nativeType: '_bool' })).toBe('boolean_array');
    expect(kind('ARRAY', { nativeType: '_numeric' })).toBe('unsupported');
    expect(kind('ARRAY', { nativeType: '_timestamp' })).toBe('unsupported');
  });

  it.each(['interval', 'money', 'time with time zone', 'USER-DEFINED', 'citext', 'xml', 'point', 'inet', 'bit', 'tsvector', 'oid', ''])(
    '%s is not supported: a closed list, so a type nobody thought of is refused',
    (type) => {
      expect(kind(type)).toBe('unsupported');
      expect(refused(type, ['x'])).toBe(true);
    },
  );

  it('another engine keeps the loading by values', () => {
    expect(inputKindOf('snowflake', col('NUMBER'))).toBe('by_values');
    expect(inputKindOf('duckdb', col('DECIMAL(10,2)'))).toBe('by_values');
  });
});

describe('the statement on the connection asks the engine for an exact text', () => {
  it('the engine writes numbers, dates, moments and bytes as text; nothing is read through a JavaScript number or Date', () => {
    expect(selectExpression('postgresql', 'decimal', 't."c"')).toBe('t."c"::text');
    expect(selectExpression('postgresql', 'date', 't."c"')).toBe('t."c"::text');
    expect(selectExpression('postgresql', 'timestamp', 't."c"')).toBe('t."c"::text');
    // A moment in UTC, whatever the time zone of the session or of the API process
    expect(selectExpression('postgresql', 'timestamptz', 't."c"')).toBe(`(t."c" AT TIME ZONE 'UTC')::text`);
    expect(selectExpression('postgresql', 'bytes', 't."c"')).toBe(`encode(t."c", 'hex')`);
    expect(selectExpression('postgresql', 'text', 't."c"')).toBe('t."c"');
  });
});

describe('loading the values', () => {
  it('a numeric with a declared precision and scale keeps them', () => {
    expect(load('numeric', ['12.50', '3.125', null], { numericPrecision: 12, numericScale: 3 })).toEqual({
      type: 'DECIMAL(12,3)',
      cells: ["'12.50'", "'3.125'", 'NULL'],
    });
  });

  it('an unbounded numeric takes the scale of its values, exactly', () => {
    const loaded = load('numeric', ['12.5', '0.1234567890123456789012', '-7']);
    expect(loaded.type).toBe('DECIMAL(38,22)');
  });

  it('a numeric DuckDB cannot hold exactly is refused, never rounded', () => {
    // 40 significant digits: DECIMAL has 38
    expect(refused('numeric', ['1234567890123456789012345678901234567890.5'])).toBe(true);
    expect(refused('numeric', ['0.1'], { numericPrecision: 40, numericScale: 20 })).toBe(false);
    expect(refused('numeric', ['12345678901234567890.12345678901234567890'], { numericPrecision: 40, numericScale: 20 })).toBe(true);
  });

  it('NaN and Infinity in a numeric: a float only when every value is an exact double, else refused; never text', () => {
    expect(load('numeric', ['NaN', '1.5', 'Infinity']).type).toBe('DOUBLE');
    expect(refused('numeric', ['NaN', '0.1'])).toBe(true);
  });

  it('a date and a timestamp are loaded from their ISO text, to the microsecond', () => {
    expect(load('date', ['2024-02-29', '0001-01-01'])).toEqual({ type: 'DATE', cells: ["'2024-02-29'", "'0001-01-01'"] });
    expect(load('timestamp without time zone', ['2024-02-29 23:59:59.123456'])).toEqual({ type: 'TIMESTAMP', cells: ["'2024-02-29 23:59:59.123456'"] });
    expect(load('timestamp with time zone', ['2024-02-29 23:59:59.123456']).type).toBe('TIMESTAMPTZ');
  });

  it.each([
    ['date', 'infinity'],
    ['date', '0044-03-15 BC'],
    ['date', '29/02/2024'],
    ['timestamp without time zone', '-infinity'],
    ['timestamp without time zone', '2024-02-29T23:59:59Z'],
    ['uuid', 'not-a-uuid'],
    ['bytea', 'zz'],
    ['integer', '1.5'],
  ])('a %s that is not in its exact form (%s) refuses the input', (type, value) => {
    expect(refused(type, [value])).toBe(true);
  });

  it('char(n) loses its padding, as PostgreSQL compares it', () => {
    expect(load('character', ['ab   ', 'cd'])).toEqual({ type: 'VARCHAR', cells: ["'ab'", "'cd'"] });
  });

  it('bytes are a BLOB, a uuid a UUID', () => {
    expect(load('bytea', ['00ff'])).toEqual({ type: 'BLOB', cells: ["from_hex('00ff')"] });
    expect(load('uuid', ['3f2c1a9e-0000-4000-8000-000000000001']).type).toBe('UUID');
  });
});

describe('rows of a query result (#649, fetch-and-join)', () => {
  it('a decimal keeps its whole scale', () => {
    expect(inferColumnType(['12.50', '3.125'])).toBe('DECIMAL(38,3)');
    expect(inferColumnType(['0.1234567890123456789012'])).toBe('DECIMAL(38,22)');
  });

  it('bytes are a BLOB, never the JSON of a buffer', () => {
    expect(inferColumnType([new Uint8Array([1])])).toBe('BLOB');
    expect(sqlLiteral(new Uint8Array([0, 255]))).toBe("from_hex('00ff')");
    expect(sqlLiteral(Buffer.from([0, 255]))).toBe("from_hex('00ff')");
  });

  it('a date before the year 1000 is written with four digits', () => {
    const year1 = new Date(Date.UTC(2000, 0, 1));
    year1.setUTCFullYear(1);
    expect(sqlLiteral(year1)).toMatch(/^'0001-01-01/);
  });
});
