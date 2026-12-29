/**
 * The names that sections are matched with (SCE.4, #1338): of the tables a
 * draft or a run selects, or of the datasets of a semantic model. Pure.
 */
import { datasetLabel } from '../../agent/osi/knecta-extensions';
import { definitionOf } from '../../elements/element-document';
import { sourceColumnOf } from '../../elements/source-columns';
import { parseDatasetSource, type SourceRef, type TableRef } from '../../sources/dataset-source';
import { QUERY_TABLE_SCHEMA } from '../../sources/run-sources';
import type { SectionVocabulary, VocabularyColumn, VocabularyTable } from './match-sections';

/** A selected table (`RunTable` fits) with its columns, as far as they are known. */
export type SelectedTable = TableRef & { columns?: readonly string[] };

export const selectionVocabulary = (tables: readonly SelectedTable[]): SectionVocabulary =>
  tables.map(({ sourceKey, database, schema, table, columns = [] }) => ({
    sourceKey: sourceKey ?? null,
    database: database || null,
    schema,
    table,
    columns: columns.map((name) => ({ name })),
  }));

const list = (value: unknown): Record<string, any>[] => (Array.isArray(value) ? value.filter((v) => typeof v === 'object' && v !== null) : []);
const namesOf = (...values: unknown[]): string[] => [...new Set(values.filter((v): v is string => typeof v === 'string' && v.trim() !== ''))];

const columnOf = (field: Record<string, any>): VocabularyColumn[] =>
  // A computed field has no column: it is known by its own name
  typeof field.name === 'string' ? [{ name: sourceColumnOf(field) ?? field.name, aliases: namesOf(field.name, field.label) }] : [];

/**
 * The tables behind the datasets of a model, each once, with the names and
 * labels of datasets and fields. A query dataset stands as a run names it: the
 * schema `(query)` and the name of the dataset.
 */
export function modelVocabulary(document: unknown, sources: readonly SourceRef[]): SectionVocabulary {
  const tables = new Map<string, VocabularyTable>();
  for (const dataset of list(definitionOf(document)?.datasets)) {
    if (typeof dataset.name !== 'string') continue;
    const source = parseDatasetSource(dataset, sources);
    if (source.kind === 'none') continue;
    const at =
      source.kind === 'table'
        ? { sourceKey: source.sourceKey, database: source.database, schema: source.schema, table: source.table }
        : { sourceKey: source.sourceKeys[0] ?? null, database: null, schema: QUERY_TABLE_SCHEMA, table: dataset.name };
    const key = JSON.stringify(at);
    const known = tables.get(key);
    tables.set(key, {
      ...at,
      columns: [...(known?.columns ?? []), ...list(dataset.fields).flatMap(columnOf)],
      aliases: namesOf(...(known?.aliases ?? []), dataset.name, datasetLabel(dataset)),
    });
  }
  return [...tables.values()];
}
