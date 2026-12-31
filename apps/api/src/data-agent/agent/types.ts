import type { NumberFormat } from '../../common/format/number-format';
import type { VerifiedQueryUsed } from '../../ontologies/verified-queries/verified-query.types';
/**
 * Multi-phase Data Agent type definitions.
 *
 * These types define the structured artifacts passed between phases:
 * Planner → Grounding → SQL Builder → Executor → Verifier → Explainer
 *
 * Grounding (DA2.7) replaced the Navigator: no LLM call, dataset choice and
 * join trees come from the context pack and the join path resolver.
 */

import type { JoinTreeEdge } from '../../ontologies/join-paths/join-path-resolver';
import type {
  ContextPackJoins,
  ContextPackTimings,
  GroundingDecisions,
  RetrievalHit,
  RetrievalMode,
} from '../../ontologies/grounding/grounding.types';
import type { ModelNotice } from '../../llm/model-choice.service';
import type { ChartIntent } from './charts/build-chart-spec';
import type { TurnSummary } from './conversation/turn-summary';
import type { AgentMode, MessageResearchMetadata } from './research/types';
import type { FanOutClass } from './utils/fan-out';
import type { Evidence, MessageGuardOutcomes, MetricConformanceOutcome } from './evidence/types';
import type { FollowUp } from './suggestions/follow-ups';
import type { ExecutedQuery } from './executed-queries/types';
import type { ActivityEvent } from './utils/activity';
import type { MessageDiagnostics } from '../diagnostics/types';
import type { CombineOutcome, StepCombine } from './combine/types';

// ─── Planner Artifacts ───

export interface PlanStep {
  id: number;
  description: string;
  strategy: 'sql' | 'python' | 'sql_then_python';
  dependsOn: number[];
  datasets: string[];
  expectedOutput: string;
  /**
   * Chart type for visualization steps
   * When set, executor will generate a ChartSpec instead of using Python sandbox
   * null/undefined for non-visualization steps
   */
  chartType?: 'bar' | 'line' | 'pie' | 'scatter' | null;
  /** Datasets whose columns the step aggregates (fan-out guard, DA2.8). Optional so older plans parse. */
  measureDatasets?: string[];
  /** Datasets whose columns the step groups by (DA2.8). */
  groupByDatasets?: string[];
  /** Set by code on a step that joins, in memory, the results of steps on several connections (#649). */
  combine?: StepCombine;
  /** Set by code on a step that reads one connection for the step with this id to combine (#649). */
  partOf?: number;
}

export interface PlanArtifact {
  /** `information` (DA3.6): answered from the context pack's definitions, no SQL; only when the information guard is on. */
  complexity: 'simple' | 'analytical' | 'conversational' | 'information';
  intent: string;
  metrics: string[];
  dimensions: string[];
  timeWindow: string | null;
  filters: string[];
  grain: string;
  ambiguities: Array<{ question: string; assumption: string }>;
  acceptanceChecks: string[];
  shouldClarify: boolean;
  clarificationQuestions: Array<{ question: string; assumption: string }>;
  /** Planner's self-assessed confidence that the plan is unambiguous */
  confidenceLevel: 'high' | 'medium' | 'low';
  steps: PlanStep[];
  /**
   * 'previous' when the question refers to the previous data answer and the
   * plan starts from its query (DA2.16); null for a new topic. Optional so
   * older stored plans still parse.
   */
  followUpOf?: 'previous' | null;
  /** Concepts the question needs, labelled against the context pack (DA3.1); only when the concept coverage guard is on. */
  requiredConcepts?: RequiredConcept[];
  /** Explicit requirements the question states (DA3.3); only when the requirements check guard is on. */
  requirements?: QuestionRequirement[];
}

// ─── Grounding Artifacts (formerly Navigator) ───

export interface JoinEdge {
  fromDataset: string;
  toDataset: string;
  fromColumns: string[];
  toColumns: string[];
  relationshipName: string;
}

export interface JoinPath {
  datasets: string[];
  edges: JoinEdge[];
}

/**
 * One join tree for a plan step. Edges are declared relationships in join
 * order; `fromDataset` is the many side and `toDataset` the one side.
 */
export interface GroundedJoinTree {
  /** Step datasets followed by bridge datasets. */
  datasets: string[];
  bridgeDatasets: string[];
  edges: JoinTreeEdge[];
}

/**
 * How a step's datasets join:
 * - `ok`: one tree (`tree`)
 * - `ambiguous`: several equally small trees (`alternatives`); the SQL Builder chooses
 * - `single`: one dataset, nothing to join
 * - `not_connected`: no declared path between some datasets (cannot answer)
 * - `no_datasets`: none of the step's datasets is in the ontology (cannot answer)
 * - `not_resolved`: a step that runs no SQL (python only)
 */
export type GroundedStepStatus =
  | 'ok'
  | 'ambiguous'
  | 'single'
  | 'not_connected'
  | 'no_datasets'
  | 'not_resolved';

/** What a join check compared: the joins parsed from the SQL, or only the model's declaration. */
export type JoinCheckSource = 'parsed_sql' | 'declared';

export interface GroundedStep {
  stepId: number;
  strategy: PlanStep['strategy'];
  /** The Planner's datasets for the step, validated against the ontology (canonical names). */
  datasets: string[];
  /** Datasets added only to join the step's datasets (with their YAML in `relevantDatasets`). */
  bridgeDatasets: string[];
  status: GroundedStepStatus;
  tree: GroundedJoinTree | null;
  alternatives: GroundedJoinTree[];
  alternativesTruncated?: boolean;
  /** Pairs with no declared path (status `not_connected`). */
  disconnected?: Array<[string, string]>;
  /** Relationships between connections that would connect them but may not be used (status `not_connected`, #649). */
  blocked?: GroundedJoinTree['edges'];
  /** Plan dataset names that are not in the ontology (dropped). */
  droppedDatasets: string[];
  /** Explicit warnings for the SQL Builder prompt. */
  warnings: string[];
  /** The connection the step runs on (#649). Absent while the model has one connection, and on a combine step. */
  sourceKey?: string;
  /** The step joins results of several connections in memory; `tree` holds the relationships between them too (#649). */
  combine?: StepCombine;
  /** The step reads one connection for the step with this id to combine (#649). */
  partOf?: number;
  /** Relationship names the generated query used (set by the SQL Builder's join check). */
  relationshipsUsed?: string[];
  /**
   * What the SQL Builder's join check compared (DA4.3): `parsed_sql` when every
   * join of the statement was checked against the step's relationships,
   * `declared` when only `relationshipsUsed` was (the statement could not be
   * analysed; a caveat says so). Absent on older plans.
   */
  joinCheckSource?: JoinCheckSource;
  /** Why the statement's joins were not checked (reason code and text); set with `joinCheckSource: 'declared'`. */
  joinCheckReason?: string;
  /** Fan-out guard (DA2.8): how the step's joins treat its measure datasets. Absent on older plans. */
  fanOut?: { classification: FanOutClass; measureDatasets: string[]; reasons: string[] };
}

export interface GroundingTimings {
  /** Join resolution for all steps. */
  resolveMs: number;
  /** The whole grounding phase. */
  totalMs: number;
}

/**
 * Datasets and joins for the SQL Builder.
 *
 * Version 2 (DA2.7) adds `steps` (per step datasets, bridge datasets, join
 * tree or alternatives, warnings). The version 1 top-level fields stay
 * populated for the web panel (`JoinGraphDialog`), the Executor's repair
 * prompts and the Explainer's lineage; stored version 1 artifacts have no
 * `version` field.
 */
export interface JoinPlanArtifact {
  version?: 2;
  /** `sourceKey`: the connection of the dataset, when the model has several (#649). */
  relevantDatasets: Array<{ name: string; description: string; source: string; yaml: string; sourceKey?: string; sourceKind?: 'query'; sourceTables?: string[] }>;
  joinPaths: JoinPath[];
  notes: string;
  steps?: GroundedStep[];
  /** Warnings that concern the whole plan (dropped datasets, truncated alternatives). */
  warnings?: string[];
  timings?: GroundingTimings;
}

// ─── SQL Builder Artifacts ───

export interface QuerySpec {
  stepId: number;
  description: string;
  fullSql: string;
  expectedColumns: string[];
  notes: string;
  /**
   * Chart intent for steps with a chartType (DA2.12): which result columns to
   * plot. The chart itself is built in code by `buildChartSpec`.
   */
  chart?: ChartIntent | null;
  /** Declared relationships the query joins through (names from the step's join tree or alternatives). */
  relationshipsUsed?: string[];
  /** Datasets the query reads. */
  datasetsUsed?: string[];
  /** Datasets whose columns the query aggregates (DA2.8). */
  measureDatasets: string[];
  /** Output columns that define one result row (the query's group-by, as result names; DA2.8). Empty for a single total. */
  groupByColumns: string[];
  /**
   * Required when the step's fan-out classification is not safe (DA2.8): one
   * query returning one row with each additive measure column of the main
   * query (same aliases), aggregated on its own dataset with the same filters.
   */
  reconcileSql?: string;
  /**
   * Simple tier (DA2.13): the query already passed its warehouse dry run in
   * the `validate` phase, so the Executor runs it without a second dry run.
   */
  dryRunPassed?: boolean;
  /** `duckdb`: written while the answer ran, over the results of steps on several connections (#649). */
  engine?: 'duckdb';
}

// ─── Executor Artifacts ───

export interface StepResult {
  stepId: number;
  description: string;
  strategy: 'sql' | 'python' | 'sql_then_python';
  sqlResult?: {
    rowCount: number;
    columns: string[];
    data: string;
    /** True when more rows existed than the row cap; only the first `rowCap` were returned (DA2.11: reported by the driver) */
    truncated?: boolean;
    /** The row cap the full query ran with */
    rowCap?: number;
    /**
     * The first `STATE_ROW_LIMIT` (100) rows as JSON-safe cells (DA4.21, #355):
     * the rows the result table of the answer card shows, copies and downloads.
     * Absent on older messages (they render the answer's Markdown table).
     */
    rows?: Array<Array<string | number | boolean | null>>;
  };
  /**
   * The result columns with their business label (DA4.21, #355): the field's
   * `label` from the context pack YAML, else the column name; `type` inferred
   * from the stored rows. Absent on older messages and steps without a result.
   */
  columns?: ResultColumn[];
  pythonResult?: {
    stdout: string;
    charts: string[];
  };
  chartSpec?: ChartSpec;
  /** Chart notes shown as caveats (cut categories, fallback columns, chart not built) — never a step failure */
  chartCaveats?: string[];
  error?: string;
  /**
   * Where a failed query stopped (#345): `validate` when its dry run failed
   * after the one repair, `execute` when it failed running. Absent on success.
   */
  failedStage?: 'validate' | 'execute';
  /** True when the dry run failed and the full query was repaired by the LLM */
  repaired?: boolean;
  /** The full SQL as generated by the SQL Builder (set when repaired) */
  originalSql?: string;
  /** The repaired full SQL that was executed (set when repaired) */
  repairedSql?: string;
  /**
   * The reconcile query's result (DA2.8), run when the step's fan-out
   * classification is not safe and the SQL Builder supplied `reconcileSql`.
   */
  reconcile?: { sql: string; columns: string[]; row: unknown[] | null; error?: string };
  /** Empty-result probe (DA3.2): set when the query returned no rows and its filters were probed. */
  emptyResultProbe?: EmptyResultProbeInfo;
  /** Period coverage (#855): the period the query asks for and the one the data covers. Absent without a date filter. */
  periodCoverage?: PeriodCoverage;
  /**
   * Closest ontology names given to the repair call (DA3.5) when the dry run
   * failed on an unknown table or column; empty when none was similar enough.
   * Names only. Absent when the error named no unknown table or column.
   */
  repairSuggestions?: string[];
  /** When the step's query ran (ISO 8601; DA4.4 evidence). Absent on older messages. */
  executedAt?: string;
  /**
   * Id of the statement that answered the step in `metadata.executedQueries`
   * (DA4.20). Absent on older messages and when nothing reached the warehouse.
   */
  queryId?: string;
  /**
   * Metric conformance repair (DA4.4, `dataAgent.guards.metricConformance.repair`):
   * the metrics whose definition was sent back once, and whether the repaired
   * query was kept (`repaired`) or the original ran (`kept_original`).
   */
  metricRepair?: { metrics: string[]; outcome: 'repaired' | 'kept_original' };
  /**
   * Values of earlier steps filled into the step's SQL (#558): the step, the
   * result column and how many distinct values. Never the values.
   */
  stepValues?: Array<{ stepId: number; column: string; count: number }>;
  /** The connection the step's query ran on, by source key (#649). Absent while the model has one connection, and on a combine step. */
  sourceKey?: string;
  /** The step's result is an input of the step with this id, not the answer (#649). */
  partOf?: number;
  /** What was combined, and how the keys of the connections matched (#649): names, step ids and counts only. */
  combine?: CombineOutcome;
}

/** A step's query result as data (DA2.8), bounded by the row cap. */
export interface StepResultData {
  columns: string[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
}

/** A result column of a step (DA4.21, #355). */
export interface ResultColumn {
  /** Column name as the query returned it. */
  name: string;
  /** Business label of the field from the semantic model; the name when none matched. */
  label: string;
  type: 'number' | 'date' | 'boolean' | 'string';
  /** How its numbers are shown (NF.1); absent for another type, and on older messages. */
  format?: NumberFormat;
}

// ─── Chart Specification Types ───

export interface ChartSeries {
  label: string;
  data: number[];
  /** How these numbers are written; set only when it differs from the chart's `valueFormat` (NF.3). */
  format?: NumberFormat;
}

export interface ChartSlice {
  label: string;
  value: number;
}

export interface ChartPoint {
  x: number;
  y: number;
  label?: string | null;
}

export interface ChartSpec {
  type: 'bar' | 'line' | 'pie' | 'scatter';
  title: string;
  xAxisLabel?: string | null;
  yAxisLabel?: string | null;
  categories?: string[] | null;
  series?: ChartSeries[] | null;
  slices?: ChartSlice[] | null;
  points?: ChartPoint[] | null;
  layout?: 'vertical' | 'horizontal' | null;
  /**
   * Chart types the same spec can be drawn as without a new query (DA4.21,
   * #355), the spec's own type included. The web switches between them in the
   * browser. Absent on older messages.
   */
  alternatives?: Array<'bar' | 'line' | 'pie' | 'scatter'>;
  /**
   * How the numbers of `series`, `slices` and a scatter's `y` are written (NF.3,
   * #1487; docs/specs/NUMBER-FORMATS.md). The numbers themselves stay raw.
   * Absent on older messages and when the column has no format.
   */
  valueFormat?: NumberFormat;
  /** How a scatter's `x` is written. Scatter only: categories are text. */
  xFormat?: NumberFormat;
}

// ─── Verifier Artifacts ───

export interface VerificationCheck {
  name: string;
  /** False for `not_checked` too: read `outcome` before calling it a failure. */
  passed: boolean;
  message: string;
  /** The step the check ran on (code checks, DA2.8). */
  stepId?: number;
  /**
   * Code checks (DA2.8): ok, finding (a caveat for the Explainer), failed or not_applicable.
   * Checks of the LLM-written Python (#564): passed, failed (the data contradicts the check)
   * or not_checked (the results do not hold what the check needs, or it did not run).
   */
  outcome?: 'ok' | 'passed' | 'finding' | 'failed' | 'not_checked' | 'not_applicable';
  /** Who ran the check: code (no LLM call) or the LLM-written Python. */
  source?: 'code' | 'llm';
}

/**
 * Outcome of the Verifier phase.
 * - passed: checks ran and all passed
 * - failed: checks ran and at least one failed (triggers a revision)
 * - skipped: verification was not run (no longer produced since DA2.8: code checks always run; kept for stored messages)
 * - inconclusive: nothing failed, but a check could not be made (not_checked, no code, unparseable output, error); no revision
 */
export type VerificationStatus = 'passed' | 'failed' | 'skipped' | 'inconclusive';

export interface VerificationReport {
  status: VerificationStatus;
  /** Kept for backward compatibility of stored messages: passed === (status === 'passed') */
  passed: boolean;
  checks: VerificationCheck[];
  diagnosis: string;
  recommendedTarget: 'sql_builder' | null;
  /** Metric conformance of the queries that ran (#564), evaluated once here and reused by the Explainer; absent with the guard off. */
  metricConformance?: MetricConformanceOutcome;
}

// ─── Explainer Artifacts ───

export interface DataLineage {
  /**
   * Where datasets, joins and filters come from (DA4.3): `parsed_sql`, the SQL
   * that ran (after any repair); `plan`, the plan (a statement could not be
   * analysed). Absent on older messages and on answers with no query.
   */
  source?: 'parsed_sql' | 'plan';
  datasets: string[];
  joins: Array<{ from: string; to: string; on: string }>;
  timeWindow: string | null;
  filters: string[];
  grain: string;
  rowCount: number | null;
}

export interface ExplainerOutput {
  narrative: string;
  dataLineage: DataLineage;
  caveats: string[];
  charts: string[];
  /** Answer numbers check (DA3.4); set only when `dataAgent.guards.answerNumbers.enabled` and the answer is a data answer */
  answerCheck?: AnswerCheckMetadata;
  /** Evidence receipt (DA4.4); data answers only. */
  evidence?: Evidence;
  /** Metric conformance guard (DA4.4); absent when the guard is off or the answer is not a data answer. */
  metricConformance?: MetricConformanceOutcome;
}

/**
 * Outcome of the answer numbers check (DA3.4, #171): `ok` (the answer cites
 * supported numbers, or none), `rewritten` (failed, one rewrite passed),
 * `fallback` (failed twice or the rewrite errored: row-based answer),
 * `not_applicable` (no numeric rows, truncated or oversized result).
 * `cited` and `supported` count the numbers of the accepted text's check.
 */
export interface AnswerCheckMetadata {
  outcome: 'ok' | 'rewritten' | 'fallback' | 'not_applicable';
  cited: number;
  supported: number;
}

// ─── Cannot Answer Artifact ───

export interface CannotAnswerArtifact {
  /** Human-readable reason, or a code such as 'sql_generation_failed', 'source_changed' or 'read_only' */
  reason: string;
  /** Extra detail for coded reasons (e.g. the underlying error) */
  detail?: string;
  missingDatasets?: string[];
  missingJoins?: string[];
  availableDatasets?: string[];
  /** Concepts of the question the ontology does not hold, in the user's words (reason `no_matching_data`, DA3.1). */
  missingConcepts?: string[];
  /**
   * Business concepts of the question that the business model defines but no
   * data is mapped to yet (reason `no_data_yet`, BO.13).
   */
  concepts?: CannotAnswerConcept[];
  /** Connections of the model the question needs, by source key (reasons of `utils/source-routing.ts`, #649). */
  sourceKeys?: string[];
  /** Elements the Ontology Doctor reports as broken, with the finding's code (reason `source_changed`, OD.17). */
  changedElements?: Array<{ kind: 'dataset' | 'field' | 'column' | 'relationship' | 'metric'; name: string; findingCode: string }>;
  /**
   * Deep research only (#1140): the nearest measure the investigation of a
   * sub-question found when the one asked for does not exist. Names of model
   * elements and units, never a data value. Standard mode never sets it.
   */
  nearest?: { what: string; basis: string };
  /** Refused after a query ran, because its SQL stood for something without data (BF.6, mode `on` only). */
  queriesRan?: boolean;
  /** `missingConcepts` could not be matched to the data, which is not the same as having none (BF.6, mode `on` only). */
  unmatched?: boolean;
}

/** A business concept named in a refusal (BO.13). */
export interface CannotAnswerConcept {
  name: string;
  displayName: string;
  /** Its business definition (trimmed), or null when none is recorded. */
  definition: string | null;
}

// ─── Tool Call Tracking ───

export interface TrackedToolCall {
  phase: string;
  stepId?: number;
  name: string;
  args: Record<string, unknown>;
  result?: string;
}

// ─── SSE Event Types ───

export type DataAgentPhase =
  /** Fast path entry (DA2.13): one structured call routes the question and, on the simple tier, writes the SQL. */
  | 'router'
  /** Simple tier checks (DA2.13): join, column and fan-out checks, dry run, one repair. No LLM call unless a repair is needed. */
  | 'validate'
  | 'planner'
  | 'grounding'
  /** Removed in DA2.7; kept so stored traces and messages still type-check. */
  | 'navigator'
  | 'sql_builder'
  | 'executor'
  | 'verifier'
  | 'explainer'
  /** Benchmark only (BM.18): the schema-only control arm's call and its one repair (`apps/api/src/benchmarks/control/`). */
  | 'control'
  /** Deep research only (DA4.9, #342): the scope stage's concept tool loop and brief (`research/scope.node.ts`). */
  | 'research_scope'
  /** Deep research only (DA4.11, #344): the reflection after each sub-run or batch (`research/reflect.node.ts`). */
  | 'research_reflect'
  /** Deep research only (#859): the retrieve, probe and submit loop of a sub-question (`research/tool-sub-run.ts`). */
  | 'research_investigate'
  /** Deep research only (DA4.14, #347): the report call and its one rewrite (`research/report.node.ts`); the explainer phase model. */
  | 'research_report'
  /** Deep research only (DA4.14, #347): the separate outside-context call, web search on (`research/report.node.ts`); the explainer phase model. */
  | 'research_outside_context'
  /** Deep research only (DA4.12, #345): the DuckDB combine statement and its one repair (`research/combine.ts`). */
  | 'research_combine';

export type DataAgentEventType =
  | 'message_start'
  | 'message_chunk'
  | 'message_complete'
  | 'message_error'
  | 'tool_start'
  | 'tool_end'
  | 'tool_error'
  | 'phase_start'
  | 'phase_complete'
  | 'phase_artifact'
  | 'step_start'
  | 'step_complete'
  | 'step_result'
  | 'llm_call_start'
  | 'llm_call_end'
  | 'token_update'
  | 'clarification_requested'
  | 'preference_suggested'
  | 'preference_auto_saved'
  | 'discovery_start'
  | 'discovery_complete'
  /** SQL Builder: a query used a join outside its step's tree (DA2.7) */
  | 'join_check_failed'
  /** Simple tier: the router's query failed a check (DA2.13) */
  | 'simple_check_failed'
  /** Simple tier: the query failed its checks twice and the question moved to the analytical tier (DA2.13) */
  | 'route_escalated'
  /** Deep research (DA4.9): the scope stage's brief, `{ brief: ResearchBrief }` (DATA_AGENT_RESEARCH.md section 5) */
  | 'research_brief'
  /** Deep research (DA4.11): a sub-question starts running (DATA_AGENT_RESEARCH.md section 5) */
  | 'sub_question_start'
  /** Deep research (DA4.11): a sub-question ended, with the budget so far */
  | 'sub_question_complete'
  /** Deep research (DA4.11): a cap or "Answer now" stopped the loop, `{ cap, limit, used, message }` */
  | 'research_stopped'
  /** Deep research (DA4.13): a finding with its status decided by corroboration, `{ subQuestionId, finding }` */
  | 'finding'
  /** Deep research (DA4.14): the report with numbers placed by code, `{ report: ResearchReport }` */
  | 'report'
  /**
   * DA5.1 (#471): what the agent is doing, `{ phase, kind, detail, atMs, subQuestionId? }`
   * with `kind` from the closed list `ACTIVITY_KINDS` (`utils/activity.ts`)
   */
  | 'activity';

// ─── Routing (fast path, DA2.13) ───

/**
 * The router's choice:
 * - `conversational`: no data needed (route, explain)
 * - `clarify`: a critical ambiguity; stop and ask (existing framework and round limit)
 * - `simple`: one SQL statement answers the question, any number of joins, no Python
 * - `analytical`: several queries, Python or statistical work (the full pipeline)
 * - `information` (DA3.6): what the data contains, what a term or metric means,
 *   how datasets relate; answered from the context pack, no SQL (information guard on)
 * - `write_request` (DA6.12): the user asks to change data or tables; refused in code
 */
export type RouterRoute = 'conversational' | 'clarify' | 'simple' | 'analytical' | 'information' | 'write_request';

/** The query the router writes for the simple tier. */
export interface RouterQuery {
  sql: string;
  description: string;
  datasetsUsed: string[];
  relationshipsUsed: string[];
  /** Datasets whose columns are aggregated (fan-out guard, DA2.8). */
  measureDatasets: string[];
  /** Output columns that make one result row unique (grain check, DA2.8). */
  groupByColumns: string[];
  expectedColumns: string[];
  /** Each measure aggregated on its own dataset with the same filters; required when the join tree fans out. */
  reconcileSql?: string | null;
  chart?: ChartIntent | null;
  assumptions: string[];
  timeWindow?: string | null;
  filters?: string[];
}

export interface RouterOutput {
  route: RouterRoute;
  intent: string;
  ambiguities: Array<{ question: string; assumption: string }>;
  confidenceLevel: 'high' | 'medium' | 'low';
  clarificationQuestions: Array<{ question: string; assumption: string }>;
  followUpOf?: 'previous' | null;
  query?: RouterQuery | null;
  /** Concepts the question needs, labelled against the context pack (DA3.1); only when the concept coverage guard is on. */
  requiredConcepts?: RequiredConcept[];
  /** Explicit requirements the question states (DA3.3); only when the requirements check guard is on. */
  requirements?: QuestionRequirement[];
}

/**
 * How the question was routed, stored in message metadata (DA2.13).
 * `tier` is the tier that produced the answer: it differs from `route` when
 * the simple tier escalated to the analytical tier.
 */
export interface RoutingInfo {
  /** False when `dataAgent.fastPath.enabled` is off: the Planner was the entry point. */
  fastPath: boolean;
  /** The router's choice; null when the fast path is off or the router failed. */
  route: RouterRoute | null;
  tier: 'conversational' | 'clarify' | 'simple' | 'analytical' | 'information' | 'write_request';
  /**
   * True when the analytical tier answered in place of the router's choice: the simple tier failed its checks
   * twice, the router failed, or a missing concept was found on the second look (`coverage_retry`, #852).
   */
  escalated: boolean;
  /** Why the question escalated (the checks that failed, or the router error). */
  escalationReason?: string | null;
  /** Repair calls made on the simple tier (0 or 1). */
  repairs: number;
  /** The check violations of the first attempt, when a repair was needed. */
  violations?: string[];
  /** Fan-out classification of the simple query's join tree (DA2.8), when computed. */
  fanOut?: string;
  /** Concept coverage check (DA3.1); absent when the guard is off. */
  conceptCoverage?: ConceptCoverageInfo;
  /**
   * Closest ontology names given to the simple tier's repair call (DA3.5)
   * when the dry run failed on an unknown table or column. Names only.
   */
  repairSuggestions?: string[];
  /** Ambiguous date or join guard (#147); absent when the guard is off. */
  ambiguousDate?: import('./utils/ambiguous-date').AmbiguousDateOutcome;
  /** Competing measures guard (#853): names and counts only; absent when the guard is off or no data was needed. */
  competingMeasures?: import('./utils/competing-measures').CompetingMeasuresOutcome;
}

// ─── Discovery Result ───

export interface DiscoveryResult {
  embeddingDurationMs: number;
  /** Retrieval time (scoped vector search, lexical match, fusion; DA2.6). */
  vectorSearchDurationMs: number;
  yamlFetchDurationMs: number;
  /** Candidate datasets with their rolled-up retrieval score. */
  matchedDatasets: Array<{ name: string; score: number }>;
  /** Datasets in the context pack (candidates and bridges). */
  datasetsWithYaml: number;
  preferencesLoaded: number;
  // ─── Context pack (DA2.6); optional so older messages still parse ───
  timings?: ContextPackTimings;
  retrieval?: RetrievalHit[];
  retrievalMode?: RetrievalMode;
  /** Pack datasets with their table and role (the benchmark's retrieval recall reads `source`). */
  packDatasets?: Array<{ name: string; source: string; role: 'candidate' | 'bridge'; trimmed: boolean; sourceKind?: 'query'; sourceTables?: string[] }>;
  joinStatus?: ContextPackJoins['status'];
  trimmed?: boolean;
  warnings?: string[];
  /**
   * Why the pack holds its datasets and concepts and what it left out
   * (DIAG2.1, #543): names, scores and codes. Stored in `metadata.discovery`
   * only, never in the `discovery_complete` event. Absent on older messages.
   */
  decisions?: GroundingDecisions;
}

// ─── Message Metadata ───

/**
 * What of the conversation an answer did not use (#1107): stored only when
 * something was left out. Counts only, never text.
 */
export interface ConversationUse {
  /** Messages read as history, the current question included. */
  read: number;
  /** Data turns kept as summaries. */
  dataTurns: number;
  /** Messages read but dropped to fit the context budget. */
  droppedMessages: number;
  /** Turn summaries dropped to fit the context budget. */
  droppedTurns: number;
  /** Messages of the chat older than the ones read. */
  olderMessages: number;
}

/** `metadata.answerModel` (#1388): display names as they were then. */
export interface AnswerModelRecord {
  id: string | null;
  name: string;
  provider: string;
}

/** Why an answer that wanted web search had none. */
export type WebSearchCode = 'web_search_unsupported' | 'web_search_refused';

export interface DataAgentMessageMetadata {
  /** Set only when web search was on for the chat and the answer had none. */
  webSearch?: { code: WebSearchCode };
  toolCalls: TrackedToolCall[];
  tokensUsed: { prompt: number; completion: number; total: number };
  datasetsUsed: string[];
  plan?: PlanArtifact;
  joinPlan?: JoinPlanArtifact;
  stepResults?: StepResult[];
  verificationReport?: { status?: VerificationStatus; passed: boolean; checks: VerificationCheck[] };
  /** What was not checked or was changed: repairs, skipped/inconclusive verification, truncation */
  caveats?: string[];
  dataLineage?: DataLineage;
  /** A research clarification (DA4.15) adds `options`: one per reading of the question. */
  clarificationQuestions?: Array<{ question: string; assumption: string; options?: Array<{ label: string; interpretation: string }> }>;
  cannotAnswer?: CannotAnswerArtifact;
  /** Business attributes and links the question needed that have no data (BF.6); written after the answer ended, absent when none. */
  dataGaps?: GapItem[];
  /** What the answer left out (BF.6, mode `on` only); absent when nothing. */
  partialGaps?: PartialGap[];
  /** Fan-out guard classification per SQL step (DA2.8); also in `joinPlan.steps[].fanOut`. */
  fanOut?: Array<{ stepId: number; classification: FanOutClass; measureDatasets: string[]; reasons: string[] }>;
  /** Whether the message replied to a clarification, and the rounds of its chain (#850); never the text. */
  resolvedQuestion?: { isReply: boolean; rounds: number };
  /** Set only when part of the conversation was not used for this answer (#1107); counts only. */
  conversation?: ConversationUse;
  revisionsUsed: number;
  durationMs?: number;
  startedAt?: number;
  /**
   * The model the answer ran on (#1388), by the names people saw then: a later
   * rename or removal does not change an old answer. `id` is null for the
   * environment's provider and for a benchmark arm. Absent when the answer
   * ended before the agent started on it.
   */
  answerModel?: AnswerModelRecord;
  /** The model took the place of one the person could no longer use (#1393). Display names. */
  modelNotice?: ModelNotice;
  /**
   * The day relative periods were counted from, and whether the asker's profile
   * zone gave it (#1160). Never the zone's name.
   */
  today?: { day: string; source: 'profile' | 'utc' };
  llmCallCount?: number;
  discovery?: DiscoveryResult;
  /** Structured summary of this data turn, read by the next question's context (DA2.16) */
  turnSummary?: TurnSummary;
  /** Set when the generated SQL matches a retrieved verified query after normalization (DA2.15). */
  verifiedQueryUsed?: VerifiedQueryUsed;
  /** Verified examples the context pack carried: ids and scores only (DA2.15). */
  verifiedExamples?: Array<{ id: string; score: number }>;
  /** Route, tier and escalation of the fast path (DA2.13); absent on older messages. */
  routing?: RoutingInfo;
  /** Requirements check (DA3.3); absent when the guard is off. */
  requirements?: RequirementsReport;
  /** Period coverage (#855); absent when the guard is off or no query filtered on a date. Its dates are warehouse values. */
  periodCoverage?: PeriodCoverage;
  /** Answer numbers check (DA3.4); absent when the guard is off or the answer is not a data answer. */
  answerCheck?: AnswerCheckMetadata;
  /**
   * Evidence receipt (DA4.4): built in code from the SQL that ran, the context
   * pack and the verification report. Data answers only: absent on
   * conversational, information, clarification and cannot-answer messages.
   */
  evidence?: Evidence;
  /**
   * Every statement that ran for the answer, in run order (DA4.20): exactly
   * the text sent to the engine, after any repair. Absent on older messages
   * and on answers that ran no query. Never logged.
   */
  executedQueries?: ExecutedQuery[];
  /**
   * The connections the answer's queries ran on, by source key, with the name
   * prompts and people see (#649). Absent while the model has one connection.
   */
  sourcesUsed?: Array<{ sourceKey: string; label: string }>;
  /** True when that is more than one: their results were joined in memory. */
  crossSource?: boolean;
  /** Guard outcomes (DA4.4: `metricConformance`; OD.17: `sourceChanges`; #736: `datasetsOnly`); absent when no such guard ran. */
  guards?: MessageGuardOutcomes;
  /**
   * Next questions under a data answer (DA4.22): at most 3, built in code
   * from the evidence and the context pack. Absent when none can be built or
   * `dataAgent.suggestions.enabled` is off.
   */
  followUps?: FollowUp[];
  /**
   * The mode that produced the answer (DA4.15, #348): `deep_research` on a
   * research message; absent on a Standard message (absent means `standard`).
   */
  mode?: AgentMode;
  /** Deep research only (DATA_AGENT_RESEARCH.md section 3): brief, located sub-questions, report, reflections, limits. */
  research?: MessageResearchMetadata;
  /**
   * The answer's activity events (DA5.1, #471): the streamed `activity`
   * objects, at most 200, `llm_thinking` reduced to the last text per call.
   * Owner only: not in shared chats, MCP answers or benchmark trials.
   */
  activity?: ActivityEvent[];
  /**
   * Diagnostics of the run (DIAG.1, #515): the context it ran in (commit,
   * mode, provider, models, effective settings) and signals derived in code.
   * Codes, names defined in code, numbers and switches only: never a value, a
   * phrase, SQL or a secret. Also stored on benchmark trial chats.
   */
  diagnostics?: MessageDiagnostics;
}

// ─── LLM Tracing ───

export interface LlmTraceInput {
  phase: DataAgentPhase;
  stepId?: number;
  purpose: string;
  structuredOutput: boolean;
  /** Effort of this call when it is not the phase's (#848: a call repeated without reasoning). */
  reasoningEffort?: string | null;
}

export interface CollectedTrace {
  phase: DataAgentPhase;
  callIndex: number;
  stepId?: number;
  purpose: string;
  provider: string;
  model: string;
  temperature?: number;
  /** Effort sent (OpenAI) or thinking setting (Anthropic); null when none (DA2.9). */
  reasoningEffort?: string | null;
  structuredOutput: boolean;
  promptMessages: Array<{ role: string; content: string }>;
  responseContent: string;
  toolCalls?: Array<{ name: string; args: Record<string, unknown> }>;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  startedAt: number;
  completedAt: number;
  durationMs: number;
  /** Streaming calls only: ms from the request to the first text delta. */
  timeToFirstTokenMs?: number;
  error?: string;
  /** DA5.1: requests made for this call when more than one (retries and the streaming fallback). */
  attempts?: number;
  /** DA5.1 (`traceStructuredStream`): true when the structured reply was streamed. */
  streamed?: boolean;
  /**
   * DA5.1: why a structured call meant to stream did not: `not_streamed` (the
   * model has no streaming), `stream_error` (streaming failed before its first
   * fragment and one plain invoke answered). Never silent.
   */
  streamFallback?: 'not_streamed' | 'stream_error';
  /** DA6.1: the reply was cut at the output-token limit (`dataAgent.llm.maxOutputTokens`, or the model's own maximum). */
  outputLimit?: true;
  /** DA6.2 (#846): why the last attempt was stopped, when the call failed on it. */
  timeout?: 'idle' | 'total' | 'degenerate';
  /** DA6.2: attempts stopped because the reply went on with blank text only. */
  degenerateOutput?: number;
  /**
   * DA6.2: the tokens include an estimate (streamed characters / 4) of an attempt
   * that ended before the provider reported its usage. The token counts are those
   * of all attempts of the call.
   */
  tokensEstimated?: true;
  /** DA5.1: the provider's reasoning summary (only with `dataAgent.activity.reasoningSummary.enabled`). Never logged. */
  reasoningSummary?: string;
}

// ─── Empty-result probe (DA3.2, #169) ───

/**
 * - `genuine_empty`: every filter matches rows on its own; the combination matches none
 * - `repaired`: a filter matched nothing; one repair changed its literal and the query returned rows
 * - `unmatched`: a filter matched nothing and no repair was kept (no evidence, discarded or still empty)
 * - `inconclusive`: the filters could not all be checked (unparsed, unresolved, probe errors, over the cap)
 */
export type EmptyResultProbeOutcome = 'genuine_empty' | 'repaired' | 'unmatched' | 'inconclusive';

export interface EmptyResultProbeInfo {
  /** Filters probed (at most `dataAgent.guards.emptyResultProbe.maxFilters`). */
  filters: number;
  /** Columns (names only) whose filter matched no rows on its own. */
  unmatched: string[];
  repaired: boolean;
  outcome: EmptyResultProbeOutcome;
  /** Conditions that are not literal filters, plus filters whose column did not resolve to one table. */
  unparsed: number;
  /** Literal filters past the cap (not probed). */
  overCap: number;
  /** Columns whose probe query failed. */
  probeErrors: string[];
  /** Why no repair was kept, or why the outcome is inconclusive. */
  reason?: string;
  /** The literal changes of a kept repair (message metadata only; never logged). */
  changes?: Array<{ column: string; operator: string; from: string; to: string }>;
  /** The query before the empty-result repair (when repaired). */
  originalSql?: string;
  /** The repaired query that produced the result (when repaired). */
  repairedSql?: string;
  /** Warehouse time of the probe and evidence queries and of the query not kept. */
  probeMs: number;
  /**
   * The dates a date column with an unmatched filter holds (#855), from the
   * probe's own `MIN` and `MAX`; a placeholder end is null. Message metadata
   * only, never logged.
   */
  ranges?: Array<{ column: string; min: string | null; max: string | null }>;
}

// ─── Period coverage (#855) ───

/**
 * - `none`: the data has nothing for the requested period
 * - `partial`: the data covers a part of it
 * - `full`: the data covers it
 * - `inconclusive`: it could not be told; never a pass
 */
export type PeriodOverlap = 'none' | 'partial' | 'full' | 'inconclusive';

/**
 * Why a period could not be checked: the condition cannot be evaluated in
 * code; no range is known; the known range is older than the data; an end of
 * the range is a placeholder date; the condition allows no day at all.
 */
export type PeriodInconclusiveReason = 'not_evaluated' | 'range_unknown' | 'range_outdated' | 'implausible_range' | 'empty_period';

/** The filter of a query on one time field. Dates are ISO days, both ends included; null is an open or unknown end. */
export interface PeriodFilter {
  dataset: string;
  field: string;
  requested: { from: string | null; to: string | null };
  covered: { min: string | null; max: string | null };
  overlap: PeriodOverlap;
  reason?: PeriodInconclusiveReason;
  /** The day the covered range was read, when that was before today. */
  readOn?: string;
  /** Deep research: the sub-question whose query has the filter. */
  subQuestionId?: string;
  /**
   * The question states no period (#962): the filter is the agent's own. Such
   * a filter with no data is a caveat, never the refusal `no_data_for_period`.
   */
  assumed?: true;
}

/** `metadata.periodCoverage`. The dates of a range are warehouse values: message metadata, prompts and the answer only, never a log or audit row. */
export interface PeriodCoverage {
  overlap: PeriodOverlap;
  filters: PeriodFilter[];
  /** Set when the statement has a date condition that belongs to no filter above. */
  reason?: PeriodInconclusiveReason;
}

// ─── Concept coverage (DA3.1, epic #166) ───

/**
 * What a concept of the question is: a measure or an entity that is missing
 * makes the question unanswerable. A `derived` one is computed from other
 * things (#852): it is never missing itself, only what it is computed from.
 */
export type RequiredConceptKind = 'measure' | 'entity' | 'attribute' | 'filter_value' | 'derived';

/** A business concept the question needs, as the Router or Planner labelled it. */
export interface RequiredConcept {
  /** Words taken from the question. */
  phrase: string;
  kind: RequiredConceptKind;
  /** Dataset, `dataset.field` or metric of the context pack that covers it; null when the pack has nothing. */
  mappedTo: string | null;
  /** `derived` only: phrases of other concepts of the list, or names of pack objects. */
  derivedFrom?: string[];
  /** Mode `on` of `guards.partialAnswer` only (BF.6): false when the question can be answered without it. Absent counts as essential. */
  essential?: boolean;
}

/** Something of the business model that a question needed and that has no data (BF.6, #1233). Names and a definition, never a value. */
export interface GapItem {
  kind: 'concept' | 'attribute' | 'relationship';
  /** Technical key: "Supplier", "Supplier.risk_level" (attribute or relationship). */
  name: string;
  /** "Supplier", "Supplier · Risk level" */
  displayName: string;
  definition: string | null;
}

/** A gap that an answer left out: a column it does not show, or a filter it did not apply. */
export type PartialGap = GapItem & {
  leftOut: 'column' | 'filter';
  /** With `filter`: the question also asked to see it, or may have. */
  notShown?: true;
};

/** `metadata.routing.conceptCoverage`: whether the check ran and the missing concepts (user's words). */
export interface ConceptCoverageInfo {
  checked: boolean;
  missing: string[];
  /** Business concepts with no data mapped yet that the question needs (BO.13); absent when none. */
  noDataYet?: string[];
  /** Attributes and filter values nothing in the pack matched (a count, #852); absent when none. */
  unresolved?: number;
  /** How many of them are filter values: stated as a caveat; absent when none. */
  unresolvedFilters?: number;
  /** Measures and entities taken as derived because they only name a calculation (a count, #852); absent when none. */
  reclassified?: number;
  /**
   * The second look for the missing phrases (#852), at most one per run:
   * how many were looked for and found. `failed`: it could not run. Absent
   * when nothing was missing or the switch is off.
   */
  retried?: { phrases: number; recovered: number; failed?: true };
}

// ─── Requirements check (DA3.3, epic #166) ───

/** What an explicit requirement of the question is about. */
export type RequirementKind =
  | 'filter_value'
  | 'year'
  | 'date_range'
  | 'relative_window'
  | 'top_n'
  | 'order'
  | 'distinct'
  | 'ratio'
  | 'scale'
  | 'quantifier'
  | 'output';

/** A requirement the question states, as the Router or Planner extracted it. */
export interface QuestionRequirement {
  kind: RequirementKind;
  /** Exact words of the question. */
  phrase: string;
  /** The stated value ("2024", "5", "desc", "percent", "every", a literal); null when none. */
  value?: string | null;
}

/** Outcome of one requirement against the SQL. `inconclusive` is never a pass. */
export type RequirementOutcome = 'met' | 'unmet' | 'inconclusive' | 'not_checked';

export interface RequirementCheck {
  kind: RequirementKind;
  phrase: string;
  value?: string | null;
  outcome: RequirementOutcome;
}

/**
 * `metadata.requirements` (DA3.3): requirements the model extracted, how many
 * were dropped as not grounded in the question, and the outcome of each kept
 * one against the final SQL. `sentBack` is true when an unmet requirement sent
 * the query back (simple tier repair or SQL Builder regeneration).
 */
export interface RequirementsReport {
  extracted: number;
  dropped: number;
  checked: RequirementCheck[];
  sentBack: boolean;
}
