/**
 * `check_metrics` (SMQ.8, #316): the deterministic checks and the dry run of
 * every proposed metric (`metrics/metric-checks.ts`). Kept metrics become the
 * model's metrics (`needs_review`, check `passed` or `inconclusive`);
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
import { SemanticModelsService } from '../../semantic-models.service';
import type { DiscoveryService } from '../../../discovery/discovery.service';
import { applyDefaultAggregations, checkMetrics, createValidatedMetricDryRunner, type CheckMetricsOptions } from '../metrics/metric-checks';
import { repairFailedMetrics } from '../metrics/repair-metrics';
import { warehouseEngineName } from '../metrics/warehouse-engine';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { PhaseWindow } from '../../context/context-window';

const logger = new Logger('CheckMetrics');

export interface CheckMetricsSettings {
  dryRunEnabled: boolean;
  /** #563: `dbType` of the connection, so the repair prompt names the engine. */
  databaseType?: string | null;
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
  connectionId: string,
  databaseName: string,
  semanticModelsService: SemanticModelsService,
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
    };
    // Warehouse errors stay in this map, for the repair prompt only
    const errors = new Map<string, string>();
    const opts: CheckMetricsOptions = {
      dryRunEnabled: settings.dryRunEnabled,
      dryRun: canDryRun ? createValidatedMetricDryRunner(discoveryService!, connectionId, databaseName) : undefined,
      onQueryFailed: (name, error) => errors.set(name, error),
    };
    let outcomes = await checkMetrics(proposals, ctx, opts);
    let tokensUsed = state.tokensUsed;
    let repairCounts: { repairAttempted: number; repaired: number } | null = null;
    if (repair && errors.size > 0) {
      const result = await repairFailedMetrics({
        llm: repair.llm,
        engine: warehouseEngineName(settings.databaseType),
        proposals,
        outcomes,
        errors,
        ctx,
        opts,
        instructions: state.instructions,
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

    await semanticModelsService
      .updateRunProgress(runId, {
        currentStep: 'check_metrics',
        currentStepLabel: 'Checking Metrics',
        completedTables: state.datasets.length,
        totalTables: state.selectedTables.length,
        failedTables: state.failedTables,
        percentComplete: 90,
        tokensUsed,
        steps: [],
      })
      .catch(() => {});

    logger.log(
      `Run ${runId}: ${kept.length} of ${stored.length} metrics kept (${kept.filter((o) => o.checkStatus === 'inconclusive').length} inconclusive); rejected ${JSON.stringify(reasons)}; ${recorded.length} default aggregations recorded`,
    );
    return {
      metricOutcomes: stored,
      modelMetrics: kept.map((o) => o.metric),
      ...(recorded.length > 0 ? { datasets } : {}),
      metricsProposal: proposal && repairCounts ? { ...proposal, ...repairCounts } : proposal,
      ...(repairCounts ? { tokensUsed } : {}),
    };
  };
}
