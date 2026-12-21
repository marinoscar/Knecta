/**
 * Knecta `data_type` (the warehouse's own column type, as discovery reports it)
 * to the Ossie 0.3 `datatype` enum (SMQ.17, #325).
 *
 * The 0.3 rule: omit `datatype` when the type is unknown; `Opaque` means a
 * known type outside the portable vocabulary (JSON, arrays, binary, spatial).
 * The warehouse type itself stays in the Knecta extension, so nothing is lost.
 */

export const OSSIE_03_DATATYPES = [
  'String',
  'Integer',
  'Decimal',
  'Float',
  'Boolean',
  'Date',
  'Time',
  'DateTime',
  'DateTimeTz',
  'Opaque',
] as const;

export type Ossie03Datatype = (typeof OSSIE_03_DATATYPES)[number];

/** The 0.3 datatypes for which an unset `dimension.is_time` defaults to true. */
export const TEMPORAL_DATATYPES: ReadonlySet<Ossie03Datatype> = new Set(['Date', 'Time', 'DateTime', 'DateTimeTz']);

const STRING = /^(n?var)?char(acter)?( varying)?$|^n?char$|^n?varchar2?$|^(n|long|medium|tiny)?text$|^string$|^citext$|^uuid$|^uniqueidentifier$|^bpchar$|^name$|^enum$|^clob$|^nclob$|^sysname$/;
const INTEGER = /^(tiny|small|medium|big)?int(eger)?[248]?$|^int(2|4|8|16|32|64|128)$|^(small|big)?serial[248]?$|^byteint$|^long$|^short$|^u?int(8|16|32|64)$/;
const FLOAT = /^float[48]?$|^double( precision)?$|^real$|^binary_(float|double)$|^float(32|64)$/;
const DECIMAL = /^(numeric|decimal|number|money|smallmoney|dec|fixed|bignumeric|bigdecimal)$/;
const BOOLEAN = /^bool(ean)?$/;
const DATE = /^date$/;
const TIME = /^time( without time zone)?$|^timetz$|^time with time zone$/;
const DATETIME = /^(datetime2?|smalldatetime|timestamp( without time zone)?|timestamp_ntz)$/;
const DATETIME_TZ = /^(timestamptz|timestamp with time zone|timestamp_tz|timestamp_ltz|timestamp with local time zone|datetimeoffset)$/;
const OPAQUE =
  /^(json|jsonb|variant|object|array|map|struct|bytea|binary|varbinary|blob|longblob|mediumblob|tinyblob|image|raw|long raw|geography|geometry|point|line|lseg|box|path|polygon|circle|interval|inet|cidr|macaddr8?|tsvector|tsquery|hstore|xml|hierarchyid|sql_variant|rowversion|vector|oid|bit varying|varbit|super|hllsketch|int4range|int8range|numrange|tsrange|tstzrange|daterange)$/;

/**
 * Map one warehouse type name. `undefined` when the value is missing or not
 * recognised (0.3: "omit datatype when unknown").
 */
export function toOssie03Datatype(dataType: unknown): Ossie03Datatype | undefined {
  if (typeof dataType !== 'string') return undefined;
  let t = dataType.trim().toLowerCase();
  if (!t) return undefined;
  // Arrays and parameterised containers are outside the portable vocabulary.
  if (t.endsWith('[]') || /^(array|map|struct)\s*</.test(t) || t.startsWith('_')) return 'Opaque';
  // Precision and scale: NUMBER(38,0) is an integer, NUMERIC(12,2) a decimal.
  const params = /^([a-z_ ]+?)\s*\(\s*(\d+|max)?\s*(?:,\s*(-?\d+)\s*)?\)(.*)$/.exec(t);
  if (params) {
    const base = params[1].trim();
    const scale = params[3] !== undefined ? Number(params[3]) : undefined;
    if (/^(number|numeric|decimal|dec)$/.test(base) && scale === 0) return 'Integer';
    t = `${base}${params[4] ?? ''}`.trim();
  }
  if (DATETIME_TZ.test(t)) return 'DateTimeTz';
  if (DATETIME.test(t)) return 'DateTime';
  if (DATE.test(t)) return 'Date';
  if (TIME.test(t)) return 'Time';
  if (BOOLEAN.test(t)) return 'Boolean';
  if (INTEGER.test(t)) return 'Integer';
  if (FLOAT.test(t)) return 'Float';
  if (DECIMAL.test(t)) return 'Decimal';
  if (OPAQUE.test(t)) return 'Opaque';
  if (STRING.test(t)) return 'String';
  return undefined;
}
