import { StateGraph, START, END } from '@langchain/langgraph';
import type { TodayKind } from '../prompts/output-rules.prompt';
import { DataAgentState, type DataAgentStateType } from '../state';
import {
  createDataPathNodes,
  resolveGraphGuards,
  routeAfterExecutor,
  routeAfterGrounding,
  routeAfterPlanner,
  routeAfterRouter,
  routeAfterSqlBuilder,
  routeAfterValidate,
  routeAfterVerification,
  type DataAgentGraphDeps,
} from '../graph';
import type {
  CannotAnswerArtifact,
  JoinPlanArtifact,
  PlanArtifact,
  QuerySpec,
  RequirementsReport,
  RoutingInfo,
  StepResult,
  StepResultData,
  VerificationReport,
} from '../types';
import { buildResultCaveats, metricConformanceCaveats, noDataYetCaveats } from '../utils/result-caveats';
import { conceptCoverageCaveats } from '../utils/concept-coverage';
import { packState } from '../utils/pack-state';
import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import { answerHasNoData, asAssumedPeriod, coverageOfSteps, periodCoverageCaveats } from '../utils/period-coverage';
import { ResearchBudget, ResearchBudgetStopError, runInSubQuestion, type BudgetCounter } from './budget';
import type { LocateResult } from './locate';
import type { ResearchStop, ResearchSubQuestion, SubQuestionInvestigation } from './types';
import type { ToolCallRecord } from './tools';
import type { ExecutedQuery } from '../executed-queries/types';
import type { LlmTimeoutFailure } from '../utils/activity';
import { traceErrorText } from '../../../llm/credential-redaction';

/**
 * One research sub-run (DA4.11, #344; docs/specs/DATA_AGENT_RESEARCH.md
 * section 2). A sub-question is answered by the data path of the Standard
 * graph: Router with the located pack → Validate → Executor → Verifier, the
 * Planner path (Grounding, SQL Builder) on escalation. The run stops before
 * the Explainer: the report (#347) writes the text.
 *
 * The nodes are the Standard graph's own (`createDataPathNodes`); only the
 * wiring differs (every edge to the Explainer ends the sub-run). Every guard
 * and check applies; `requirementsCheck` runs whatever its Standard switch
 * says (section 2, "Rules that hold in every stage").
 *
 * Clarification is not available inside a sub-run: the sub-run starts at the
 * clarification round limit, so the Router and the Planner proceed and record
 * their clarifying questions as assumptions. A clarify route that still ends
 * the graph is turned into an assumption on the finding.
 *
 * The run's tracer and discovery service are wrapped by the budget: each
 * model call and each warehouse statement is checked and counted, and every
 * event carries `subQuestionId`.
 */

/** Round at which the Router and the Planner stop asking and proceed with assumptions. */
export const SUB_RUN_CLARIFICATION_ROUND = 3;

export interface SubRunDeps {
  /** The run's graph deps: models, services, the run's emit and tracer. `fastPath` is ignored (a sub-run starts at the Router). */
  graph: DataAgentGraphDeps;
  budget: ResearchBudget;
  /** Row cap of the sub-run's queries: `research.intermediateRowCap` when another sub-question depends on it, else `FULL_QUERY_ROW_CAP`. */
  rowCap: number;
  /** Run inputs that do not change per sub-question. */
  run: {
    chatId: string;
    messageId: string;
    userId: string;
    userPreferences: Array<{ key: string; value: string; source: string }>;
    ontologyDatasetNames: string[];
    /** The date of the run (#855), in the asker's zone (#1160). */
    today?: string;
    todayKind?: TodayKind;
    todayZone?: string;
  };
  /** Context of the sub-run's prompts (the research question). Default empty. */
  conversationContext?: string;
  /**
   * The push-down section (#345, `buildDependencyContext`): the SQL of the
   * findings the sub-question depends on, to reuse as CTEs. It goes into the
   * Router's and Planner's context (after `conversationContext`) and the SQL
   * Builder's prompt. Absent for a sub-question with no answered dependency.
   */
  dependencyContext?: string;
  /** Datasets of the results the sub-question builds on (#649): the sub-run reads their connections too. */
  carriedDatasets?: string[];
  /**
   * False when the question states no period (#962): a date filter of a query
   * is then the agent's own, and its coverage is recorded as assumed. Default true.
   */
  periodFromQuestion?: boolean;
  /** Ends the sub-run when it aborts: the budget's deadline signal (#847). The sub-question then has the result it had, or none. */
  signal?: AbortSignal;
}

export interface SubRunResult {
  /** #1140: the statement measures something else than the sub-question asks for, as the investigation declared at `submit`. Mode `tools` only. */
  substitution?: { asked: string; used: string; basis?: string };
  querySpecs: QuerySpec[];
  stepResults: StepResult[];
  verificationReport: VerificationReport | null;
  routing: RoutingInfo | null;
  /** The Standard caveat list, plus step errors and no-data refusals. */
  caveats: string[];
  cannotAnswer: CannotAnswerArtifact | null;
  /** The plan's ambiguities and a clarification turned into an assumption. */
  assumptions: string[];
  plan: PlanArtifact | null;
  /** The join plan (Planner path), for the finding's evidence (#346). */
  joinPlan: JoinPlanArtifact | null;
  /** The requirements check (on in every sub-run), read by corroboration (#346). */
  requirementsReport: RequirementsReport | null;
  /** The pack the sub-run ended with: the located one, or a larger one after a second look for missing data (#852) or after `retrieve` (#859). */
  pack: ContextPack | null;
  /** Rows by step id, up to `rowCap`. */
  resultData: Record<number, StepResultData>;
  /** The sub-run failed (a node error, or the graph threw). */
  error: string | null;
  /**
   * DA5.1: a model call of the sub-run exceeded `dataAgent.llm.callTimeoutSeconds`
   * after its retries: the sub-question ends `not_answerable` with reason
   * `llm_timeout` and the run goes on. Absent otherwise.
   */
  timedOut?: LlmTimeoutFailure;
  /** A cap or "Answer now" refused a statement or a model call inside the sub-run. */
  stoppedBy: ResearchStop | null;
  /** True when the clarify route ended the sub-run (its questions are in `assumptions`). */
  clarificationAsAssumption: boolean;
  queries: number;
  llmCalls: number;
  tokensUsed: { prompt: number; completion: number; total: number };
  durationMs: number;
  /**
   * The statements the sub-run's executor ran (its last attempt), in run
   * order, tagged with the sub-question (DA4.15, #348): the research graph
   * appends them to `metadata.executedQueries`. Never logged.
   */
  executedQueries: ExecutedQuery[];
  /** What the investigation did (#859); absent for a run in mode `pipeline`. */
  investigation?: SubQuestionInvestigation;
  /** The tool calls of the loop in run order; those before the accepted submit are no part of the answer. In memory only. */
  exploration?: ToolCallRecord[];
}

/** A sub-question whose rows were there when the run was stopped (#847); corroboration makes the finding `inconclusive`. */
export const CHECKS_STOPPED_CAVEAT = 'The research was stopped before the checks of this result had finished.';

const toEnd = <T extends string>(route: T): T | '__end__' => (route === 'explainer' ? '__end__' : route);

/**
 * Compiles the sub-run graph from the Standard node factories. Exported for
 * the tests that compare its wiring with the Standard graph.
 */
export function buildSubRunGraph(deps: DataAgentGraphDeps, rowCap: number) {
  const nodes = createDataPathNodes(deps, { executorRowCap: rowCap, fastPath: true });
  const g = new StateGraph(DataAgentState) as unknown as StateGraph<any, any, any, string>;
  g.addNode('router', nodes.router!)
    .addNode('validate', nodes.validate!)
    .addNode('planner', nodes.planner)
    .addNode('grounding', nodes.grounding)
    .addNode('sql_builder', nodes.sql_builder)
    .addNode('executor', nodes.executor)
    .addNode('verifier', nodes.verifier)
    .addEdge(START, 'router')
    .addConditionalEdges('router', (s: DataAgentStateType) => toEnd(routeAfterRouter(s)), {
      validate: 'validate',
      planner: 'planner',
      __end__: END,
    })
    .addConditionalEdges('validate', (s: DataAgentStateType) => toEnd(routeAfterValidate(s)), {
      executor: 'executor',
      planner: 'planner',
      __end__: END,
    })
    .addConditionalEdges('planner', (s: DataAgentStateType) => toEnd(routeAfterPlanner(s)), {
      grounding: 'grounding',
      __end__: END,
    })
    .addConditionalEdges('grounding', (s: DataAgentStateType) => toEnd(routeAfterGrounding(s)), {
      sql_builder: 'sql_builder',
      __end__: END,
    })
    .addConditionalEdges('sql_builder', (s: DataAgentStateType) => toEnd(routeAfterSqlBuilder(s)), {
      executor: 'executor',
      __end__: END,
    })
    .addConditionalEdges('executor', (s: DataAgentStateType) => toEnd(routeAfterExecutor(s)), { verifier: 'verifier', __end__: END })
    .addConditionalEdges('verifier', (s: DataAgentStateType) => toEnd(routeAfterVerification(s)), {
      sql_builder: 'sql_builder',
      __end__: END,
    });
  return g.compile();
}

/**
 * Runs one located sub-question through the Standard data path and returns
 * its raw outputs. Never throws: a failure is returned in `error`.
 */
export async function runSubQuestion(
  subQuestion: ResearchSubQuestion,
  located: LocateResult,
  deps: SubRunDeps,
): Promise<SubRunResult> {
  const started = Date.now();
  const counter: BudgetCounter = { queries: 0, llmCalls: 0 };
  const id = subQuestion.id;
  const base = deps.graph;
  // A node the signal stopped may still send an event after the sub-run ended: it belongs to nothing
  let ended = false;
  const emit: DataAgentGraphDeps['emit'] = (event) => {
    if (!ended) base.emit(event.subQuestionId === undefined ? { ...event, subQuestionId: id } : event);
  };
  const guards = resolveGraphGuards(base);
  const graphDeps: DataAgentGraphDeps = {
    ...base,
    emit,
    tracer: deps.budget.wrapTracer(base.tracer, counter),
    discoveryService: deps.budget.wrapDiscovery(base.discoveryService, counter),
    fastPath: true,
    // Python is not offered for combining in a research run; the dependencies' SQL goes to the SQL Builder (#345)
    research: {
      sqlOnly: true,
      ...(deps.dependencyContext ? { dependencyContext: deps.dependencyContext } : {}),
      // DA4.15: one query id counter for the whole research run (unique ids in metadata.executedQueries)
      ...(base.research?.queryIds ? { queryIds: base.research.queryIds } : {}),
    },
    // A research run checks requirements for each finding whatever the Standard switch says
    guards: { ...guards, requirementsCheck: { ...guards.requirementsCheck, enabled: true } },
  };

  const empty = (error: string | null, stoppedBy: ResearchStop | null, partial?: Partial<DataAgentStateType>): SubRunResult => {
    const s = partial ?? {};
    return assemble(s, error, stoppedBy, false, counter, started, id);
  };

  const pack = located.pack;
  if (!pack) return empty('the sub-question has no context pack', null);

  let finalState: Partial<DataAgentStateType> = {};
  try {
    const graph = buildSubRunGraph(graphDeps, deps.rowCap);
    await runInSubQuestion(id, async () => {
      const input = {
        userQuestion: subQuestion.text,
        chatId: deps.run.chatId,
        messageId: deps.run.messageId,
        userId: deps.run.userId,
        ontologyId: base.ontologyId,
        connectionId: base.connectionId,
        databaseName: base.databaseName,
        databaseType: base.databaseType,
        ...(base.sources ? { sources: base.sources, carriedDatasets: deps.carriedDatasets ?? [] } : {}),
        conversationContext: [deps.conversationContext ?? '', deps.dependencyContext ?? ''].filter((t) => t.trim()).join('\n\n'),
        previousTurn: null,
        ...packState(pack),
        ontologyDatasetNames: deps.run.ontologyDatasetNames,
        userPreferences: deps.run.userPreferences,
        clarificationRound: SUB_RUN_CLARIFICATION_ROUND,
        ...(deps.run.today ? { today: deps.run.today } : {}),
        ...(deps.run.todayKind ? { todayKind: deps.run.todayKind } : {}),
        ...(deps.run.todayZone ? { todayZone: deps.run.todayZone } : {}),
      };
      // What `invoke` does, with the state after each node kept: a run stopped while the checks ran still has its rows
      for await (const state of await graph.stream(input, { streamMode: 'values', ...(deps.signal ? { signal: deps.signal } : {}) })) {
        finalState = state as DataAgentStateType;
      }
    });
  } catch (err) {
    const stop = err instanceof ResearchBudgetStopError ? err.stop : deps.budget.stopped;
    const result = empty(traceErrorText(err), stop, stop ? finalState : undefined);
    if (stop && !result.verificationReport && result.stepResults.some((s) => s.sqlResult)) result.caveats.push(CHECKS_STOPPED_CAVEAT);
    return withTimeout(result, base.tracer, id);
  } finally {
    ended = true;
  }

  if (deps.periodFromQuestion === false && finalState.stepResults?.some((r) => r.periodCoverage)) {
    // #962: a window the question did not state is never "no data for the period you asked for"
    finalState = {
      ...finalState,
      stepResults: finalState.stepResults.map((r) => (r.periodCoverage ? { ...r, periodCoverage: asAssumedPeriod(r.periodCoverage) } : r)),
    };
  }
  const clarified = !!(finalState.plan?.shouldClarify && (finalState.plan.clarificationQuestions?.length ?? 0) > 0);
  return withTimeout(
    assemble(finalState, finalState.error ?? null, deps.budget.stopped, clarified, counter, started, id),
    base.tracer,
    id,
  );
}

/** Marks a sub-run whose model call timed out (DA5.1). */
export function withTimeout(result: SubRunResult, tracer: { timeoutFailure?: (id?: string | null) => LlmTimeoutFailure | null }, id: string): SubRunResult {
  const timedOut = typeof tracer?.timeoutFailure === 'function' ? tracer.timeoutFailure(id) : null;
  return timedOut ? { ...result, timedOut } : result;
}

/** The result of a sub-run from its state; the investigation loop (#859) hands over a state of the same shape. */
export function assemble(
  s: Partial<DataAgentStateType>,
  error: string | null,
  stoppedBy: ResearchStop | null,
  clarified: boolean,
  counter: BudgetCounter,
  started: number,
  subQuestionId: string,
): SubRunResult {
  const stepResults = s.stepResults ?? [];
  // #649: a result that only feeds a combine is no result of the sub-question
  const resultData = { ...(s.resultData ?? {}) };
  for (const r of stepResults) if (r.partOf !== undefined) delete resultData[r.stepId];
  const verificationReport = s.verificationReport ?? null;
  const routing = s.routing ?? null;
  const plan = s.plan ?? null;
  const assumptions = [
    ...(plan?.ambiguities ?? []).map((a) => a.assumption).filter((a): a is string => !!a),
    ...(clarified ? (plan?.clarificationQuestions ?? []).map((q) => q.assumption) : []),
  ];
  const caveats = [...buildResultCaveats(stepResults, verificationReport, routing, s.requirementsReport ?? null), ...metricConformanceCaveats(verificationReport?.metricConformance, stepResults)];
  for (const r of stepResults) if (r.error) caveats.push(`Step ${r.stepId} error: ${r.error}`);
  // #855: no data, or a part, for the period of the sub-question. Its status does not change
  caveats.push(...periodCoverageCaveats(coverageOfSteps(stepResults), answerHasNoData(stepResults, s.querySpecs)));
  caveats.push(...noDataYetCaveats(s.cannotAnswer ?? null), ...conceptCoverageCaveats(s.conceptCoverage));
  if (clarified) caveats.push('A clarifying question is not asked inside a research sub-question; its assumption was used.');
  return {
    querySpecs: s.querySpecs ?? [],
    stepResults,
    verificationReport,
    routing,
    caveats: [...new Set(caveats)],
    cannotAnswer: s.cannotAnswer ?? null,
    assumptions: [...new Set(assumptions)],
    plan,
    joinPlan: s.joinPlan ?? null,
    requirementsReport: s.requirementsReport ?? null,
    pack: s.contextPack ?? null,
    resultData,
    error,
    stoppedBy,
    clarificationAsAssumption: clarified,
    queries: counter.queries,
    llmCalls: counter.llmCalls,
    tokensUsed: s.tokensUsed ?? { prompt: 0, completion: 0, total: 0 },
    durationMs: Date.now() - started,
    executedQueries: (s.executedQueries ?? []).map((q) => ({
      ...q,
      subQuestionId,
      findingId: findingIdOfSubQuestion(subQuestionId),
    })),
  };
}

/** `f<n>` for `sq<n>` (the finding id the investigate loop gives a sub-question). */
export function findingIdOfSubQuestion(subQuestionId: string): string {
  const n = /^sq(\d+)$/.exec(subQuestionId)?.[1];
  return n ? `f${n}` : `f_${subQuestionId}`;
}
