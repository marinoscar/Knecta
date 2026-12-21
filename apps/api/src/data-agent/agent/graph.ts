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
import { PhaseModelMap, resolveGraphModels } from './phase-models';
import { DEFAULT_GUARD_SETTINGS, DEFAULT_VALUE_INDEX_DENY_PATTERNS, GuardSettings } from '../../common/schemas/settings.schema';

// ─── Event emitter type ───
export type EmitFn = (event: { type: string; [key: string]: any }) => void;

// ─── Dependencies injected into the graph builder ───
export interface DataAgentGraphDeps {
  llm: any;
  structuredLlm: any;
  /** Model per phase (DA2.9). When set, nodes take their phase's model instead of llm / structuredLlm. */
  phaseModels?: Partial<PhaseModelMap> | null;
  neoOntologyService: any;
  /** Join path resolver (DA2.5); the grounding phase resolves each step's join tree with it. */
  joinPathResolver: any;
  discoveryService: any;
  sandboxService: any;
  ontologyId: string;
  connectionId: string;
  databaseName: string;
  databaseType: string;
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
}

/** The guards a graph runs with: the deps' guards, or the defaults when absent. */
export function resolveGraphGuards(deps: Pick<DataAgentGraphDeps, 'guards'>): GuardSettings {
  return deps.guards ?? DEFAULT_GUARD_SETTINGS;
}

// ─── Conditional routing after the router (fast path) ───
function routeAfterRouter(state: DataAgentStateType): 'validate' | 'planner' | 'explainer' | '__end__' {
  const tier = state.routing?.tier;
  // Concept coverage (DA3.1): the ontology does not hold the question's data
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
function routeAfterValidate(state: DataAgentStateType): 'executor' | 'planner' {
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

// ─── Graph builder ───
export function buildDataAgentGraph(deps: DataAgentGraphDeps) {
  const { neoOntologyService, joinPathResolver, discoveryService, sandboxService, ontologyId, connectionId, databaseName, databaseType, emit, tracer, webSearchTool } = deps;
  const m = resolveGraphModels(deps);
  const fastPath = deps.fastPath === true;
  // Answer-time guards (epic #166), resolved here for the node factories of
  // the guard issues.
  const guards = resolveGraphGuards(deps);
  void guards;

  const base = new StateGraph(DataAgentState)
    .addNode('planner', createPlannerNode(m.planner, emit, tracer, webSearchTool, guards.conceptCoverage.enabled, guards.requirementsCheck.enabled, guards.information.enabled))
    .addNode('grounding', createGroundingNode(joinPathResolver, neoOntologyService, ontologyId, emit))
    .addNode('sql_builder', createSqlBuilderNode(m.sql, neoOntologyService, ontologyId, databaseType, emit, tracer, webSearchTool, guards.requirementsCheck.enabled))
    .addNode('executor', createExecutorNode(m.executorCode, m.chart, discoveryService, sandboxService, connectionId, databaseName, emit, tracer, webSearchTool, m.repair, {
      // Empty-result probe (DA3.2, #169)
      ...guards.emptyResultProbe,
      denyPatterns: deps.valueIndexDenyPatterns ?? DEFAULT_VALUE_INDEX_DENY_PATTERNS,
    },
    // Metric conformance repair (DA4.4): only with the guard on and its repair switch on
    guards.metricConformance?.enabled === true && guards.metricConformance?.repair === true))
    .addNode('verifier', createVerifierNode(m.verifier, sandboxService, emit, tracer, webSearchTool))
    .addNode('explainer', createExplainerNode(m.explainer, sandboxService, emit, tracer, webSearchTool, {
      answerNumbers: guards.answerNumbers.enabled,
      // Metric conformance guard and the "Definitions used" block (DA4.4)
      metricConformance: guards.metricConformance?.enabled ?? true,
      evidenceInPrompt: deps.evidenceInPrompt === true,
    }));

  // The fast path nodes are added on a loosely typed view of the same graph
  // (addNode mutates it): chaining them onto `base` makes the builder's type
  // instantiation too deep for the compiler.
  if (fastPath) {
    const fast = base as unknown as StateGraph<any, any, any, string>;
    fast
      .addNode('router', createRouterNode(m.router, emit, tracer, webSearchTool, guards.conceptCoverage.enabled, guards.ambiguousDate, guards.requirementsCheck.enabled, guards.information.enabled))
      .addNode('validate', createValidateNode(m.repair, joinPathResolver, neoOntologyService, discoveryService, ontologyId, connectionId, databaseName, emit, tracer, guards.requirementsCheck.enabled))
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
    .addEdge('executor', 'verifier')
    .addConditionalEdges('verifier', routeAfterVerification, {
      explainer: 'explainer',
      sql_builder: 'sql_builder',
    })
    .addEdge('explainer', END);

  return workflow.compile();
}

// Export routing functions for testing
export { routeAfterRouter, routeAfterValidate, routeAfterPlanner, routeAfterGrounding, routeAfterSqlBuilder, routeAfterVerification };
