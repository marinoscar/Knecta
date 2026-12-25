import { sourceNames } from '../../semantic-models/sources/dataset-source';
import type { DiagnosticErrorInfo } from './bundle.types';

/**
 * Safe description of a SQL, engine or model-call error (DIAG2.2, #544): a
 * category, the engine's own code and names of the semantic model. It is
 * shown next to an error text that level `shareable` removes, so nothing of
 * the message itself may reach it.
 *
 * Rules:
 * - A message is recognised only by a pattern ANCHORED at its start (after
 *   the prefixes our own code or a driver adds). Text further on (the quoted
 *   value, the echoed statement) never decides anything.
 * - `engineCode` is the driver's code when it has the strict shape of a code
 *   of the engine, else a code the message starts with and this file lists.
 * - `identifiers` are read only from the position where the pattern says the
 *   engine prints an identifier, never from one where it prints a value, and
 *   are written as the semantic model spells them. A name the model does not
 *   hold is left out.
 * - Pure, and never throws: an unknown message is `other`.
 */

/**
 * `read_only` (our read-only validator, or the engine's read-only session,
 * refused the statement) and `undeclared_join` (our join check) are errors
 * the other categories cannot express.
 */
export const DIAGNOSTIC_ERROR_CATEGORIES = [
  'unknown_column',
  'unknown_table',
  'ambiguous_column',
  'syntax',
  'type_mismatch',
  'group_by',
  'permission',
  'timeout',
  'connection',
  'resource_limit',
  'read_only',
  'undeclared_join',
  'other',
] as const;
export type DiagnosticErrorCategory = (typeof DIAGNOSTIC_ERROR_CATEGORIES)[number];

/** Whose error it is. `llm` is a model call: no SQL engine pattern applies. */
export const ERROR_ENGINES = ['postgresql', 'mysql', 'sqlserver', 'snowflake', 'databricks', 'duckdb', 'llm'] as const;
export type ErrorEngine = (typeof ERROR_ENGINES)[number];

/** Most identifiers one error lists. */
export const MAX_ERROR_IDENTIFIERS = 10;
/** Only the start of a message is read: every pattern is anchored there. */
const MAX_MESSAGE_CHARS = 4_000;
const MAX_IDENTIFIER_CHARS = 300;

/** The engine of a connection type or SQL dialect; null when it is not one we know. */
export function errorEngineOf(value: string | null | undefined): ErrorEngine | null {
  const v = (value ?? '').toLowerCase();
  if (v === 's3' || v === 'azure_blob') return 'duckdb';
  return (ERROR_ENGINES as readonly string[]).includes(v) ? (v as ErrorEngine) : null;
}

// ─── Names of the semantic model ───

export interface ModelNameSource {
  name?: string | null;
  source?: string | null;
  fields?: readonly string[];
}

/** Dataset, source table and field names, by normalised name. */
export interface ModelNames {
  tables: ReadonlyMap<string, string>;
  columns: ReadonlyMap<string, string>;
}

export const NO_MODEL_NAMES: ModelNames = { tables: new Map(), columns: new Map() };

/** The parts of a possibly quoted, possibly qualified name, without quotes, lower-cased. */
function nameParts(raw: string): string[] {
  const out: string[] = [];
  for (const m of raw.matchAll(/"((?:[^"]|"")*)"|`([^`]*)`|\[([^\]]*)\]|([^."`[\]]+)/g)) {
    const part = (m[1] !== undefined ? m[1].replace(/""/g, '"') : (m[2] ?? m[3] ?? m[4] ?? '')).trim().toLowerCase();
    if (part) out.push(part);
  }
  return out;
}

export function buildModelNames(datasets: readonly ModelNameSource[]): ModelNames {
  const tables = new Map<string, string>();
  const columns = new Map<string, string>();
  const add = (map: Map<string, string>, key: string, spelling: string) => {
    if (key && !map.has(key)) map.set(key, spelling);
  };
  for (const d of datasets) if (typeof d?.name === 'string') add(tables, d.name.trim().toLowerCase(), d.name);
  for (const d of datasets) {
    if (typeof d?.source === 'string') {
      const parts = (sourceNames(d.source) ?? []).map((part) => part.toLowerCase());
      add(tables, parts.join('.'), d.source);
      add(tables, parts[parts.length - 1] ?? '', d.source);
    }
    for (const f of d?.fields ?? []) if (typeof f === 'string') add(columns, f.trim().toLowerCase(), f);
  }
  return { tables, columns };
}

/** The names of a stored semantic model document (`semantic_models.model`); none when it has another shape. */
export function modelNamesOfDocument(model: unknown): ModelNames {
  const roots = (model as { semantic_model?: unknown } | null | undefined)?.semantic_model;
  const datasets = (Array.isArray(roots) ? roots : []).flatMap((r: any) => (Array.isArray(r?.datasets) ? r.datasets : []));
  return buildModelNames(
    datasets.map((d: any) => ({
      name: d?.name,
      source: d?.source,
      fields: (Array.isArray(d?.fields) ? d.fields : []).map((f: any) => f?.name).filter((n: unknown) => typeof n === 'string'),
    })),
  );
}

type NameKind = 'column' | 'table';

/** The model's spelling of a name an engine printed. */
function resolveName(raw: string, kind: NameKind, names: ModelNames): string[] {
  // The quotes of the sentence around the name, then the name's own
  const inner = /^'([\s\S]*)'$/.exec(raw.trim())?.[1] ?? raw.trim();
  const whole = /^"((?:[^"]|"")*)"$|^`([^`]*)`$|^\[([^\]]*)\]$/.exec(inner);
  const text = whole ? (whole[1] !== undefined ? whole[1].replace(/""/g, '"') : (whole[2] ?? whole[3] ?? '')) : inner;
  const tableOf = (parts: string[]): string | undefined => {
    for (let i = 0; i < parts.length; i++) {
      const hit = names.tables.get(parts.slice(i).join('.'));
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  const parts = nameParts(text);
  const found: Array<string | undefined> =
    kind === 'table'
      ? [names.tables.get(text.trim().toLowerCase()) ?? tableOf(parts)]
      : names.columns.has(text.trim().toLowerCase())
        ? [names.columns.get(text.trim().toLowerCase())]
        : [names.columns.get(parts[parts.length - 1] ?? ''), parts.length > 1 ? tableOf(parts.slice(0, -1)) : undefined];
  return found.filter((n): n is string => n !== undefined);
}

// ─── Patterns ───

interface ErrorPattern {
  category: DiagnosticErrorCategory;
  /** Anchored at the start of the message (checked by a test). */
  re: RegExp;
  /** What each capture group is. Groups exist only where the engine prints an identifier. */
  names?: NameKind[];
}

const p = (category: DiagnosticErrorCategory, re: RegExp, ...names: NameKind[]): ErrorPattern => ({ category, re, names });

/** Texts this application writes itself, whatever the engine. */
const OWN_PATTERNS: ErrorPattern[] = [
  p('read_only', /^read-only: statement type not allowed/),
  // A bind variable or placeholder nothing fills (#558): the statement cannot run as written
  p('syntax', /^The query holds (?:a placeholder|placeholders) that nothing fills in: /),
  p('undeclared_join', /^join_check_failed: /),
  p('undeclared_join', /^Step \d+: (?:relationships? "|relationshipsUsed |the SQL joins |the step reads one dataset and allows no join)/),
  p('undeclared_join', /^Relationship "[^"\n]*" (?:is not declared in the ontology|joins )/),
  p('undeclared_join', /^relationshipsUsed do not connect datasetsUsed/),
  p('undeclared_join', /^The query reads one dataset but relationshipsUsed names a join/),
  p('unknown_column', /^Columns ("[^"\n]*"(?:, "[^"\n]*")*) are not in the schemas of the datasets used/, 'column'),
  p('unknown_table', /^Datasets [^\n]{1,2000}? are not in the ontology\./),
  p('unknown_table', /^the statement reads (?:none of |[^\n]{1,2000}?; a combine statement may read only )/),
  p('read_only', /^the statement (?:calls \w+\(\), which|reads a file, which) a combine statement may not/),
  p('timeout', /^The model (?:did not (?:reply|finish its reply) within \d+ s|stopped making progress) while /),
  p('timeout', /^Timed out waiting for a warehouse session/),
  // The time limit of a DuckDB statement (#686)
  p('timeout', /^(?:statement timeout$|the combine statement passed its time limit)/),
  p('connection', /^The duckdb native module is not available/),
];

/** Node and driver connection errors, whatever the engine. */
const NETWORK_PATTERNS: ErrorPattern[] = [
  p('timeout', /^(?:connect ETIMEDOUT|read ETIMEDOUT|Connection timed out|timeout expired|timeout exceeded when trying to connect|Query read timeout|Request timed out|Connection terminated due to connection timeout)/i),
  p('connection', /^(?:connect|read|write|getaddrinfo) (?:ECONN[A-Z]+|EPIPE|EHOST[A-Z]+|ENET[A-Z]+|ENOTFOUND|EAI_AGAIN)\b/),
  p('connection', /^(?:Connection terminated|Connection lost|Connection error|Client has encountered a connection error|socket hang up|fetch failed|Client network socket disconnected|The server does not support SSL)/i),
];

const ENGINE_PATTERNS: Record<ErrorEngine, ErrorPattern[]> = {
  postgresql: [
    p('unknown_column', /^column ("(?:[^"\n]|"")*"|[\w$."]+) of relation ("(?:[^"\n]|"")*") does not exist/, 'column', 'table'),
    p('unknown_column', /^column ("(?:[^"\n]|"")*"|[^\s"][^\s]*) does not exist/, 'column'),
    p('unknown_table', /^relation ("(?:[^"\n]|"")*") does not exist/, 'table'),
    p('unknown_table', /^(?:missing|invalid reference to) FROM-clause entry for table ("(?:[^"\n]|"")*")/, 'table'),
    p('unknown_table', /^(?:schema|database|table) "(?:[^"\n]|"")*" does not exist/),
    p('unknown_table', /^cross-database references are not implemented/),
    p('ambiguous_column', /^column reference ("(?:[^"\n]|"")*") is ambiguous/, 'column'),
    p('group_by', /^column ("(?:[^"\n]|"")*") must appear in the GROUP BY clause/, 'column'),
    p('group_by', /^subquery uses ungrouped column ("(?:[^"\n]|"")*") from outer query/, 'column'),
    p('group_by', /^(?:aggregate functions are not allowed in|aggregate function calls cannot|window functions are not allowed in)/),
    p('type_mismatch', /^operator (?:does not exist|is not unique): /),
    p('type_mismatch', /^invalid input (?:syntax|value) for /),
    p('type_mismatch', /^column ("(?:[^"\n]|"")*") is of type /, 'column'),
    p('type_mismatch', /^(?:cannot cast |date\/time field value out of range|argument of \w+ must (?:be|not)|could not determine (?:data|polymorphic) type|could not convert type|invalid value "(?:[^"\n]|"")*" for "|UNION types |UNION\/INTERSECT|CASE types |COALESCE types |IN types |failed to find conversion function|value too long for type )/),
    p('syntax', /^(?:syntax error (?:at|in)|unterminated |zero-length delimited identifier|each UNION query must have|subquery must return only one column|trailing junk after |SELECT \* with no tables)/),
    p('permission', /^permission denied for (?:table|relation|view|materialized view) ("(?:[^"\n]|"")*"|[\w$]+)$/, 'table'),
    p('permission', /^(?:permission denied|must be owner of|must be superuser)/),
    p('timeout', /^canceling statement due to (?:statement|lock|idle)[\w -]*timeout/),
    p('timeout', /^terminating connection due to idle/),
    p('read_only', /^cannot execute [A-Z ]+ in a read-only transaction/),
    p('connection', /^(?:password authentication failed|no pg_hba\.conf entry|terminating connection|the database system is|role "(?:[^"\n]|"")*" does not exist|SSL connection|SASL)/),
    p('resource_limit', /^(?:out of memory|out of shared memory|too many (?:connections|clients)|sorry, too many clients|remaining connection slots|stack depth limit exceeded|temporary file size exceeds|could not (?:write|extend|resize)|target lists can have at most|cannot pass more than|memory exhausted)/),
  ],
  mysql: [
    p('unknown_column', /^Unknown column ('[^'\n]*') in /, 'column'),
    p('unknown_table', /^Table ('[^'\n]*') doesn't exist/, 'table'),
    p('unknown_table', /^Unknown table ('[^'\n]*')/, 'table'),
    p('unknown_table', /^Unknown database '/),
    p('ambiguous_column', /^Column ('[^'\n]*') in [\w ]+ is ambiguous/, 'column'),
    p('syntax', /^You have an error in your SQL syntax/),
    p('group_by', /^Expression #\d+ of [\w ]+ is not in GROUP BY clause and contains nonaggregated column ('[^'\n]*')/, 'column'),
    p('group_by', /^In aggregated query without GROUP BY, expression #\d+ of [\w ]+ contains nonaggregated column ('[^'\n]*')/, 'column'),
    p('group_by', /^(?:Invalid use of group function|Can't group on )/),
    p('type_mismatch', /^(?:Truncated incorrect |Incorrect [\w ]+ value: |Illegal mix of collations|Operand should contain )/),
    p('permission', /^\w+ command denied to user '[^'\n]*'@'[^'\n]*' for table ('[^'\n]*'|`[^`\n]*`(?:\.`[^`\n]*`)?)/, 'table'),
    p('permission', /^(?:\w+ command denied to user |Access denied for user '[^'\n]*'@'[^'\n]*' to database )/),
    p('connection', /^(?:Access denied for user |Host '|Lost connection |Can't connect to )/),
    p('timeout', /^(?:Query execution was interrupted, maximum statement execution time exceeded|Lock wait timeout exceeded)/),
    p('read_only', /^Cannot execute statement in a READ ONLY transaction/),
    p('resource_limit', /^(?:Too many connections|Out of (?:sort )?memory|The table '[^'\n]*' is full|The SELECT would examine more than)/),
  ],
  sqlserver: [
    p('unknown_column', /^Invalid column name ('[^'\n]*')/, 'column'),
    p('unknown_column', /^The multi-part identifier ("[^"\n]*") could not be bound/, 'column'),
    p('unknown_table', /^Invalid object name ('[^'\n]*')/, 'table'),
    p('ambiguous_column', /^Ambiguous column name ('[^'\n]*')/, 'column'),
    p('syntax', /^(?:Incorrect syntax near|Unclosed quotation mark|An expression of non-boolean type specified)/),
    p('group_by', /^Column ('[^'\n]*') is invalid in the (?:select list|HAVING clause|ORDER BY clause) because it is not contained in/, 'column'),
    p('group_by', /^(?:An aggregate may not appear in|Cannot perform an aggregate function on|Each GROUP BY expression must contain)/),
    p('type_mismatch', /^(?:Conversion failed when converting |Error converting data type |Operand type clash|Operand data type |The data types |Arithmetic overflow error converting )/),
    p('permission', /^The \w+ permission was denied on the object ('[^'\n]*')/, 'table'),
    p('permission', /^(?:The \w+ permission was denied on |The server principal )/),
    p('connection', /^(?:Login failed for user|Cannot open database|Cannot open server|Failed to connect to )/),
    p('timeout', /^(?:Timeout: Request failed to complete|Lock request time out period exceeded|Execution Timeout Expired)/),
    p('resource_limit', /^(?:There is insufficient system memory|Could not allocate |The query processor ran out of |The transaction log for database)/),
  ],
  snowflake: [
    p('unknown_column', /^invalid identifier ('[^'\n]*')/, 'column'),
    p('unknown_table', /^(?:Object|Table|View) ('[^'\n]*') does not exist/, 'table'),
    p('unknown_table', /^(?:Schema|Database|Warehouse)(?: '[^'\n]*')? does not exist/),
    p('ambiguous_column', /^ambiguous column name ('[^'\n]*')/, 'column'),
    p('syntax', /^(?:syntax error (?:line|at|on)|parse error)/),
    p('group_by', /^('[^'\n]*') in \w+ clause is neither an aggregate nor in the group by clause/, 'column'),
    p('group_by', /^\[([^\]\n]*)\] is not a valid group by expression/, 'column'),
    p('group_by', /^(?:Invalid aggregate function in|aggregate functions cannot be nested)/i),
    p('type_mismatch', /^(?:(?:Numeric|Boolean) value '|(?:Date|Timestamp|Time) '|Can ?not (?:convert|compare|cast)|Invalid argument types for function|inconsistent data type|invalid type |Failed to cast)/i),
    p('permission', /^Insufficient privileges to operate on (?:table|view) ('[^'\n]*')/, 'table'),
    p('permission', /^Insufficient privileges/),
    p('timeout', /^Statement reached its statement or warehouse timeout/),
    p('connection', /^(?:Incorrect username or password|JWT token is invalid|Unable to connect|Network error|Request to Snowflake failed|Connection already terminated|No active warehouse selected|Authentication token has expired)/),
    p('resource_limit', /^(?:Warehouse '[^'\n]*' cannot be resumed because resource monitor|Function available memory exhausted|max number of expressions|maximum number of )/i),
  ],
  databricks: [
    p('unknown_column', /^A column, variable, or function parameter with name (`[^`\n]*`(?:\.`[^`\n]*`)*) cannot be resolved/, 'column'),
    p('unknown_column', /^(?:cannot resolve|Column) '([^'\n]*)' (?:given input columns|does not exist)/, 'column'),
    p('unknown_table', /^The table or view (`[^`\n]*`(?:\.`[^`\n]*`)*) cannot be found/, 'table'),
    p('unknown_table', /^Table or view not found: ([\w.`]+)/, 'table'),
    p('ambiguous_column', /^Reference (`[^`\n]*`(?:\.`[^`\n]*`)*) is ambiguous/, 'column'),
    p('group_by', /^The non-aggregating expression ("[^"\n]*") is based on columns which are not participating in the GROUP BY clause/, 'column'),
    p('syntax', /^Syntax error at or near /),
    p('type_mismatch', /^(?:Cannot resolve "[^\n]*?" due to data type mismatch|The value '[^\n]*?' of the type "[^"\n]*" cannot be cast to )/),
    p('permission', /^(?:User does not have |Insufficient privileges|PERMISSION_DENIED\b)/),
  ],
  duckdb: [
    p('unknown_column', /^Binder Error: Referenced column ("(?:[^"\n]|"")*") not found in FROM clause/, 'column'),
    p('unknown_column', /^Binder Error: (?:Table|Values list) ("(?:[^"\n]|"")*") does not have a column named ("(?:[^"\n]|"")*")/, 'table', 'column'),
    p('unknown_table', /^Binder Error: Referenced table ("(?:[^"\n]|"")*") not found/, 'table'),
    p('unknown_table', /^Catalog Error: (?:Table|View) with name ("(?:[^"\n]|"")*"|\S+) does not exist/, 'table'),
    p('unknown_table', /^(?:Catalog|Binder) Error: (?:Schema|Catalog) (?:with name )?\S+ does not exist/),
    p('unknown_table', /^IO Error: No files found that match the pattern/),
    p('ambiguous_column', /^Binder Error: Ambiguous reference to column name ("(?:[^"\n]|"")*")/, 'column'),
    p('group_by', /^Binder Error: column ("(?:[^"\n]|"")*"|[\w$.]+) must appear in the GROUP BY clause/, 'column'),
    p('group_by', /^Binder Error: (?:WHERE clause cannot contain aggregates|GROUP BY clause cannot contain aggregates|aggregate function calls cannot)/i),
    p('syntax', /^(?:Parser|Syntax) Error: /),
    p('type_mismatch', /^(?:Conversion|Mismatch Type|Out of Range) Error: /),
    p('type_mismatch', /^Binder Error: (?:No function matches the given name and argument types|Cannot (?:compare|mix|combine|cast) |Could not choose a best candidate function)/),
    p('type_mismatch', /^Invalid Input Error: (?:Could not (?:convert|parse|cast)|Failed to cast)/),
    p('permission', /^(?:Permission Error: |HTTP Error: [^\n]*\(HTTP 40[13]\b)/),
    p('timeout', /^(?:INTERRUPT Error: |HTTP Error: Timeout)/),
    p('resource_limit', /^Out of Memory Error: /),
    p('connection', /^(?:IO|HTTP|Connection) Error: /),
  ],
  llm: [
    p('timeout', /^(?:Request timed out|Timeout\b|408\b)/i),
    p('permission', /^(?:401|403)\b/),
    p('resource_limit', /^(?:429\b|Rate limit|You exceeded your current quota|This model's maximum context length|prompt is too long|413\b)/i),
    p('connection', /^(?:50[0-4]|529)\b/),
  ],
};

const SQL_ENGINES = ERROR_ENGINES.filter((e) => e !== 'llm');

// ─── Codes ───

/** SQLSTATE codes (or classes of two characters) of PostgreSQL, also printed by the other engines. */
const SQLSTATE: Record<string, DiagnosticErrorCategory> = {
  '42703': 'unknown_column', '42S22': 'unknown_column',
  '42P01': 'unknown_table', '42S02': 'unknown_table', '3F000': 'unknown_table', '3D000': 'unknown_table',
  '42702': 'ambiguous_column',
  '42601': 'syntax',
  '42804': 'type_mismatch', '42846': 'type_mismatch', '22P02': 'type_mismatch', '22007': 'type_mismatch', '22008': 'type_mismatch', '22018': 'type_mismatch',
  '42803': 'group_by',
  '42501': 'permission',
  '57014': 'timeout', '55P03': 'timeout', '57P05': 'timeout',
  '25006': 'read_only',
  '08': 'connection', '28': 'connection', '57P01': 'connection', '57P02': 'connection', '57P03': 'connection',
  '53': 'resource_limit', '54': 'resource_limit',
};

/** MySQL: errno, `ER_` name, category. */
const MYSQL: Array<[string, string, DiagnosticErrorCategory]> = [
  ['1054', 'ER_BAD_FIELD_ERROR', 'unknown_column'],
  ['1146', 'ER_NO_SUCH_TABLE', 'unknown_table'],
  ['1109', 'ER_UNKNOWN_TABLE', 'unknown_table'],
  ['1049', 'ER_BAD_DB_ERROR', 'unknown_table'],
  ['1052', 'ER_NON_UNIQ_ERROR', 'ambiguous_column'],
  ['1064', 'ER_PARSE_ERROR', 'syntax'],
  ['1149', 'ER_SYNTAX_ERROR', 'syntax'],
  ['1055', 'ER_WRONG_FIELD_WITH_GROUP', 'group_by'],
  ['1056', 'ER_WRONG_GROUP_FIELD', 'group_by'],
  ['1111', 'ER_INVALID_GROUP_FUNC_USE', 'group_by'],
  ['1140', 'ER_MIX_OF_GROUP_FUNC_AND_FIELDS', 'group_by'],
  ['1292', 'ER_TRUNCATED_WRONG_VALUE', 'type_mismatch'],
  ['1366', 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD', 'type_mismatch'],
  ['1267', 'ER_CANT_AGGREGATE_2COLLATIONS', 'type_mismatch'],
  ['1044', 'ER_DBACCESS_DENIED_ERROR', 'permission'],
  ['1142', 'ER_TABLEACCESS_DENIED_ERROR', 'permission'],
  ['1143', 'ER_COLUMNACCESS_DENIED_ERROR', 'permission'],
  ['1045', 'ER_ACCESS_DENIED_ERROR', 'connection'],
  ['2002', 'CR_CONNECTION_ERROR', 'connection'],
  ['2013', 'CR_SERVER_LOST', 'connection'],
  ['3024', 'ER_QUERY_TIMEOUT', 'timeout'],
  ['1205', 'ER_LOCK_WAIT_TIMEOUT', 'timeout'],
  ['1792', 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION', 'read_only'],
  ['1040', 'ER_CON_COUNT_ERROR', 'resource_limit'],
  ['1038', 'ER_OUT_OF_SORTMEMORY', 'resource_limit'],
  ['1104', 'ER_TOO_BIG_SELECT', 'resource_limit'],
  ['1114', 'ER_RECORD_FILE_FULL', 'resource_limit'],
];

const NUMERIC_CODES: Partial<Record<ErrorEngine, Record<string, DiagnosticErrorCategory>>> = {
  mysql: Object.fromEntries(MYSQL.flatMap(([errno, name, category]) => [[errno, category], [name, category]])),
  sqlserver: {
    '207': 'unknown_column', '4104': 'unknown_column', '208': 'unknown_table', '209': 'ambiguous_column',
    '102': 'syntax', '105': 'syntax', '156': 'syntax', '4145': 'syntax',
    '147': 'group_by', '130': 'group_by', '164': 'group_by', '8120': 'group_by', '8121': 'group_by', '8127': 'group_by',
    '206': 'type_mismatch', '241': 'type_mismatch', '245': 'type_mismatch', '402': 'type_mismatch', '8114': 'type_mismatch', '8117': 'type_mismatch',
    '229': 'permission', '230': 'permission', '916': 'permission', '4060': 'connection', '18456': 'connection',
    '1222': 'timeout', '701': 'resource_limit', '1105': 'resource_limit', '8623': 'resource_limit', '9002': 'resource_limit',
  },
  snowflake: {
    '000904': 'unknown_column', '002003': 'unknown_table', '002043': 'unknown_table', '002028': 'ambiguous_column',
    '001003': 'syntax', '000979': 'group_by', '001007': 'type_mismatch', '001044': 'type_mismatch',
    '100035': 'type_mismatch', '100038': 'type_mismatch', '100040': 'type_mismatch',
    '003001': 'permission', '000630': 'timeout', '000606': 'connection', '390100': 'connection', '390114': 'connection', '390144': 'connection',
  },
};

/** Databricks error classes (the part before the first dot). */
const DATABRICKS_CLASSES: Record<string, DiagnosticErrorCategory> = {
  UNRESOLVED_COLUMN: 'unknown_column', UNRESOLVED_FIELD: 'unknown_column', FIELD_NOT_FOUND: 'unknown_column',
  UNRESOLVED_USING_COLUMN_FOR_JOIN: 'unknown_column', UNRESOLVED_COLUMN_AMONG_FIELD_NAMES: 'unknown_column',
  TABLE_OR_VIEW_NOT_FOUND: 'unknown_table', SCHEMA_NOT_FOUND: 'unknown_table', CATALOG_NOT_FOUND: 'unknown_table', NO_SUCH_CATALOG_EXCEPTION: 'unknown_table',
  AMBIGUOUS_REFERENCE: 'ambiguous_column', AMBIGUOUS_COLUMN_OR_FIELD: 'ambiguous_column',
  PARSE_SYNTAX_ERROR: 'syntax', PARSE_EMPTY_STATEMENT: 'syntax', UNCLOSED_BRACKETED_COMMENT: 'syntax', INVALID_IDENTIFIER: 'syntax',
  DATATYPE_MISMATCH: 'type_mismatch', CAST_INVALID_INPUT: 'type_mismatch', CAST_OVERFLOW: 'type_mismatch', CANNOT_PARSE_TIMESTAMP: 'type_mismatch',
  INCOMPATIBLE_COLUMN_TYPE: 'type_mismatch', CONVERSION_INVALID_INPUT: 'type_mismatch',
  MISSING_AGGREGATION: 'group_by', MISSING_GROUP_BY: 'group_by', UNRESOLVED_ALL_IN_GROUP_BY: 'group_by', GROUP_BY_AGGREGATE: 'group_by', NESTED_AGGREGATE_FUNCTION: 'group_by',
  INSUFFICIENT_PERMISSIONS: 'permission', PERMISSION_DENIED: 'permission', INSUFFICIENT_PRIVILEGES: 'permission',
};
const DATABRICKS_SUBCLASSES = new Set(['WITH_SUGGESTION', 'WITHOUT_SUGGESTION', 'BINARY_OP_DIFF_TYPES', 'BINARY_OP_WRONG_TYPE', 'UNEXPECTED_INPUT_TYPE', 'DATA_DIFF_TYPES']);

/** Socket error codes of Node: a category only, never shown as an engine code. */
const NODE_CODES: Record<string, DiagnosticErrorCategory> = {
  ECONNREFUSED: 'connection', ECONNRESET: 'connection', ECONNABORTED: 'connection', ENOTFOUND: 'connection', EAI_AGAIN: 'connection',
  EPIPE: 'connection', EHOSTUNREACH: 'connection', ENETUNREACH: 'connection', ETIMEDOUT: 'timeout', ETIMEOUT: 'timeout', ESOCKET: 'connection',
};

const own = <T>(table: Record<string, T>, key: string): T | undefined => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);
const SQLSTATE_SHAPE = /^(?=[0-9A-Z]*\d)[0-9A-Z]{5}$/;
const DATABRICKS_SHAPE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?:\.[A-Z][A-Z0-9_]*)?$/;

/** The code of an engine error, when it has the strict shape of one of the engine's codes. */
function engineCodeOf(engine: ErrorEngine | null, raw: unknown): { code: string; category: DiagnosticErrorCategory | null } | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const code = String(raw).trim();
  // Codes of this application and of Node have the shape of a Databricks class
  if (!code || code.length > 80 || code === 'READ_ONLY_VIOLATION' || code === 'UNFILLED_PLACEHOLDER' || code.startsWith('ERR_') || own(NODE_CODES, code)) return null;
  const sqlstate = () =>
    SQLSTATE_SHAPE.test(code) ? { code, category: own(SQLSTATE, code) ?? own(SQLSTATE, code.slice(0, 2)) ?? null } : null;
  const numeric = (value: string) => ({ code: value, category: own(NUMERIC_CODES[engine!] ?? {}, value) ?? null });
  switch (engine) {
    case 'postgresql':
      return sqlstate();
    case 'mysql':
      return /^(?:ER|CR)_[A-Z0-9_]{2,60}$/.test(code) || /^\d{4}$/.test(code) ? numeric(code) : null;
    case 'sqlserver':
      return /^\d{1,5}$/.test(code) ? numeric(code) : null;
    case 'snowflake':
      return /^\d{1,6}$/.test(code) ? numeric(code.padStart(6, '0')) : null;
    case 'databricks':
      if (DATABRICKS_SHAPE.test(code)) return { code, category: own(DATABRICKS_CLASSES, code.split('.')[0]) ?? null };
      return sqlstate();
    default:
      // DuckDB and model providers have no code of a known shape; no engine: the shape cannot be judged
      return null;
  }
}

/** A code printed at the very start of a message, and the message without it. Only codes this file lists. */
function leadingCode(engine: ErrorEngine | null, text: string): { engine: ErrorEngine; code: string; category: DiagnosticErrorCategory; rest: string } | null {
  const can = (e: ErrorEngine) => engine === null || engine === e;
  let m = /^\[([A-Z][A-Z0-9_]+)(?:\.([A-Z][A-Z0-9_]+))?\]\s*/.exec(text);
  if (m && can('databricks')) {
    const category = own(DATABRICKS_CLASSES, m[1]);
    if (category) {
      const code = m[2] && DATABRICKS_SUBCLASSES.has(m[2]) ? `${m[1]}.${m[2]}` : m[1];
      return { engine: 'databricks', code, category, rest: text.slice(m[0].length) };
    }
  }
  m = /^(ER_[A-Z0-9_]+): /.exec(text) ?? /^ERROR (\d{4}) \([0-9A-Z]{5}\)(?: at line \d+)?: /.exec(text);
  if (m && can('mysql')) {
    const category = own(NUMERIC_CODES.mysql!, m[1]);
    if (category) return { engine: 'mysql', code: m[1], category, rest: text.slice(m[0].length) };
  }
  m = /^Msg (\d{1,5}), Level \d+, State \d+[^\n:]*[\n:]\s*/.exec(text);
  if (m && can('sqlserver')) {
    const category = own(NUMERIC_CODES.sqlserver!, m[1]);
    if (category) return { engine: 'sqlserver', code: m[1], category, rest: text.slice(m[0].length) };
  }
  m = /^(\d{6}) \([0-9A-Z]{5}\): /.exec(text);
  if (m && can('snowflake')) {
    const category = own(NUMERIC_CODES.snowflake!, m[1]);
    if (category) return { engine: 'snowflake', code: m[1], category, rest: text.slice(m[0].length) };
  }
  return null;
}

/** What our own code and the drivers put before the engine's message. Each is a fixed text. */
const PREFIXES: RegExp[] = [
  /^SQL Error: /,
  /^The warehouse dry run failed: /,
  /^The query is not read-only: /,
  /^the query failed its checks twice: /,
  /^the combine statement failed validation twice: /,
  /^the combine (?:statement|step) failed: /,
  /^SQL (?:compilation|execution|access control) error:\s*/,
  /^(?:error|ERROR|Error):\s+/,
  /^error line \d+ at position \d+\s*/,
];

/**
 * Classifies one error message. `engine` null means it is not known: the
 * patterns of every SQL engine are tried. `driverCode` is the code the driver
 * set on its error object.
 */
export function classifyError(
  engine: ErrorEngine | null,
  message: string | null | undefined,
  driverCode?: string | number | null,
  names: ModelNames = NO_MODEL_NAMES,
): DiagnosticErrorInfo {
  try {
    let text = typeof message === 'string' ? message.slice(0, MAX_MESSAGE_CHARS).trimStart() : '';
    let leading: ReturnType<typeof leadingCode> = null;
    for (let changed = true; changed; ) {
      changed = false;
      for (const prefix of PREFIXES) {
        const m = prefix.exec(text);
        if (m) {
          text = text.slice(m[0].length);
          changed = true;
        }
      }
      if (!leading) {
        leading = leadingCode(engine, text);
        if (leading) {
          text = leading.rest;
          changed = true;
        }
      }
    }

    const from = engine ?? leading?.engine ?? null;
    const others = from === 'llm' ? [] : SQL_ENGINES.filter((e) => e !== from);
    const patterns = [
      ...OWN_PATTERNS,
      ...(from ? ENGINE_PATTERNS[from] : []),
      ...NETWORK_PATTERNS,
      ...others.flatMap((e) => ENGINE_PATTERNS[e]),
    ];
    let category: DiagnosticErrorCategory | null = null;
    const identifiers: string[] = [];
    for (const pattern of patterns) {
      const m = pattern.re.exec(text);
      if (!m) continue;
      category = pattern.category;
      (pattern.names ?? []).forEach((kind, i) => {
        const group = m[i + 1];
        if (!group || group.length > MAX_IDENTIFIER_CHARS * MAX_ERROR_IDENTIFIERS) return;
        // Our column check lists several quoted names; an engine prints one
        const raws = /^"[^"\n]*"(?:, "[^"\n]*")+$/.test(group) ? group.split(', ') : [group];
        for (const raw of raws) {
          for (const name of resolveName(raw, kind, names)) if (!identifiers.includes(name)) identifiers.push(name);
        }
      });
      break;
    }

    const driver = engineCodeOf(from, driverCode);
    const nodeCategory = typeof driverCode === 'string' ? own(NODE_CODES, driverCode) : undefined;
    return {
      category: category ?? driver?.category ?? leading?.category ?? nodeCategory ?? 'other',
      engineCode: driver?.code ?? leading?.code ?? null,
      identifiers: identifiers.slice(0, MAX_ERROR_IDENTIFIERS),
    };
  } catch {
    return { category: 'other', engineCode: null, identifiers: [] };
  }
}

/** As `classifyError`, but null for a text that is not a recognised error (a violation or a reason can be another sentence). */
export function classifyIfRecognised(engine: ErrorEngine | null, message: string | null, names?: ModelNames): DiagnosticErrorInfo | null {
  if (!message) return null;
  const info = classifyError(engine, message, null, names);
  return info.category === 'other' && info.engineCode === null ? null : info;
}

const CATEGORY_SET: ReadonlySet<string> = new Set(DIAGNOSTIC_ERROR_CATEGORIES);

/** True for a text with the strict shape of a code of one of the engines. */
export function isEngineCode(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 80 &&
    (SQLSTATE_SHAPE.test(value) || /^\d{1,6}$/.test(value) || /^(?:ER|CR)_[A-Z0-9_]{2,60}$/.test(value) || DATABRICKS_SHAPE.test(value))
  );
}

/**
 * A stored or bundled `ErrorInfo`, field by field: a known category, a code of
 * the strict shape and short names. Null for anything else.
 */
export function copyErrorInfo(value: unknown): DiagnosticErrorInfo | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.category !== 'string' || !CATEGORY_SET.has(v.category)) return null;
  return {
    category: v.category as DiagnosticErrorCategory,
    engineCode: isEngineCode(v.engineCode) ? v.engineCode : null,
    identifiers: (Array.isArray(v.identifiers) ? v.identifiers : [])
      .filter((n): n is string => typeof n === 'string' && n.length > 0 && n.length <= MAX_IDENTIFIER_CHARS)
      .slice(0, MAX_ERROR_IDENTIFIERS),
  };
}
