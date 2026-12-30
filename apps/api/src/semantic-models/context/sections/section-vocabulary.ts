/**
 * The names that sections are matched with (SCE.4, #1338): of the tables a
 * draft or a run selects, or of the datasets of a semantic model. Pure.
 */
import { datasetLabel } from '../../agent/osi/knecta-extensions';
import { definitionOf } from '../../elements/element-document';
import { sourceColumnOf } from '../../elements/source-columns';
import { parseDatasetSource, type SourceRef, type TableRef } from '../../sources/dataset-source';
import { QUERY_TABLE_SCHEMA } from '../../sources/run-sources';
import type { TableReference } from '../../sources/run-selection';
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
 * The table behind a dataset, as sections name it; null for a dataset without
 * one. A query dataset stands as a run names it: the schema `(query)` and the
 * name of the dataset.
 */
export function tableOfDataset(dataset: unknown, sources: readonly SourceRef[]): Omit<VocabularyTable, 'columns' | 'aliases'> | null {
  const source = parseDatasetSource(dataset, sources);
  const { name } = (dataset ?? {}) as { name?: unknown };
  if (source.kind === 'table') return { sourceKey: source.sourceKey, database: source.database, schema: source.schema, table: source.table };
  if (source.kind === 'none' || typeof name !== 'string') return null;
  return { sourceKey: source.sourceKeys[0] ?? null, database: null, schema: QUERY_TABLE_SCHEMA, table: name };
}

/** The tables behind datasets, for the context of a call about them. */
export const tablesOfDatasets = (datasets: readonly unknown[], sources: readonly SourceRef[]) =>
  datasets.flatMap((dataset) => tableOfDataset(dataset, sources) ?? []);

/**
 * The tables behind the datasets of a model, each once, with the names and
 * labels of datasets and fields.
 */
export function modelVocabulary(document: unknown, sources: readonly SourceRef[]): SectionVocabulary {
  const tables = new Map<string, VocabularyTable>();
  for (const dataset of list(definitionOf(document)?.datasets)) {
    if (typeof dataset.name !== 'string') continue;
    const at = tableOfDataset(dataset, sources);
    if (!at) continue;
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

/** Where the tables of a vocabulary are; one whose source cannot be told is left out, and so is a query dataset. */
export const placesOf = (vocabulary: SectionVocabulary, sources: readonly SourceRef[]): TableReference[] =>
  vocabulary.flatMap(({ sourceKey, database, schema, table }) => {
    const source = sourceKey === null && sources.length === 1 ? sources[0] : sources.find(({ key }) => key === sourceKey);
    if (!source || schema === QUERY_TABLE_SCHEMA) return [];
    return [{ connectionId: source.connectionId, database: database ?? source.databaseName ?? '', schema, table }];
  });

/** What the sections of a run can name: its tables and, for a regeneration, the other tables of its model, by the names they have there. */
export function runVocabulary(tables: readonly SelectedTable[], base: unknown, sources: readonly SourceRef[]): SectionVocabulary {
  const model = base ? modelVocabulary(base, sources) : [];
  const key = ({ schema, table }: { schema: string; table: string }) => JSON.stringify([schema, table]);
  const known = new Map<string, (string | null)[]>();
  for (const at of model) known.set(key(at), [...(known.get(key(at)) ?? []), at.sourceKey]);
  const isKnown = (table: SelectedTable) => {
    const keys = known.get(key(table));
    return !!keys && (!table.sourceKey || keys.includes(null) || keys.includes(table.sourceKey));
  };
  return [...model, ...selectionVocabulary(tables.filter((table) => !isKnown(table)))];
}
