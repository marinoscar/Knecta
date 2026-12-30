import { Logger } from '@nestjs/common';
import type { DiscoveryService } from '../../../discovery/discovery.service';
import type { AnswerSources } from '../../../ontologies/sources/answer-sources';
import { buildEvidence, executedStatements } from '../evidence/build-evidence';
import type { Evidence } from '../evidence/types';
import type { EmitFn } from '../graph';
import { datasetsIn, sqlDialectOf, tableRef } from '../../../common/sql/sql-analysis';
import type { StepResultData } from '../types';
import { databaseTypeOfStep } from '../utils/step-engine';
import { statementRoute, type StatementRoute } from '../utils/source-routing';
import { runValidatedQuery } from '../utils/validated-query';
import type { SqlErrorLog } from '../../diagnostics/sql-error-log';
import type { ResearchBudget } from './budget';
import { buildSecondRoute, buildTotalCheck, type CorroborationBuild } from './corroboration-sql';
import type {
  CorroborationCheck,
  CorroborationCheckName,
  CorroborationQuery,
  Finding,
  FindingCorroboration,
  FindingStatus,
  ResearchFindingRaw,
} from './types';

/**
 * Corroborate (DA4.13, #346; docs/specs/DATA_AGENT_RESEARCH.md sections 2, 3
 * and 7, "Corroborate as built"). Stage 4 of a Deep research run. Code only:
 * no model call.
 *
 * For each raw finding:
 * 1. The sub-run's verification report and guard outcomes are taken as they are.
 * 2. Total check (at most one query): the grand total of an additive measure
 *    on its own table, compared with the sum of the groups within 0.5%.
 * 3. Second route (at most one query): the same number from another metric
 *    that defines the measure on another dataset or grain, within 0.5%.
 * 4. The status, decided in code (`decideFindingStatus`).
 *
 * Every statement goes through `runValidatedQuery` (read-only validator, dry
 * run) with no repair, counts against `research.maxQueries`, and is returned
 * as a `CorroborationQuery` for `metadata.executedQueries`. When the budget
 * has no room a check is `inconclusive` with reason `budget`. Corroboration
 * runs after a cap or "Answer now" too, while `maxQueries` has room (section 7).
 *
 * Logs hold ids, outcomes, counts and timings: never SQL, a value or text.
 */

const logger = new Logger('ResearchCorroborate');

/** Relative tolerance of both checks (0.5%). */
export const CORROBORATION_TOLERANCE = 0.005;

export interface ResearchCorroborateDeps {
  /** The run's discovery service, not wrapped by the budget: corroboration counts its own statements. */
  discoveryService: Pick<DiscoveryService, 'validateQuery' | 'executeQuery'>;
  connectionId: string;
  databaseName?: string;
  /** Connection type (`DatabaseType`): the SQL dialect. */
  databaseType: string;
  /** The connections of the model, when it has several (#649): each finding is checked on the one it came from. */
  sources?: AnswerSources | null;
  budget: ResearchBudget;
  emit?: EmitFn;
  /** Called with each corroboration statement as it ends (the research graph records it, #353). */
  onQuery?: (query: CorroborationQuery) => void;
  /** DIAG2.2: categories of the statements that failed; never changes a check. */
  sqlErrors?: SqlErrorLog | null;
  /** Clock (tests). */
  now?: () => Date;
}

export interface ResearchCorroborateResult {
  /** One per raw finding except `not_run` sub-questions, in the order of `findingsRaw`. */
  findings: Finding[];
  corroboration: FindingCorroboration[];
  /** The corroboration statements that ran, in run order. */
  queries: CorroborationQuery[];
  durationMs: number;
}

// ─── The status rule ───

export interface StatusInput {
  raw: Pick<
    ResearchFindingRaw,
    'outcome' | 'reason' | 'cannotAnswer' | 'verificationReport' | 'stepResults' | 'truncated' | 'requirementsReport' | 'answerCheck'
  >;
  /** The finding's evidence checks, corroboration checks included. */
  checks: Evidence['checks'];
}

const CORROBORATION_NAMES = new Set<string>(['total_check', 'second_route']);

const named = (name: string, detail?: string) => (detail ? `${name}: ${detail}` : name);

/**
 * The status of a finding, in this order (section 3):
 * 1. `not_answerable` when the sub-run ended in `cannotAnswer` or produced no result;
 * 2. `inconclusive` when a check failed and the revision did not fix it, a
 *    corroboration disagreed, the result was truncated, or a required check
 *    could not run;
 * 3. otherwise `confirmed`.
 * `reason` names the check (with its detail), the cap or the cannotAnswer reason.
 */
export function decideFindingStatus(input: StatusInput): { status: FindingStatus; reason?: string } {
  const { raw, checks } = input;
  const hasResult = raw.stepResults.some((s) => !!s.sqlResult);
  if (raw.outcome !== 'answered' || !hasResult) {
    return { status: 'not_answerable', reason: raw.cannotAnswer?.reason ?? raw.reason ?? 'no_result' };
  }
  const inconclusive = (reason: string) => ({ status: 'inconclusive' as const, reason });

  // A check failed and the revision did not fix it
  const report = raw.verificationReport;
  if (report?.status === 'failed') {
    const failed = report.checks.find((c) => c.outcome === 'failed' || (!c.outcome && !c.passed));
    return inconclusive(named('verification', failed ? `${failed.name} failed` : 'the checks failed'));
  }
  const stepError = raw.stepResults.find((s) => s.error);
  if (stepError) return inconclusive(named(`step_error (step ${stepError.stepId})`, 'a step of the sub-question failed'));
  const unmet = raw.requirementsReport?.checked.find((c) => c.outcome === 'unmet');
  if (unmet) return inconclusive(named('requirements_check', `the ${unmet.kind} requirement is not met`));
  if (raw.answerCheck?.outcome === 'fallback') return inconclusive(named('answer_numbers', 'the text cited numbers the rows do not support'));
  const failedCheck = checks.find((c) => c.outcome === 'failed' && !CORROBORATION_NAMES.has(c.name));
  if (failedCheck) return inconclusive(named(failedCheck.name, failedCheck.detail));

  // A corroboration disagreed
  const disagreed = checks.find((c) => c.outcome === 'failed' && CORROBORATION_NAMES.has(c.name));
  if (disagreed) return inconclusive(named(disagreed.name, disagreed.detail));

  // The result was truncated
  if (raw.truncated || raw.stepResults.some((s) => s.sqlResult?.truncated === true)) {
    return inconclusive(named('truncated', 'the result was cut at its row cap'));
  }

  // A required check could not run
  if (!report) return inconclusive(named('verification', 'not run'));
  if (report.status !== 'passed') return inconclusive(named('verification', report.status));
  const notRun = checks.find((c) => c.outcome === 'inconclusive');
  if (notRun) return inconclusive(named(notRun.name, notRun.detail));
  if (raw.requirementsReport?.checked.some((c) => c.outcome === 'inconclusive')) {
    return inconclusive(named('requirements_check', 'a requirement could not be checked'));
  }
  return { status: 'confirmed' };
}

/**
 * The primary finding (section 3): the last finding in dependency order that
 * is not `not_answerable`, preferring `confirmed` over `inconclusive`. Null
 * when every finding is `not_answerable`. `findings` is in the order the
 * sub-questions ended, which respects their dependencies.
 */
export function pickPrimaryFinding(findings: ReadonlyArray<Pick<Finding, 'id' | 'status'>>): string | null {
  const last = (status: FindingStatus) => [...findings].reverse().find((f) => f.status === status)?.id ?? null;
  return last('confirmed') ?? last('inconclusive');
}

// ─── Values ───

/** A numeric cell (number, bigint, numeric string); null for SQL NULL; NaN when not a number. */
export function numericCell(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return Number.NaN;
}

/** Sum of a result column; NaN when a cell is not a number. NULL cells add nothing. */
function columnSum(data: StepResultData, index: number): number {
  let sum = 0;
  for (const row of data.rows) {
    const n = numericCell(row[index]);
    if (n === null) continue;
    sum += n;
  }
  return sum;
}

/**
 * Compares the finding's figure with the corroborating total. Within the
 * tolerance (relative to the larger magnitude) is `ok`; both zero is `ok`.
 */
export function compareTotals(found: number, total: number): { agree: boolean; ratio: number | null } {
  const ratio = total !== 0 ? found / total : null;
  const scale = Math.max(Math.abs(found), Math.abs(total));
  if (scale === 0) return { agree: true, ratio: 1 };
  return { agree: Math.abs(found - total) / scale <= CORROBORATION_TOLERANCE, ratio };
}

const fmtRatio = (r: number | null) => (r === null ? 'n/a' : r.toFixed(3));

// ─── Running a statement ───

interface Runner {
  deps: ResearchCorroborateDeps;
  queries: CorroborationQuery[];
}

type RunOutcome = { ok: true; data: StepResultData } | { ok: false; outcome: 'inconclusive'; detail: string };

async function runCorroborationQuery(
  r: Runner,
  raw: ResearchFindingRaw,
  check: CorroborationCheckName,
  sql: string,
  at: CheckPlace,
): Promise<RunOutcome> {
  const budget = r.deps.budget;
  if (budget.queries >= budget.limits.maxQueries) {
    return { ok: false, outcome: 'inconclusive', detail: `budget: no query left under maxQueries (${budget.limits.maxQueries})` };
  }
  // Only statements that execute count, as in a sub-run (a dry run is part of its statement)
  const discovery = r.deps.discoveryService;
  let executed = false;
  const counting: Pick<DiscoveryService, 'validateQuery' | 'executeQuery'> = {
    validateQuery: (...args: Parameters<DiscoveryService['validateQuery']>) => discovery.validateQuery(...args),
    executeQuery: (...args: Parameters<DiscoveryService['executeQuery']>) => {
      executed = true;
      budget.recordQuery();
      return discovery.executeQuery(...args);
    },
  };
  const executedAt = (r.deps.now?.() ?? new Date()).toISOString();
  const out = await runValidatedQuery({
    discoveryService: counting,
    connectionId: at.connectionId,
    databaseName: at.databaseName,
    ...(at.route ? { route: at.route } : {}),
    sql,
    maxRows: 1,
    repair: async () => null,
    onFailure: (f) =>
      r.deps.sqlErrors?.record(
        { kind: 'corroboration', engine: at.databaseType, subQuestionId: raw.subQuestionId, datasets: raw.pack?.datasets ?? raw.joinPlan?.relevantDatasets ?? [] },
        [f],
      ),
  });
  // A statement refused at its dry run never reached the warehouse: it is not an executed query
  if (executed) {
    const record: CorroborationQuery = {
      stepId: null,
      subQuestionId: raw.subQuestionId,
      findingId: raw.findingId,
      kind: 'corroboration',
      origin: 'code',
      engine: 'warehouse',
      dialect: dialectName(at.databaseType),
      sql: out.sql,
      runnableOnSource: !out.queryDatasets?.length,
      ...(out.queryDatasets?.length ? { queryDatasets: [...out.queryDatasets] } : {}),
      rowCount: out.ok ? out.result.rowCount : null,
      truncated: out.ok ? out.result.truncated === true : false,
      durationMs: Math.max(0, Math.round(out.metrics.executeMs)),
      executedAt,
      ...(out.ok ? {} : { error: out.error }),
      check,
    };
    r.queries.push(record);
    r.deps.onQuery?.(record);
  }
  if (!out.ok && out.notRouted) return { ok: false, outcome: 'inconclusive', detail: NO_PLACE };
  if (!out.ok) {
    return {
      ok: false,
      outcome: 'inconclusive',
      detail: out.stage === 'validate' ? 'the corroborating statement failed its dry run' : 'the corroborating statement failed to run',
    };
  }
  const result = out.result;
  return {
    ok: true,
    data: {
      columns: result.columns ?? [],
      rows: (result.rows ?? []) as unknown[][],
      rowCount: result.rowCount,
      truncated: result.truncated === true,
    },
  };
}

// ─── The checks ───

/** Where the statements of a finding's checks run. */
interface CheckPlace {
  connectionId: string;
  databaseName?: string;
  databaseType: string;
  route?: StatementRoute;
}

const JOINED_IN_MEMORY = 'the result joins results of several connections in memory; no database holds a second total of it';
const NO_PLACE = 'it cannot be told which connection the corroborating statement reads';

const dialectName = (databaseType: string) => (databaseType || 'unknown').toLowerCase();

/** The connection the finding's statement ran on; null when the model has several and it is not known which. */
function placeOf(r: Runner, raw: ResearchFindingRaw, stmt: { sql: string; stepId: number }): CheckPlace | null {
  const { sources, connectionId, databaseName, databaseType } = r.deps;
  if (!sources) return { connectionId, databaseName, databaseType };
  const route = statementRoute(sources, raw.joinPlan?.steps?.find((s) => s.stepId === stmt.stepId)?.sourceKey, raw.pack?.metrics);
  const at = route(stmt.sql);
  return at.ok ? { ...at.source, route: statementRoute(sources, at.source.sourceKey, raw.pack?.metrics) } : null;
}

const check = (name: CorroborationCheckName, outcome: CorroborationCheck['outcome'], detail: string, ratio: number | null = null): CorroborationCheck => ({
  name,
  outcome,
  detail,
  ratio,
});

/** The statement whose result the finding reports: the last one that ran and has rows in graph state. */
function answerStatement(raw: ResearchFindingRaw) {
  const statements = executedStatements(raw.stepResults, raw.querySpecs).filter((s) => raw.resultData[s.stepId]);
  const last = statements[statements.length - 1];
  if (!last) return null;
  return { ...last, data: raw.resultData[last.stepId], spec: raw.querySpecs.find((q) => q.stepId === last.stepId) ?? null };
}

function evidencePlace(r: Runner, raw: ResearchFindingRaw): CheckPlace | null {
  const stmt = answerStatement(raw);
  return stmt && !stmt.result.combine ? placeOf(r, raw, stmt) : null;
}

const fromBuild = <T>(name: CorroborationCheckName, b: Extract<CorroborationBuild<T>, { ok: false }>) => check(name, b.outcome, b.detail);

async function totalCheck(r: Runner, raw: ResearchFindingRaw): Promise<CorroborationCheck> {
  const stmt = answerStatement(raw);
  if (!stmt) return check('total_check', 'not_applicable', 'no SQL result to check');
  if (stmt.result.combine) return check('total_check', 'not_applicable', JOINED_IN_MEMORY);
  if (stmt.data.truncated || stmt.result.sqlResult?.truncated) {
    return check('total_check', 'inconclusive', 'the result was cut at its row cap, so its groups cannot be summed');
  }
  const at = placeOf(r, raw, stmt);
  if (!at) return check('total_check', 'inconclusive', NO_PLACE);
  const build = buildTotalCheck({
    sql: stmt.sql,
    dialect: sqlDialectOf(at.databaseType),
    resultColumns: stmt.data.columns,
    measureDatasets: stmt.spec?.measureDatasets,
    datasets: datasetsIn((raw.pack?.datasets ?? []).map(tableRef), stmt.result.sourceKey),
  });
  if (!build.ok) return fromBuild('total_check', build);
  const run = await runCorroborationQuery(r, raw, 'total_check', build.plan.sql, at);
  if (!run.ok) return check('total_check', run.outcome, run.detail);
  const row = run.data.rows[0];
  if (!row) return check('total_check', 'inconclusive', 'the total statement returned no row');

  let worst: { column: string; ratio: number | null } | null = null;
  for (let k = 0; k < build.plan.measures.length; k++) {
    const m = build.plan.measures[k];
    const groups = columnSum(stmt.data, m.resultIndex);
    const total = numericCell(row[k]) ?? 0;
    if (Number.isNaN(groups) || Number.isNaN(total)) {
      return check('total_check', 'inconclusive', `the ${m.column} column is not numeric`);
    }
    const cmp = compareTotals(groups, total);
    if (!cmp.agree && !worst) worst = { column: m.column, ratio: cmp.ratio };
  }
  const columns = build.plan.measures.map((m) => m.column).join(', ');
  if (worst) {
    return check(
      'total_check',
      'failed',
      `the groups of ${worst.column} add up to ${fmtRatio(worst.ratio)} times the total computed on ${build.plan.table} alone (ratio ${fmtRatio(worst.ratio)}); a join may count rows twice or drop rows`,
      worst.ratio,
    );
  }
  return check('total_check', 'ok', `the groups of ${columns} add up to the total computed on ${build.plan.table} alone (within 0.5%)`, 1);
}

async function secondRoute(r: Runner, raw: ResearchFindingRaw): Promise<CorroborationCheck> {
  const stmt = answerStatement(raw);
  if (!stmt) return check('second_route', 'not_applicable', 'no SQL result to check');
  if (stmt.result.combine) return check('second_route', 'not_applicable', JOINED_IN_MEMORY);
  const at = placeOf(r, raw, stmt);
  if (!at) return check('second_route', 'inconclusive', NO_PLACE);
  // No metric of several connections is a second route on one
  const metrics = (raw.pack?.metrics ?? []).filter((m) => !m.crossSource).map((m) => ({ name: m.name, expression: m.expression, datasets: m.datasets ?? [], synonyms: m.synonyms ?? [] }));
  const build = buildSecondRoute({
    sql: stmt.sql,
    dialect: sqlDialectOf(at.databaseType),
    resultColumns: stmt.data.columns,
    metrics,
    datasets: datasetsIn((raw.pack?.datasets ?? []).map(tableRef), stmt.result.sourceKey),
  });
  if (!build.ok) return fromBuild('second_route', build);
  if (stmt.data.truncated || stmt.result.sqlResult?.truncated) {
    return check('second_route', 'inconclusive', 'the result was cut at its row cap, so its column cannot be summed');
  }
  const run = await runCorroborationQuery(r, raw, 'second_route', build.plan.sql, at);
  if (!run.ok) return check('second_route', run.outcome, run.detail);
  const found = columnSum(stmt.data, build.plan.resultIndex);
  const other = numericCell(run.data.rows[0]?.[0]) ?? 0;
  if (Number.isNaN(found) || Number.isNaN(other)) return check('second_route', 'inconclusive', `the ${build.plan.column} column is not numeric`);
  const cmp = compareTotals(found, other);
  const via = `${build.plan.otherMetric} on ${build.plan.otherDataset}`;
  return cmp.agree
    ? check('second_route', 'ok', `${build.plan.metric} matches ${via} (within 0.5%)`, cmp.ratio)
    : check('second_route', 'failed', `${build.plan.metric} is ${fmtRatio(cmp.ratio)} times ${via} (ratio ${fmtRatio(cmp.ratio)})`, cmp.ratio);
}

/** The requirements check and the answer numbers check as evidence checks (they run in every research sub-run). */
function guardChecks(raw: ResearchFindingRaw): Evidence['checks'] {
  const out: Evidence['checks'] = [];
  const req = raw.requirementsReport;
  const kept = (req?.checked ?? []).filter((c) => c.outcome !== 'not_checked');
  if (!req || kept.length === 0) {
    out.push({ name: 'requirements_check', outcome: 'not_applicable', detail: 'the sub-question states no requirement the check reads' });
  } else if (kept.some((c) => c.outcome === 'unmet')) {
    out.push({ name: 'requirements_check', outcome: 'failed', detail: `unmet: ${kept.filter((c) => c.outcome === 'unmet').map((c) => c.kind).join(', ')}` });
  } else if (kept.some((c) => c.outcome === 'inconclusive')) {
    out.push({ name: 'requirements_check', outcome: 'inconclusive', detail: 'a requirement could not be checked' });
  } else {
    out.push({ name: 'requirements_check', outcome: 'ok', detail: `${kept.length} requirement(s) met` });
  }
  if (raw.answerCheck) {
    const a = raw.answerCheck;
    out.push({
      name: 'answer_numbers',
      outcome: a.outcome === 'fallback' ? 'failed' : a.outcome === 'not_applicable' ? 'not_applicable' : 'ok',
      detail: `${a.outcome}: ${a.supported} of ${a.cited} numbers supported`,
    });
  }
  return out;
}

// ─── The stage ───

/**
 * Corroborates every raw finding of the run, one after the other, and
 * returns the findings with their status. Never throws for one finding: a
 * check that errors is `inconclusive`. `not_run` sub-questions get no finding.
 */
export async function corroborateFindings(findingsRaw: ResearchFindingRaw[], deps: ResearchCorroborateDeps): Promise<ResearchCorroborateResult> {
  const started = Date.now();
  const emit = deps.emit ?? (() => undefined);
  const runner: Runner = { deps, queries: [] };
  emit({ type: 'phase_start', phase: 'research_corroborate', description: 'Checking each finding' });

  const findings: Finding[] = [];
  const corroboration: FindingCorroboration[] = [];
  for (const raw of findingsRaw) {
    if (raw.outcome === 'not_run') continue;
    const answered = raw.outcome === 'answered' && raw.stepResults.some((s) => !!s.sqlResult);
    let total: CorroborationCheck;
    let route: CorroborationCheck;
    if (!answered) {
      total = check('total_check', 'not_applicable', 'the sub-question has no result');
      route = check('second_route', 'not_applicable', 'the sub-question has no result');
    } else {
      total = await totalCheck(runner, raw).catch(() => check('total_check', 'inconclusive', 'the total check could not run'));
      route = await secondRoute(runner, raw).catch(() => check('second_route', 'inconclusive', 'the second route could not run'));
    }

    const ownType = (answered && evidencePlace(runner, raw)?.databaseType) || deps.databaseType;
    const evidence = buildEvidence({
      contextPack: raw.pack ?? null,
      plan: raw.plan ?? null,
      querySpecs: raw.querySpecs,
      stepResults: raw.stepResults,
      verificationReport: raw.verificationReport,
      joinPlan: raw.joinPlan ?? null,
      caveats: raw.caveats,
      databaseType: ownType,
      ...(deps.sources
        ? { databaseTypeOf: (stepId: number) => databaseTypeOfStep({ sources: deps.sources, databaseType: ownType, joinPlan: raw.joinPlan }, stepId) }
        : {}),
      includeConcepts: true,
      now: (deps.now?.() ?? new Date()).toISOString(),
    });
    if (answered) {
      evidence.checks.push(...guardChecks(raw));
      evidence.checks.push(
        { name: total.name, outcome: total.outcome, detail: total.detail },
        { name: route.name, outcome: route.outcome, detail: route.detail },
      );
    }
    const { status, reason } = decideFindingStatus({ raw, checks: evidence.checks });
    const stmt = answered ? answerStatement(raw) : null;
    const last = stmt?.result ?? [...raw.stepResults].reverse().find((s) => s.sqlResult) ?? null;
    const finding: Finding = {
      id: raw.findingId,
      subQuestionId: raw.subQuestionId,
      statement: raw.subQuestion.text,
      status,
      ...(reason ? { reason } : {}),
      primary: false,
      columns: last?.sqlResult?.columns ?? [],
      rowCount: last?.sqlResult?.rowCount ?? null,
      truncated: raw.truncated,
      ...(last?.chartSpec ? { chart: last.chartSpec } : {}),
      evidence,
    };
    findings.push(finding);
    corroboration.push({
      findingId: raw.findingId,
      subQuestionId: raw.subQuestionId,
      status,
      ...(reason ? { reason } : {}),
      totalCheck: total,
      secondRoute: route,
    });
    logger.log(
      `Finding ${raw.findingId} (${raw.subQuestionId}): ${status}; total_check=${total.outcome} second_route=${route.outcome}`,
    );
  }

  const primary = pickPrimaryFinding(findings);
  for (const f of findings) f.primary = f.id === primary;
  for (const f of findings) emit({ type: 'finding', subQuestionId: f.subQuestionId, finding: f });

  const counts = { confirmed: 0, inconclusive: 0, not_answerable: 0 } as Record<FindingStatus, number>;
  for (const f of findings) counts[f.status] += 1;
  emit({
    type: 'phase_artifact',
    phase: 'research_corroborate',
    artifact: { findings: findings.length, ...counts, queries: runner.queries.length, budget: deps.budget.snapshot() },
  });
  emit({ type: 'phase_complete', phase: 'research_corroborate' });
  const durationMs = Date.now() - started;
  logger.log(
    `Corroborated ${findings.length} findings: confirmed=${counts.confirmed} inconclusive=${counts.inconclusive} ` +
      `not_answerable=${counts.not_answerable}, ${runner.queries.length} queries in ${durationMs} ms`,
  );
  return { findings, corroboration, queries: runner.queries, durationMs };
}
