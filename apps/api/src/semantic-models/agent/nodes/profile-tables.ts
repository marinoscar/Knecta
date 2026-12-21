/**
 * `profile_tables` (SMQ.6, #314): deterministic evidence about every selected
 * table before any model call. Read-only, through the discovery service.
 * Tables run through the same concurrency limiter as description. A table
 * whose columns cannot be listed is failed with a reason code; any other
 * failed query leaves that evidence inconclusive and the table continues.
 *
 * Logs hold table names, counts and reason codes: never a sample value,
 * min/max or comment.
 */
import { Logger } from '@nestjs/common';
import type { ForeignKeyInfo } from '../../../connections/drivers/driver.interface';
import type { DiscoveryService } from '../../../discovery/discovery.service';
import type { SemanticModelsService } from '../../semantic-models.service';
import type { AgentStateType } from '../state';
import { createConcurrencyLimiter } from '../utils/concurrency';
import { FailedTable, truncateMessage } from '../report/run-report';
import { ProfileSettings, TableProfile, TableProfileError, profileTable } from '../profile/table-profile';

const logger = new Logger('ProfileTables');

export const DEFAULT_TABLE_CONCURRENCY = 5;

/** Concurrency from `SEMANTIC_MODEL_CONCURRENCY` (default 5, clamped to 1-20). */
export function tableConcurrency(): number {
  const raw = parseInt(process.env.SEMANTIC_MODEL_CONCURRENCY || String(DEFAULT_TABLE_CONCURRENCY), 10);
  return Math.max(1, Math.min(20, isNaN(raw) ? DEFAULT_TABLE_CONCURRENCY : raw));
}

function schemaOf(tableFQN: string): string {
  return tableFQN.substring(0, tableFQN.indexOf('.'));
}

/** Foreign keys of every schema of the selection, fetched once per schema. */
export async function prefetchForeignKeys(
  discoveryService: Pick<DiscoveryService, 'getForeignKeys'>,
  connectionId: string,
  databaseName: string,
  tableFQNs: string[],
): Promise<Map<string, ForeignKeyInfo[]>> {
  const fkCache = new Map<string, ForeignKeyInfo[]>();
  for (const schemaName of new Set(tableFQNs.map(schemaOf))) {
    try {
      const fkResult = await discoveryService.getForeignKeys(connectionId, databaseName, schemaName);
      fkCache.set(schemaName, fkResult.data);
    } catch (err) {
      logger.warn(`Failed to fetch foreign keys for schema ${schemaName} (${(err as Error)?.name ?? 'error'})`);
      fkCache.set(schemaName, []);
    }
  }
  return fkCache;
}

/** Row count estimates per `schema.table`, from one catalog listing per schema. A failure leaves them unknown. */
async function prefetchRowEstimates(
  discoveryService: Pick<DiscoveryService, 'listTables'>,
  connectionId: string,
  databaseName: string,
  tableFQNs: string[],
): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  for (const schemaName of new Set(tableFQNs.map(schemaOf))) {
    try {
      const res = await discoveryService.listTables(connectionId, databaseName, schemaName);
      for (const t of res.data ?? []) {
        const n = typeof t.rowCountEstimate === 'number' && t.rowCountEstimate >= 0 ? t.rowCountEstimate : null;
        out.set(`${schemaName}.${t.name}`, n);
      }
    } catch (err) {
      logger.warn(`Failed to list tables of schema ${schemaName} for row estimates (${(err as Error)?.name ?? 'error'})`);
    }
  }
  return out;
}

export function createProfileTablesNode(
  discoveryService: DiscoveryService,
  semanticModelsService: SemanticModelsService,
  connectionId: string,
  databaseName: string,
  runId: string,
  emitProgress: (event: object) => void,
  settings: ProfileSettings,
) {
  return async (state: AgentStateType) => {
    const tables = state.selectedTables;
    const totalTables = tables.length;
    const fkCache = await prefetchForeignKeys(discoveryService, connectionId, databaseName, tables);
    const estimates = await prefetchRowEstimates(discoveryService, connectionId, databaseName, tables);

    const profiles: (TableProfile | null)[] = new Array(totalTables).fill(null);
    const failedTables: string[] = [];
    const failedTableDetails: FailedTable[] = [];
    let done = 0;

    const limit = createConcurrencyLimiter(tableConcurrency());
    await Promise.allSettled(
      tables.map((tableFQN, i) =>
        limit(async () => {
          const schemaName = schemaOf(tableFQN);
          const tableName = tableFQN.substring(schemaName.length + 1);
          emitProgress({
            type: 'progress',
            currentTable: i + 1,
            totalTables,
            tableName: tableFQN,
            phase: 'discover',
            percentComplete: Math.round((done / Math.max(1, totalTables)) * 20),
          });
          try {
            const tableFKs = (fkCache.get(schemaName) ?? []).filter(
              (fk) => fk.fromTable === tableName || fk.toTable === tableName,
            );
            profiles[i] = await profileTable(discoveryService, {
              connectionId,
              databaseName,
              tableFQN,
              foreignKeys: tableFKs,
              rowCountEstimate: estimates.get(tableFQN) ?? null,
              settings,
            });
            const p = profiles[i]!;
            const inconclusive = p.columns.filter((c) => c.status === 'inconclusive').length;
            logger.log(
              `Profiled ${tableFQN}: ${p.columns.length} columns, ${inconclusive} inconclusive, ` +
                `${p.sampledRows ?? '-'} sampled rows, ${p.warehouseQueries} queries`,
            );
          } catch (err) {
            const reasonCode = err instanceof TableProfileError ? err.reasonCode : 'discovery_failed';
            failedTables.push(tableFQN);
            failedTableDetails.push({
              table: tableFQN,
              reasonCode,
              message: truncateMessage(err instanceof TableProfileError ? err.message : 'The table could not be profiled'),
            });
            emitProgress({ type: 'table_error', tableName: tableFQN, error: 'The table could not be profiled' });
            logger.warn(`Failed to profile ${tableFQN} (${reasonCode})`);
          } finally {
            done++;
          }
        }),
      ),
    );

    await semanticModelsService
      .updateRunProgress(runId, {
        currentStep: 'profile_tables',
        currentStepLabel: 'Profiling Tables',
        completedTables: 0,
        totalTables,
        failedTables: [...failedTables],
        percentComplete: 20,
        tokensUsed: state.tokensUsed,
        steps: [],
      })
      .catch(() => {});

    return {
      tableProfiles: profiles.filter((p): p is TableProfile => p !== null),
      foreignKeys: Array.from(fkCache.values()).flat(),
      failedTables,
      failedTableDetails,
    };
  };
}
