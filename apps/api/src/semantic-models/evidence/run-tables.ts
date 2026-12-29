/**
 * The tables a run may learn about from SQL (#1347): those it profiled, and,
 * in a regeneration, the other tables of its model, so that a join to one of
 * them is found. Pure.
 */
import type { AgentStateType } from '../agent/state';
import type { OSIDataset } from '../agent/osi/types';
import type { ColumnProfile, TableProfile } from '../agent/profile/table-profile';
import { definitionOf } from '../elements/element-document';
import { sourceColumnOf } from '../elements/source-columns';
import { contextDatasets } from '../regeneration/regeneration-graph';
import { datasetTable } from '../sources/dataset-source';
import { connectionOfDataset, tableOfProfile, type RunSource } from '../sources/run-sources';
import { tableId } from './claims';
import type { SelectedTable } from '../context/sections/section-vocabulary';
import type { EvidenceTableInput } from './vocabulary';

type RunState = Pick<AgentStateType, 'tableProfiles' | 'tables' | 'sources' | 'datasets' | 'regeneration'>;

/** A sample tells how many values a column has when it held the whole table, or when each value came back many times. */
const SURE_SHARE = 0.1;

/** Distinct values of a column of the table; null when the sample does not tell. */
function distinctValues(profile: TableProfile, column: ColumnProfile): number | null {
  const { sampledRows, sampleRowsLimit } = profile;
  if (column.distinctCount === null || sampledRows === null) return null;
  return sampledRows < sampleRowsLimit || column.distinctCount <= sampledRows * SURE_SHARE ? column.distinctCount : null;
}

/** The profiled tables of the run. One that could not be read is not in its model. */
export function profiledTables(state: Pick<RunState, 'tableProfiles' | 'tables'>): EvidenceTableInput[] {
  return (state.tableProfiles ?? []).flatMap((profile) => {
    const table = profile.status === 'failed' || profile.queryDataset ? undefined : state.tables[tableOfProfile(profile, state.tables)];
    if (!table || table.queryDataset) return [];
    return [
      {
        sourceKey: table.sourceKey,
        database: table.database || null,
        schema: table.schema,
        name: table.table,
        columns: profile.columns.map((c) => ({ name: c.name, isText: c.kind === 'text', distinctCount: distinctValues(profile, c) })),
      },
    ];
  });
}

/** The table behind a dataset, with the columns its fields read; null for a query dataset or one whose source cannot be told. */
export function evidenceTableOf(dataset: OSIDataset, sources: readonly RunSource[]): EvidenceTableInput | null {
  const at = connectionOfDataset(dataset, sources);
  const table = datasetTable(dataset, sources);
  if (!at || !table) return null;
  const columns = [...new Set((dataset.fields ?? []).map(sourceColumnOf).filter((c): c is string => c !== null))];
  return {
    sourceKey: at.sourceKey,
    database: at.database || null,
    schema: table.schema,
    name: table.table,
    columns: columns.map((name) => ({ name, isText: false, distinctCount: null })),
  };
}

/** The other tables of the model of a regeneration, with the columns its fields read. No value of them is kept: they were not profiled. */
export const otherModelTables = (state: RunState): EvidenceTableInput[] =>
  contextDatasets(state as AgentStateType).flatMap((dataset) => evidenceTableOf(dataset, state.sources) ?? []);

/** The tables of the run and of its model as the names of the context are looked up in; a query dataset under its own name. */
export function namedTables(state: RunState): SelectedTable[] {
  const queries = (state.tableProfiles ?? []).flatMap((p) => (p.queryDataset ? [{ schema: p.schema, table: p.name, columns: p.columns.map((c) => c.name) }] : []));
  const tables = [...profiledTables(state), ...otherModelTables(state)].map(({ sourceKey, database, schema, name, columns }) => ({ sourceKey, database, schema, table: name, columns: columns.map((c) => c.name) }));
  return [...tables, ...queries];
}

export const evidenceTableId = (t: Pick<EvidenceTableInput, 'sourceKey' | 'database' | 'schema' | 'name'>): string => tableId({ ...t, table: t.name });

/** Of a regeneration: the tables of its model when the run started, by dataset. */
export function modelTablesOf(state: Pick<RunState, 'regeneration' | 'sources'>): Map<string, string> {
  const datasets = (definitionOf(state.regeneration?.base)?.datasets ?? []) as OSIDataset[];
  return new Map(
    datasets.flatMap((dataset): Array<[string, string]> => {
      const table = evidenceTableOf(dataset, state.sources);
      return table ? [[dataset.name, evidenceTableId(table)]] : [];
    }),
  );
}

/** `evidenceTableId` of the tables behind datasets. */
export const tableIdsOf = (datasets: readonly OSIDataset[], sources: readonly RunSource[]): Set<string> =>
  new Set(datasets.flatMap((dataset) => evidenceTableOf(dataset, sources) ?? []).map(evidenceTableId));
