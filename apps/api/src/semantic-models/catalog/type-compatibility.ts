/**
 * OD.4 (#572), Ontology Doctor design record 6.5: what a change of a column's
 * type means for the fields, joins and metrics that use it.
 *
 * The types are the `dataType` values discovery reports: PostgreSQL
 * `information_schema` names (`character varying`, `timestamp without time
 * zone`), Snowflake `DATA_TYPE` names (`TEXT`, `NUMBER`, `TIMESTAMP_NTZ`) and
 * the data lake names of `mapDuckDBType`. An imported model may also hold
 * `varchar(20)` or `numeric(12,2)`. A length or a precision is compared only
 * when both sides state one: a generated model stores the bare name.
 */
import type { ColumnInfo } from '../../connections/drivers/driver.interface';

/**
 * `compatible`: the same type or a wider one of the same family, so every use
 * keeps its meaning. `breaking`: another family or a narrower type. `unknown`:
 * a type or a pair this table does not know, or one that runs with another
 * meaning (exact to approximate numbers, a date to a timestamp, a time zone added).
 */
export type TypeChange = 'compatible' | 'breaking' | 'unknown';

/** A type name, or a live column with its length, precision and scale. */
export type ColumnType = string | null | undefined | Pick<ColumnInfo, 'dataType' | 'nativeType' | 'maxLength' | 'numericPrecision' | 'numericScale'>;

/** A bound: a number, `null` for none, `undefined` when the name does not state it. */
type Bound = number | null | undefined;

type ParsedType =
  | { family: 'number'; kind: 'integer'; bits: number; signed: boolean }
  | { family: 'number'; kind: 'decimal'; precision: Bound; scale: number }
  | { family: 'number'; kind: 'float'; mantissa: 24 | 53 }
  | { family: 'text'; padded: boolean; length: Bound }
  | { family: 'timestamp'; zone: boolean; digits: number | undefined }
  | { family: 'date' | 'boolean' | 'uuid' | 'binary' | 'interval' }
  | { family: 'time'; zone: boolean }
  | { family: 'json'; name: string };

const INTEGERS: Record<string, [bits: number, signed: boolean]> = {
  tinyint: [8, true], smallint: [16, true], mediumint: [24, true], integer: [32, true], bigint: [64, true], hugeint: [128, true],
  int: [32, true], int2: [16, true], int4: [32, true], int8: [64, true], smallserial: [16, true], serial: [32, true], bigserial: [64, true],
  utinyint: [8, false], usmallint: [16, false], uinteger: [32, false], ubigint: [64, false], uhugeint: [128, false],
};
const FLOATS: Record<string, 24 | 53> = { real: 24, float4: 24, float: 53, float8: 53, double: 53, 'double precision': 53 };
const DECIMALS = new Set(['numeric', 'decimal', 'number', 'dec']);
const VARYING = new Set(['character varying', 'varchar', 'nvarchar', 'varchar2', 'nvarchar2']);
const PADDED = new Set(['character', 'char', 'nchar', 'bpchar']);
const UNBOUNDED_TEXT = new Set(['text', 'string']);
/** Name to whether it keeps a time zone and, when the name says so, its fraction digits. */
const TIMESTAMPS: Record<string, [zone: boolean, digits?: number]> = {
  timestamp: [false, 6], 'timestamp without time zone': [false, 6], datetime: [false], timestamp_ntz: [false],
  timestamp_s: [false, 0], timestamp_ms: [false, 3], timestamp_ns: [false, 9],
  timestamptz: [true], 'timestamp with time zone': [true], timestamp_tz: [true], timestamp_ltz: [true],
};
const PLAIN: Record<string, 'date' | 'boolean' | 'uuid' | 'binary' | 'interval'> = {
  date: 'date', boolean: 'boolean', bool: 'boolean', uuid: 'uuid', bytea: 'binary', blob: 'binary', binary: 'binary', varbinary: 'binary', interval: 'interval',
};
const TIMES: Record<string, boolean> = { time: false, 'time without time zone': false, timetz: true, 'time with time zone': true };
const JSON_TYPES = new Set(['json', 'jsonb']);

const own = <T>(table: Record<string, T>, key: string): T | undefined => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);

/** `numeric(12, 2)` → name `numeric`, parameters 12 and 2; `timestamp(3) with time zone` keeps its suffix. */
function splitName(raw: string): { name: string; params: number[] } {
  const t = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  const m = /^([a-z][a-z0-9_ ]*?) ?\( ?(\d+) ?(?:, ?(\d+) ?)?\)( [a-z ]+)?$/.exec(t);
  if (!m) return { name: t, params: [] };
  return { name: `${m[1]}${m[4] ?? ''}`, params: [m[2], m[3]].filter((p) => p !== undefined).map(Number) };
}

interface Side {
  name: string;
  /** The engine's own name, when the caller gave one. */
  native: string | undefined;
  /** Whether length and precision are known (a live column, or parameters in the name), "none" included. */
  stated: boolean;
  type: ParsedType | null;
}

function readSide(value: ColumnType): Side | null {
  const live = typeof value === 'object' && value !== null ? value : undefined;
  const raw = live ? live.dataType : (value as string | null | undefined);
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  let { name, params } = splitName(raw);
  // The data lake drivers report `numeric` and keep `DECIMAL(18,2)` as the native type
  if (live && params.length === 0 && DECIMALS.has(name) && live.numericPrecision == null) params = splitName(live.nativeType ?? '').params;

  const unstated: Bound = live ? null : undefined;
  const length: Bound = params[0] ?? live?.maxLength ?? unstated;
  const precision: Bound = params[0] ?? live?.numericPrecision ?? unstated;
  const integer = own(INTEGERS, name);
  const mantissa = own(FLOATS, name);
  const timestamp = own(TIMESTAMPS, name);
  const zone = own(TIMES, name);
  const plain = own(PLAIN, name);

  let type: ParsedType | null = null;
  if (integer) type = { family: 'number', kind: 'integer', bits: integer[0], signed: integer[1] };
  else if (mantissa) type = { family: 'number', kind: 'float', mantissa };
  else if (DECIMALS.has(name)) {
    type = { family: 'number', kind: 'decimal', precision, scale: params[1] ?? live?.numericScale ?? 0 };
  } else if (VARYING.has(name) || PADDED.has(name)) {
    type = { family: 'text', padded: PADDED.has(name), length };
  } else if (UNBOUNDED_TEXT.has(name)) {
    type = { family: 'text', padded: false, length: length ?? null };
  } else if (timestamp) {
    type = { family: 'timestamp', zone: timestamp[0], digits: params[0] ?? timestamp[1] };
  } else if (zone !== undefined) type = { family: 'time', zone };
  else if (plain) type = { family: plain };
  else if (JSON_TYPES.has(name)) type = { family: 'json', name };
  return { name, native: live?.nativeType?.trim().toLowerCase(), stated: live !== undefined || params.length > 0, type };
}

/** Decimal digits that hold every value of an integer type. */
const integerDigits = (bits: number, signed: boolean) => Math.floor((signed ? bits - 1 : bits) * Math.log10(2)) + 1;

function compareNumbers(from: ParsedType & { family: 'number' }, to: ParsedType & { family: 'number' }): TypeChange {
  if (to.kind === 'integer') {
    if (from.kind === 'integer') {
      const fits = from.signed === to.signed ? to.bits >= from.bits : to.signed && to.bits > from.bits;
      return fits ? 'compatible' : 'breaking';
    }
    // Whole numbers that always fit; anything else loses its fraction or its range
    const fits = from.kind === 'decimal' && from.precision != null && from.scale === 0 && from.precision < integerDigits(to.bits, to.signed) && to.signed;
    return fits ? 'compatible' : 'breaking';
  }
  if (to.kind === 'float') {
    if (from.kind === 'float') return to.mantissa >= from.mantissa ? 'compatible' : 'breaking';
    // Beyond the mantissa the values become approximate
    return from.kind === 'integer' && from.bits <= to.mantissa ? 'compatible' : 'unknown';
  }
  // To a decimal
  if (from.kind === 'float') return to.precision != null && to.scale === 0 ? 'breaking' : 'unknown';
  if (to.precision == null) return 'compatible';
  const room = to.precision - to.scale;
  if (from.kind === 'integer') return room >= integerDigits(from.bits, from.signed) ? 'compatible' : 'breaking';
  if (from.precision === undefined) return 'compatible'; // the model states no precision to compare
  return from.precision !== null && room >= from.precision - from.scale && to.scale >= from.scale ? 'compatible' : 'breaking';
}

function compareText(from: ParsedType & { family: 'text' }, to: ParsedType & { family: 'text' }): TypeChange {
  if (from.length != null && to.length != null && to.length < from.length) return 'breaking';
  if (from.length === null && to.length != null) return 'breaking';
  // Blank padding changes comparisons
  if (to.padded && !from.padded) return 'unknown';
  if (to.length === null || from.length === undefined) return 'compatible';
  return to.length === undefined ? 'unknown' : 'compatible';
}

/** The live type for a reader, with its length or precision: `character varying(20)`, `numeric(12,2)`. */
export function columnTypeLabel(column: ColumnInfo): string {
  const side = readSide(column);
  const name = side?.name ?? '';
  if (side?.type?.family === 'text' && side.type.length != null) return `${name}(${side.type.length})`;
  if (side?.type?.family === 'number' && side.type.kind === 'decimal' && side.type.precision != null) {
    return `${name}(${side.type.precision},${side.type.scale})`;
  }
  return name;
}

/** Classifies the change of a column from its stored type (`from`) to the live one (`to`). */
export function classifyTypeChange(from: ColumnType, to: ColumnType): TypeChange {
  const a = readSide(from);
  const b = readSide(to);
  if (!a || !b) return 'unknown';
  if (!a.type || !b.type) {
    if (a.name !== b.name) return 'unknown';
    // `ARRAY` and `USER-DEFINED` stand for many types: the native name tells them apart
    return a.native && b.native && a.native !== b.native ? 'unknown' : 'compatible';
  }
  // The same name, and the stored side states no length or precision that could have changed
  if (a.name === b.name && !a.stated) return 'compatible';
  if (a.type.family === 'number' && b.type.family === 'number') return compareNumbers(a.type, b.type);
  if (a.type.family === 'text' && b.type.family === 'text') return compareText(a.type, b.type);
  if (a.type.family === 'timestamp' && b.type.family === 'timestamp') {
    if (a.type.zone !== b.type.zone) return a.type.zone ? 'breaking' : 'unknown';
    const { digits: d1 } = a.type;
    const { digits: d2 } = b.type;
    return d1 !== undefined && d2 !== undefined && d2 < d1 ? 'breaking' : 'compatible';
  }
  if (a.type.family === 'time' && b.type.family === 'time') return a.type.zone === b.type.zone ? 'compatible' : a.type.zone ? 'breaking' : 'unknown';
  // A date fits in a timestamp, but an equality on the day would no longer match every row
  if (a.type.family === 'date' && b.type.family === 'timestamp') return 'unknown';
  if (a.type.family === 'json' && b.type.family === 'json') return a.type.name === b.type.name ? 'compatible' : 'unknown';
  return a.type.family === b.type.family ? 'compatible' : 'breaking';
}

/**
 * Whether the live type is the stored one under another name, so that nothing
 * changed: `varchar(20)` and `character varying` of length 20. A stored type
 * that states no length has none to compare: a bare `varchar` is any
 * `character varying`.
 */
export function isSameType(stored: ColumnType, live: ColumnType): boolean {
  if (classifyTypeChange(stored, live) !== 'compatible') return false;
  if (classifyTypeChange(live, stored) === 'compatible') return true;
  const a = readSide(stored);
  const b = readSide(live);
  if (!a || !b || a.stated) return false;
  return (VARYING.has(a.name) && VARYING.has(b.name)) || (PADDED.has(a.name) && PADDED.has(b.name));
}
