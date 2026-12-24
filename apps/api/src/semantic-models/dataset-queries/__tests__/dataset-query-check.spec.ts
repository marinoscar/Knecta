/**
 * #670: the pure parts of the check of a query dataset: what an inspection
 * means, fields and key against the result, the key statements, the fragment
 * built from a result, and when two queries are the same.
 */
import { knectaValue, readKnectaExtension } from '../../agent/osi/knecta-extensions';
import { sameDatasetQuery } from '../../elements/candidate-fragment';
import { typed } from '../../elements/__tests__/authoring-fixtures';
import { normalizedDatasetQuery } from '../../sources/dataset-query';
import {
  DatasetQueryInspection,
  QUERY_REASON,
  checkOfInspection,
  compareFieldsWithResult,
  datasetFromQuery,
  fieldsWithoutColumn,
  keyStatements,
  primaryKeyColumns,
  resultColumn,
} from '../dataset-query-check';

const COLUMNS = [
  { name: 'customer_id', dataType: 'integer' },
  { name: 'Email', dataType: 'character varying' },
  { name: 'spent', dataType: 'numeric' },
];

const inspection = (checks: [string, string, string?][], status = 'failed'): DatasetQueryInspection =>
  ({
    status,
    checks: checks.map(([name, outcome, code]) => ({ name, outcome, ...(code ? { code } : {}) })),
    problems: [],
    columns: [],
    sourceKey: 'shop',
    readOnlySession: 'in_place',
  }) as unknown as DatasetQueryInspection;

describe('checkOfInspection', () => {
  it('names the first step that failed', () => {
    expect(checkOfInspection(inspection([['read_only', 'failed']], 'blocked'))).toMatchObject({ status: 'failed', reasonCode: QUERY_REASON.notReadOnly });
    expect(checkOfInspection(inspection([['read_only', 'passed'], ['tables_exist', 'failed']]))).toMatchObject({ status: 'failed', reasonCode: QUERY_REASON.tableNotFound });
    expect(checkOfInspection(inspection([['read_only', 'passed'], ['tables_exist', 'passed'], ['runs', 'failed']]))).toMatchObject({ reasonCode: QUERY_REASON.fails });
    expect(checkOfInspection(inspection([['read_only', 'passed'], ['tables_exist', 'passed'], ['runs', 'passed'], ['column_names', 'failed']]))).toMatchObject({
      status: 'failed',
      reasonCode: QUERY_REASON.fails,
    });
  });

  it('is inconclusive, never passed, for a step that could not run, and null only when every step passed', () => {
    const open = checkOfInspection(inspection([['read_only', 'passed'], ['tables_exist', 'inconclusive', 'catalog_unavailable']], 'inconclusive'));
    expect(open).toMatchObject({ status: 'inconclusive', reasonCode: 'catalog_unavailable' });
    expect(checkOfInspection(inspection([['read_only', 'passed'], ['tables_exist', 'passed'], ['runs', 'not_run']], 'inconclusive'))?.status).toBe('inconclusive');
    const passed = inspection([['read_only', 'passed'], ['tables_exist', 'passed'], ['runs', 'passed'], ['column_names', 'passed']], 'passed');
    expect(checkOfInspection(passed)).toBeNull();
  });
});

describe('fields and key against the result of a query', () => {
  const dataset = (fields: unknown[], primary_key: string[] = ['customer_id']) => ({ name: 'q', source: 'SELECT 1', primary_key, fields });

  it('finds a field whose column the result lacks, by the column of its expression', () => {
    const renamed = { ...typed('email_address', 'text'), expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'email' }] } };
    const found = compareFieldsWithResult(dataset([typed('customer_id', 'integer'), renamed, typed('city', 'text')]), COLUMNS);
    expect(found).toMatchObject({ fields: 3, computedFields: 0, missingColumns: ['city'], mismatched: [] });
    expect(fieldsWithoutColumn(dataset([typed('customer_id'), typed('city'), typed('zip')]), COLUMNS)).toEqual(['city', 'zip']);
    expect(resultColumn(COLUMNS, 'EMAIL')?.name).toBe('Email');
  });

  it('finds a type that does not fit, and lets a type that fits, an unknown type and a computed field through', () => {
    const computed = { ...typed('ratio', 'numeric'), expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'spent / NULLIF(customer_id, 0)' }] } };
    const found = compareFieldsWithResult(dataset([typed('customer_id', 'date'), typed('spent', 'numeric'), computed]), COLUMNS);
    expect(found.computedFields).toBe(1);
    expect(found.mismatched).toEqual([{ field: 'customer_id', column: 'customer_id', expected: 'date', actual: 'integer' }]);
    const unknown = compareFieldsWithResult(dataset([typed('customer_id', 'date')]), [{ name: 'customer_id', dataType: 'unknown' }]);
    expect(unknown.mismatched).toEqual([]);
  });

  it('reads the key as columns of the result', () => {
    const fields = [typed('customer_id', 'integer'), { ...typed('mail', 'text'), expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'email' }] } }];
    expect(primaryKeyColumns(dataset(fields, ['customer_id', 'mail']), COLUMNS)).toEqual({ fields: ['customer_id', 'mail'], columns: ['customer_id', 'Email'], missing: [] });
    expect(primaryKeyColumns(dataset(fields, ['nope']), COLUMNS)).toMatchObject({ fields: ['nope'], missing: ['nope'] });
    expect(primaryKeyColumns(dataset(fields, []), COLUMNS).fields).toEqual([]);
  });

  it('writes two statements that read at most one row each, with the key quoted', () => {
    const s = keyStatements('(\nSELECT 1\n) AS "q"', ['customer_id', 'odd"name']);
    expect(s.duplicates).toBe('SELECT 1 AS n FROM (\nSELECT 1\n) AS "q" GROUP BY "customer_id", "odd""name" HAVING COUNT(*) > 1 LIMIT 1');
    expect(s.nulls).toBe('SELECT 1 AS n FROM (\nSELECT 1\n) AS "q" WHERE "customer_id" IS NULL OR "odd""name" IS NULL LIMIT 1');
  });
});

describe('datasetFromQuery', () => {
  it('builds one field per result column, the query as the source and the extension values', () => {
    const sql = 'SELECT customer_id, "Email", spent FROM public.customers';
    const built: any = datasetFromQuery({ name: 'spenders', sql, columns: COLUMNS, primaryKey: ['CUSTOMER_ID'], sourceKeys: ['shop'] });
    expect(built).toMatchObject({ name: 'spenders', source: sql, primary_key: ['customer_id'] });
    expect(built.fields.map((f: any) => [f.name, f.expression.dialects[0].expression, knectaValue(f, 'data_type')])).toEqual([
      ['customer_id', 'customer_id', 'integer'],
      ['Email', 'Email', 'character varying'],
      ['spent', 'spent', 'numeric'],
    ]);
    expect(readKnectaExtension(built)).toMatchObject({ source_kind: 'query', source_keys: ['shop'] });
  });
});

describe('the same query', () => {
  it('ignores comments, white space and a closing semicolon, and nothing else', () => {
    const a = "SELECT c.id FROM public.customers c WHERE c.region = 'North'";
    expect(normalizedDatasetQuery(`  -- mine\nSELECT c.id\n\tFROM public.customers c /* all */ WHERE c.region = 'North' ;\n`)).toBe(normalizedDatasetQuery(a));
    expect(normalizedDatasetQuery(a.replace('North', 'north'))).not.toBe(normalizedDatasetQuery(a));
    expect(normalizedDatasetQuery("SELECT '--x' AS a")).toContain("'--x'");
  });

  it('holds between two query datasets only: a query and a table over the same table are different sources', () => {
    const query = (sql: string) => datasetFromQuery({ name: 'q', sql, columns: COLUMNS, primaryKey: ['customer_id'], sourceKeys: ['shop'] });
    expect(sameDatasetQuery(query('SELECT 1 AS customer_id'), query('select 1 as customer_id'))).toBe(false);
    expect(sameDatasetQuery(query('SELECT 1 AS customer_id'), query('SELECT 1   AS customer_id -- x'))).toBe(true);
    expect(sameDatasetQuery(query('SELECT * FROM db.public.customers'), { name: 't', source: 'db.public.customers' })).toBe(false);
  });
});
