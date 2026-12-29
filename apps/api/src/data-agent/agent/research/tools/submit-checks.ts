import type { DiscoveryService } from '../../../../discovery/discovery.service';
import type { QueryResult } from '../../../../connections/drivers';
import type { GuardSettings } from '../../../../common/schemas/settings.schema';
import type { ContextPack, ContextPackDataset } from '../../../../ontologies/grounding/grounding.types';
import { adaptedMetrics, metricUsage } from '../../evidence/build-evidence';
import { analyzeSql, sqlDialectOf } from '../../../../common/sql/sql-analysis';
import type { EmptyResultProbeInfo, PeriodCoverage } from '../../types';
import { queryDatasetFields } from '../../utils/dataset-queries';
import { runEmptyResultProbe } from '../../utils/empty-result-probe';
import { extractLiteralFilters, isEmptyResult, isPeriodFilter, resolveFilters, type ProbeDataset } from '../../utils/filter-probe';
import { checkPeriodCoverage, hasNoData, readPeriods, type PeriodReadInput } from '../../utils/period-coverage';
import { resultGroupColumns, statementFanOut, type StatementFanOut } from '../../utils/statement-fan-out';
import type { QueryExecutionRecord } from '../../utils/validated-query';
import type { InvestigationConnection, StatementCheckOutcome } from './statement-checks';

/**
 * The checks only a submitted statement gets (#859; DATA_AGENT_RESEARCH.md
 * section 11, "Checks at submit"): fan-out and metric conformance before it is
 * sent, an empty result and the period after it ran. A check that cannot be
 * made is `inconclusive` and rejects nothing; the finding carries it.
 */

export interface AnswerCheck {
  fanOut: StatementFanOut;
  /** Output columns that define one result row, for the grain check. */
  groupByColumns: string[];
  checks: { fanOut: StatementCheckOutcome; metrics: StatementCheckOutcome };
  rejection: { code: 'fan_out' | 'metric_adapted'; names: string[]; message: string } | null;
}

const lc = (s: string) => s.toLowerCase();
const quoted = (names: readonly string[]) => names.map((n) => `"${n}"`).join(', ');

/** Checks 4 and 5. Sends nothing. */
export function checkAnswer(input: {
  sql: string;
  measures: string[];
  datasets: string[];
  relationships: string[];
  connection: InvestigationConnection;
  pack: ContextPack;
  metricConformance: boolean;
}): AnswerCheck {
  const { sql, measures, pack } = input;
  const dialect = sqlDialectOf(input.connection.databaseType);
  const fanOut = statementFanOut({
    sql,
    dialect,
    datasets: pack.datasets.filter((d) => input.datasets.includes(d.name)),
    edges: pack.relationships.filter((e) => input.relationships.includes(e.relationshipName)),
    declaredMeasures: measures,
  });
  const checks: AnswerCheck['checks'] = { fanOut: fanOut.checked ? 'passed' : 'inconclusive', metrics: input.metricConformance ? 'passed' : 'off' };
  const result = (rejection: AnswerCheck['rejection']): AnswerCheck => ({ fanOut, groupByColumns: resultGroupColumns(sql, dialect), checks, rejection });

  if (fanOut.classification !== 'safe') {
    checks.fanOut = 'failed';
    checks.metrics = input.metricConformance ? 'not_run' : 'off';
    return result({
      code: 'fan_out',
      names: fanOut.measureDatasets,
      message: `A join repeats rows of ${quoted(fanOut.measureDatasets)} before they are aggregated, so its figures are counted more than once. Aggregate it on its own, in a CTE at the grain of the join, then join the result.`,
    });
  }
  if (!input.metricConformance) return result(null);
  if (!dialect || !analyzeSql(sql, dialect).parsed) {
    checks.metrics = 'inconclusive';
    return result(null);
  }
  // One metric named two ways is one metric: its name, or `dataset.metric`
  const named = new Set(measures.flatMap((m) => [lc(m), lc(m.slice(m.lastIndexOf('.') + 1))]));
  const applied = new Set(metricUsage([sql], pack.metrics).filter((m) => m.usage === 'verbatim').map((m) => m.name));
  const isField = (name: string) => measures.some((m) => lc(m) !== lc(name) && lc(m).endsWith(`.${lc(name)}`));
  const adapted = [
    ...adaptedMetrics(sql, pack.metrics),
    ...pack.metrics.filter((m) => named.has(lc(m.name)) && !isField(m.name) && !applied.has(m.name)),
  ];
  if (adapted.length === 0) return result(null);
  checks.metrics = 'failed';
  const names = [...new Set(adapted.map((m) => m.name))];
  const definitions = names.map((n) => `${quoted([n])} = ${pack.metrics.find((m) => m.name === n)!.expression}`).join('; ');
  return result({
    code: 'metric_adapted',
    names,
    message: `The statement does not apply the definition of ${quoted(names)}. Use it exactly: ${definitions}. If you mean another figure, give it another name and leave the metric out of \`measures\`.`,
  });
}

export interface ResultExamination {
  outcome: StatementCheckOutcome;
  /** Columns whose filter matches no row on its own; a period is never one of them. Empty when there is nothing to correct. */
  emptyFilters: string[];
  probe: EmptyResultProbeInfo | null;
  /** Null when the guard is off or the statement asks for no period. */
  periodCoverage: PeriodCoverage | null;
}

const probeDataset = (d: ContextPackDataset): ProbeDataset => ({ name: d.name, source: d.source, yaml: d.yaml, ...queryDatasetFields(d) });

/** Checks 8 and 9, as the Executor makes them, with no repair: the model corrects its own filter. */
export async function examineResult(input: {
  sql: string;
  result: QueryResult;
  /** Pack datasets the statement reads. */
  datasets: ContextPackDataset[];
  pack: ContextPack;
  groupByColumns: string[];
  connection: InvestigationConnection;
  discoveryService: Pick<DiscoveryService, 'validateQuery' | 'executeQuery'>;
  guards: Pick<GuardSettings, 'emptyResultProbe' | 'periodCoverage'>;
  denyPatterns: readonly string[];
  today: string;
  todayZone?: string;
  maxRows: number;
  onExecuted?: (run: QueryExecutionRecord) => void;
}): Promise<ResultExamination> {
  const { sql, result, pack, connection, guards, today, groupByColumns } = input;
  const datasets = input.datasets.map(probeDataset);
  const period: PeriodReadInput = { sql, databaseType: connection.databaseType, datasets, timeRanges: pack.timeRanges, today, todayZone: input.todayZone };
  const coverageOn = guards.periodCoverage?.enabled !== false;
  const out: ResultExamination = { outcome: guards.emptyResultProbe.enabled ? 'passed' : 'off', emptyFilters: [], probe: null, periodCoverage: null };

  let ranges: PeriodReadInput['timeRanges'] = [];
  if (guards.emptyResultProbe.enabled && !result.truncated && isEmptyResult(sql, result.rows, groupByColumns)) {
    const run = await runEmptyResultProbe({
      discoveryService: input.discoveryService,
      connectionId: connection.connectionId,
      databaseName: connection.databaseName,
      databaseType: connection.databaseType,
      sql,
      maxFilters: guards.emptyResultProbe.maxFilters,
      denyPatterns: [...input.denyPatterns],
      datasets,
      fieldValues: pack.fieldValues,
      valueMatches: pack.valueMatches,
      groupByColumns,
      maxRows: input.maxRows,
      today,
      periods: coverageOn
        ? readPeriods(period).periods.filter((p) => !pack.timeRanges?.some((r) => r.dataset === p.dataset && r.field === p.field))
        : [],
      repair: async () => null,
      ...(input.onExecuted ? { onExecuted: (_role, record) => input.onExecuted!(record) } : {}),
    });
    out.probe = run?.info ?? null;
    ranges = run?.timeRanges ?? [];
    if (run?.info.outcome === 'inconclusive') out.outcome = 'inconclusive';
    if (run?.info.outcome === 'unmatched') {
      // A period with no data is said, never moved to match the data (#855)
      const { resolved } = resolveFilters(extractLiteralFilters(sql, guards.emptyResultProbe.maxFilters), datasets);
      const periods = new Set(resolved.filter(isPeriodFilter).map((r) => r.filter.column));
      out.emptyFilters = [...new Set(run.info.unmatched)].filter((column) => !periods.has(column));
      if (out.emptyFilters.length > 0) out.outcome = 'failed';
    }
  }
  if (coverageOn) {
    out.periodCoverage = checkPeriodCoverage({
      ...period,
      timeRanges: [...(ranges ?? []), ...(pack.timeRanges ?? [])],
      noData: hasNoData(sql, result.columns, result.rows, groupByColumns),
    });
  }
  return out;
}
