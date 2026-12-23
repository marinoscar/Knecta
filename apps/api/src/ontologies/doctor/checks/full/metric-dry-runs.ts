/**
 * Dry-runs the metrics of the stored model on the warehouse (OD.10, #578),
 * through the validated path of generation (`createValidatedMetricDryRunner`).
 * Nothing is stored, and no finding holds a formula or a warehouse message.
 */
import type { WarehouseErrorClass } from '../../../../connections/drivers/warehouse-error';
import {
  checkMetricStatic,
  createValidatedMetricDryRunner,
  dryRunMetric,
  metricFragment,
  type MetricReasonCode,
} from '../../../../semantic-models/agent/metrics/metric-checks';
import { portableMetricExpression } from '../../../../semantic-models/agent/metrics/portable-expression';
import { metricCheckContext, metricProposalFromFragment } from '../../../../semantic-models/elements/metric-recheck';
import type { DependencyIndex } from '../../dependency-index';
import { doctorSubject, emptyAffects, type DoctorEvidence, type DoctorSeverity } from '../../doctor.types';
import { firstNames } from '../check-helpers';
import { examineElements, type ElementOutcome, type FullCheckContext, type FullCheckResult, type WatchedWarehouse } from './examination';
import { elementsToExamine, type ExaminedElementRow } from './model-elements';

export interface MetricDryRunInput {
  /** The stored document; never changed. */
  model: unknown;
  elements: readonly ExaminedElementRow[];
  index: DependencyIndex;
  /** Metrics whose failure is known (`knownFailures`): not run, and not counted as unchecked. */
  known: ReadonlySet<string>;
  /** `ontologyDoctor.full.maxMetrics`. */
  max: number;
}

/** Why a dry run did not judge the formula. */
const NOT_JUDGED: Partial<Record<WarehouseErrorClass, string>> = {
  connection: 'connection_failed',
  timeout: 'timeout',
  permission: 'permission_denied',
  unsupported: 'unsupported_engine',
  unavailable: 'warehouse_unavailable',
};

type DryRunVerdict =
  | { status: 'passed' }
  /** `runs`: the warehouse accepts the formula, but it gives no value. */
  | { status: 'failed'; runs: boolean; evidence: DoctorEvidence }
  | { status: 'inconclusive'; connectionFailed: boolean; evidence: DoctorEvidence };

type Failure = Extract<DryRunVerdict, { status: 'failed' }>;
type Inconclusive = Extract<DryRunVerdict, { status: 'inconclusive' }>;

const inconclusive = (evidence: DoctorEvidence, connectionFailed = false): Inconclusive => ({ status: 'inconclusive', connectionFailed, evidence });

/** `examined`: keys of the metrics whose test ran, also without a result. */
export async function runMetricDryRuns(ctx: FullCheckContext, input: MetricDryRunInput): Promise<FullCheckResult & { examined: string[] }> {
  const { connectionId, databaseName, databaseType } = ctx.warehouse;
  const elements = elementsToExamine(input.model, input.elements, 'metric', input.known);

  const result = await examineElements(ctx, {
    layer: 'semantic_model',
    elements,
    max: input.max,
    examine: async ({ element }, watched): Promise<ElementOutcome> => {
      const verdict = await judge(element.name, element.fragment, element.dataset, watched);
      if (verdict.status === 'passed') return { finding: null };
      const subject = doctorSubject.metric(element.key);
      const base = { layer: 'semantic_model' as const, subject, concepts: input.index.conceptsOf(subject), affects: emptyAffects(), evidence: verdict.evidence };
      if (verdict.status === 'inconclusive') {
        return { finding: { ...base, code: 'metric_dry_run_inconclusive', severity: 'inconclusive' }, connectionFailed: verdict.connectionFailed };
      }
      // No value, or a formula that runs in the form the Data Agent uses: worth a look, but not broken
      const severity: DoctorSeverity = verdict.runs ? 'degraded' : 'breaking';
      return { finding: { ...base, code: 'metric_dry_run_failed', severity } };
    },
  });
  return { ...result, examined: result.examined.map((i) => elements[i].element.key) };

  async function judge(name: string, fragment: Record<string, unknown>, dataset: string | undefined, watched: WatchedWarehouse): Promise<DryRunVerdict> {
    const proposal = metricProposalFromFragment(name, fragment, databaseType);
    if (proposal.expression.trim() === '') return inconclusive({ reason: 'no_expression' });
    const context = metricCheckContext(input.model, dataset);

    // Only what keeps the formula from running counts here: a plain aggregate, a summed key or a
    // repeated metric is a matter of review, and it still runs
    const { evidence: stat } = checkMetricStatic(proposal, context);
    const refused = (reason: MetricReasonCode, evidence: DoctorEvidence = {}): Failure => ({ status: 'failed', runs: false, evidence: { reason, ...evidence } });
    if (stat.checks.parses === 'failed') return inconclusive({ reason: 'parse_error' });
    if (stat.checks.columns_exist === 'failed') return refused('column_missing', { missing: firstNames(stat.missingColumns ?? []) });
    if (stat.checks.join_path === 'failed') return refused('no_join_path', { datasets: firstNames(stat.datasetsUsed) });

    const dryRun = async (expression: string): Promise<DryRunVerdict> => {
      const run = await dryRunMetric(metricFragment({ ...proposal, expression }), context, {
        dryRunEnabled: true,
        dryRun: createValidatedMetricDryRunner(watched.client, connectionId, databaseName),
      });
      if (run.outcome === 'passed') return { status: 'passed' };
      const failure = watched.lastFailure();
      const engineCode: DoctorEvidence = failure?.engineCode ? { engineCode: failure.engineCode } : {};
      // The class of the error decides, not `run.outcome`: that one reads the words of the message
      // only, where a column named after a connection looks like a lost connection
      const notJudged = failure && NOT_JUDGED[failure.class];
      if (notJudged) return inconclusive({ reason: notJudged, ...engineCode }, failure.class === 'connection');
      if (failure) return { status: 'failed', runs: false, evidence: { reason: 'dry_run_failed', ...engineCode } };
      if (run.reason === 'returns_null' || run.reason === 'no_rows') return { status: 'failed', runs: true, evidence: { reason: 'returns_null' } };
      if (run.outcome === 'failed') return { status: 'failed', runs: false, evidence: { reason: 'dry_run_failed' } };
      return inconclusive({ reason: run.reason ?? 'dry_run_error' });
    };

    const stored = await dryRun(proposal.expression);
    if (stored.status !== 'failed' || stored.runs) return stored;
    // The Data Agent uses the portable form, so a stored formula that this warehouse refuses can
    // still answer questions; exports and other readers of the model get the stored one
    const portable = portableMetricExpression(proposal.expression);
    if (portable === proposal.expression) return stored;
    const again = await dryRun(portable);
    if (again.status === 'inconclusive') return again;
    const portableFormRuns = again.status === 'passed' || again.runs;
    return { status: 'failed', runs: portableFormRuns, evidence: { ...stored.evidence, portableFormRuns } };
  }
}
