/**
 * `describe_datasets` (SMQ.6, #314): one structured `describe` call per
 * profiled table (several for a wide table), validated with Zod, retried
 * once, then the table is failed with a reason code. Datasets are built in
 * code from the profile and the answer (`describe/describe-output.ts`).
 * No metrics here: SMQ.8 owns them.
 *
 * Logs hold table names, counts, reason codes and token totals only.
 */
import { datasetNameFor, keepDatasetQuery, setSourceKey } from '../../sources/dataset-source';
import { definitionOf } from '../../elements/element-document';
import {
  databaseOfProfile,
  failedTableScope,
  fallbackModelName,
  namedSource,
  promptConnection,
  tableOfProfile,
} from '../../sources/run-sources';
import { Logger } from '@nestjs/common';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { SemanticModelsService } from '../../semantic-models.service';
import type { AgentStateType } from '../state';
import type { OSIDataset } from '../osi/types';
import { createConcurrencyLimiter } from '../utils/concurrency';
import { injectFieldDataTypes } from '../utils/inject-field-data-types';
import { FailedTable, RunDescribeReport, truncateMessage } from '../report/run-report';
import { describeTable, DescribeTableResult } from '../describe/describe-table';
import { countFieldsWithoutSynonyms } from '../describe/describe-output';
import { tableConcurrency } from '../utils/source-reads';
import type { ColumnInfo } from '../../../connections/drivers/driver.interface';
import type { TableProfile } from '../profile/table-profile';
import { ContextExceedsModelWindowError, PhaseWindow, usesMarkedCache } from '../../context/context-window';

const logger = new Logger('DescribeDatasets');

interface TableStatusEntry {
  tableName: string;
  sourceKey?: string;
  status: 'pending' | 'generating' | 'completed' | 'failed';
  error?: string;
  startedAt?: string;
  completedAt?: string;
  tokensUsed?: number;
}

/** Column info of a profile, for the data type and sample data injection. */
function columnsOf(profile: TableProfile): ColumnInfo[] {
  return profile.columns.map((c) => ({
    name: c.name,
    dataType: c.dataType,
    nativeType: c.dataType,
    isNullable: c.isNullable,
    isPrimaryKey: c.isPrimaryKey,
  }));
}

export function createDescribeDatasetsNode(
  llm: BaseChatModel,
  semanticModelsService: SemanticModelsService,
  runId: string,
  emitProgress: (event: object) => void,
  settings: {
    columnsPerCall: number;
    /** The model of the `describe` phase and its context window. */
    window?: PhaseWindow;
  },
) {
  return async (state: AgentStateType) => {
    const profiles = state.tableProfiles ?? [];
    const totalTables = state.selectedTables.length;
    const { sources } = state;
    const modelName = state.modelName || fallbackModelName(sources);
    // The place of each profile among the selected tables
    const positions = profiles.map((p) => tableOfProfile(p, state.tables));
    const startTimeMs = Date.now();
    const startTime = new Date().toISOString();

    // Tables that failed profiling stay failed; their order is kept
    const failedTables: string[] = [...(state.failedTables ?? [])];
    const failedTableDetails: FailedTable[] = [...(state.failedTableDetails ?? [])];
    const names: string[] = [];
    // A query dataset keeps its name: it is described again, never created by a run
    for (const p of profiles) names.push(p.queryDataset ?? datasetNameFor({ sourceKey: p.sourceKey, schema: p.schema, table: p.name }, names));
    const stored: unknown[] = definitionOf(state.regeneration?.base)?.datasets ?? [];
    const results: (OSIDataset | null)[] = new Array(profiles.length).fill(null);
    const tokensUsed = { ...state.tokensUsed };
    const report: RunDescribeReport = { calls: 0, batches: 0, retries: 0, droppedNames: 0, needsReview: [], fieldsWithoutSynonyms: 0 };
    const tableStatus: TableStatusEntry[] = profiles.map((p) => ({
      tableName: p.table,
      ...namedSource(p.sourceKey, sources),
      status: 'pending',
    }));
    let completed = failedTables.length;

    const progress = () => Math.round(20 + (completed / Math.max(1, totalTables)) * 45);
    const persistProgress = () =>
      semanticModelsService
        .updateRunProgress(runId, {
          currentStep: 'describe_datasets',
          currentStepLabel: 'Describing Datasets',
          completedTables: completed,
          totalTables,
          failedTables: [...failedTables],
          percentComplete: progress(),
          tokensUsed: { ...tokensUsed },
          startedAt: startTime,
          elapsedMs: Date.now() - startTimeMs,
          partialModel: { datasets: results.filter(Boolean), foreignKeys: state.foreignKeys, tableMetrics: [] },
          tableStatus: [...tableStatus],
          steps: [],
        })
        .catch(() => {});

    let tooLarge: ContextExceedsModelWindowError | null = null;
    // The provider keeps the context for the next calls once the first one has
    // answered: describe one table, then the others at the same time
    const cacheContext = profiles.length > 1 && usesMarkedCache(llm, state.instructions);
    let cacheWritten: Promise<unknown> | null = null;
    const limit = createConcurrencyLimiter(tableConcurrency());
    await Promise.allSettled(
      profiles.map((profile, i) => {
        const named = namedSource(profile.sourceKey, sources);
        const before = cacheContext ? cacheWritten : null;
        const described = limit(async () => {
          await before;
          // The context fits no other call either: the run fails
          if (tooLarge) return;
          tableStatus[i].status = 'generating';
          tableStatus[i].startedAt = new Date().toISOString();
          emitProgress({
            type: 'progress',
            currentTable: positions[i] + 1,
            totalTables,
            tableName: profile.table,
            ...named,
            phase: 'generate',
            percentComplete: progress(),
          });

          let result: DescribeTableResult;
          try {
            result = await describeTable(llm, profile, {
              databaseName: databaseOfProfile(profile, sources),
              connection: promptConnection(profile.sourceKey, sources),
              datasetName: names[i],
              modelName,
              instructions: state.instructions ?? undefined,
              columnsPerCall: settings.columnsPerCall,
              window: settings.window,
              cacheContext,
            });
          } catch (err) {
            if (err instanceof ContextExceedsModelWindowError) {
              tooLarge ??= err;
              return;
            }
            result = {
              ok: false as const,
              reasonCode: 'llm_error' as const,
              message: `Description failed (${(err as Error)?.name ?? 'error'})`,
              calls: 0, batches: 0, retries: 0, droppedNames: 0,
              tokens: { prompt: 0, completion: 0, total: 0 },
            };
          }

          report.calls += result.calls;
          report.batches += result.batches;
          report.retries += result.retries;
          report.droppedNames += result.droppedNames;
          tokensUsed.prompt += result.tokens.prompt;
          tokensUsed.completion += result.tokens.completion;
          tokensUsed.total += result.tokens.total;
          tableStatus[i].tokensUsed = result.tokens.total;
          emitProgress({ type: 'token_update', tokensUsed: { ...tokensUsed } });
          completed++;

          if (result.ok) {
            // Data types from discovery; sample data only from the profile
            // (low-cardinality text columns outside the deny patterns)
            const samples = new Map(
              profile.columns.filter((c) => c.sampleValues.length > 0).map((c) => [c.name.toLowerCase(), c.sampleValues]),
            );
            injectFieldDataTypes(result.dataset, columnsOf(profile), samples);
            if (profile.queryDataset) {
              // The run describes the fields; the query, its sources and its key stay as stored (#673)
              keepDatasetQuery(result.dataset, stored.find((d) => (d as { name?: unknown } | null)?.name === profile.queryDataset));
            } else if (named.sourceKey) setSourceKey(result.dataset, named.sourceKey);
            results[i] = result.dataset;
            report.needsReview.push(...result.needsReview);
            report.fieldsWithoutSynonyms = (report.fieldsWithoutSynonyms ?? 0) + countFieldsWithoutSynonyms(result.dataset);
            tableStatus[i].status = 'completed';
            tableStatus[i].completedAt = new Date().toISOString();
            emitProgress({
              type: 'table_complete',
              tableName: profile.table,
              ...named,
              tableIndex: positions[i] + 1,
              totalTables,
              datasetName: result.dataset.name,
            });
            logger.log(
              `Described ${profile.table}: ${result.batches} batch(es), ${result.calls} call(s), ` +
                `${result.retries} retr(y/ies), ${result.tokens.total} tokens`,
            );
          } else {
            failedTables.push(profile.table);
            failedTableDetails.push({
              table: profile.table,
              ...failedTableScope(state.tables[positions[i]], sources),
              ...(profile.queryDataset ? { sourceKind: 'query' as const, dataset: profile.queryDataset } : {}),
              reasonCode: result.reasonCode,
              message: truncateMessage(result.message),
            });
            tableStatus[i].status = 'failed';
            tableStatus[i].error = result.message;
            tableStatus[i].completedAt = new Date().toISOString();
            emitProgress({ type: 'table_error', tableName: profile.table, ...named, error: result.message });
            logger.warn(`Failed to describe ${profile.table} (${result.reasonCode})`);
          }
          await persistProgress();
        });
        cacheWritten ??= described.catch(() => undefined);
        return described;
      }),
    );
    if (tooLarge) throw tooLarge;

    return {
      datasets: results.filter((d): d is OSIDataset => d !== null),
      // Per-table metrics are no longer generated here (SMQ.8 owns metrics)
      tableMetrics: [],
      failedTables,
      failedTableDetails,
      describeReport: report,
      tokensUsed,
    };
  };
}
