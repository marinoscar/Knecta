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
import type { RunProgress } from '../run-progress';
import type { AgentStateType } from '../state';
import type { OSIDataset } from '../osi/types';
import { createConcurrencyLimiter } from '../utils/concurrency';
import { injectFieldDataTypes } from '../utils/inject-field-data-types';
import { FailedTable, RunDescribeReport, truncateMessage } from '../report/run-report';
import { describeTable, DescribeTableResult } from '../describe/describe-table';
import { describeUsageBlock } from '../prompts/observed-usage-block';
import { givenCall, type GivenCall } from '../../context/given-context';
import { tableId } from '../../evidence/claims';
import { usageByTable } from '../../evidence/observed-usage';
import { countFieldsWithInstructions, countFieldsWithoutSynonyms } from '../describe/describe-output';
import { tableConcurrency } from '../utils/source-reads';
import type { ColumnInfo } from '../../../connections/drivers/driver.interface';
import type { TableProfile } from '../profile/table-profile';
import { contextOfCall } from '../../context/run-call-context';
import { endsAllCalls, PhaseWindow, usesMarkedCache } from '../../context/context-window';
import { describeCharacters } from '../context-check';

const logger = new Logger('DescribeDatasets');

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
  progress: RunProgress,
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

    // Tables that failed profiling stay failed; their order is kept
    const failedTables: string[] = [...(state.failedTables ?? [])];
    const failedTableDetails: FailedTable[] = [...(state.failedTableDetails ?? [])];
    const names: string[] = [];
    // A query dataset keeps its name: it is described again, never created by a run
    for (const p of profiles) names.push(p.queryDataset ?? datasetNameFor({ sourceKey: p.sourceKey, schema: p.schema, table: p.name }, names));
    const stored: unknown[] = definitionOf(state.regeneration?.base)?.datasets ?? [];
    const results: (OSIDataset | null)[] = new Array(profiles.length).fill(null);
    const tokensUsed = { ...state.tokensUsed };
    const report: RunDescribeReport = { calls: 0, batches: 0, retries: 0, droppedNames: 0, needsReview: [], fieldsWithoutSynonyms: 0, fieldsWithInstructions: 0, numberFormats: { accepted: 0, dropped: 0 } };
    let completed = failedTables.length;

    // A table that could not be profiled counts as done here
    progress.counted('describe_datasets', completed, totalTables);

    const usage = usageByTable(state.usage ?? []);
    const calls: GivenCall[] = [];
    let refusal: Error | null = null;
    // The provider keeps the context for the next calls once the first one has
    // answered: describe one table, then the others at the same time
    const contextOf = (i: number) =>
      contextOfCall(state, {
        step: 'describe_datasets',
        phase: 'describe',
        tables: state.tables.slice(positions[i], positions[i] + 1),
        promptCharacters: () => describeCharacters(profiles[i], state, settings.columnsPerCall, usage),
      });
    // Its first part is the same for every table
    const cacheContext = profiles.length > 1 && usesMarkedCache(llm, contextOf(0));
    let cacheWritten: Promise<unknown> | null = null;
    const limit = createConcurrencyLimiter(tableConcurrency());
    await Promise.allSettled(
      profiles.map((profile, i) => {
        const named = namedSource(profile.sourceKey, sources);
        const before = cacheContext ? cacheWritten : null;
        const described = limit(async () => {
          await before;
          // No other call would be answered either: the run fails
          if (refusal) return;
          emitProgress({
            type: 'progress',
            currentTable: positions[i] + 1,
            totalTables,
            tableName: profile.table,
            ...named,
            phase: 'generate',
          });

          const table = state.tables[positions[i]];
          const used = profile.queryDataset || !table ? undefined : usage.get(tableId(table));
          const context = contextOf(i);
          let result: DescribeTableResult;
          try {
            result = await describeTable(llm, profile, {
              databaseName: databaseOfProfile(profile, sources),
              connection: promptConnection(profile.sourceKey, sources),
              datasetName: names[i],
              modelName,
              instructions: context,
              ...(used ? { usageOf: (columns: string[]) => describeUsageBlock(used, columns) } : {}),
              columnsPerCall: settings.columnsPerCall,
              window: settings.window,
              cacheContext,
            });
          } catch (err) {
            if (endsAllCalls(err)) {
              refusal ??= err;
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
            if (table) calls.push(givenCall(state, 'describe_datasets', [table], context));
            report.needsReview.push(...result.needsReview);
            report.numberFormats!.accepted += result.numberFormats.accepted;
            report.numberFormats!.dropped += result.numberFormats.dropped;
            report.fieldsWithoutSynonyms = (report.fieldsWithoutSynonyms ?? 0) + countFieldsWithoutSynonyms(result.dataset);
            report.fieldsWithInstructions = (report.fieldsWithInstructions ?? 0) + countFieldsWithInstructions(result.dataset);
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
            emitProgress({ type: 'table_error', tableName: profile.table, ...named, error: result.message });
            logger.warn(`Failed to describe ${profile.table} (${result.reasonCode})`);
          }
          progress.counted('describe_datasets', completed, totalTables);
        });
        cacheWritten ??= described.catch(() => undefined);
        return described;
      }),
    );
    if (refusal) throw refusal;

    return {
      datasets: results.filter((d): d is OSIDataset => d !== null),
      // Per-table metrics are no longer generated here (SMQ.8 owns metrics)
      tableMetrics: [],
      failedTables,
      failedTableDetails,
      describeReport: report,
      calls,
      tokensUsed,
    };
  };
}
