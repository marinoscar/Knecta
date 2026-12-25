/**
 * Structured summary of one completed data turn (DA2.16, issue #124).
 *
 * Stored in the assistant message metadata as `turnSummary` when an answer
 * completes, and read back to build the conversation context of the next
 * question, so a follow-up ("now by region", "only last year") starts from the
 * previous query instead of re-deriving it.
 *
 * Privacy: the summary holds SQL, dataset and column names, never result rows.
 */
import type {
  DataLineage,
  JoinPlanArtifact,
  PlanArtifact,
  QuerySpec,
  StepResult,
  TrackedToolCall,
} from '../types';
import { placeholderToNull } from '../utils/placeholder-text';

/** Maximum characters kept of each executed SQL statement. */
export const TURN_SUMMARY_SQL_MAX_CHARS = 4000;
/** Maximum characters kept of a metric expression. */
const METRIC_EXPRESSION_MAX_CHARS = 500;
/** Marker appended to a SQL statement cut at {@link TURN_SUMMARY_SQL_MAX_CHARS}. */
export const SQL_TRUNCATED_MARKER = '\n-- [SQL truncated]';

export interface TurnSummaryMetric {
  name: string;
  expression: string;
}

export interface TurnSummary {
  version: 1;
  /** The user question this turn answered. */
  question: string;
  /** Planner/router complexity of the turn. */
  route: PlanArtifact['complexity'] | null;
  /** Whether this turn was itself a follow-up of the turn before. */
  followUpOf: 'previous' | null;
  datasets: string[];
  /** Relationship names of the joins used. */
  relationshipsUsed: string[];
  metrics: string[];
  /** Definitions of the ontology metrics the turn used (expression in the connection's dialect). */
  metricDefinitions: TurnSummaryMetric[];
  filters: string[];
  timeWindow: string | null;
  grain: string | null;
  /** Executed SQL per step, in step order, each capped at 4,000 characters. */
  sql: string[];
  /** Shape of the final SQL result (no rows). */
  resultShape: { columns: string[]; rowCount: number | null };
  assumptions: string[];
  verifiedQueryId?: string;
  /** True when the summary was rebuilt from older metadata on read. */
  derived?: boolean;
}

export interface TurnSummaryInput {
  question: string;
  plan?: PlanArtifact | null;
  joinPlan?: JoinPlanArtifact | null;
  querySpecs?: QuerySpec[] | null;
  stepResults?: StepResult[] | null;
  dataLineage?: DataLineage | null;
  /** Ontology metrics available to the turn (context pack), used for definitions. */
  metrics?: Array<{ name: string; expression: string; matched?: boolean; datasets?: string[] }>;
  verifiedQueryId?: string | null;
}

/** Cap a SQL statement at {@link TURN_SUMMARY_SQL_MAX_CHARS} characters. */
export function capSql(sql: string): string {
  const trimmed = sql.trim();
  if (trimmed.length <= TURN_SUMMARY_SQL_MAX_CHARS) return trimmed;
  return trimmed.slice(0, TURN_SUMMARY_SQL_MAX_CHARS - SQL_TRUNCATED_MARKER.length) + SQL_TRUNCATED_MARKER;
}

function unique(values: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const v of values) {
    if (typeof v !== 'string') continue;
    const t = v.trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * Build the summary of a completed data turn. Returns null when the turn did
 * not touch data (conversational answer, clarification, nothing planned).
 */
export function buildTurnSummary(input: TurnSummaryInput): TurnSummary | null {
  const { plan, joinPlan, querySpecs, stepResults, dataLineage } = input;
  if (!plan && !stepResults?.length && !dataLineage) return null;
  if (plan?.complexity === 'conversational' && !stepResults?.length) return null;
  // An information answer (DA3.6) ran no query: nothing for a follow-up to build on
  if (plan?.complexity === 'information' && !stepResults?.length) return null;

  const sql = executedSql(stepResults ?? [], querySpecs ?? []);

  const datasets = unique([
    ...strings(dataLineage?.datasets),
    ...(plan?.steps ?? []).flatMap((s) => strings(s.datasets)),
  ]);

  const relationshipsUsed = unique([
    ...(querySpecs ?? []).flatMap((q) => strings((q as unknown as { relationshipsUsed?: unknown }).relationshipsUsed)),
    ...(joinPlan?.joinPaths ?? []).flatMap((p) => (p.edges ?? []).map((e) => e.relationshipName)),
  ]);

  const metrics = unique(strings(plan?.metrics));
  const metricDefinitions = definitionsFor(metrics, datasets, input.metrics ?? []);

  const finalSql = [...(stepResults ?? [])].reverse().find((r) => r.sqlResult);

  const summary: TurnSummary = {
    version: 1,
    question: input.question,
    route: plan?.complexity ?? null,
    followUpOf: plan?.followUpOf === 'previous' ? 'previous' : null,
    datasets,
    relationshipsUsed,
    metrics,
    metricDefinitions,
    filters: unique([...strings(plan?.filters), ...(plan ? [] : strings(dataLineage?.filters))]),
    timeWindow: plan?.timeWindow ?? dataLineage?.timeWindow ?? null,
    grain: plan?.grain || dataLineage?.grain || null,
    sql,
    resultShape: {
      columns: finalSql?.sqlResult?.columns ?? [],
      rowCount: finalSql?.sqlResult?.rowCount ?? dataLineage?.rowCount ?? null,
    },
    assumptions: (plan?.ambiguities ?? [])
      .filter((a) => a && typeof a.assumption === 'string' && a.assumption.trim())
      .map((a) => a.assumption.trim()),
  };
  if (input.verifiedQueryId) summary.verifiedQueryId = input.verifiedQueryId;

  // Nothing about data to carry over (no datasets, no SQL): not a data turn.
  if (summary.datasets.length === 0 && summary.sql.length === 0) return null;
  return summary;
}

/** The SQL each step ran: the repaired SQL when repaired, else the generated one. */
function executedSql(stepResults: StepResult[], querySpecs: QuerySpec[]): string[] {
  const specByStep = new Map(querySpecs.map((q) => [q.stepId, q]));
  if (stepResults.length > 0) {
    return stepResults
      // A combine reads results held in memory (#649): no later query can reuse its text
      .filter((r) => (r.sqlResult || r.repairedSql) && !r.combine)
      .map((r) => r.repairedSql || specByStep.get(r.stepId)?.fullSql || '')
      .filter((s) => s.trim())
      .map(capSql);
  }
  return querySpecs.map((q) => q.fullSql).filter((s) => typeof s === 'string' && s.trim()).map(capSql);
}

function definitionsFor(
  planMetrics: string[],
  datasets: string[],
  available: NonNullable<TurnSummaryInput['metrics']>,
): TurnSummaryMetric[] {
  const wanted = new Set(planMetrics.map((m) => m.toLowerCase()));
  return available
    .filter((m) => {
      if (!m || !m.name || !m.expression) return false;
      if (wanted.has(m.name.toLowerCase())) return true;
      // A metric that matched the question and whose datasets the turn used
      return !!m.matched && (m.datasets ?? []).length > 0 && (m.datasets ?? []).every((d) => datasets.includes(d));
    })
    .map((m) => ({
      name: m.name,
      expression:
        m.expression.length > METRIC_EXPRESSION_MAX_CHARS
          ? m.expression.slice(0, METRIC_EXPRESSION_MAX_CHARS) + '…'
          : m.expression,
    }));
}

/**
 * The summary of a stored assistant message: the stored `turnSummary` when
 * present, else one rebuilt from older metadata (`plan`, `joinPlan`,
 * `stepResults`, `dataLineage`, and the executed SQL from `toolCalls`).
 * Returns null when the message holds no data turn; the caller then uses the
 * message text only. The time window of an older message can hold a
 * placeholder ("null", ","): it is read as none (#952).
 */
export function turnSummaryFromMetadata(metadata: unknown, question: string): TurnSummary | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const meta = metadata as Record<string, any>;

  const stored = meta.turnSummary;
  if (isTurnSummary(stored)) return { ...stored, timeWindow: placeholderToNull(stored.timeWindow) };

  try {
    const stepResults: StepResult[] = Array.isArray(meta.stepResults) ? meta.stepResults : [];
    const summary = buildTurnSummary({
      question,
      plan: meta.plan && typeof meta.plan === 'object' ? meta.plan : null,
      joinPlan: meta.joinPlan && typeof meta.joinPlan === 'object' ? meta.joinPlan : null,
      querySpecs: querySpecsFromToolCalls(meta.toolCalls),
      stepResults,
      dataLineage: meta.dataLineage && typeof meta.dataLineage === 'object' ? meta.dataLineage : null,
    });
    return summary ? { ...summary, timeWindow: placeholderToNull(summary.timeWindow), derived: true } : null;
  } catch {
    return null;
  }
}

function isTurnSummary(value: unknown): value is TurnSummary {
  return (
    !!value &&
    typeof value === 'object' &&
    (value as TurnSummary).version === 1 &&
    Array.isArray((value as TurnSummary).sql) &&
    Array.isArray((value as TurnSummary).datasets)
  );
}

/**
 * Older messages do not store the generated SQL; the executor's tracked
 * `query_database` calls do (full arguments). The last non-pilot call per step
 * is the SQL that ran.
 */
function querySpecsFromToolCalls(toolCalls: unknown): QuerySpec[] {
  if (!Array.isArray(toolCalls)) return [];
  const byStep = new Map<number, string>();
  for (const tc of toolCalls as TrackedToolCall[]) {
    if (!tc || tc.name !== 'query_database' || tc.phase !== 'executor') continue;
    const sql = (tc.args as { sql?: unknown } | undefined)?.sql;
    if (typeof sql !== 'string' || !sql.trim()) continue;
    if (typeof tc.result === 'string' && tc.result.startsWith('Pilot')) continue;
    byStep.set(typeof tc.stepId === 'number' ? tc.stepId : byStep.size + 1, sql);
  }
  return [...byStep.entries()].map(([stepId, fullSql]) => ({
    stepId,
    description: '',
    fullSql,
    expectedColumns: [],
    notes: '',
  })) as unknown as QuerySpec[];
}
