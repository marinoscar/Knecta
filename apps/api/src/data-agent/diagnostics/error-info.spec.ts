import {
  buildModelNames,
  classifyError,
  classifyIfRecognised,
  copyErrorInfo,
  DIAGNOSTIC_ERROR_CATEGORIES,
  errorEngineOf,
  MAX_ERROR_IDENTIFIERS,
  modelNamesOfDocument,
  type ErrorEngine,
} from './error-info';
import { copySqlErrors, MAX_SQL_ERRORS, SqlErrorLog } from './sql-error-log';

/** `Amount`, `Region`, `Active` are fields; a data value can equal one of them. */
const NAMES = buildModelNames([
  { name: 'Orders', source: 'shop.public.orders', fields: ['Amount', 'Region', 'Active', 'order total'] },
  { name: 'Customers', source: 'shop.public.customers', fields: ['Region', 'Customer_ID'] },
]);

type Row = [engine: ErrorEngine, message: string, code: string | number | null, category: string, engineCode: string | null, identifiers: string[]];

const ROWS: Row[] = [
  // PostgreSQL
  ['postgresql', 'column "amount" does not exist', '42703', 'unknown_column', '42703', ['Amount']],
  ['postgresql', 'column o.amount does not exist', '42703', 'unknown_column', '42703', ['Amount']],
  ['postgresql', 'column "zz_secret" does not exist', '42703', 'unknown_column', '42703', []],
  ['postgresql', 'relation "public.orders" does not exist', '42P01', 'unknown_table', '42P01', ['Orders']],
  ['postgresql', 'missing FROM-clause entry for table "customers"', '42P01', 'unknown_table', '42P01', ['Customers']],
  ['postgresql', 'column reference "region" is ambiguous', '42702', 'ambiguous_column', '42702', ['Region']],
  ['postgresql', 'syntax error at or near "amount"', '42601', 'syntax', '42601', []],
  ['postgresql', 'column "orders.region" must appear in the GROUP BY clause or be used in an aggregate function', '42803', 'group_by', '42803', ['Region', 'Orders']],
  ['postgresql', 'operator does not exist: text = integer', '42883', 'type_mismatch', '42883', []],
  ['postgresql', 'function foo(integer) does not exist', '42883', 'other', '42883', []],
  ['postgresql', 'permission denied for table orders', '42501', 'permission', '42501', ['Orders']],
  ['postgresql', 'canceling statement due to statement timeout', '57014', 'timeout', '57014', []],
  ['postgresql', 'password authentication failed for user "amount"', '28P01', 'connection', '28P01', []],
  ['postgresql', 'could not write to file "base/x": No space left on device', '53100', 'resource_limit', '53100', []],
  ['postgresql', 'cannot execute INSERT in a read-only transaction', '25006', 'read_only', '25006', []],
  // MySQL
  ['mysql', "Unknown column 'o.amount' in 'field list'", 'ER_BAD_FIELD_ERROR', 'unknown_column', 'ER_BAD_FIELD_ERROR', ['Amount']],
  ['mysql', "ERROR 1146 (42S02): Table 'shop.orders' doesn't exist", null, 'unknown_table', '1146', ['Orders']],
  ['mysql', "Column 'region' in where clause is ambiguous", 1052, 'ambiguous_column', '1052', ['Region']],
  ['mysql', "You have an error in your SQL syntax; check the manual ... near 'amount' at line 1", 1064, 'syntax', '1064', []],
  ['mysql', "Expression #1 of SELECT list is not in GROUP BY clause and contains nonaggregated column 'shop.o.region' which is not functionally dependent", 1055, 'group_by', '1055', ['Region']],
  ['mysql', "SELECT command denied to user 'amount'@'region' for table 'orders'", 1142, 'permission', '1142', ['Orders']],
  ['mysql', 'Query execution was interrupted, maximum statement execution time exceeded', 3024, 'timeout', '3024', []],
  ['mysql', 'Too many connections', 'ER_CON_COUNT_ERROR', 'resource_limit', 'ER_CON_COUNT_ERROR', []],
  // SQL Server
  ['sqlserver', "Invalid column name 'AMOUNT'.", 207, 'unknown_column', '207', ['Amount']],
  ['sqlserver', "Msg 208, Level 16, State 1, Line 1\nInvalid object name 'dbo.orders'.", null, 'unknown_table', '208', ['Orders']],
  ['sqlserver', "Ambiguous column name 'region'.", 209, 'ambiguous_column', '209', ['Region']],
  ['sqlserver', "Incorrect syntax near 'amount'.", 102, 'syntax', '102', []],
  ['sqlserver', "Column 'orders.region' is invalid in the select list because it is not contained in either an aggregate function or the GROUP BY clause.", 8120, 'group_by', '8120', ['Region', 'Orders']],
  ['sqlserver', "The SELECT permission was denied on the object 'orders', database 'shop', schema 'dbo'.", 229, 'permission', '229', ['Orders']],
  ['sqlserver', 'Timeout: Request failed to complete in 15000ms', 'ETIMEOUT', 'timeout', null, []],
  // Snowflake
  ['snowflake', "SQL compilation error: error line 1 at position 7\ninvalid identifier 'O.AMOUNT'", '000904', 'unknown_column', '000904', ['Amount']],
  ['snowflake', "002003 (42S02): SQL compilation error:\nObject 'SHOP.PUBLIC.ORDERS' does not exist or not authorized.", null, 'unknown_table', '002003', ['shop.public.orders']],
  ['snowflake', "SQL compilation error:\nambiguous column name 'REGION'", 2028, 'ambiguous_column', '002028', ['Region']],
  ['snowflake', "SQL compilation error:\nsyntax error line 1 at position 3 unexpected 'amount'.", 1003, 'syntax', '001003', []],
  ['snowflake', "SQL compilation error:\n[ORDERS.REGION] is not a valid group by expression", 979, 'group_by', '000979', ['Region', 'Orders']],
  ['snowflake', "SQL access control error:\nInsufficient privileges to operate on table 'ORDERS'", 3001, 'permission', '003001', ['Orders']],
  ['snowflake', 'Statement reached its statement or warehouse timeout of 30 second(s) and was canceled.', 630, 'timeout', '000630', []],
  // Databricks
  ['databricks', '[UNRESOLVED_COLUMN.WITH_SUGGESTION] A column, variable, or function parameter with name `o`.`amount` cannot be resolved. Did you mean one of the following? [`region`]. SQLSTATE: 42703', null, 'unknown_column', 'UNRESOLVED_COLUMN.WITH_SUGGESTION', ['Amount']],
  ['databricks', '[TABLE_OR_VIEW_NOT_FOUND] The table or view `shop`.`public`.`orders` cannot be found.', null, 'unknown_table', 'TABLE_OR_VIEW_NOT_FOUND', ['shop.public.orders']],
  ['databricks', '[AMBIGUOUS_REFERENCE] Reference `region` is ambiguous, could be: [`o`.`region`].', null, 'ambiguous_column', 'AMBIGUOUS_REFERENCE', ['Region']],
  ['databricks', "[PARSE_SYNTAX_ERROR] Syntax error at or near 'amount'.", null, 'syntax', 'PARSE_SYNTAX_ERROR', []],
  ['databricks', '[MISSING_AGGREGATION] The non-aggregating expression "region" is based on columns which are not participating in the GROUP BY clause.', null, 'group_by', 'MISSING_AGGREGATION', ['Region']],
  ['databricks', '[INSUFFICIENT_PERMISSIONS] Insufficient privileges: User does not have SELECT on table', null, 'permission', 'INSUFFICIENT_PERMISSIONS', []],
  // DuckDB (data lake): no code
  ['duckdb', 'Binder Error: Referenced column "amount" not found in FROM clause!\nCandidate bindings: "region"', 'DUCKDB_NODEJS_ERROR', 'unknown_column', null, ['Amount']],
  ['duckdb', 'Catalog Error: Table with name orders does not exist!\nDid you mean "customers"?', null, 'unknown_table', null, ['Orders']],
  ['duckdb', 'Binder Error: Ambiguous reference to column name "region" (use: "a.region" or "b.region")', null, 'ambiguous_column', null, ['Region']],
  ['duckdb', 'Parser Error: syntax error at or near "amount"', null, 'syntax', null, []],
  ['duckdb', 'Binder Error: column "region" must appear in the GROUP BY clause or must be part of an aggregate function.', null, 'group_by', null, ['Region']],
  ['duckdb', 'Out of Memory Error: failed to allocate data of size 16.0 MiB', null, 'resource_limit', null, []],
  ['duckdb', 'HTTP Error: Unable to connect to URL "https://x": 403 (Forbidden)', null, 'connection', null, []],
];

describe('classifyError (DIAG2.2, #544)', () => {
  it.each(ROWS)('%s: %s', (engine, message, code, category, engineCode, identifiers) => {
    expect(classifyError(engine, message, code, NAMES)).toEqual({ category, engineCode, identifiers });
  });

  it.each(ROWS)('gives the same category and names without a code and through our own prefix: %s: %s', (engine, message, code, category, _c, identifiers) => {
    if (code === null) return;
    expect(classifyError(engine, `SQL Error: ${message}`, null, NAMES)).toMatchObject({ category, identifiers });
  });

  // A value that equals a name of the model: the type error says nothing about the field
  it.each<[ErrorEngine, string]>([
    ['postgresql', 'invalid input syntax for type integer: "amount"'],
    ['postgresql', 'invalid input value for enum status: "active"'],
    ['postgresql', 'date/time field value out of range: "region"'],
    ['mysql', "Truncated incorrect DOUBLE value: 'amount'"],
    ['mysql', "Incorrect integer value: 'amount' for column 'x' at row 1"],
    ['sqlserver', "Conversion failed when converting the varchar value 'amount' to data type int."],
    ['snowflake', "Numeric value 'amount' is not recognized"],
    ['databricks', '[CAST_INVALID_INPUT] The value \'amount\' of the type "STRING" cannot be cast to "INT" because it is malformed.'],
    ['duckdb', "Conversion Error: Could not convert string 'amount' to INT32"],
  ])('takes no name from a value position: %s: %s', (engine, message) => {
    expect(classifyError(engine, message, null, NAMES)).toMatchObject({ category: 'type_mismatch', identifiers: [] });
  });

  it('is not steered by an error text quoted inside a value', () => {
    const info = classifyError('postgresql', 'invalid input syntax for type integer: "column "amount" does not exist"', null, NAMES);
    expect(info).toEqual({ category: 'type_mismatch', engineCode: null, identifiers: [] });
    expect(classifyError('duckdb', 'Strange Error: column "amount" does not exist', null, NAMES)).toEqual({ category: 'other', engineCode: null, identifiers: [] });
  });

  it.each([
    ['read-only: statement type not allowed (DELETE)', 'read_only'],
    ['The query is not read-only: read-only: statement type not allowed (multiple statements)', 'read_only'],
    ['the statement calls read_csv(), which a combine statement may not use', 'read_only'],
    ['join_check_failed: Step 1: relationships "orders_customers" are not in the step\'s join tree', 'undeclared_join'],
    ['Relationship "a_b" is not declared in the ontology.', 'undeclared_join'],
    ['the combine statement failed validation twice: the statement reads secrets; a combine statement may read only finding_sq1', 'unknown_table'],
    ['Timed out waiting for a warehouse session (limit 4 per connection)', 'timeout'],
    ['The model did not reply within 120 s while writing the query.', 'timeout'],
    ['The model did not finish its reply within 300 s while writing the query.', 'timeout'],
    ['The model stopped making progress while writing the query: its reply went on with blank text only.', 'timeout'],
    ['connect ECONNREFUSED 10.0.0.1:5432', 'connection'],
    ['connect ETIMEDOUT 10.0.0.1:5432', 'timeout'],
    ['Connection timed out', 'timeout'],
    ['something nobody has seen', 'other'],
    ['', 'other'],
  ])('our own and network texts, engine unknown: %s', (message, category) => {
    expect(classifyError(null, message, null, NAMES)).toEqual({ category, engineCode: null, identifiers: [] });
  });

  it('lists every column our own column check names, as the model spells them', () => {
    const text = 'Columns "AMOUNT", "nope", "region" are not in the schemas of the datasets used (Orders).';
    expect(classifyError(null, text, null, NAMES)).toEqual({ category: 'unknown_column', engineCode: null, identifiers: ['Amount', 'Region'] });
  });

  it('classifies a model call error without the SQL patterns', () => {
    expect(classifyError('llm', '429 Rate limit reached').category).toBe('resource_limit');
    expect(classifyError('llm', 'Request timed out.').category).toBe('timeout');
    expect(classifyError('llm', '503 overloaded').category).toBe('connection');
    expect(classifyError('llm', 'column "amount" does not exist', null, NAMES)).toEqual({ category: 'other', engineCode: null, identifiers: [] });
  });

  it('uses the code when the text is not known, and refuses a code of another shape', () => {
    expect(classifyError('postgresql', 'texto desconocido', '42P01')).toMatchObject({ category: 'unknown_table', engineCode: '42P01' });
    expect(classifyError('postgresql', 'x', 'READ_ONLY_VIOLATION').engineCode).toBeNull();
    expect(classifyError('databricks', 'x', 'READ_ONLY_VIOLATION').engineCode).toBeNull();
    expect(classifyError('mysql', 'x', 'secret value').engineCode).toBeNull();
    expect(classifyError('snowflake', 'x', '1234567').engineCode).toBeNull();
    expect(classifyError('postgresql', 'x', 'ECONNRESET')).toEqual({ category: 'connection', engineCode: null, identifiers: [] });
    // A bracket or a number at the start of a text is a code only when it is a listed one
    expect(classifyError('databricks', '[SECRET_VALUE] x').engineCode).toBeNull();
    expect(classifyError('snowflake', '555123 (42S02): x').engineCode).toBeNull();
  });

  it('gives no name without a model, at most 10 with one, and never throws', () => {
    expect(classifyError('postgresql', 'column "amount" does not exist').identifiers).toEqual([]);
    const many = Array.from({ length: 15 }, (_, i) => `f${i}`);
    const text = `Columns ${many.map((n) => `"${n}"`).join(', ')} are not in the schemas of the datasets used (x)`;
    expect(classifyError(null, text, null, buildModelNames([{ name: 'x', fields: many }])).identifiers).toHaveLength(MAX_ERROR_IDENTIFIERS);
    for (const bad of [null, undefined, 5, {}, '"'.repeat(5000), '['.repeat(5000)]) {
      expect(classifyError('postgresql', bad as any, {} as any, null as any).category).toBe('other');
    }
  });

  it('is fast on long hostile texts', () => {
    const started = Date.now();
    for (const text of ['column ' + 'a.'.repeat(50_000), 'Datasets ' + 'x '.repeat(50_000), 'Cannot resolve "' + 'due '.repeat(50_000), '"'.repeat(100_000)]) {
      for (const e of [null, 'postgresql', 'databricks', 'duckdb'] as const) classifyError(e, text, null, NAMES);
    }
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('helpers', () => {
  it('maps connection types to engines', () => {
    expect(errorEngineOf('s3')).toBe('duckdb');
    expect(errorEngineOf('azure_blob')).toBe('duckdb');
    expect(errorEngineOf('snowflake')).toBe('snowflake');
    expect(errorEngineOf('oracle')).toBeNull();
  });

  it('reads the names of a stored semantic model, and none from another shape', () => {
    const doc = { semantic_model: [{ datasets: [{ name: 'Orders', source: 'public.orders', fields: [{ name: 'Amount' }, {}] }, null] }] };
    expect(classifyError('postgresql', 'column "amount" does not exist', null, modelNamesOfDocument(doc)).identifiers).toEqual(['Amount']);
    for (const bad of [null, undefined, [], 'x', { semantic_model: {} }, { semantic_model: [{ datasets: 'x' }] }]) {
      expect(modelNamesOfDocument(bad).columns.size).toBe(0);
    }
  });

  it('classifyIfRecognised is null for a sentence that is no known error', () => {
    expect(classifyIfRecognised('postgresql', 'the question needs two steps')).toBeNull();
    expect(classifyIfRecognised('postgresql', 'column "x" does not exist')).toMatchObject({ category: 'unknown_column' });
  });

  it('copyErrorInfo keeps known categories, strict codes and short names only', () => {
    expect(copyErrorInfo({ category: 'syntax', engineCode: 'a secret', identifiers: ['a', 5, 'x'.repeat(400)], extra: 'secret' })).toEqual({
      category: 'syntax',
      engineCode: null,
      identifiers: ['a'],
    });
    for (const bad of [null, 'x', [], {}, { category: 'secret' }]) expect(copyErrorInfo(bad)).toBeNull();
    expect(DIAGNOSTIC_ERROR_CATEGORIES).toContain('other');
  });

  it('the run log never throws, is capped, and its copy drops anything unknown', () => {
    const log = new SqlErrorLog();
    expect(() => log.record({ kind: 'answer', engine: 'postgresql', datasets: 5 as any }, [{ attempt: 'final', stage: 'execute', message: 'x' }])).not.toThrow();
    for (let i = 0; i < MAX_SQL_ERRORS + 20; i++) log.record({ kind: 'answer', engine: 'mysql', stepId: 1 }, [{ attempt: 'final', stage: 'execute', message: 'x' }]);
    expect(log.list()).toHaveLength(MAX_SQL_ERRORS);
    const [good] = log.list();
    expect(copySqlErrors([good, { ...good, kind: 'secret' }, null, 'x', { ...good, queryId: 'a secret', extra: 'secret' }])).toEqual([good, good]);
    expect(copySqlErrors('x')).toEqual([]);
  });
});
