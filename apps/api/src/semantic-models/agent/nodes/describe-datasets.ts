/**
 * `describe_datasets` (SMQ.6, #314): one structured `describe` call per
 * profiled table (several for a wide table), validated with Zod, retried
 * once, then the table is failed with a reason code. Datasets are built in
 * code from the profile and the answer (`describe/describe-output.ts`).
 * No metrics here: SMQ.8 owns them.
 *
 * Logs hold table names, counts, reason codes and token totals only.
 */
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
import { tableConcurrency } from './profile-tables';
import type { ColumnInfo } from '../../../connections/drivers/driver.interface';
import type { TableProfile } from '../profile/table-profile';

const logger = new Logger('DescribeDatasets');

interface TableStatusEntry {
  tableName: string;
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
  databaseName: string,
  runId: string,
  emitProgress: (event: object) => void,
  settings: { columnsPerCall: number },
) {
  return async (state: AgentStateType) => {
    const profiles = state.tableProfiles ?? [];
    const totalTables = state.selectedTables.length;
    const modelName = state.modelName || `Model for ${databaseName}`;
    const startTimeMs = Date.now();
    const startTime = new Date().toISOString();

    // Tables that failed profiling stay failed; their order is kept
    const failedTables: string[] = [...(state.failedTables ?? [])];
    const failedTableDetails: FailedTable[] = [...(state.failedTableDetails ?? [])];
    const results: (OSIDataset | null)[] = new Array(profiles.length).fill(null);
    const tokensUsed = { ...state.tokensUsed };
    const report: RunDescribeReport = { calls: 0, batches: 0, retries: 0, droppedNames: 0, needsReview: [], fieldsWithoutSynonyms: 0 };
    const tableStatus: TableStatusEntry[] = profiles.map((p) => ({ tableName: p.table, status: 'pending' }));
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

    const limit = createConcurrencyLimiter(tableConcurrency());
    await Promise.allSettled(
      profiles.map((profile, i) =>
        limit(async () => {
          tableStatus[i].status = 'generating';
          tableStatus[i].startedAt = new Date().toISOString();
          emitProgress({
            type: 'progress',
            currentTable: state.selectedTables.indexOf(profile.table) + 1,
            totalTables,
            tableName: profile.table,
            phase: 'generate',
            percentComplete: progress(),
          });

          let result: DescribeTableResult;
          try {
            result = await describeTable(llm, profile, {
              databaseName,
              modelName,
              instructions: state.instructions ?? undefined,
              columnsPerCall: settings.columnsPerCall,
            });
          } catch (err) {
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
            results[i] = result.dataset;
            report.needsReview.push(...result.needsReview);
            report.fieldsWithoutSynonyms = (report.fieldsWithoutSynonyms ?? 0) + countFieldsWithoutSynonyms(result.dataset);
            tableStatus[i].status = 'completed';
            tableStatus[i].completedAt = new Date().toISOString();
            emitProgress({
              type: 'table_complete',
              tableName: profile.table,
              tableIndex: state.selectedTables.indexOf(profile.table) + 1,
              totalTables,
              datasetName: result.dataset.name,
            });
            logger.log(
              `Described ${profile.table}: ${result.batches} batch(es), ${result.calls} call(s), ` +
                `${result.retries} retr(y/ies), ${result.tokens.total} tokens`,
            );
          } else {
            failedTables.push(profile.table);
            failedTableDetails.push({ table: profile.table, reasonCode: result.reasonCode, message: truncateMessage(result.message) });
            tableStatus[i].status = 'failed';
            tableStatus[i].error = result.message;
            tableStatus[i].completedAt = new Date().toISOString();
            emitProgress({ type: 'table_error', tableName: profile.table, error: result.message });
            logger.warn(`Failed to describe ${profile.table} (${result.reasonCode})`);
          }
          await persistProgress();
        }),
      ),
    );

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
