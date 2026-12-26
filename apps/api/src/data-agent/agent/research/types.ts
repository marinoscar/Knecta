/**
 * Shared types of the Deep research mode (epic #333;
 * docs/specs/DATA_AGENT_RESEARCH.md section 3). The web app mirrors them in
 * `apps/web/src/types/index.ts`.
 *
 * This file holds the brief of the scope stage (DA4.9, #342) and the located
 * sub-question of the Locate stage (DA4.10, #343). The later stages add their
 * types here (`Finding`, `ResearchReport`, ...).
 */

import type { InvestigationSettings } from '../../../common/schemas/settings.schema';
import type { SourceRefusalReason } from '../utils/source-routing';
import type { ContextPack, GroundingDecisions } from '../../../ontologies/grounding/grounding.types';
import type { Evidence, EvidenceCheckOutcome } from '../evidence/types';
import type { ExecutedQuery } from '../executed-queries/types';
import type { ToolCallRecord } from './tools';
import type {
  AnswerCheckMetadata,
  CannotAnswerArtifact,
  ChartSpec,
  JoinPlanArtifact,
  PlanArtifact,
  QuerySpec,
  RequirementsReport,
  RoutingInfo,
  StepResult,
  StepResultData,
  VerificationReport,
} from '../types';

export type AgentMode = 'standard' | 'deep_research';

/** The values of `AgentMode` (send-message `mode`, MCP `ask_question` `mode`, a benchmark arm's `agentMode`). */
export const AGENT_MODES = ['standard', 'deep_research'] as const;

/**
 * Whether data backs a concept. Set in code from the business read service
 * (`deriveStatus`), never typed by a model:
 * - `full`: mapped (`deriveStatus` status `mapped`);
 * - `partial`: partly mapped, or sources disagree (`partial`, `conflicting`),
 *   or a calculated concept (no status of its own);
 * - `none`: nothing mapped ("No data yet").
 * A value type takes the best status of the attributes that use it.
 */
export type ConceptStatus = 'full' | 'partial' | 'none';

export type ResearchConceptRole = 'measure' | 'entity' | 'attribute' | 'filter';

export interface ResearchBriefConcept {
  /** Unique concept name in the ontology. */
  name: string;
  displayName: string;
  role: ResearchConceptRole;
  /** Set by code from the read service. */
  status: ConceptStatus;
  /** Set by code, cut to 1,200 characters. */
  definition: string | null;
  /** `semantic_model` when the concept was seeded from the semantic model, else `business_model`. */
  source: 'business_model' | 'semantic_model';
}

export interface ResearchSubQuestion {
  /** 'sq1', 'sq2', ... assigned by code, in brief order. */
  id: string;
  /** Answerable by one query in principle. */
  text: string;
  purpose: string;
  /** Ids of earlier sub-questions. */
  dependsOn: string[];
  /** Names from `ResearchBrief.concepts`, each with data; read by Locate (#343). */
  concepts: string[];
}

export interface ResearchAlternative {
  label: string;
  interpretation: string;
}

export interface ResearchBrief {
  /** One sentence restating the question. */
  interpretation: string;
  concepts: ResearchBriefConcept[];
  /** What is counted, with the rules that define it. */
  population: string | null;
  timeScope: string | null;
  /**
   * Where `timeScope` comes from, when not from the question (#962). `none`:
   * the question names no period, `timeScope` is null and all the data is
   * used. `data`: the question asks for what is recent without a date, and
   * code read it as the last complete month the stored ranges cover. Absent:
   * the question states a period (also on briefs from before #962).
   */
  periodSource?: 'none' | 'data';
  subQuestions: ResearchSubQuestion[];
  /** Concepts the question needs that are defined with nothing mapped (status `none`). */
  noData: string[];
  assumptions: string[];
  /** Present when the question has two or more readings the ontology supports: the run pauses as a clarification. */
  alternatives?: ResearchAlternative[];
  /** Removed by code because no tool (and no starting search) returned the concept. */
  dropped: { concepts: number; subQuestions: number };
  /** Concept tool calls the scope stage used (counted against `maxConceptToolCalls`). */
  toolCalls: number;
  /** The concept tools ran without a reasoning effort: the provider refused tools with one (#848). */
  toolsFallback?: 'no_reasoning';
}

/**
 * Why the scope stage could not explore the business concepts (#848):
 * `tools_not_supported` when the model cannot call tools as requested, not
 * even without reasoning; `model_error` for any other failed model call.
 */
export interface ConceptToolsUnavailable {
  code: 'tools_not_supported' | 'model_error';
}

/**
 * The nearest measure an investigation found when the one asked for does not
 * exist (#1140): `what` names it, `basis` says how it is measured (its unit or
 * definition). Written by the model from what its own `retrieve` and
 * `probe_sql` calls returned; names of model elements and units only, never a
 * data value. Cut in code to `NEAREST_MEASURE_MAX_CHARS` each.
 */
export interface NearestMeasure {
  what: string;
  basis: string;
}

/** Longest `what` and `basis` of a `NearestMeasure`, and longest measure text of a substitution (characters). */
export const NEAREST_MEASURE_MAX_CHARS = 160;

/**
 * A measure used in place of the one asked for (#1140), at
 * `metadata.research.substitutedMeasure[]`. Recorded in code when a
 * reflection adds a replacement sub-question; the report states it first
 * under "Assumptions" and in its first sentence.
 */
export interface SubstitutedMeasure {
  /** The replacement sub-question a reflection added. */
  subQuestionId: string;
  /** The sub-question that found no matching measure. */
  substitutesFor: string;
  /** What was asked for: what the investigation reported missing, else the text of its sub-question. */
  asked: string;
  /** The measure used in its place. */
  used: string;
  /** How it is measured (unit or definition); absent when not given. */
  basis?: string;
  /**
   * `nearest`: the measure the investigation itself reported as the nearest
   * one in the data. `agent`: the agent chose or defined the measure itself
   * (a review step with no nearest reported, or an investigation that
   * declared it at `submit`; `subQuestionId` then equals `substitutesFor`).
   */
  source: 'nearest' | 'agent';
}

/** Why Locate marks a sub-question `not_answerable` (it is then not run). */
export type NotAnswerableReason =
  | 'no_data_yet'
  | 'no_join_path'
  | 'input_truncated'
  /** The concepts are in several connections (`utils/source-routing.ts`, #649). */
  | SourceRefusalReason;

/** Fields a concept's mapping reads in one dataset: what a finding's evidence cites. */
export interface LocatedMapping {
  concept: string;
  dataset: string;
  /** Field names as the mapping expressions spell them, first-seen order; empty when none could be read. */
  fields: string[];
}

/**
 * Where the data of one sub-question is (DA4.10, #343). Built in code by
 * `locateSubQuestion`, never by a model; stored at `metadata.research.located[]`.
 */
export interface LocatedSubQuestion {
  subQuestionId: string;
  /** The sub-question's concepts, as the brief names them (all of them, read by Locate). */
  concepts: string[];
  /**
   * Brief concepts no sub-question names (a filter, a population rule): their
   * definitions go in every pack's Business terms block. Absent when none.
   */
  contextConcepts?: string[];
  /** One entry per concept and dataset its mapping reads (`MAPS_TO`), for concepts and context concepts. */
  mappings: LocatedMapping[];
  /** Pack dataset names (candidates and bridges); empty when not run. */
  datasets: string[];
  /** Pack metric names; empty when not run. */
  metrics: string[];
  /**
   * `none_needed`: one dataset, nothing to join; `resolved`: the resolver
   * connects the concepts' datasets; `no_path`: no declared join path does;
   * `not_checked`: the sub-question stopped before joins were resolved
   * (`no_data_yet`).
   */
  joinStatus: 'resolved' | 'none_needed' | 'no_path' | 'not_checked';
  /** Pack warnings and Locate's own (e.g. `concept_without_own_mapping:<name>`). */
  warnings: string[];
  notAnswerable?: { reason: NotAnswerableReason; detail: string };
  /**
   * Why the pack holds its datasets and what it left out (DIAG2.1, #543):
   * names, scores and codes. For diagnostics only: no prompt, event or share
   * view carries it. Absent when no pack was built, and on older messages.
   */
  decisions?: GroundingDecisions;
}

// ─── Investigate (DA4.11, #344) ───

/** Status of a finding (section 3): provisional from the sub-run's own checks, final from corroboration (#346). */
export type FindingStatus = 'confirmed' | 'inconclusive' | 'not_answerable';

/** Why a run stopped early (DATA_AGENT_RESEARCH.md section 3). */
export type ResearchStopReason =
  | 'enough_evidence'
  | 'maxSubQuestions'
  | 'maxQueries'
  | 'maxLlmCalls'
  | 'maxConceptToolCalls'
  | 'maxDurationSeconds'
  | 'budgetUsd'
  | 'user'
  | 'refused';

/** A cap the budget object enforces during the investigate loop, or `user` ("Answer now"). */
export type ResearchCap = 'maxSubQuestions' | 'maxQueries' | 'maxLlmCalls' | 'maxDurationSeconds' | 'budgetUsd' | 'user';

/** The payload of `research_stopped` (section 5). */
export interface ResearchStop {
  cap: ResearchCap;
  /** The cap's value; null for `user`. */
  limit: number | null;
  /** The value reached; null for `user`. */
  used: number | null;
  /** Plain words for the report's stopped-by line. */
  message: string;
}

/** The caps a run uses, read once at its start (`metadata.research.limits` plus `maxParallel`). */
export interface ResearchLimits {
  maxSubQuestions: number;
  maxQueries: number;
  maxLlmCalls: number;
  maxConceptToolCalls: number;
  maxDurationSeconds: number;
  maxParallel: number;
  budgetUsd: number;
  intermediateRowCap: number;
  /** How a sub-question is investigated, with its limits (section 11, #858). Absent on messages stored before it. */
  investigation?: InvestigationSettings;
}

/** The budget so far, as `sub_question_complete` sends it. */
export interface ResearchBudgetSnapshot {
  subQuestions: number;
  maxSubQuestions: number;
  queries: number;
  maxQueries: number;
  llmCalls: number;
  maxLlmCalls: number;
  elapsedSeconds: number;
  /** Null when no priced call ran yet and some call had no price. */
  costUsd: number | null;
  /** False when a model had no price: `costUsd` is then a lower bound. */
  costKnown: boolean;
  /** The run's spend limit (`dataAgent.research.budgetUsd`), for "$0.31 of $2.00" (DA5.2, #472). */
  budgetUsd: number;
}

/**
 * How a sub-question ended in the investigate loop. #346 turns it into a
 * `FindingStatus`:
 * - `answered`: a query ran and returned a result (possibly empty);
 * - `failed`: the sub-run ran and produced no result (`reason` says why);
 * - `not_answerable`: Locate refused it, the sub-run's own `cannotAnswer`,
 *   or a dependency's result was truncated (`input_truncated`);
 * - `abandoned`: a cap or "Answer now" stopped it before it had a result;
 * - `not_run`: still planned when the loop stopped (`reason` is the cap).
 */
export type ResearchSubRunOutcome = 'answered' | 'failed' | 'not_answerable' | 'abandoned' | 'not_run';

/**
 * One sub-question's raw result (`research.findingsRaw[]`), in the order the
 * sub-questions ended. Built in code; #346 and #347 turn it into a `Finding`.
 * `resultData` holds the rows up to `rowCap` and stays in graph state: it is
 * never stored in message metadata.
 */
export interface ResearchFindingRaw {
  subQuestionId: string;
  /** 'f<n>' for 'sq<n>': one finding per sub-question. */
  findingId: string;
  subQuestion: ResearchSubQuestion;
  outcome: ResearchSubRunOutcome;
  /** Failure text, a `NotAnswerableReason`, `dependency_failed` or the cap's name. */
  reason?: string;
  /** Null for `not_run`, and for an added sub-question Locate could not place. */
  located: LocatedSubQuestion | null;
  querySpecs: QuerySpec[];
  stepResults: StepResult[];
  verificationReport: VerificationReport | null;
  routing: RoutingInfo | null;
  /** The Standard caveat list of the sub-run (repairs, truncation, verification, requirements, step errors). */
  caveats: string[];
  cannotAnswer: CannotAnswerArtifact | null;
  /** The sub-run's assumptions, a clarification turned into an assumption included. */
  assumptions: string[];
  /** Rows by step id, up to `rowCap`; graph state only. */
  resultData: Record<number, StepResultData>;
  /** `intermediateRowCap` when another sub-question depends on this one, else the normal row cap. */
  rowCap: number;
  /** A step's result was cut at `rowCap`. */
  truncated: boolean;
  /** Dependencies whose outcome was not `answered` when this one ran. */
  dependencyIssues: string[];
  /** Statements the sub-run sent to the warehouse (probes and reconcile queries included), plus the combine statement. */
  queries: number;
  llmCalls: number;
  tokensUsed: { prompt: number; completion: number; total: number };
  durationMs: number;
  /** The sub-run's context pack (graph state only): corroboration reads its datasets and metrics (#346). */
  pack?: ContextPack | null;
  /** The sub-run's plan and join plan (graph state only), for the finding's evidence (#346). */
  plan?: PlanArtifact | null;
  joinPlan?: JoinPlanArtifact | null;
  /** The requirements check of the sub-run; it runs in a research run whatever its Standard switch (#346). */
  requirementsReport?: RequirementsReport | null;
  /** The answer numbers check of the finding's text, when one was written (the report, #347). */
  answerCheck?: AnswerCheckMetadata | null;
  /**
   * Where the finding's result was computed (#345): `warehouse` for a sub-run
   * (a pushed-down statement included), `duckdb` for a combine over earlier
   * findings. Absent when no result exists.
   */
  engine?: 'warehouse' | 'duckdb';
  /**
   * How a dependent sub-question combined its dependencies (#345). Absent
   * for a sub-question with no answered dependency.
   */
  combine?: ResearchCombine;
  /**
   * The statements the sub-run's executor ran, tagged with the sub-question
   * and finding (DA4.15, #348); graph state, appended to
   * `metadata.executedQueries` by the research graph. Never logged.
   */
  executedQueries?: ExecutedQuery[];
  /** What the investigation of the sub-question did (#859); absent for a run in mode `pipeline`. */
  investigation?: SubQuestionInvestigation;
  /** The tool calls of its loop, in run order (graph state only). */
  exploration?: ToolCallRecord[];
  /** The nearest measure its investigation reported with a not-found outcome (#1140); absent in mode `pipeline`. */
  nearest?: NearestMeasure;
  /** The statement measures something else than the sub-question asks for, as its investigation declared (#1140). */
  substitution?: { asked: string; used: string; basis?: string };
}

/**
 * How one sub-question was investigated (#859; DATA_AGENT_RESEARCH.md section
 * 11), at `metadata.research.subQuestions[].investigation`. Counts and codes.
 */
export interface SubQuestionInvestigation {
  /** What ran: `pipeline` with `fallback` or `crossSource`, which say why the loop did not. */
  mode: 'pipeline' | 'tools';
  /** Every counted call, those with invalid arguments included. */
  toolCalls: number;
  retrieves: number;
  probes: number;
  submits: number;
  /** Submits that were not accepted, in order. */
  rejected: Array<{ code: string }>;
  /** The model cannot call tools. */
  fallback?: 'pipeline';
  /** The data is on several connections. */
  crossSource?: 'pipeline';
}

// ─── Corroborate (DA4.13, #346) ───

/** A finding (DATA_AGENT_RESEARCH.md section 3). Built in code by corroboration; the report (#347) writes `statement`. */
export interface Finding {
  /** 'f1', 'f2', ... one per sub-question. */
  id: string;
  subQuestionId: string;
  /** Text whose figures are value slots resolved by code. Until the report writes it, the sub-question's text. */
  statement: string;
  /** Decided in code (`decideFindingStatus`). */
  status: FindingStatus;
  /** Names the check, the cap or the cannotAnswer reason; absent for `confirmed`. */
  reason?: string;
  /** True for the finding the benchmark grades (`pickPrimaryFinding`). */
  primary: boolean;
  columns: string[];
  rowCount: number | null;
  truncated: boolean;
  chart?: ChartSpec;
  evidence: Evidence;
}

export type CorroborationCheckName = 'total_check' | 'second_route';

/** One corroboration check of a finding, as appended to `Finding.evidence.checks`. */
export interface CorroborationCheck {
  name: CorroborationCheckName;
  outcome: EvidenceCheckOutcome;
  detail: string;
  /** Sum of the finding's groups (or column) divided by the corroborating total; null when not computed. */
  ratio: number | null;
}

/**
 * A corroboration statement that ran, in the shape of `metadata.executedQueries`
 * (#353) without its id: the research graph (#348) appends it with
 * `kind: 'corroboration'`. Holds SQL: message metadata only, never logged.
 */
export interface CorroborationQuery {
  stepId: null;
  subQuestionId: string;
  findingId: string;
  kind: 'corroboration';
  origin: 'code';
  engine: 'warehouse';
  dialect: string;
  sql: string;
  /** False when the statement reads a query dataset (`queryDatasets`): it does not run on its own (#674). */
  runnableOnSource: boolean;
  /** The query datasets the statement names: names only, never a query. */
  queryDatasets?: string[];
  rowCount: number | null;
  truncated: boolean;
  durationMs: number;
  executedAt: string;
  error?: string;
  /** Which check ran it. */
  check: CorroborationCheckName;
}

/** Per finding: the outcome of both corroboration checks (store with the report; ids and outcomes only). */
export interface FindingCorroboration {
  findingId: string;
  subQuestionId: string;
  status: FindingStatus;
  reason?: string;
  totalCheck: CorroborationCheck;
  secondRoute: CorroborationCheck;
}

export type ResearchReflectDecision = 'continue' | 'add' | 'drop' | 'stop';

/** One reflection (`metadata.research.reflections[]`), plus what code did with it. */
export interface ResearchReflection {
  afterSubQuestionIds: string[];
  decision: ResearchReflectDecision;
  reason: string;
  /** Ids of the sub-questions added (each located before it runs). */
  added?: string[];
  /** Ids of planned sub-questions dropped. */
  dropped?: string[];
  /** Ids of planned sub-questions restated to be asked without a result that was not found (#1140). */
  restated?: string[];
  /** Added sub-questions that use another measure than the one asked for (#1140): `<added id>` for `<not-found id>`. */
  substitutions?: Array<{ subQuestionId: string; substitutesFor: string }>;
  /** Additions or drops code refused (unknown concept, unknown id, cap), names and ids only. */
  refused?: string[];
  /** The call failed or was refused: the loop continued with the plan. */
  fallback?: boolean;
}

// ─── Report (DA4.14, #347) ───

/** A part of the question the report could not answer, with its reason (a cap, `no_data_yet`, `no_join_path`, ...). */
export interface ResearchUnanswered {
  what: string;
  reason: string;
  /** What the investigation reported missing, in the words of the business (#1140). */
  missing?: string[];
  /** The nearest measure the data has, when the investigation reported one (#1140). */
  nearest?: NearestMeasure;
}

/**
 * The research report (DATA_AGENT_RESEARCH.md section 3), stored at
 * `metadata.research.report` and sent as the `report` event. Every figure in
 * `answer` and in each `Finding.statement` was placed by code from a value
 * slot; a model never typed it.
 */
export interface ResearchReport {
  /** Markdown: the stopped-by line, the direct answer, "What we found", "What we could not answer", "Assumptions", and "Outside context" when web search was on. */
  answer: string;
  /** The findings of corroboration, `statement` written by the report. */
  findings: Finding[];
  unanswered: ResearchUnanswered[];
  assumptions: string[];
  /** Null when the run ended on its own (reflect `stop` included). */
  stoppedBy: ResearchStopReason | null;
  totals: {
    /** Sub-questions run. */
    subQuestions: number;
    /** Sub-questions planned (the brief's plus those reflection added). */
    plannedSubQuestions: number;
    queries: number;
    llmCalls: number;
    durationMs: number;
    costUsd: number | null;
    costKnown: boolean;
  };
  /**
   * Who wrote the text: `model` (the report call), `rewritten` (its one
   * rewrite), `rows` (the row fallback: the call failed, or the rewrite still
   * typed unsupported figures), `code` (nothing answered: a cannotAnswer
   * written in code, no model call).
   */
  writer: 'model' | 'rewritten' | 'rows' | 'code';
  /** The answer numbers check of the text (figures the model typed outside a slot); absent when no model text was checked. */
  answerCheck?: AnswerCheckMetadata;
  /** Slot ids placed, and slot ids that did not exist (removed and flagged). */
  slots: { placed: number; unknown: number };
  /** Text of the separate outside-context call (web search on); null otherwise. Never mixed into findings. */
  outsideContext: string | null;
  /** Measures used in place of the one asked for (#1140); absent when none. Also at `metadata.research.substitutedMeasure`. */
  substitutedMeasure?: SubstitutedMeasure[];
}

// ─── Combine (DA4.12, #345) ───

/** One dependency a combine read: its finding, its own statement and engine, and the rows it fed in. */
export interface ResearchCombineInput {
  subQuestionId: string;
  findingId: string;
  /** `finding_<subQuestionId>`: the CTE name of a push-down, the table name of a DuckDB combine. */
  tableName: string;
  /** The statement the dependency ran (the repaired one when repaired). */
  sql: string;
  engine: 'warehouse' | 'duckdb';
  rowCount: number;
}

/**
 * The DuckDB combine statement of a finding, in the shape of a
 * `metadata.executedQueries` entry (#353 records it; kind `combine`, origin
 * `model` or `repaired`, engine `duckdb`). Never logged.
 */
export interface ResearchCombineQuery {
  queryId: string;
  kind: 'combine';
  origin: 'model' | 'repaired';
  engine: 'duckdb';
  dialect: 'duckdb';
  /** Exactly the text that ran (or was last tried). */
  sql: string;
  /** False: it reads temporary `finding_<id>` tables. */
  runnableOnSource: false;
  /**
   * The dependencies' SQL as CTEs named `finding_<id>`, then the combine
   * statement; set only when every dependency ran on the warehouse and the
   * warehouse dry run of that statement passed.
   */
  standaloneSql?: string;
  /** Plain words when `standaloneSql` is absent. */
  note?: string;
  rowCount: number | null;
  truncated: boolean;
  durationMs: number;
  executedAt: string;
  error?: string;
}

/**
 * How a dependent sub-question was answered from its dependencies (#345):
 * - `push_down`: one warehouse statement with the dependencies' SQL as CTEs
 *   (the default, no DuckDB);
 * - `duckdb`: one model-written DuckDB statement over the dependencies'
 *   complete rows, because a dependency was produced by DuckDB or the
 *   push-down statement failed validation twice.
 */
export interface ResearchCombine {
  mode: 'push_down' | 'duckdb';
  /** Why DuckDB was used: `dependency_from_duckdb` or `push_down_failed_validation`. Absent for push-down. */
  reason?: 'dependency_from_duckdb' | 'push_down_failed_validation';
  inputs: ResearchCombineInput[];
  /** The DuckDB statement; absent for push-down (its statement is the sub-run's own). */
  query?: ResearchCombineQuery;
}

// ─── The research message (DA4.15, #348) ───

/**
 * `metadata.research` of a Deep research message (DATA_AGENT_RESEARCH.md
 * section 3). Present only when `metadata.mode` is `deep_research`. Holds the
 * brief, the located sub-questions, the report and the caps the run used;
 * never result rows (those stay in graph state).
 */
export interface MessageResearchMetadata {
  /** Null only when scope refused before writing one (an empty business layer) or failed. */
  brief: ResearchBrief | null;
  located: LocatedSubQuestion[];
  /** Absent when the run ended before a report (clarification, refusal at scope, failure). */
  report?: ResearchReport;
  reflections: ResearchReflection[];
  /** The caps this run used, read once at its start. */
  limits: Omit<ResearchLimits, 'maxParallel'>;
  /** Per finding: the outcome of both corroboration checks (ids and outcomes only). */
  corroboration?: FindingCorroboration[];
  /** Sub-questions a reflection dropped, with its reason. */
  droppedSubQuestions?: Array<{ subQuestionId: string; reason: string }>;
  /** The scope stage's outcome. */
  scopeOutcome: 'brief' | 'clarification' | 'cannot_answer' | 'failed';
  /**
   * Details of the scope stage, present when one applies: `toolsUnavailable`
   * when the concept tools could not run at all (#848); `clarificationResolved`
   * when a clarification was settled without asking again (#961): the reply
   * picked an option, named its position or proceeded (matched in code), or
   * repeated readings were answered on the first; `periodDropped` when code
   * removed a period the model added to a question that names none (#962).
   */
  scope?: {
    toolsUnavailable?: ConceptToolsUnavailable;
    clarificationResolved?: 'option' | 'ordinal' | 'proceed' | 'repeated';
    periodDropped?: true;
  };
  /** The run's budget when it ended. */
  budget?: ResearchBudgetSnapshot;
  /** How each sub-question that ran was investigated (#859); absent for a run in mode `pipeline`. */
  subQuestions?: Array<{ subQuestionId: string; investigation: SubQuestionInvestigation; nearest?: NearestMeasure }>;
  /** Measures used in place of the one asked for (#1140): what was asked, what was used, for which sub-question. Absent when none. */
  substitutedMeasure?: SubstitutedMeasure[];
  /** Planned sub-questions a reflection restated because a result they needed was not found (#1140). Absent when none. */
  restatedSubQuestions?: Array<{ subQuestionId: string; without: string[] }>;
}
