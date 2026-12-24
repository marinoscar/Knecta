/**
 * `profile_tables` (SMQ.6, #314): deterministic evidence about every selected
 * table before any model call. Read-only, through the discovery service.
 * Each connection has its own places (`SEMANTIC_MODEL_CONCURRENCY`) and the
 * connections run in parallel (#644). A table whose columns cannot be listed
 * is failed with a reason code; any other failed query leaves that evidence
 * inconclusive and the table continues. A connection that cannot be read
 * fails its own tables only.
 *
 * The run's `progress` is written at the start and as tables end (#755).
 *
 * Logs and progress hold table names, counts and reason codes: never a sample value,
 * min/max or comment.
 */
import { Logger } from '@nestjs/common';
import type { ForeignKeyInfo } from '../../../connections/drivers/driver.interface';
import type { DiscoveryService } from '../../../discovery/discovery.service';
import type { SemanticModelsService } from '../../semantic-models.service';
import type { AgentStateType } from '../state';
import { SourceReads } from '../utils/source-reads';
import { FailedTable, truncateMessage } from '../report/run-report';
import { ProfileSettings, TableProfile, TableProfileError, profileTable } from '../profile/table-profile';
import { profileQueryDataset } from '../profile/relation-profile';
import { definitionOf } from '../../elements/element-document';
import type { SourceScope } from '../../sources/dataset-source';
import { RunSource, RunTable, failedTableScope, namedSource, runTableName, severalSources, statedScope } from '../../sources/run-sources';

export { DEFAULT_TABLE_CONCURRENCY, tableConcurrency } from '../utils/source-reads';

const logger = new Logger('ProfileTables');

/** What the catalog of one database says about the tables of the run in it, read once per schema. */
interface DatabaseCatalog {
  foreignKeys: Map<string, ForeignKeyInfo[]>;
  /** Row count estimate per `schema.table`; a failed listing leaves them unknown. */
  estimates: Map<string, number | null>;
  /** No listing could be read: the connection may not answer. */
  unreadable: boolean;
}

async function readCatalog(
  discovery: Pick<DiscoveryService, 'getForeignKeys' | 'listTables'>,
  connectionId: string,
  database: string,
  schemas: Iterable<string>,
): Promise<DatabaseCatalog> {
  const wanted = [...new Set(schemas)];
  // Nothing to list (query datasets only) says nothing about the connection
  const catalog: DatabaseCatalog = { foreignKeys: new Map(), estimates: new Map(), unreadable: wanted.length > 0 };
  for (const schema of wanted) {
    try {
      catalog.foreignKeys.set(schema, (await discovery.getForeignKeys(connectionId, database, schema)).data);
      catalog.unreadable = false;
    } catch (err) {
      logger.warn(`Failed to fetch foreign keys for schema ${schema} (${(err as Error)?.name ?? 'error'})`);
    }
  }
  for (const schema of wanted) {
    try {
      const listed = await discovery.listTables(connectionId, database, schema);
      for (const t of listed.data ?? []) {
        const n = typeof t.rowCountEstimate === 'number' && t.rowCountEstimate >= 0 ? t.rowCountEstimate : null;
        catalog.estimates.set(`${schema}.${t.name}`, n);
      }
      catalog.unreadable = false;
    } catch (err) {
      logger.warn(`Failed to list tables of schema ${schema} for row estimates (${(err as Error)?.name ?? 'error'})`);
    }
  }
  return catalog;
}

export function createProfileTablesNode(
  discoveryService: DiscoveryService,
  semanticModelsService: SemanticModelsService,
  runId: string,
  emitProgress: (event: object) => void,
  settings: ProfileSettings & {
    /** `semanticModel.queryDatasets.testTimeoutSeconds`: the time limit of a statement over a query dataset. */
    queryTimeoutSeconds?: number;
  },
) {
  return async (state: AgentStateType) => {
    const { sources, tables } = state;
    const totalTables = tables.length;
    const reads = new SourceReads();
    const profiles: (TableProfile | null)[] = new Array(totalTables).fill(null);
    const foreignKeys: (ForeignKeyInfo & SourceScope)[] = [];
    const failedTables: string[] = [];
    const failedTableDetails: FailedTable[] = [];
    let done = 0;
    const percentComplete = () => Math.round((done / Math.max(1, totalTables)) * 20);
    const progress = latestWriter((snapshot) => semanticModelsService.updateRunProgress(runId, snapshot));
    const saveProgress = () =>
      progress.save({
        currentStep: 'profile_tables',
        currentStepLabel: 'Profiling Tables',
        // Above 0 it means that describing has started
        completedTables: 0,
        profiledTables: done,
        totalTables,
        failedTables: [...failedTables],
        percentComplete: percentComplete(),
        tokensUsed: state.tokensUsed,
        steps: [],
      });
    saveProgress();

    const profileOne = async (i: number, source: RunSource, catalog: DatabaseCatalog, unreachable: boolean) => {
      const table = tables[i];
      const name = runTableName(table);
      const named = namedSource(source.key, sources);
      emitProgress({
        type: 'progress',
        currentTable: i + 1,
        totalTables,
        tableName: name,
        ...named,
        phase: 'discover',
        percentComplete: percentComplete(),
      });
      const label = named.sourceKey ? `${name} of source ${named.sourceKey}` : name;
      try {
        if (unreachable) throw new TableProfileError('discovery_failed', 'The connection could not be read');
        const tableKeys = (catalog.foreignKeys.get(table.schema) ?? []).filter(
          (fk) => fk.fromTable === table.table || fk.toTable === table.table,
        );
        const p = table.queryDataset
          ? // A query dataset of a regeneration (#673): the same profile, read through its query in a read-only session
            await profileQueryDataset(discoveryService, {
              dataset: storedDataset(state, table.queryDataset),
              sources,
              tableName: name,
              settings,
              statementTimeoutMs: (settings.queryTimeoutSeconds ?? DEFAULT_QUERY_TIMEOUT_SECONDS) * 1000,
            })
          : await profileTable(discoveryService, {
              connectionId: source.connectionId,
              databaseName: table.database,
              tableFQN: name,
              foreignKeys: tableKeys,
              rowCountEstimate: catalog.estimates.get(name) ?? null,
              settings,
            });
        profiles[i] = { ...p, ...statedScope(table, sources) };
        const inconclusive = p.columns.filter((c) => c.status === 'inconclusive').length;
        logger.log(
          `Profiled ${label}: ${p.columns.length} columns, ${inconclusive} inconclusive, ` +
            `${p.sampledRows ?? '-'} sampled rows, ${p.warehouseQueries} queries`,
        );
      } catch (err) {
        const reasonCode = err instanceof TableProfileError ? err.reasonCode : 'discovery_failed';
        failedTables.push(name);
        failedTableDetails.push({
          table: name,
          ...failedTableScope(table, sources),
          ...(table.queryDataset ? { sourceKind: 'query' as const, dataset: table.queryDataset } : {}),
          reasonCode,
          message: truncateMessage(err instanceof TableProfileError ? err.message : 'The table could not be profiled'),
        });
        emitProgress({ type: 'table_error', tableName: name, ...named, error: 'The table could not be profiled' });
        logger.warn(`Failed to profile ${label} (${reasonCode})`);
      } finally {
        done++;
        saveProgress();
        emitProgress({
          type: 'table_profiled',
          tableName: name,
          ...named,
          profiledTables: done,
          totalTables,
          percentComplete: percentComplete(),
        });
      }
    };

    /** The tables of the run in one database of one source. */
    const profileDatabase = async (source: RunSource, database: string, indexes: number[]) => {
      const catalog = await reads.run(source, () =>
        // A query dataset is in no schema of the catalog
        readCatalog(discoveryService, source.connectionId, database, indexes.filter((i) => !tables[i].queryDataset).map((i) => tables[i].schema)),
      );
      const scope = statedScope({ sourceKey: source.key, database }, sources);
      for (const fk of [...catalog.foreignKeys.values()].flat()) foreignKeys.push({ ...fk, ...scope });

      const profile = (i: number, unreachable: boolean) =>
        reads.run(source, () => profileOne(i, source, catalog, unreachable));
      if (!severalSources(sources) || !catalog.unreadable) {
        await Promise.all(indexes.map((i) => profile(i, false)));
        return;
      }
      // Nothing of the catalog could be read. The first table decides: when its columns
      // cannot be listed either, the others are not tried one time limit after the other
      const [first, ...rest] = indexes;
      await profile(first, false);
      const unreachable = profiles[first] === null;
      await Promise.all(rest.map((i) => profile(i, unreachable)));
    };

    await Promise.all(
      groupTables(tables).map(({ sourceKey, database, indexes }) =>
        profileDatabase(sources.find((s) => s.key === sourceKey)!, database, indexes),
      ),
    );

    await progress.flush();

    return {
      tableProfiles: profiles.filter((p): p is TableProfile => p !== null),
      foreignKeys,
      failedTables,
      failedTableDetails,
      sourceDurations: reads.durations(),
    };
  };
}

/**
 * Writes one snapshot at a time, in order; one that waits is replaced by a newer
 * one, so a slow write never holds up the tables. A failed write is ignored.
 */
function latestWriter(write: (snapshot: Record<string, unknown>) => Promise<unknown>) {
  let waiting: Record<string, unknown> | null = null;
  let writes: Promise<void> = Promise.resolve();
  return {
    save(snapshot: Record<string, unknown>): void {
      waiting = snapshot;
      writes = writes
        .then(async () => {
          if (!waiting) return;
          const next = waiting;
          waiting = null;
          await write(next);
        })
        .catch(() => {});
    },
    /** Resolves when the last snapshot is written. */
    flush: () => writes,
  };
}

/** Default of `semanticModel.queryDatasets.testTimeoutSeconds`, for a caller that passes none. */
const DEFAULT_QUERY_TIMEOUT_SECONDS = 30;

/** The stored dataset of a regeneration, by name: the query of a query dataset is read from it, never from the run. */
function storedDataset(state: AgentStateType, name: string): unknown {
  const datasets: unknown[] = definitionOf(state.regeneration?.base)?.datasets ?? [];
  return datasets.find((d) => (d as { name?: unknown } | null)?.name === name) ?? null;
}

/** The tables of the run per source and database, as indexes, in the order they first appear. */
function groupTables(tables: readonly RunTable[]): { sourceKey: string; database: string; indexes: number[] }[] {
  const groups = new Map<string, { sourceKey: string; database: string; indexes: number[] }>();
  tables.forEach(({ sourceKey, database }, i) => {
    const key = JSON.stringify([sourceKey, database]);
    const group = groups.get(key) ?? { sourceKey, database, indexes: [] };
    group.indexes.push(i);
    groups.set(key, group);
  });
  return [...groups.values()];
}
