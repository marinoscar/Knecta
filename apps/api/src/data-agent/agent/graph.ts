import { StateGraph, START, END } from '@langchain/langgraph';
import { DataAgentState, DataAgentStateType } from './state';
import {
  createPlannerNode,
  createNavigatorNode,
  createSqlBuilderNode,
  createExecutorNode,
  createVerifierNode,
  createExplainerNode,
} from './nodes';
import { DataAgentTracer } from './utils/data-agent-tracer';
import { PhaseModelMap, resolveGraphModels } from './phase-models';

// ─── Event emitter type ───
export type EmitFn = (event: { type: string; [key: string]: any }) => void;

// ─── Dependencies injected into the graph builder ───
export interface DataAgentGraphDeps {
  llm: any;
  structuredLlm: any;
  /** Model per phase (DA2.9). When set, nodes take their phase's model instead of llm / structuredLlm. */
  phaseModels?: Partial<PhaseModelMap> | null;
  neoOntologyService: any;
  discoveryService: any;
  sandboxService: any;
  ontologyId: string;
  connectionId: string;
  databaseName: string;
  databaseType: string;
  emit: EmitFn;
  tracer: DataAgentTracer;
  webSearchTool: Record<string, unknown> | null; // null = disabled
}

// ─── Conditional routing after planner ───
function routeAfterPlanner(state: DataAgentStateType): 'navigator' | 'explainer' | '__end__' {
  // Planner failed (after its retry) — end the run; the service reports the error
  if (!state.plan && state.error) {
    return '__end__';
  }
  // Clarification needed — terminate graph early
  if (state.plan?.shouldClarify && state.plan.clarificationQuestions?.length > 0) {
    return '__end__';
  }
  // Conversational — no data needed, answer directly
  if (state.plan?.complexity === 'conversational') {
    return 'explainer';
  }
  // ALL data queries go through Navigator (both simple and analytical)
  return 'navigator';
}

// ─── Conditional routing after navigator ───
function routeAfterNavigator(state: DataAgentStateType): 'sql_builder' | 'explainer' {
  // Navigator determined the ontology can't support this query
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
): 'explainer' | 'navigator' | 'sql_builder' {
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

  // Fail → route to recommended target
  if (report?.recommendedTarget === 'navigator') {
    return 'navigator';
  }
  return 'sql_builder';
}

// ─── Graph builder ───
export function buildDataAgentGraph(deps: DataAgentGraphDeps) {
  const { neoOntologyService, discoveryService, sandboxService, ontologyId, connectionId, databaseName, databaseType, emit, tracer, webSearchTool } = deps;
  const m = resolveGraphModels(deps);

  const workflow = new StateGraph(DataAgentState)
    .addNode('planner', createPlannerNode(m.planner, emit, tracer, webSearchTool))
    .addNode('navigator', createNavigatorNode(m.navigator, neoOntologyService, ontologyId, emit, tracer, webSearchTool))
    .addNode('sql_builder', createSqlBuilderNode(m.sql, neoOntologyService, ontologyId, databaseType, emit, tracer, webSearchTool))
    .addNode('executor', createExecutorNode(m.executorCode, m.chart, discoveryService, sandboxService, connectionId, databaseName, emit, tracer, webSearchTool, m.repair))
    .addNode('verifier', createVerifierNode(m.verifier, sandboxService, emit, tracer, webSearchTool))
    .addNode('explainer', createExplainerNode(m.explainer, sandboxService, emit, tracer, webSearchTool))
    .addEdge(START, 'planner')
    .addConditionalEdges('planner', routeAfterPlanner, {
      navigator: 'navigator',
      explainer: 'explainer',
      __end__: END,
    })
    .addConditionalEdges('navigator', routeAfterNavigator, {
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
      navigator: 'navigator',
      sql_builder: 'sql_builder',
    })
    .addEdge('explainer', END);

  return workflow.compile();
}

// Export routing functions for testing
export { routeAfterPlanner, routeAfterNavigator, routeAfterSqlBuilder, routeAfterVerification };
