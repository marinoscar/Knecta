import { StateGraph, START, END } from '@langchain/langgraph';
import { DataAgentState, DataAgentStateType } from './state';
import {
  createPlannerNode,
  createGroundingNode,
  createSqlBuilderNode,
  createExecutorNode,
  createVerifierNode,
  createExplainerNode,
  createRouterNode,
  createValidateNode,
} from './nodes';
import { DataAgentTracer } from './utils/data-agent-tracer';
import type { ExecutorCombineConfig } from './nodes/executor.node';
import { PhaseModelMap, ToolModelMap, resolveGraphModels } from './phase-models';
import { DEFAULT_GUARD_SETTINGS, DEFAULT_VALUE_INDEX_DENY_PATTERNS, GuardSettings } from '../../common/schemas/settings.schema';

import type { AnswerSources } from '../../ontologies/sources/answer-sources';
import { isSourceRefusal } from './utils/source-routing';
import { neededByStatements, SOURCE_CHANGED, type SourceChangeGuard } from './utils/source-changes';
import type { CoverageRetry } from './utils/coverage-retry';
import type { MeasureCatalogReader } from './utils/competing-measures';
import { withPartialAnswer, type PartialAnswerReader } from './partial-answer/partial-answer.nodes';
import type { SqlErrorLog } from '../diagnostics/sql-error-log';
import type { ModelFormats } from './utils/model-formats';

// ─── Event emitter type ───
export type EmitFn = (event: { type: string; [key: string]: any }) => void;

// ─── Dependencies injected into the graph builder ───
export interface DataAgentGraphDeps {
  llm: any;
  structuredLlm: any;
  /** Model per phase (DA2.9). When set, nodes take their phase's model instead of llm / structuredLlm. */
  phaseModels?: Partial<PhaseModelMap> | null;
  /** Models of the phases that bind function tools (#848): Deep research only. */
  toolModels?: ToolModelMap | null;
  neoOntologyService: any;
  /** Join path resolver (DA2.5); the grounding phase resolves each step's join tree with it. */
  joinPathResolver: any;
  discoveryService: any;
  sandboxService: any;
  ontologyId: string;
  connectionId: string;
  databaseName: string;
  databaseType: string;
  /**
   * The connections of the model, when it has several (#649). The Standard
   * run takes them from its state; a research run gives them to its sub-runs,
   * corroboration and combine. Then `connectionId` and `databaseName` are empty.
   */
  sources?: AnswerSources;
  /** The number formats the semantic model states, for result columns (NF.4). */
  modelFormats?: ModelFormats | null;
  /**
   * Rows a result that is combined with others may have
   * (`dataAgent.research.intermediateRowCap`, both modes); set when the model
   * has several connections (#649).
   */
  combineInputRowCap?: number;
  emit: EmitFn;
  tracer: DataAgentTracer;
  webSearchTool: Record<string, unknown> | null; // null = disabled
  /**
   * Fast path (DA2.13): the router is the entry point and simple questions
   * skip the Planner and SQL Builder. The service passes
   * `dataAgent.fastPath.enabled` (default true); without it the Planner is the
   * entry point, as before.
   */
  fastPath?: boolean;
  /**
   * Answer-time guards (epic #166): one switch per guard from
   * `dataAgent.guards`. Absent means every guard at its default
   * (`DEFAULT_GUARD_SETTINGS`); see `resolveGraphGuards`.
   */
  guards?: GuardSettings;
  /**
   * `dataAgent.valueIndex.denyPatterns` (DA3.2): the empty-result probe offers
   * no stored values of a field that matches one. Absent means the defaults.
   */
  valueIndexDenyPatterns?: string[];
  /**
   * `dataAgent.evidence.inPrompt` (DA4.4): the Explainer's data-answer prompt
   * gains the "Definitions used" block. Absent or false: the prompt is unchanged.
   */
  evidenceInPrompt?: boolean;
  /**
   * DIAG2.2 (#544): collects safe descriptions of the run's SQL errors for
   * `metadata.diagnostics.sqlErrors`; the sub-runs of a research run share it.
   * It changes nothing of the run. Absent: nothing is collected.
   */
  sqlErrors?: SqlErrorLog | null;
  /**
   * Source changes guard (OD.17, #585), one per answer: the sub-runs of a
   * research run share it. Absent or null when `dataAgent.guards.sourceChanges`
   * is off: nothing is read and the graph runs as before.
   */
  sourceChanges?: SourceChangeGuard | null;
  /**
   * The second look for a missing concept (#852): grounding on the missing
   * phrases, at most once per run (per sub-run in a research run). Absent or
   * null when `dataAgent.guards.conceptCoverage.lookAgain` is off.
   */
  coverageRetry?: CoverageRetry | null;
  /**
   * The names the competing measures guard reads (#853). Absent or null when
   * `dataAgent.guards.competingMeasures` is off.
   */
  measureCatalog?: MeasureCatalogReader | null;
  /**
   * Mode `on` of `dataAgent.guards.partialAnswer` (BF.6), Standard mode only.
   * Absent in every other mode: the nodes, prompts and schemas are as before.
   */
  partialAnswer?: PartialAnswerReader | null;
  /**
   * Research sub-runs only (DA4.12, #345). `sqlOnly`: the Planner offers only
   * the "sql" strategy and turns a python step into a sql step (Python is not
   * offered for combining in a research run). `dependencyContext`: the SQL of
   * the findings the sub-question depends on, to reuse as CTEs, appended to
   * the SQL Builder's prompt. Absent in Standard mode: both nodes unchanged.
   */
  research?: {
    sqlOnly: boolean;
    dependencyContext?: string;
    /**
     * DA4.15 (#348): the id counter of `metadata.executedQueries` shared by
     * every sub-run of one research run, so query ids stay unique in the
     * message and on the stream.
     */
    queryIds?: { next: number };
  };
}

/** The guards a graph runs with: the deps' guards, or the defaults when absent. */
export function resolveGraphGuards(deps: Pick<DataAgentGraphDeps, 'guards'>): GuardSettings {
  return deps.guards ?? DEFAULT_GUARD_SETTINGS;
}

// ─── Conditional routing after the router (fast path) ───
function routeAfterRouter(state: DataAgentStateType): 'validate' | 'planner' | 'explainer' | '__end__' {
  const tier = state.routing?.tier;
  // Concept coverage (DA3.1): the ontology does not hold the question's data; a write request (DA6.12) is refused too
  if (state.cannotAnswer) return 'explainer';
  if (tier === 'clarify' && state.plan?.shouldClarify && state.plan.clarificationQuestions?.length > 0) {
    return '__end__';
  }
  if (tier === 'conversational' && state.plan?.complexity === 'conversational') return 'explainer';
  // Information (DA3.6): answered from the context pack, no SQL
  if (tier === 'information' && state.plan?.complexity === 'information') return 'explainer';
  if (tier === 'simple' && state.routerQuery?.sql) return 'validate';
  // Analytical, an escalation or a router failure: the full pipeline
  return 'planner';
}

// ─── Conditional routing after the simple tier's checks ───
function routeAfterValidate(state: DataAgentStateType): 'executor' | 'planner' | 'explainer' {
  // Source changes guard (OD.17): the query needs a broken element
  if (state.cannotAnswer) return 'explainer';
  if (state.routing?.tier === 'simple' && (state.querySpecs?.length ?? 0) > 0) return 'executor';
  // Failed twice: escalate once to the analytical tier with the diagnosis
  return 'planner';
}

// ─── Conditional routing after planner ───
function routeAfterPlanner(state: DataAgentStateType): 'grounding' | 'explainer' | '__end__' {
  // Planner failed (after its retry) — end the run; the service reports the error
  if (!state.plan && state.error) {
    return '__end__';
  }
  // Concept coverage (DA3.1): the ontology does not hold the question's data
  if (state.cannotAnswer) {
    return 'explainer';
  }
  // Clarification needed — terminate graph early
  if (state.plan?.shouldClarify && state.plan.clarificationQuestions?.length > 0) {
    return '__end__';
  }
  // Conversational — no data needed, answer directly
  if (state.plan?.complexity === 'conversational') {
    return 'explainer';
  }
  // Information (DA3.6): answered from the context pack, no SQL
  if (state.plan?.complexity === 'information') {
    return 'explainer';
  }
  // Every data question is grounded (no LLM call) before SQL is generated
  return 'grounding';
}

// ─── Conditional routing after grounding ───
function routeAfterGrounding(state: DataAgentStateType): 'sql_builder' | 'explainer' {
  // Missing datasets or no declared join path: explain instead of querying
  if (state.cannotAnswer) {
    return 'explainer';
  }
  return 'sql_builder';
}

// ─── Conditional routing after SQL builder ───
function routeAfterSqlBuilder(state: DataAgentStateType): 'executor' | 'explainer' {
  // No query could be generated — explain that instead of executing anything
  if (state.cannotAnswer) {
    return 'explainer';
  }
  return 'executor';
}

// ─── Conditional routing after the executor ───
function routeAfterExecutor(state: DataAgentStateType): 'verifier' | 'explainer' {
  // Source changes guard (OD.17): a failed query needs a broken element; there is nothing to verify or revise.
  // #649: neither when a query was not sent because it reads another connection than its step
  if (state.cannotAnswer?.reason === SOURCE_CHANGED || isSourceRefusal(state.cannotAnswer)) return 'explainer';
  return 'verifier';
}

// ─── Conditional routing after verifier ───
function routeAfterVerification(
  state: DataAgentStateType,
): 'explainer' | 'sql_builder' {
  const report = state.verificationReport;

  // Only a failed verification triggers a revision. passed, skipped and
  // inconclusive go to the explainer (which states the caveat).
  // Reports without a status (older shape) fall back to the boolean.
  const failed = report ? (report.status ? report.status === 'failed' : !report.passed) : false;
  if (!failed) {
    return 'explainer';
  }

  // Fail but max revisions reached → explainer with caveats
  if (state.revisionCount >= 3) {
    return 'explainer';
  }

  // Fail → regenerate the SQL. Grounding is deterministic, so re-running it
  // would give the same join trees; the SQL Builder gets the diagnosis.
  return 'sql_builder';
}

// ─── Node factories of the data path ───

/**
 * Options of `createDataPathNodes` that only a Deep research sub-run sets
 * (DA4.11, #344). The Standard graph passes none.
 */
export interface DataPathNodeOptions {
  /** Row cap of each step's full query; absent: the executor's default (`FULL_QUERY_ROW_CAP`). */
  executorRowCap?: number;
  /** Also build the Router and Validate nodes (the fast path). */
  fastPath?: boolean;
}

type DataNode = (state: DataAgentStateType) => Promise<Partial<DataAgentStateType>>;

/** The node, then the source changes guard on what it wrote; a refusal of the node itself is kept. The node itself when the guard is off. */
function guarded(
  node: DataNode,
  guard: SourceChangeGuard | null | undefined,
  check: (guard: SourceChangeGuard, state: DataAgentStateType) => ReturnType<SourceChangeGuard['check']>,
): DataNode {
  if (!guard) return node;
  return async (state) => {
    const update = await node(state);
    if (update.cannotAnswer) return update;
    const cannotAnswer = await check(guard, { ...state, ...update });
    return cannotAnswer ? { ...update, cannotAnswer } : update;
  };
}

/**
 * Every node of the Standard graph, built from the deps. The Standard graph
 * (`buildDataAgentGraph`) and the research sub-run graph
 * (`research/sub-run.ts`) both wire these, so no node code is duplicated.
 */
export function createDataPathNodes(deps: DataAgentGraphDeps, options: DataPathNodeOptions = {}) {
  const { neoOntologyService, joinPathResolver, discoveryService, sandboxService, ontologyId, connectionId, databaseName, databaseType, emit, tracer, webSearchTool } = deps;
  const m = resolveGraphModels(deps);
  // Answer-time guards (epic #166), resolved here for the node factories of
  // the guard issues.
  const guards = resolveGraphGuards(deps);
  // #649: the last argument of the Executor; none while the model has one connection
  const combineArg: [ExecutorCombineConfig?] =
    deps.combineInputRowCap === undefined ? [] : [{ inputRowCap: deps.combineInputRowCap, llm: m.executorCode, suggestResearch: !deps.research }];
  const lastArgs = (): [(SourceChangeGuard | null)?, (ExecutorCombineConfig | null)?, ModelFormats?] => {
    if (deps.modelFormats) return [deps.sourceChanges ?? null, combineArg[0] ?? null, deps.modelFormats];
    return combineArg.length > 0 ? [deps.sourceChanges ?? null, ...combineArg] : guardArg;
  };
  const executorNode = () => {
    const probe = {
      // Empty-result probe (DA3.2, #169)
      ...guards.emptyResultProbe,
      denyPatterns: deps.valueIndexDenyPatterns ?? DEFAULT_VALUE_INDEX_DENY_PATTERNS,
      periodCoverage: guards.periodCoverage?.enabled ?? true,
    };
    // Metric conformance repair (DA4.4): only with the guard on and its repair switch on
    const conformanceRepair = guards.metricConformance?.enabled === true && guards.metricConformance?.repair === true;
    return options.executorRowCap === undefined
      ? createExecutorNode(m.executorCode, m.chart, discoveryService, sandboxService, connectionId, databaseName, emit, tracer, webSearchTool, m.repair, probe, conformanceRepair, undefined, undefined, deps.sqlErrors ?? null, ...lastArgs())
      : createExecutorNode(m.executorCode, m.chart, discoveryService, sandboxService, connectionId, databaseName, emit, tracer, webSearchTool, m.repair, probe, conformanceRepair, options.executorRowCap, deps.research?.queryIds ?? null, deps.sqlErrors ?? null, ...lastArgs());
  };
  /** Last argument of the nodes that check a statement themselves; none when the guard is off. */
  const guardArg: [SourceChangeGuard?] = deps.sourceChanges ? [deps.sourceChanges] : [];
  const sqlBuilder = deps.research?.dependencyContext
    ? createSqlBuilderNode(m.sql, neoOntologyService, ontologyId, databaseType, emit, tracer, webSearchTool, guards.requirementsCheck.enabled, deps.research.dependencyContext)
    : createSqlBuilderNode(m.sql, neoOntologyService, ontologyId, databaseType, emit, tracer, webSearchTool, guards.requirementsCheck.enabled);
  const groundingNode = createGroundingNode(joinPathResolver, neoOntologyService, ontologyId, emit, (phase, kind, detail) =>
    typeof tracer?.emitActivity === 'function' ? tracer.emitActivity(phase, kind, detail) : undefined);
  /** The second look for a missing concept (#852); none when it is off. */
  const coverageRetry = deps.coverageRetry ?? null;
  /** Off whatever the deps hold when its switch is off (#853). */
  const measureCatalog = guards.competingMeasures?.enabled ? deps.measureCatalog ?? null : null;
  /** BF.6: the one place that knows the mode. The check needs the list of the concept coverage guard. */
  const partialAnswer = guards.conceptCoverage.enabled && !deps.research ? deps.partialAnswer ?? null : null;
  const essentialArg: [boolean?] = partialAnswer ? [true] : [];
  const routerArgs: [(SourceChangeGuard | null)?, (CoverageRetry | null)?, (MeasureCatalogReader | null)?, boolean?] = partialAnswer
    ? [deps.sourceChanges ?? null, coverageRetry, measureCatalog, true]
    : measureCatalog
      ? [deps.sourceChanges ?? null, coverageRetry, measureCatalog]
      : coverageRetry
        ? [deps.sourceChanges ?? null, coverageRetry]
        : guardArg;
  const core = {
    planner: createPlannerNode(m.planner, emit, tracer, webSearchTool, guards.conceptCoverage.enabled, guards.requirementsCheck.enabled, guards.information.enabled, deps.research?.sqlOnly ?? false, coverageRetry, {
      ambiguousDate: guards.ambiguousDate.enabled,
      measureCatalog,
    }, ...essentialArg),
    // Source changes guard (OD.17): the grounded plan, then every generated statement before it is sent
    grounding: guarded(groundingNode, deps.sourceChanges, async (guard, state) => (state.joinPlan ? guard.checkPlan(state, state.joinPlan) : null)),
    sql_builder: guarded(sqlBuilder, deps.sourceChanges, async (guard, state) => {
      if (state.sources && !state.databaseType) {
        // #649: each statement in the dialect of its own connection
        for (const q of state.querySpecs ?? []) {
          const refusal = await guard.check(neededByStatements(state, [{ ...q, sql: q.fullSql }]));
          if (refusal) return refusal;
        }
        return null;
      }
      return state.querySpecs?.length ? guard.check(neededByStatements(state, state.querySpecs.map((q) => ({ ...q, sql: q.fullSql })))) : null;
    }),
    executor: executorNode(),
    verifier: createVerifierNode(m.verifier, sandboxService, emit, tracer, webSearchTool, guards.metricConformance?.enabled ?? true),
    explainer: createExplainerNode(m.explainer, sandboxService, emit, tracer, webSearchTool, {
      answerNumbers: guards.answerNumbers.enabled,
      // Metric conformance guard and the "Definitions used" block (DA4.4)
      metricConformance: guards.metricConformance?.enabled ?? true,
      evidenceInPrompt: deps.evidenceInPrompt === true,
      ...(deps.sourceChanges ? { sourceChanges: deps.sourceChanges } : {}),
    }),
  };
  // The fast path nodes exist only when asked for (the Standard graph without the fast path never builds them)
  const fast = options.fastPath
    ? {
        router: createRouterNode(m.router, emit, tracer, webSearchTool, guards.conceptCoverage.enabled, guards.ambiguousDate, guards.requirementsCheck.enabled, guards.information.enabled, ...routerArgs),
        validate: createValidateNode(m.repair, joinPathResolver, neoOntologyService, discoveryService, ontologyId, connectionId, databaseName, emit, tracer, guards.requirementsCheck.enabled, deps.sqlErrors ?? null, ...guardArg),
      }
    : null;
  const nodes = { ...core, router: fast?.router ?? null, validate: fast?.validate ?? null };
  return partialAnswer ? withPartialAnswer(nodes, partialAnswer) : nodes;
}

// ─── Graph builder ───
export function buildDataAgentGraph(deps: DataAgentGraphDeps) {
  const fastPath = deps.fastPath === true;
  const nodes = createDataPathNodes(deps, { fastPath });

  const base = new StateGraph(DataAgentState)
    .addNode('planner', nodes.planner)
    .addNode('grounding', nodes.grounding)
    .addNode('sql_builder', nodes.sql_builder)
    .addNode('executor', nodes.executor)
    .addNode('verifier', nodes.verifier)
    .addNode('explainer', nodes.explainer);

  // The fast path nodes are added on a loosely typed view of the same graph
  // (addNode mutates it): chaining them onto `base` makes the builder's type
  // instantiation too deep for the compiler.
  if (fastPath) {
    const fast = base as unknown as StateGraph<any, any, any, string>;
    fast
      .addNode('router', nodes.router!)
      .addNode('validate', nodes.validate!)
      .addEdge(START, 'router')
      .addConditionalEdges('router', routeAfterRouter, {
        validate: 'validate',
        planner: 'planner',
        explainer: 'explainer',
        __end__: END,
      })
      .addConditionalEdges('validate', routeAfterValidate, {
        executor: 'executor',
        planner: 'planner',
        explainer: 'explainer',
      });
  } else {
    base.addEdge(START, 'planner');
  }
  const workflow = base;

  workflow
    .addConditionalEdges('planner', routeAfterPlanner, {
      grounding: 'grounding',
      explainer: 'explainer',
      __end__: END,
    })
    .addConditionalEdges('grounding', routeAfterGrounding, {
      sql_builder: 'sql_builder',
      explainer: 'explainer',
    })
    .addConditionalEdges('sql_builder', routeAfterSqlBuilder, {
      executor: 'executor',
      explainer: 'explainer',
    })
    .addConditionalEdges('executor', routeAfterExecutor, {
      verifier: 'verifier',
      explainer: 'explainer',
    })
    .addConditionalEdges('verifier', routeAfterVerification, {
      explainer: 'explainer',
      sql_builder: 'sql_builder',
    })
    .addEdge('explainer', END);

  return workflow.compile();
}

// Export routing functions for testing
export { routeAfterRouter, routeAfterValidate, routeAfterPlanner, routeAfterGrounding, routeAfterSqlBuilder, routeAfterExecutor, routeAfterVerification };
