/**
 * Dry-runs the metrics of the stored model on the warehouse (OD.10, #578),
 * through the validated path of generation (`createValidatedMetricDryRunner`).
 * Nothing is stored, and no finding holds a formula or a warehouse message.
 */
import type { WarehouseErrorClass } from '../../../../connections/drivers/warehouse-error';
import {
  CROSS_SOURCE_METRIC,
  checkMetricStatic,
  createEngineMetricDryRunner,
  createValidatedMetricDryRunner,
  dryRunMetric,
  metricFragment,
  type CheckMetricsOptions,
  type MetricReasonCode,
} from '../../../../semantic-models/agent/metrics/metric-checks';
import { portableMetricExpression } from '../../../../semantic-models/agent/metrics/portable-expression';
import { metricCheckContext, metricProposalFromFragment } from '../../../../semantic-models/elements/metric-recheck';
import { documentDatasets } from '../../../../semantic-models/elements/relationship-recheck';
import type { DependencyIndex } from '../../dependency-index';
import { doctorSubject, emptyAffects, type DoctorEvidence, type DoctorSeverity } from '../../doctor.types';
import type { RunSource } from '../../../../semantic-models/sources/run-sources';
import { doctorReason, firstNames } from '../check-helpers';
import {
  aboutInput,
  engineDiscovery,
  examineElements,
  testedOn,
  warehouseOfDatasets,
  type ElementOutcome,
  type ExaminationWarehouse,
  type FullCheckContext,
  type FullCheckResult,
  type NoWarehouse,
  type WatchedWarehouse,
} from './examination';
import { groupTestOf, groupTestSelect, readGroupCounts, testDimensions } from './metric-null-groups';
import { elementsToExamine, type ExaminedElementRow } from './model-elements';
import type { ValueIndexFieldStat } from '../ontology-checks';

export interface MetricDryRunInput {
  /** The stored document; never changed. */
  model: unknown;
  elements: readonly ExaminedElementRow[];
  index: DependencyIndex;
  /** Metrics whose failure is known (`knownFailures`): not run, and not counted as unchecked. */
  known: ReadonlySet<string>;
  /** The sources of the model: with them the dry run reads a query dataset through its query (#675). */
  sources?: readonly RunSource[];
  /** Tells which fields have few values, for the test by group (#883). Absent: only yes/no fields are used. */
  fieldStats?: readonly ValueIndexFieldStat[];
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
  /** It runs, and is empty for groups that have rows (#883). */
  | { status: 'null_groups'; evidence: DoctorEvidence }
  /** `runs`: the warehouse accepts the formula, but it gives no value. */
  | { status: 'failed'; runs: boolean; evidence: DoctorEvidence }
  | { status: 'inconclusive'; connectionFailed: boolean; evidence: DoctorEvidence };

type Failure = Extract<DryRunVerdict, { status: 'failed' }>;
type Inconclusive = Extract<DryRunVerdict, { status: 'inconclusive' }>;

const inconclusive = (evidence: DoctorEvidence, connectionFailed = false): Inconclusive => ({ status: 'inconclusive', connectionFailed, evidence });

/** `examined`: keys of the metrics whose test ran, also without a result. */
export async function runMetricDryRuns(ctx: FullCheckContext, input: MetricDryRunInput): Promise<FullCheckResult & { examined: string[] }> {
  type Element = ReturnType<typeof elementsToExamine>[number]['element'];
  const elements = elementsToExamine(input.model, input.elements, 'metric', input.known);

  const result = await examineElements(ctx, {
    layer: 'semantic_model',
    elements,
    max: input.max,
    // One that is decided without a warehouse is reported even when its connection is down
    place: ({ element }) => {
      const { place, verdict } = placeOf(element);
      return verdict ? 'not_needed' : place;
    },
    unplaced: ({ element }) => {
      const { place, verdict, on, sourcesUsed } = placeOf(element);
      const reason = sourcesUsed || place === 'cross_source' ? CROSS_SOURCE_METRIC : (place as NoWarehouse);
      return outcomeOf(element, verdict ?? inconclusive({ reason, ...(sourcesUsed ? { sourceKeys: sourcesUsed } : {}) }), on);
    },
    examine: async ({ element }, watched) => outcomeOf(element, await judge(element, watched), watched.warehouse),
  });
  return { ...result, examined: result.examined.map((i) => elements[i].element.key) };

  function outcomeOf(element: Element, verdict: DryRunVerdict, warehouse: ExaminationWarehouse | null): ElementOutcome {
      if (verdict.status === 'passed') return { finding: null };
      const subject = doctorSubject.metric(element.key);
      const base = { layer: 'semantic_model' as const, subject, concepts: input.index.conceptsOf(subject), affects: emptyAffects(), evidence: { ...verdict.evidence, ...testedOn(warehouse) } };
      if (verdict.status === 'inconclusive') {
        return { finding: { ...base, code: 'metric_dry_run_inconclusive', severity: 'inconclusive' }, connectionFailed: verdict.connectionFailed };
      }
      // Nobody but a person can say that 0 is the right answer there, so it is no fault
      if (verdict.status === 'null_groups') return { finding: { ...base, code: 'metric_null_for_groups', severity: 'info' } };
      // No value, or a formula that runs in the form the Data Agent uses: worth a look, but not broken
      const severity: DoctorSeverity = verdict.runs ? 'degraded' : 'breaking';
      return { finding: { ...base, code: 'metric_dry_run_failed', severity } };
  }

  /**
   * The source its datasets are in: those of the formula, else the one it is stored on.
   * With several sources, `verdict` is set when no warehouse is needed, and `on` is the
   * source that verdict is about, if it is about one.
   */
  function placeOf(element: Element): {
    place: ExaminationWarehouse | NoWarehouse;
    verdict?: DryRunVerdict;
    on: ExaminationWarehouse | null;
    sourcesUsed?: string[];
  } {
    if (!ctx.warehouseOf) return { place: ctx.warehouse, on: null };
    const home = element.dataset ? ctx.warehouseOf(element.dataset) : null;
    const first = checkStatic(element, home ?? ctx.warehouse);
    const { datasetsUsed, sourcesUsed } = first;
    const place = sourcesUsed ? 'cross_source' : datasetsUsed.length > 0 ? warehouseOfDatasets(ctx, datasetsUsed) : (home ?? 'source_unresolved');
    const placed = typeof place === 'string' ? null : place;
    // The formula depends on the engine it is written for
    const { verdict, missing } = placed ? checkStatic(element, placed) : first;
    return { place, verdict, on: missing ? sourceOfMissing(missing, element.dataset) : placed, sourcesUsed };
  }

  /** The source of the datasets that the missing columns name; null unless it is one and the same for all. */
  function sourceOfMissing(missing: readonly string[], home?: string): ExaminationWarehouse | null {
    const names = documentDatasets(input.model).map((d) => d.name);
    const holders = missing.flatMap((column) => {
      if (column.startsWith('(unqualified).')) return [home];
      const named = names.filter((name) => column.toLowerCase().startsWith(`${name.toLowerCase()}.`));
      return named.length > 0 ? named : [undefined];
    });
    const sources = holders.map((name) => (name ? (ctx.warehouseOf?.(name) ?? null) : null));
    return sources.every((s) => s !== null && s.sourceKey === sources[0]?.sourceKey) ? (sources[0] ?? null) : null;
  }

  /** What can be said without the warehouse; `verdict` is set when that decides it. */
  function checkStatic({ name, fragment, dataset }: Element, { databaseType }: ExaminationWarehouse) {
    const proposal = metricProposalFromFragment(name, fragment, databaseType);
    const context = { ...metricCheckContext(input.model, dataset), sources: input.sources };
    if (proposal.expression.trim() === '') {
      return { proposal, context, datasetsUsed: [] as string[], sourcesUsed: undefined, missing: undefined, verdict: inconclusive({ reason: 'no_expression' }) };
    }

    // Only what keeps the formula from running counts here: a plain aggregate, a summed key or a
    // repeated metric is a matter of review, and it still runs
    const { evidence: stat } = checkMetricStatic(proposal, context);
    const refused = (reason: MetricReasonCode, evidence: DoctorEvidence = {}): Failure => ({ status: 'failed', runs: false, evidence: { reason, ...evidence } });
    const decided = (): DryRunVerdict | undefined => {
      if (stat.checks.parses === 'failed') return inconclusive({ reason: 'parse_error' });
      if (stat.checks.columns_exist === 'failed') return refused('column_missing', { missing: firstNames(stat.missingColumns ?? []) });
      if (stat.checks.join_path === 'failed') return refused('no_join_path', { datasets: firstNames(stat.datasetsUsed) });
      return undefined;
    };
    return { proposal, context, datasetsUsed: stat.datasetsUsed, sourcesUsed: stat.sourcesUsed, missing: stat.missingColumns, verdict: decided() };
  }

  async function judge(element: Element, watched: WatchedWarehouse): Promise<DryRunVerdict> {
    const { connectionId, databaseName } = watched.warehouse;
    const { proposal, context, verdict } = checkStatic(element, watched.warehouse);
    if (verdict) return verdict;

    const engine = engineDiscovery(ctx, watched);
    const runnersOf = (onRow?: (values: readonly unknown[]) => void): CheckMetricsOptions => ({
      dryRunEnabled: true,
      dryRun: createValidatedMetricDryRunner(watched.client, connectionId, databaseName, onRow),
      // #676: a formula over a dataset whose query reads several sources is computed in DuckDB,
      // each table read on its own connection within the time the examination has left
      ...(engine && input.sources
        ? {
            dryRunInEngine: createEngineMetricDryRunner(
              engine,
              input.model,
              input.sources,
              { deadlineAt: ctx.gate.deadlineAt, signal: ctx.gate.signalOf(watched.warehouse) },
              onRow,
            ),
          }
        : {}),
    });
    const dryRun = async (expression: string): Promise<DryRunVerdict> => {
      const run = await dryRunMetric(metricFragment({ ...proposal, expression }), context, runnersOf());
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
      return inconclusive({ reason: doctorReason(run.reason ?? 'dry_run_error'), ...aboutInput(run.input) });
    };

    /**
     * #883: the formula by group. One dimension after the other, and the first that shows an empty
     * group ends it. Inconclusive only when no dimension could be judged; a formula or a model with
     * nothing to test by passed its dry run, and that is all.
     */
    const byGroups = async (): Promise<DryRunVerdict> => {
      const test = groupTestOf(proposal.expression);
      if (!test) return { status: 'passed' };
      const dimensions = testDimensions({
        model: input.model,
        context,
        expression: test.expression,
        fieldStats: input.fieldStats ?? [],
        reachable: (dataset) => {
          const place = warehouseOfDatasets(ctx, [dataset]);
          return typeof place !== 'string' && place.sourceKey === watched.warehouse.sourceKey && place.databaseName === databaseName;
        },
      });
      let judged = false;
      let notJudged: Inconclusive | null = null;
      for (const { dataset, column, name } of dimensions) {
        let row: readonly unknown[] = [];
        const run = await dryRunMetric(metricFragment({ ...proposal, expression: test.expression }), context, {
          ...runnersOf((values) => (row = values)),
          byGroup: { dataset, column, expressions: test.expressions, select: groupTestSelect },
        });
        // No statement for this dimension: a dataset beside the formula that one statement cannot read with it
        if (run.stage === 'build') continue;
        if (run.outcome === 'passed') {
          judged = true;
          const { groups, emptyGroups, comparable } = readGroupCounts(row);
          if (comparable && emptyGroups > 0) return { status: 'null_groups', evidence: { dimension: name, groups, emptyGroups } };
          continue;
        }
        const failure = watched.lastFailure();
        const connectionFailed = failure?.class === 'connection';
        const reason = failure ? (NOT_JUDGED[failure.class] ?? 'query_failed') : run.outcome === 'failed' ? 'query_failed' : doctorReason(run.reason ?? 'dry_run_error');
        notJudged ??= inconclusive({ reason, dimension: name, ...(failure?.engineCode ? { engineCode: failure.engineCode } : {}), ...aboutInput(run.input) }, connectionFailed);
        if (connectionFailed) return notJudged;
        // The next statement reads the same tables
        if (failure?.class === 'timeout' || failure?.class === 'unavailable') break;
      }
      return !judged && notJudged ? notJudged : { status: 'passed' };
    };

    const stored = await dryRun(proposal.expression);
    if (stored.status === 'passed') return byGroups();
    if (stored.status !== 'failed' || stored.runs) return stored;
    // The Data Agent uses the portable form, so a stored formula that this warehouse refuses can
    // still answer questions; exports and other readers of the model get the stored one
    const portable = portableMetricExpression(proposal.expression);
    if (portable === proposal.expression) return stored;
    const again = await dryRun(portable);
    if (again.status === 'inconclusive') return again;
    const portableFormRuns = again.status !== 'failed' || again.runs;
    return { status: 'failed', runs: portableFormRuns, evidence: { ...stored.evidence, portableFormRuns } };
  }
}
