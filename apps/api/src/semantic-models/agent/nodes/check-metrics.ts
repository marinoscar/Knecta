/**
 * `check_metrics` (SMQ.8, #316): the deterministic checks and the dry run of
 * every proposed metric (`metrics/metric-checks.ts`). Kept metrics become the
 * model's metrics (`needs_review`, check `passed` or `inconclusive`,
 * or `not_checked` for one over several sources, #644);
 * rejected ones stay out of the document and are stored as rejected proposal
 * elements by `persist_model`. A plain aggregate records the field's default
 * aggregation in its Knecta extension instead.
 *
 * #563: metrics the warehouse refused get one repair call together
 * (`metrics/repair-metrics.ts`); the rest of the node sees its result.
 *
 * The dry run goes through the read-only validated path only
 * (`createValidatedMetricDryRunner` → `runValidatedQuery`). Logs hold metric
 * names, counts and reason codes: never an expression, SQL or a value.
 */
import { Logger } from '@nestjs/common';
import { AgentStateType } from '../state';
import type { DiscoveryService } from '../../../discovery/discovery.service';
import type { CrossSourceDiscovery } from '../../sources/cross-source-relation';
import { CROSS_SOURCE_ENGINE_TYPE, isCrossSourceQueryDataset } from '../../sources/dataset-relation';
import { applyDefaultAggregations, checkMetrics, createEngineMetricDryRunner, createValidatedMetricDryRunner, type CheckMetricsOptions, type MetricDryRunner, type MetricOutcome } from '../metrics/metric-checks';
import type { RunProgress } from '../run-progress';
import { SourceReads } from '../utils/source-reads';
import { connectionOfDataset, severalSources, sourceAt } from '../../sources/run-sources';
import { repairFailedMetrics } from '../metrics/repair-metrics';
import { warehouseEngineName } from '../metrics/warehouse-engine';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { contextOfCall } from '../../context/run-call-context';
import { tablesOfDatasets } from '../../context/sections/section-vocabulary';
import type { PhaseWindow } from '../../context/context-window';

const logger = new Logger('CheckMetrics');

export interface CheckMetricsSettings {
  dryRunEnabled: boolean;
  /** `dataAgent.valueIndex.denyPatterns`: no value of a column they name is looked up. */
  denyPatterns?: readonly string[];
}

/** #563: the model of the one repair call; without it nothing is repaired. */
export interface CheckMetricsRepair {
  llm: BaseChatModel;
  emitProgress: (event: object) => void;
  /** The model of the `metrics` phase and its context window. */
  window?: PhaseWindow;
}

export function createCheckMetricsNode(
  discoveryService: Pick<DiscoveryService, 'validateQuery' | 'executeQuery'> | null,
  progress: RunProgress,
  runId: string,
  settings: CheckMetricsSettings,
  repair?: CheckMetricsRepair,
) {
  return async (state: AgentStateType) => {
    const proposals = state.proposedMetrics ?? [];
    const proposal = state.metricsProposal ? { ...state.metricsProposal, dryRunEnabled: settings.dryRunEnabled } : null;
    if (proposals.length === 0) {
      return { metricOutcomes: [], modelMetrics: [], metricsProposal: proposal };
    }
    const canDryRun =
      !!discoveryService && typeof discoveryService.validateQuery === 'function' && typeof discoveryService.executeQuery === 'function';
    const ctx = {
      datasets: state.datasets,
      relationships: state.relationships ?? [],
      profiles: state.tableProfiles ?? [],
      foreignKeys: state.foreignKeys ?? [],
      sources: state.sources,
    };
    const reads = new SourceReads();
    /** A metric is run in the source of its datasets (the checks let none of two sources through). */
    const connectionOf = (datasets: string[]) =>
      connectionOfDataset(state.datasets.find((d) => datasets.includes(d.name)), state.sources);
    const dryRunInOwnSource: MetricDryRunner = async (sql, datasets, onRow) => {
      const at = connectionOf(datasets);
      if (!at) throw new Error('The source of the metric is not known');
      return reads.run({ key: at.sourceKey, connectionId: at.connectionId }, () =>
        createValidatedMetricDryRunner(discoveryService!, at.connectionId, at.database, onRow)(sql),
      );
    };
    // Warehouse errors stay in this map, for the repair prompt only
    const errors = new Map<string, string>();
    const opts: CheckMetricsOptions = {
      dryRunEnabled: settings.dryRunEnabled,
      denyPatterns: settings.denyPatterns,
      dryRun: canDryRun ? dryRunInOwnSource : undefined,
      // #676: a formula over a dataset whose query reads several sources runs in DuckDB
      dryRunInEngine:
        canDryRun && state.sources && typeof (discoveryService as Partial<CrossSourceDiscovery>).openReadOnlySession === 'function'
          ? (sql, _datasets, onRow) => createEngineMetricDryRunner(discoveryService as typeof discoveryService & CrossSourceDiscovery, { semantic_model: [{ name: 'check', datasets: state.datasets }] }, state.sources!, {}, onRow)(sql)
          : undefined,
      onQueryFailed: (name, error) => errors.set(name, error),
    };
    const inEngine = (names: string[]) => {
      const used = state.datasets.filter((d) => names.includes(d.name));
      return used.length > 0 && used.every((d) => isCrossSourceQueryDataset(d, state.sources ?? []));
    };
    const engineOf = (o: MetricOutcome) =>
      warehouseEngineName(
        inEngine(o.evidence.datasetsUsed)
          ? CROSS_SOURCE_ENGINE_TYPE
          : sourceAt({ sourceKey: connectionOf(o.evidence.datasetsUsed)?.sourceKey }, state.sources)?.dbType,
      );
    const counted = (checked: number) => progress.counted('check_metrics', checked, proposals.length);
    counted(0);
    let outcomes = await checkMetrics(proposals, ctx, opts, counted);
    let tokensUsed = state.tokensUsed;
    let repairCounts: { repairAttempted: number; repaired: number } | null = null;
    if (repair && errors.size > 0) {
      const result = await repairFailedMetrics({
        llm: repair.llm,
        engine: warehouseEngineName(state.sources[0]?.dbType),
        ...(severalSources(state.sources) ? { engineOf } : {}),
        proposals,
        outcomes,
        errors,
        ctx,
        opts,
        contextOf: (failed, promptCharacters) => {
          const names = new Set(failed.flatMap((o) => o.evidence.datasetsUsed));
          const tables = tablesOfDatasets(ctx.datasets.filter((d) => names.has(d.name)), state.sources);
          return contextOfCall(state, { step: 'check_metrics', phase: 'metrics', tables, promptCharacters });
        },
        window: repair.window,
      });
      outcomes = result.outcomes;
      if (result.attempted > 0) {
        repairCounts = { repairAttempted: result.attempted, repaired: result.repaired };
        tokensUsed = {
          prompt: tokensUsed.prompt + result.usage.prompt,
          completion: tokensUsed.completion + result.usage.completion,
          total: tokensUsed.total + result.usage.total,
        };
        repair.emitProgress({ type: 'token_update', tokensUsed });
        logger.log(
          `Run ${runId}: ${result.repaired} of ${result.attempted} metrics that did not run were repaired${result.failure ? ` (${result.failure})` : ''}`,
        );
      }
    }
    const { datasets, recorded } = applyDefaultAggregations(state.datasets, outcomes);
    // The normalised expression is for the duplicate check only: not kept in state
    const stored = outcomes.map(({ normalised: _n, ...o }) => o);

    const kept = stored.filter((o) => o.kept);
    const reasons: Record<string, number> = {};
    for (const o of stored) if (!o.kept && o.reasonCode) reasons[o.reasonCode] = (reasons[o.reasonCode] ?? 0) + 1;

    const keptAs = (status: MetricOutcome['checkStatus']) => kept.filter((o) => o.checkStatus === status).length;
    logger.log(
      `Run ${runId}: ${kept.length} of ${stored.length} metrics kept (${keptAs('inconclusive')} inconclusive, ` +
        `${keptAs('not_checked')} across sources); rejected ${JSON.stringify(reasons)}; ${recorded.length} default aggregations recorded`,
    );
    return {
      metricOutcomes: stored,
      modelMetrics: kept.map((o) => o.metric),
      ...(recorded.length > 0 ? { datasets } : {}),
      sourceDurations: reads.durations(),
      metricsProposal: proposal && repairCounts ? { ...proposal, ...repairCounts } : proposal,
      ...(repairCounts ? { tokensUsed } : {}),
    };
  };
}
