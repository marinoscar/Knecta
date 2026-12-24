/**
 * How a column of a table travels from its connection into the DuckDB session
 * of a query over several sources (#676), so that the joined result is what
 * one database would return, or the table is refused: never silently
 * different. Pure: no I/O, no logging.
 *
 * For each column, from the type its catalog declares:
 * 1. `selectExpression`: how the statement on the connection reads it. Where
 *    the driver's value would lose something (the microseconds of a timestamp,
 *    the day of a date in another time zone than UTC, the digits of a decimal,
 *    the bytes of a binary value), the engine itself renders the value as
 *    text.
 * 2. `loadColumn`: the DuckDB type and the cells that are inserted. Every
 *    value is checked against the form its kind has; one that does not have
 *    it, or cannot be held exactly, throws `InputTypeNotSupportedError`.
 *
 * PostgreSQL is read by a closed list of types: a type that is not on it is
 * refused (`input_type_not_supported`) before a row is read. Snowflake and the
 * data lake engines keep the reading they had: their catalog's type decides
 * where it is plain, else the values do.
 */
import { RawSqlCell, type TypedTable } from '../../connections/drivers/duckdb-tables';
import { inferColumnType } from '../../data-agent/agent/combine/locked-combine';
import type { SqlDialect } from '../../data-agent/agent/sql/sql-analysis';

/** What the catalog says about a column, as far as its type goes. */
export interface CatalogColumnType {
  name: string;
  dataType?: string | null;
  /** PostgreSQL: `udt_name` (`bpchar`, `_int4`). */
  nativeType?: string | null;
  numericPrecision?: number | null;
  numericScale?: number | null;
}

export type InputKind =
  | 'boolean'
  | 'integer'
  | 'float4'
  | 'float8'
  | 'decimal'
  | 'date'
  | 'timestamp'
  | 'timestamptz'
  | 'time'
  | 'text'
  | 'char'
  | 'uuid'
  | 'bytes'
  | 'json'
  | 'integer_array'
  | 'text_array'
  | 'boolean_array'
  /** Not PostgreSQL: the catalog's type where it is plain, else the values decide. */
  | 'by_values'
  /** A type that cannot be loaded so that it compares, sorts and adds up as on its engine. */
  | 'unsupported';

/** A column whose type, or one of whose values, cannot be loaded exactly. Holds the column name, never a value. */
export class InputTypeNotSupportedError extends Error {
  constructor(readonly column: string) {
    super('cross-source input: type not supported');
    this.name = 'InputTypeNotSupportedError';
  }
}

const POSTGRES_KINDS: Record<string, InputKind> = {
  boolean: 'boolean',
  smallint: 'integer',
  integer: 'integer',
  bigint: 'integer',
  real: 'float4',
  'double precision': 'float8',
  numeric: 'decimal',
  decimal: 'decimal',
  date: 'date',
  'timestamp without time zone': 'timestamp',
  timestamp: 'timestamp',
  'timestamp with time zone': 'timestamptz',
  timestamptz: 'timestamptz',
  'time without time zone': 'time',
  'character varying': 'text',
  varchar: 'text',
  text: 'text',
  character: 'char',
  bpchar: 'char',
  uuid: 'uuid',
  bytea: 'bytes',
  json: 'json',
  jsonb: 'json',
};

const POSTGRES_ARRAY_KINDS: Record<string, InputKind> = {
  _int2: 'integer_array',
  _int4: 'integer_array',
  _int8: 'integer_array',
  _text: 'text_array',
  _varchar: 'text_array',
  _bool: 'boolean_array',
};

/** The kind a column is read and loaded as. */
export function inputKindOf(dialect: SqlDialect, column: CatalogColumnType): InputKind {
  if (dialect !== 'postgresql') return 'by_values';
  const type = String(column.dataType ?? '').trim().toLowerCase();
  // `character(5)`, `numeric(10,2)`: a catalog that writes the modifiers into the name
  const bare = type.replace(/\s*\(.*\)\s*$/, '');
  if (bare === 'array') return POSTGRES_ARRAY_KINDS[String(column.nativeType ?? '').toLowerCase()] ?? 'unsupported';
  return POSTGRES_KINDS[bare] ?? 'unsupported';
}

/**
 * The expression that reads the column `column` (quoted, with its table
 * alias) in the statement on its connection; the column itself where the
 * driver's value is exact.
 */
export function selectExpression(dialect: SqlDialect, kind: InputKind, column: string): string {
  if (dialect !== 'postgresql') return column;
  switch (kind) {
    case 'decimal':
    case 'date':
    case 'timestamp':
    case 'time':
    case 'uuid':
    case 'json':
    case 'char':
      // The text PostgreSQL writes: every digit, no time zone of this process; a `character(n)` without its padding
      return `${column}::text`;
    case 'timestamptz':
      // The same moment in UTC, whatever the time zone of the session
      return `(${column} AT TIME ZONE 'UTC')::text`;
    case 'bytes':
      return `encode(${column}, 'hex')`;
    case 'integer_array':
    case 'text_array':
    case 'boolean_array':
      // One dimension counted from 1, as DuckDB counts a list; anything else is marked and refused at the load
      return `CASE WHEN ${column} IS NULL THEN NULL WHEN array_ndims(${column}) > 1 OR array_lower(${column}, 1) <> 1 THEN '!' ELSE array_to_json(${column})::text END`;
    default:
      return column;
  }
}

const INTEGER_TEXT = /^-?\d+$/;
const DECIMAL_TEXT = /^-?(\d+)(?:\.(\d+))?$/;
const DATE_TEXT = /^\d{4}-\d{2}-\d{2}$/;
const TIMESTAMP_TEXT = /^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?$/;
const TIME_TEXT = /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?$/;
const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_TEXT = /^(?:[0-9a-f]{2})*$/i;
const INTEGER_LIST = /^\[(?:(?:-?\d+|null)(?:,(?:-?\d+|null))*)?\]$/;
const BOOLEAN_LIST = /^\[(?:(?:true|false|null)(?:,(?:true|false|null))*)?\]$/;
const BIGINT_MAX = BigInt('9223372036854775807');
const BIGINT_MIN = BigInt('-9223372036854775808');
const SPECIAL_NUMBERS = new Set(['NaN', 'Infinity', '-Infinity']);

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
const sqlText = (text: string) => `'${text.replace(/'/g, "''")}'`;

/** The digits of a decimal text without what does not count: leading zeros of the whole part, trailing zeros of the fraction. */
function digitsOf(text: string): { whole: number; scale: number } | null {
  const m = DECIMAL_TEXT.exec(text);
  if (!m) return null;
  return { whole: m[1].replace(/^0+/, '').length, scale: (m[2] ?? '').length };
}

/**
 * Whether a decimal text is a number a DOUBLE holds exactly: a whole number of
 * at most 53 bits over a power of two. `1.5` is; `0.1` is not (a DOUBLE holds
 * the nearest binary fraction, and sums of it drift from the database's).
 */
function isExactDouble(text: string): boolean {
  const m = DECIMAL_TEXT.exec(text.replace(/^-/, ''));
  if (!m) return false;
  const fraction = (m[2] ?? '').replace(/0+$/, '');
  // Far past the range of a DOUBLE
  if (m[1].length > 300 || fraction.length > 400) return false;
  let n = BigInt(`${m[1]}${fraction}`);
  if (n === 0n) return true;
  // n / 10^k = n / (2^k * 5^k): exact in binary only when 5^k divides n
  for (let k = 0; k < fraction.length; k += 1) {
    if (n % 5n !== 0n) return false;
    n /= 5n;
  }
  while (n % 2n === 0n) n /= 2n;
  return n < 2n ** 53n;
}

export interface LoadedColumn {
  type: string;
  /** One cell per row: a plain value, or SQL written here from a checked value. */
  cells: unknown[];
}

/**
 * The DuckDB type and the cells of one column. `values` are what the
 * statement on the connection returned for it. Throws
 * `InputTypeNotSupportedError` when the kind is not supported or a value does
 * not have the form of its kind.
 */
export function loadColumn(kind: InputKind, column: CatalogColumnType, values: readonly unknown[]): LoadedColumn {
  const refuse = (): never => {
    throw new InputTypeNotSupportedError(column.name);
  };
  const present = values.filter((v) => v !== null && v !== undefined);
  /** Each present value through `cell`; a null stays null. */
  const each = (cell: (v: unknown) => unknown): unknown[] => values.map((v) => (v === null || v === undefined ? null : cell(v)));
  const textOf = (v: unknown, form: RegExp): string => (typeof v === 'string' && form.test(v) ? v : refuse());

  switch (kind) {
    case 'unsupported':
      return refuse();
    case 'by_values': {
      const declared = duckdbTypeOfColumn(column.dataType, values.length > 0);
      return { type: declared ?? inferColumnType([...values]), cells: [...values] };
    }
    case 'boolean':
      return { type: 'BOOLEAN', cells: each((v) => (typeof v === 'boolean' ? v : refuse())) };
    case 'integer':
      return {
        type: 'BIGINT',
        cells: each((v) => {
          if (typeof v === 'number' && Number.isSafeInteger(v)) return v;
          const n = typeof v === 'bigint' ? v : typeof v === 'string' && INTEGER_TEXT.test(v) ? BigInt(v) : refuse();
          return n <= BIGINT_MAX && n >= BIGINT_MIN ? n : refuse();
        }),
      };
    case 'float4':
    case 'float8':
      return {
        type: kind === 'float4' ? 'FLOAT' : 'DOUBLE',
        cells: each((v) => (typeof v === 'number' ? v : typeof v === 'string' && (SPECIAL_NUMBERS.has(v) || Number.isFinite(Number(v))) && v.trim() !== '' ? v : refuse())),
      };
    case 'decimal': {
      const texts = values.map((v) => {
        if (v === null || v === undefined) return null;
        if (typeof v === 'bigint') return v.toString();
        if (typeof v === 'number') return Number.isFinite(v) && !/e/i.test(String(v)) ? String(v) : Number.isFinite(v) ? refuse() : String(v);
        return typeof v === 'string' ? v : refuse();
      });
      const finite = texts.filter((t): t is string => t !== null && !SPECIAL_NUMBERS.has(t));
      const digits = finite.map((t) => digitsOf(t) ?? refuse());
      if (finite.length < present.length) {
        // NaN or an infinity: no exact decimal holds it. The column is a DOUBLE, and only when every number in it is one exactly
        if (!finite.every(isExactDouble)) return refuse();
        return { type: 'DOUBLE', cells: texts };
      }
      const whole = Math.max(0, ...digits.map((d) => d.whole));
      const [p, s] = [column.numericPrecision, column.numericScale];
      const declared = typeof s === 'number' && s >= 0 && s <= 38 ? s : null;
      // The declared scale, as the database prints it; a numeric without one has the widest scale of its values
      const scale = Math.max(declared ?? 0, ...digits.map((d) => d.scale));
      if (typeof p === 'number' && declared !== null && p >= 1 && p <= 38 && declared <= p && whole <= p - declared && scale === declared) {
        return { type: `DECIMAL(${p},${declared})`, cells: texts };
      }
      // More digits than DuckDB's widest decimal holds: not rounded, refused
      if (whole + scale > 38) return refuse();
      return { type: `DECIMAL(38,${finite.length > 0 || declared !== null ? scale : 9})`, cells: texts };
    }
    case 'date':
      return {
        type: 'DATE',
        cells: each((v) => {
          // A driver's Date: only one that is a day in UTC is known to be that day
          if (v instanceof Date) {
            const utcDay = !Number.isNaN(v.getTime()) && v.getUTCHours() + v.getUTCMinutes() + v.getUTCSeconds() + v.getUTCMilliseconds() === 0;
            return utcDay ? v.toISOString().slice(0, 10) : refuse();
          }
          return textOf(v, DATE_TEXT);
        }),
      };
    case 'timestamp':
    case 'timestamptz':
      return {
        type: kind === 'timestamp' ? 'TIMESTAMP' : 'TIMESTAMPTZ',
        cells: each((v) => {
          const text =
            v instanceof Date && !Number.isNaN(v.getTime())
              ? `${pad(v.getUTCFullYear(), 4)}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())} ${pad(v.getUTCHours())}:${pad(v.getUTCMinutes())}:${pad(v.getUTCSeconds())}.${pad(v.getUTCMilliseconds(), 3)}`
              : v;
          const checked = textOf(text, TIMESTAMP_TEXT);
          return kind === 'timestamptz' ? `${checked}+00` : checked;
        }),
      };
    case 'time':
      return { type: 'TIME', cells: each((v) => textOf(v, TIME_TEXT)) };
    case 'text':
    case 'json':
      return { type: 'VARCHAR', cells: each((v) => (typeof v === 'string' ? v : refuse())) };
    case 'char':
      // A `character(n)` compares, measures and joins without its padding
      return { type: 'VARCHAR', cells: each((v) => (typeof v === 'string' ? v.replace(/ +$/, '') : refuse())) };
    case 'uuid':
      return { type: 'UUID', cells: each((v) => textOf(v, UUID_TEXT)) };
    case 'bytes':
      return {
        type: 'BLOB',
        cells: each((v) => new RawSqlCell(`from_hex(${sqlText(v instanceof Uint8Array ? Buffer.from(v).toString('hex') : textOf(v, HEX_TEXT))})`)),
      };
    case 'integer_array':
      return { type: 'BIGINT[]', cells: each((v) => new RawSqlCell(`CAST(${textOf(v, INTEGER_LIST).replace(/null/g, 'NULL')} AS BIGINT[])`)) };
    case 'boolean_array':
      return { type: 'BOOLEAN[]', cells: each((v) => new RawSqlCell(`CAST(${textOf(v, BOOLEAN_LIST).replace(/null/g, 'NULL')} AS BOOLEAN[])`)) };
    case 'text_array':
      return {
        type: 'VARCHAR[]',
        cells: each((v) => {
          let list: unknown;
          try {
            list = JSON.parse(typeof v === 'string' ? v : refuse());
          } catch {
            return refuse();
          }
          if (!Array.isArray(list) || !list.every((e) => e === null || typeof e === 'string')) return refuse();
          return new RawSqlCell(`CAST([${list.map((e) => (e === null ? 'NULL' : sqlText(e))).join(', ')}] AS VARCHAR[])`);
        }),
      };
  }
}

/** The loaded table of one input: every column by its kind. Throws `InputTypeNotSupportedError`. */
export function loadedTable(name: string, columns: ReadonlyArray<{ column: CatalogColumnType; kind: InputKind }>, rows: readonly unknown[][]): TypedTable {
  const loaded = columns.map(({ column, kind }, i) => loadColumn(kind, column, rows.map((r) => r[i])));
  return {
    name,
    columns: columns.map(({ column }, i) => ({ name: column.name, type: loaded[i].type })),
    rows: rows.map((_, r) => loaded.map((c) => c.cells[r])),
  };
}

/**
 * The DuckDB type a column of a table that is not PostgreSQL is loaded with,
 * from the type its catalog declares; null when the values decide
 * (`inferColumnType`). An exact decimal has no scale in the catalog's type
 * name, so its values decide and, with no row, it is a wide DECIMAL.
 */
export function duckdbTypeOfColumn(dataType: string | null | undefined, hasRows: boolean): string | null {
  const t = String(dataType ?? '').trim().toLowerCase();
  if (/^(bool|boolean)\b/.test(t)) return 'BOOLEAN';
  if (/^(tinyint|smallint|int|integer|bigint|int2|int4|int8|serial|bigserial|smallserial)\b/.test(t)) return 'BIGINT';
  if (/^(real|float|float4|float8|double|double precision)\b/.test(t)) return 'DOUBLE';
  if (/^(numeric|decimal|number|money|hugeint)\b/.test(t)) return hasRows ? null : 'DECIMAL(38,9)';
  if (/^date$/.test(t)) return 'DATE';
  if (/^(timestamptz|timestamp with time zone|timestamp_tz|timestamp_ltz)\b/.test(t)) return 'TIMESTAMPTZ';
  if (/^(timestamp|datetime|timestamp_ntz)\b/.test(t)) return 'TIMESTAMP';
  if (/^(character varying|varchar|text|character|char|bpchar|string|uuid|citext|name)\b/.test(t)) return 'VARCHAR';
  return hasRows ? null : 'VARCHAR';
}
