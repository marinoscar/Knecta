/**
 * Query datasets in an answer (#674, docs/research/datasets-from-a-query.md
 * section 14.2). The model names a query dataset as a relation and never sees
 * its query; code supplies it when the statement is sent
 * (`semantic-models/sources/dataset-statement-discovery.ts`).
 *
 * This file holds what the agent itself says about them: the refusal when a
 * dataset cannot be read, the line a prompt shows in place of `Source:`, and
 * the check that a statement names the dataset instead of the tables its
 * query reads. Names and codes only: never the text of a query.
 */
import {
  datasetRelationName,
  QUERY_DATASET_FAILS,
  QUERY_DATASET_INPUT_TOO_LARGE,
  QUERY_DATASET_INPUT_TYPE_NOT_SUPPORTED,
  type DatasetStatementRefusedError,
} from '../../../semantic-models/sources/dataset-statement';
import { sourceNames } from '../../../semantic-models/sources/dataset-source';
import type { CannotAnswerArtifact } from '../types';
import { DATASET_QUERY_REFUSED, INPUT_TRUNCATED, refusal } from './source-routing';

/** What the agent carries of a query dataset beside its name, fields and description. */
export interface QueryDatasetFields {
  /** `"query"`: the dataset is read through a query. Absent on a table dataset. */
  sourceKind?: 'query';
  /** The tables its query reads (`schema.table`); never the query. */
  sourceTables?: string[];
  /** The name a statement writes for it after FROM or JOIN. */
  relation?: string;
}

/** The fields of a query dataset to copy with it; nothing for a table dataset, so its record is as it was. */
export function queryDatasetFields(d: QueryDatasetFields | null | undefined): QueryDatasetFields {
  if (d?.sourceKind !== 'query') return {};
  return {
    sourceKind: 'query',
    ...(Array.isArray(d.sourceTables) ? { sourceTables: [...d.sourceTables] } : {}),
    ...(typeof d.relation === 'string' && d.relation ? { relation: d.relation } : {}),
  };
}

export const isQueryDatasetRecord = (d: QueryDatasetFields | null | undefined): boolean => d?.sourceKind === 'query';

/**
 * The name a statement writes for a dataset record: exactly the name of the
 * CTE that code puts in front of the statement on that engine
 * (`datasetRelationName`: bare for a plain identifier, quoted the way the
 * engine quotes for any other name and for a reserved word). `databaseType`
 * is the engine the statement runs on; without it the name is written as
 * PostgreSQL takes it.
 */
export function relationNameOf(d: QueryDatasetFields & { name: string }, databaseType?: string | null): string {
  return d.relation || datasetRelationName(d.name, databaseType);
}

/**
 * The line of a prompt that says how SQL names a dataset. A table dataset
 * keeps its `Source:` line, byte for byte. A query dataset has no source to
 * show: the line gives the relation name and says that it is the only way to
 * read it.
 */
export function datasetSourceLine(d: QueryDatasetFields & { name: string; source: string }, databaseType?: string | null): string {
  if (!isQueryDatasetRecord(d)) return `Source: \`${d.source}\``;
  return `Relation: \`${relationNameOf(d, databaseType)}\` (read it by exactly this name after FROM or JOIN, with no schema in front; never declare a CTE with this name)`;
}

/** What stands in brackets after a dataset name where a prompt shows `name (source)`. */
export function datasetSourceLabel(d: QueryDatasetFields & { name: string; source: string }, databaseType?: string | null): string {
  return isQueryDatasetRecord(d) ? `relation ${relationNameOf(d, databaseType)}` : d.source;
}

/**
 * The refusal of an answer whose statement names a query dataset that cannot
 * be read: nothing was sent. With `QUERY_DATASET_FAILS` the statement was
 * sent and the database refused the query of the dataset; the reason is the
 * same, because in both cases the dataset has to be corrected in the semantic
 * model and no other SQL of the answer can help.
 */
export function datasetQueryRefusal(error: Pick<DatasetStatementRefusedError, 'message' | 'code' | 'datasets'>): CannotAnswerArtifact {
  // #676: a table of a query over several connections is over the row cap. As for a cut input of a combine (#649):
  // no answer from part of the rows
  if (error.code === QUERY_DATASET_INPUT_TOO_LARGE) {
    return {
      ...refusal(
        INPUT_TRUNCATED,
        `${error.message} The question was not answered, because an answer from part of the rows would be incomplete. ` +
          'The dataset needs a narrower query in the semantic model (a filter, or fewer rows per table), or a higher row cap.',
      ),
      missingDatasets: [...error.datasets],
    };
  }
  // #676: a column that cannot be read exactly outside its database. No answer that could differ from the database's
  if (error.code === QUERY_DATASET_INPUT_TYPE_NOT_SUPPORTED) {
    return {
      ...refusal(
        DATASET_QUERY_REFUSED,
        `${error.message} The question was not answered. The dataset needs a query in the semantic model that does not read that column, or that casts it in a dataset on its own connection.`,
      ),
      missingDatasets: [...error.datasets],
    };
  }
  const outcome =
    error.code === QUERY_DATASET_FAILS
      ? 'The question was not answered: the mistake is in the query of the dataset, not in the SQL of this answer. Correct the query of the dataset in the semantic model.'
      : 'The question was not answered, and no query was sent to the database. Check the dataset in the semantic model.';
  return {
    ...refusal(DATASET_QUERY_REFUSED, `${error.message} ${outcome}`),
    missingDatasets: [...error.datasets],
  };
}

const lower = (s: string) => s.trim().toLowerCase();
const unquote = (s: string) => s.trim().replace(/^["`\[]|["`\]]$/g, '');

/**
 * Tables a statement reads that are no dataset but are read by the query of a
 * query dataset: the statement inlines the dataset instead of naming it. A
 * table that a table dataset also has is that dataset, and is not listed.
 * Returns, per such table, the query datasets that read it.
 *
 * A table written without its schema is found too, when the queries read
 * exactly one table of that name: the engine then resolves the bare name to
 * that table whenever its schema is the default one. With two tables of that
 * name in different schemas nothing says which is meant, and none is listed.
 */
export function inlinedQueryTables(
  tables: ReadonlyArray<{ name: string; schema: string | null }>,
  datasets: ReadonlyArray<{ name: string; source: string } & QueryDatasetFields>,
  datasetOf: (table: { name: string; schema: string | null }) => string | null,
): Array<{ table: string; datasets: string[] }> {
  const queries = datasets.filter((d) => isQueryDatasetRecord(d) && (d.sourceTables?.length ?? 0) > 0);
  if (queries.length === 0) return [];
  const found = new Map<string, Set<string>>();
  /** `schema.table` of every table the queries read, by table name. */
  const schemasOf = (name: string): string[] => [
    ...new Set(
      queries.flatMap((d) => d.sourceTables!.map((text) => (sourceNames(text) ?? []).map(lower)).filter((parts) => parts.length >= 2 && parts[parts.length - 1] === name).map((parts) => parts[parts.length - 2])),
    ),
  ];
  for (const t of tables) {
    if (datasetOf(t) !== null) continue;
    const name = lower(unquote(t.name));
    let schema: string;
    if (t.schema) {
      // The analysis gives `database.schema` as the schema of a three-part name: the last part is the schema
      schema = lower(sourceNames(t.schema)?.at(-1) ?? unquote(t.schema));
    } else {
      const schemas = schemasOf(name);
      if (schemas.length !== 1) continue;
      schema = schemas[0];
    }
    const readers = queries.filter((d) =>
      d.sourceTables!.some((text) => {
        const parts = (sourceNames(text) ?? []).map(lower);
        return parts.length >= 2 && parts[parts.length - 1] === name && parts[parts.length - 2] === schema;
      }),
    );
    if (readers.length === 0) continue;
    const key = `${schema}.${name}`;
    if (!found.has(key)) found.set(key, new Set());
    for (const d of readers) found.get(key)!.add(d.name);
  }
  return [...found].map(([table, names]) => ({ table, datasets: [...names] }));
}

/** The violation sentence of `inlinedQueryTables`, for the join check and the simple tier. */
export function inlinedQueryTableViolations(found: ReadonlyArray<{ table: string; datasets: string[] }>, prefix = ''): string[] {
  return found.map(
    ({ table, datasets }) =>
      `${prefix}the SQL reads the table ${table}, which is not a dataset. ` +
      `It is part of the dataset ${datasets.join(', ')}: read that dataset by its own name after FROM or JOIN.`,
  );
}

/**
 * Tables a statement reads with a schema in front that have the name of a
 * query dataset and are no table dataset: the dataset is a relation of its
 * own name alone, and `schema.name` is a table of the database. Returns, per
 * such table, the dataset it was taken for.
 */
export function schemaQualifiedQueryDatasets(
  tables: ReadonlyArray<{ name: string; schema: string | null }>,
  datasets: ReadonlyArray<{ name: string; source: string } & QueryDatasetFields>,
  datasetOf: (table: { name: string; schema: string | null }) => string | null,
): Array<{ table: string; dataset: string }> {
  const queries = datasets.filter((d) => isQueryDatasetRecord(d));
  if (queries.length === 0) return [];
  const found = new Map<string, string>();
  for (const t of tables) {
    if (!t.schema || datasetOf(t) !== null) continue;
    const dataset = queries.find((d) => lower(d.name) === lower(unquote(t.name)));
    if (dataset) found.set(`${lower(unquote(t.schema))}.${lower(unquote(t.name))}`, dataset.name);
  }
  return [...found].map(([table, dataset]) => ({ table, dataset }));
}

/** The violation sentence of `schemaQualifiedQueryDatasets`, for the join check and the simple tier. */
export function schemaQualifiedViolations(found: ReadonlyArray<{ table: string; dataset: string }>, prefix = ''): string[] {
  return found.map(
    ({ table, dataset }) =>
      `${prefix}the SQL reads the table ${table}, which is not a dataset. ` +
      `The dataset ${dataset} is read by its own name alone after FROM or JOIN, with no schema in front.`,
  );
}
