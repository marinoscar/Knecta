/**
 * The tables a run may learn about from SQL (#1347): those it profiled, and,
 * in a regeneration, the other tables of its model, so that a join to one of
 * them is found. Pure.
 */
import type { AgentStateType } from '../agent/state';
import type { ColumnProfile, TableProfile } from '../agent/profile/table-profile';
import { sourceColumnOf } from '../elements/source-columns';
import { contextDatasets } from '../regeneration/regeneration-graph';
import { datasetTable } from '../sources/dataset-source';
import { connectionOfDataset, tableOfProfile } from '../sources/run-sources';
import { tableId } from './claims';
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

/** The other tables of the model of a regeneration, with the columns its fields read. No value of them is kept: they were not profiled. */
export function otherModelTables(state: RunState): EvidenceTableInput[] {
  return contextDatasets(state as AgentStateType).flatMap((dataset) => {
    const at = connectionOfDataset(dataset, state.sources);
    const table = datasetTable(dataset, state.sources);
    if (!at || !table) return [];
    const columns = [...new Set((dataset.fields ?? []).map(sourceColumnOf).filter((c): c is string => c !== null))];
    return [
      {
        sourceKey: at.sourceKey,
        database: at.database || null,
        schema: table.schema,
        name: table.table,
        columns: columns.map((name) => ({ name, isText: false, distinctCount: null })),
      },
    ];
  });
}

export const evidenceTableId = (t: Pick<EvidenceTableInput, 'sourceKey' | 'database' | 'schema' | 'name'>): string => tableId({ ...t, table: t.name });
