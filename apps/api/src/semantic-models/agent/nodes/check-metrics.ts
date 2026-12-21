/**
 * `check_metrics` (SMQ.8, #316): the deterministic checks and the dry run of
 * every proposed metric (`metrics/metric-checks.ts`). Kept metrics become the
 * model's metrics (`needs_review`, check `passed` or `inconclusive`);
 * rejected ones stay out of the document and are stored as rejected proposal
 * elements by `persist_model`. A plain aggregate records the field's default
 * aggregation in its Knecta extension instead.
 *
 * The dry run goes through the read-only validated path only
 * (`createValidatedMetricDryRunner` → `runValidatedQuery`). Logs hold metric
 * names, counts and reason codes: never an expression, SQL or a value.
 */
import { Logger } from '@nestjs/common';
import { AgentStateType } from '../state';
import { SemanticModelsService } from '../../semantic-models.service';
import type { DiscoveryService } from '../../../discovery/discovery.service';
import { applyDefaultAggregations, checkMetrics, createValidatedMetricDryRunner } from '../metrics/metric-checks';

const logger = new Logger('CheckMetrics');

export interface CheckMetricsSettings {
  dryRunEnabled: boolean;
}

export function createCheckMetricsNode(
  discoveryService: Pick<DiscoveryService, 'validateQuery' | 'executeQuery'> | null,
  connectionId: string,
  databaseName: string,
  semanticModelsService: SemanticModelsService,
  runId: string,
  settings: CheckMetricsSettings,
) {
  return async (state: AgentStateType) => {
    const proposals = state.proposedMetrics ?? [];
    const proposal = state.metricsProposal ? { ...state.metricsProposal, dryRunEnabled: settings.dryRunEnabled } : null;
    if (proposals.length === 0) {
      return { metricOutcomes: [], modelMetrics: [], metricsProposal: proposal };
    }
    const canDryRun =
      !!discoveryService && typeof discoveryService.validateQuery === 'function' && typeof discoveryService.executeQuery === 'function';
    const outcomes = await checkMetrics(
      proposals,
      {
        datasets: state.datasets,
        relationships: state.relationships ?? [],
        profiles: state.tableProfiles ?? [],
        foreignKeys: state.foreignKeys ?? [],
      },
      {
        dryRunEnabled: settings.dryRunEnabled,
        dryRun: canDryRun ? createValidatedMetricDryRunner(discoveryService!, connectionId, databaseName) : undefined,
      },
    );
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
        tokensUsed: state.tokensUsed,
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
      metricsProposal: proposal,
    };
  };
}
