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
import type { DatasetStatementRefusedError } from '../../../semantic-models/sources/dataset-statement';
import { sourceNames } from '../../../semantic-models/sources/dataset-source';
import type { CannotAnswerArtifact } from '../types';
import { DATASET_QUERY_REFUSED, refusal } from './source-routing';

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

/** The name a statement writes for a dataset record: as grounding gave it, else the dataset name, quoted unless it is a plain identifier. */
export function relationNameOf(d: QueryDatasetFields & { name: string }): string {
  if (d.relation) return d.relation;
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(d.name) ? d.name : `"${d.name.replace(/"/g, '""')}"`;
}

/**
 * The line of a prompt that says how SQL names a dataset. A table dataset
 * keeps its `Source:` line, byte for byte. A query dataset has no source to
 * show: the line gives the relation name and says that it is the only way to
 * read it.
 */
export function datasetSourceLine(d: QueryDatasetFields & { name: string; source: string }): string {
  if (!isQueryDatasetRecord(d)) return `Source: \`${d.source}\``;
  return `Relation: \`${relationNameOf(d)}\` (read it by exactly this name after FROM or JOIN, with no schema in front; never declare a CTE with this name)`;
}

/** What stands in brackets after a dataset name where a prompt shows `name (source)`. */
export function datasetSourceLabel(d: QueryDatasetFields & { name: string; source: string }): string {
  return isQueryDatasetRecord(d) ? `relation ${relationNameOf(d)}` : d.source;
}

/** The refusal of an answer whose statement names a query dataset that cannot be read. Nothing was sent. */
export function datasetQueryRefusal(error: Pick<DatasetStatementRefusedError, 'message' | 'code' | 'datasets'>): CannotAnswerArtifact {
  return {
    ...refusal(DATASET_QUERY_REFUSED, `${error.message} The question was not answered, and no query was sent to the database. Check the dataset in the semantic model.`),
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
 */
export function inlinedQueryTables(
  tables: ReadonlyArray<{ name: string; schema: string | null }>,
  datasets: ReadonlyArray<{ name: string; source: string } & QueryDatasetFields>,
  datasetOf: (table: { name: string; schema: string | null }) => string | null,
): Array<{ table: string; datasets: string[] }> {
  const queries = datasets.filter((d) => isQueryDatasetRecord(d) && (d.sourceTables?.length ?? 0) > 0);
  if (queries.length === 0) return [];
  const found = new Map<string, Set<string>>();
  for (const t of tables) {
    if (!t.schema || datasetOf(t) !== null) continue;
    const name = lower(unquote(t.name));
    // The analysis gives `database.schema` as the schema of a three-part name: the last part is the schema
    const schema = lower(sourceNames(t.schema)?.at(-1) ?? unquote(t.schema));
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
