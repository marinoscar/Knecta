/**
 * The check of a query dataset (#670, docs/research/datasets-from-a-query.md
 * sections 8.3 and 8.4): its shapes, its reason codes and the pure parts of
 * its work. No I/O, no logging.
 *
 * Nothing here decides whether a query is read-only (`sources/dataset-query.ts`
 * does) or writes the relation of a dataset (`datasetRelationSql` does): the
 * key statements take the relation as text. Evidence holds names, types,
 * counts, codes and positions: never the query, a value or what the database
 * said.
 */
import type { ColumnInfo } from '../../connections/drivers/driver.interface';
import type { SqlDialect } from '../../common/sql/sql-analysis';
import { columnKind } from '../../discovery/table-profile-sql';
import { buildDataset } from '../agent/describe/describe-output';
import { knectaValue, moveKnectaDataToExtensions } from '../agent/osi/knecta-extensions';
import type { OSIDataset } from '../agent/osi/types';
import { injectFieldDataTypes } from '../agent/utils/inject-field-data-types';
import { classifyTypeChange } from '../catalog/type-compatibility';
import { sourceColumnOf, sourceColumnsOf } from '../elements/source-columns';
import { quoteColumn } from '../sources/dataset-relation-session';
import { setDatasetQuery } from '../sources/dataset-source';
import type { DatasetQueryTestCheck, DatasetQueryTestProblem, DatasetQueryTestStatus } from './dataset-query-test';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const lc = (s: string) => s.trim().toLowerCase();

/** Why the check of a query dataset failed (section 8.4), and why a create or replace is refused. */
export const QUERY_REASON = {
  notReadOnly: 'QUERY_NOT_READ_ONLY',
  tableNotFound: 'QUERY_TABLE_NOT_FOUND',
  fails: 'QUERY_FAILS',
  columnMissing: 'QUERY_COLUMN_MISSING',
  typeMismatch: 'QUERY_TYPE_MISMATCH',
  keyNotUnique: 'KEY_NOT_UNIQUE',
  keyHasNulls: 'KEY_HAS_NULLS',
  primaryKeyRequired: 'PRIMARY_KEY_REQUIRED',
} as const;

/** The result of the check of a dataset, in the shape the element check gives every kind. */
export interface QueryDatasetCheck {
  status: 'passed' | 'failed' | 'inconclusive';
  reasonCode: string | null;
  /** Names, types, counts, codes and positions: never a value or the query. */
  evidence: Obj;
}

/** A column of the query's result. */
export interface QueryResultColumn {
  name: string;
  /** `unknown` when the engine tells no types. */
  dataType: string;
}

/** What the rules, the catalog and a zero-row run say about a query: no row was read. */
export interface DatasetQueryInspection {
  status: DatasetQueryTestStatus;
  checks: DatasetQueryTestCheck[];
  problems: DatasetQueryTestProblem[];
  columns: QueryResultColumn[];
  /** The source the query runs on. */
  sourceKey: string;
  /** Every source the query reads: one, or those of a query over several sources (#676). */
  sourceKeys: string[];
  readOnlySession: 'in_place' | 'not_offered' | 'not_checked';
}

/** A problem as evidence: its code, place and names. */
const evidenceOf = (problems: readonly DatasetQueryTestProblem[]) =>
  problems.slice(0, 20).map(({ code, line, column, table, columnName, engineCode }) => ({
    code,
    ...(line !== undefined ? { line } : {}),
    ...(column !== undefined ? { column } : {}),
    ...(table !== undefined ? { table } : {}),
    ...(columnName !== undefined ? { columnName } : {}),
    ...(engineCode !== undefined ? { engineCode } : {}),
  }));

/**
 * What an inspection that did not pass means for the check; null when every
 * step passed. A step that could not run is `inconclusive`, never a pass.
 */
export function checkOfInspection(inspection: DatasetQueryInspection): QueryDatasetCheck | null {
  const of = (name: DatasetQueryTestCheck['name']) => inspection.checks.find((c) => c.name === name);
  const evidence = { problems: evidenceOf(inspection.problems) };
  if (of('read_only')?.outcome === 'failed') return { status: 'failed', reasonCode: QUERY_REASON.notReadOnly, evidence };
  if (of('tables_exist')?.outcome === 'failed') return { status: 'failed', reasonCode: QUERY_REASON.tableNotFound, evidence };
  if (of('runs')?.outcome === 'failed' || of('column_names')?.outcome === 'failed') {
    return { status: 'failed', reasonCode: QUERY_REASON.fails, evidence };
  }
  if (inspection.status === 'passed') return null;
  const open = inspection.checks.find((c) => c.outcome === 'inconclusive') ?? inspection.checks.find((c) => c.outcome !== 'passed');
  return { status: 'inconclusive', reasonCode: open?.code ?? 'not_run', evidence: { step: open?.name ?? null } };
}

export interface FieldColumnFindings {
  fields: number;
  computedFields: number;
  /** Columns of plain fields that the result lacks. */
  missingColumns: string[];
  /** Fields whose stored type does not fit the type of their column in the result. */
  mismatched: { field: string; column: string; expected: string; actual: string }[];
}

/** The result column a name means: as written, else without letter case. */
export function resultColumn<T extends { name: string }>(columns: readonly T[], name: string): T | undefined {
  return columns.find((c) => c.name === name) ?? columns.find((c) => lc(c.name) === lc(name));
}

/**
 * Every plain field against the result of the query: its column is there, and
 * the type the field states fits the column's. A computed field has no column
 * to look for; a type nobody stated, or the engine does not tell, is not
 * compared.
 */
export function compareFieldsWithResult(dataset: unknown, columns: readonly QueryResultColumn[]): FieldColumnFindings {
  const fields = objects(isObj(dataset) ? dataset.fields : []);
  const out: FieldColumnFindings = { fields: fields.length, computedFields: 0, missingColumns: [], mismatched: [] };
  for (const field of fields) {
    const column = sourceColumnOf(field);
    if (column === null) {
      out.computedFields += 1;
      continue;
    }
    const found = resultColumn(columns, column);
    if (!found) {
      if (!out.missingColumns.some((c) => lc(c) === lc(column))) out.missingColumns.push(column);
      continue;
    }
    const stated = knectaValue(field, 'data_type');
    if (typeof stated !== 'string' || stated.trim() === '' || found.dataType === 'unknown') continue;
    if (classifyTypeChange(stated, found.dataType) === 'breaking') {
      out.mismatched.push({ field: String(field.name), column: found.name, expected: stated, actual: found.dataType });
    }
  }
  return out;
}

/** The fields of a dataset whose plain column the result lacks, by field name. */
export function fieldsWithoutColumn(dataset: unknown, columns: readonly QueryResultColumn[]): string[] {
  return objects(isObj(dataset) ? dataset.fields : [])
    .filter((f) => typeof f.name === 'string')
    .filter((f) => {
      const column = sourceColumnOf(f);
      return column !== null && !resultColumn(columns, column);
    })
    .map((f) => f.name as string);
}

/** The result columns of the primary key: the columns behind its field names. `missing` when one is not in the result. */
export function primaryKeyColumns(
  dataset: unknown,
  columns: readonly QueryResultColumn[],
): { fields: string[]; columns: string[]; missing: string[] } {
  const fields = isObj(dataset) && Array.isArray(dataset.primary_key) ? dataset.primary_key.filter((k): k is string => typeof k === 'string' && k.trim() !== '') : [];
  const names = sourceColumnsOf(isObj(dataset) ? (dataset as unknown as OSIDataset) : undefined, fields);
  const found = names.map((name) => resultColumn(columns, name));
  return {
    fields,
    columns: found.filter((c): c is QueryResultColumn => c !== undefined).map((c) => c.name),
    missing: names.filter((_, i) => found[i] === undefined),
  };
}

/**
 * The two statements that prove a primary key over the relation of a dataset
 * (`datasetRelationSql`, alias included): one row when two rows share a key,
 * one row when a key column holds a null. Each reads at most one row.
 */
export function keyStatements(relation: string, keyColumns: readonly string[], dialect?: SqlDialect): { duplicates: string; nulls: string } {
  const key = keyColumns.map((name) => quoteColumn(name, dialect));
  return {
    duplicates: `SELECT 1 AS n FROM ${relation} GROUP BY ${key.join(', ')} HAVING COUNT(*) > 1 LIMIT 1`,
    nulls: `SELECT 1 AS n FROM ${relation} WHERE ${key.map((k) => `${k} IS NULL`).join(' OR ')} LIMIT 1`,
  };
}

/**
 * The Ossie 0.1.1 fragment of a query dataset: one field per result column
 * (its name, its data type, the column as its expression), the query as the
 * `source`, and the extension values that say it is a query and which source
 * it reads. Built like the dataset of a table, in the shape a model is stored in.
 */
export function datasetFromQuery(input: {
  name: string;
  sql: string;
  columns: readonly QueryResultColumn[];
  primaryKey: readonly string[];
  /** The source the query reads; several for a query run in DuckDB (#676). */
  sourceKeys: readonly string[];
}): OSIDataset {
  const key = new Set(input.primaryKey.map(lc));
  const { dataset } = buildDataset(
    {
      name: input.name,
      // Only the shape `buildDataset` wants: the source is replaced by the query below
      schema: 'query',
      table: `query.${input.name}`,
      comment: null,
      declaredUniqueKeys: [],
      uniqueKeyCandidates: [],
      columns: input.columns.map((c) => ({
        name: c.name,
        kind: columnKind(c.dataType),
        isPrimaryKey: key.has(lc(c.name)),
        comment: null,
        dateFormat: null,
        allEmpty: null,
      })),
    },
    '',
  );
  const typed = input.columns.filter((c) => c.dataType !== 'unknown');
  injectFieldDataTypes(
    dataset,
    typed.map((c): ColumnInfo => ({ name: c.name, dataType: c.dataType, nativeType: c.dataType, isNullable: true, isPrimaryKey: key.has(lc(c.name)) })),
  );
  // The 0.1.1 schema has no place for the data types and the dataset label but the extension
  moveKnectaDataToExtensions({ semantic_model: [{ datasets: [dataset] }] });
  setDatasetQuery(dataset, input.sql, [...input.sourceKeys]);
  return dataset;
}
