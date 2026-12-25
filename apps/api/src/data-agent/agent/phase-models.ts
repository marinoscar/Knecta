import type { PhaseModelInfo, PhaseModelKey, ToolCallingModel } from '../../llm/llm.service';
import type { LlmTraceInput } from './types';

/**
 * Models per Data Agent phase (DA2.9, #117), built by
 * `LlmService.getPhaseModels` and passed into the graph. `default` is the
 * provider-level model, used by calls that have no phase entry.
 */
export type PhaseModelMap = Record<PhaseModelKey, any>;
/** Models of the phases that bind function tools (#848), built by `LlmService.getToolCallingModel`. */
export type ToolModelMap = Partial<Record<PhaseModelKey, ToolCallingModel>>;
export type PhaseModelInfoMap = Partial<Record<PhaseModelKey, PhaseModelInfo>>;

/**
 * Which phase's model made a traced call. Graph nodes and phases are not one
 * to one: the Executor makes repair calls (`repair`), chart calls (`chart`)
 * and analysis-Python calls (`sql`, the code-generation phase).
 */
export function phaseForTrace(input: Pick<LlmTraceInput, 'phase' | 'purpose'>): PhaseModelKey {
  switch (input.phase as string) {
    case 'router':
      return 'router';
    case 'validate':
      // The simple tier's one repair call (DA2.13)
      return 'repair';
    case 'planner':
      return 'planner';
    case 'sql_builder':
      return 'sql';
    case 'verifier':
      return 'verifier';
    case 'explainer':
      return 'explainer';
    case 'research_scope':
      // Deep research scope (DA4.9): the tool loop and the brief
      return 'research_scope';
    case 'research_reflect':
      // Deep research reflection (DA4.11)
      return 'research_reflect';
    case 'research_investigate':
      // Deep research investigation loop (#859): the tool calls of a sub-question
      return 'research_investigate';
    case 'research_report':
    case 'research_outside_context':
      // Deep research report (DA4.14): the explainer phase model
      return 'explainer';
    case 'executor':
      if (input.purpose.startsWith('sql_repair')) return 'repair';
      if (input.purpose.includes('chart')) return 'chart';
      return 'sql';
    default:
      return 'default';
  }
}

/**
 * The models each node receives. Without a phase map (older callers, tests),
 * every node keeps the previous `llm` / `structuredLlm` wiring.
 */
export function resolveGraphModels(deps: {
  llm?: any;
  structuredLlm?: any;
  phaseModels?: Partial<PhaseModelMap> | null;
  toolModels?: ToolModelMap | null;
}) {
  const p = deps.phaseModels ?? {};
  const llm = p.default ?? deps.llm;
  const structuredLlm = deps.structuredLlm ?? llm;
  const researchScope = p.research_scope ?? structuredLlm;
  const researchInvestigate = p.research_investigate ?? structuredLlm;
  return {
    planner: p.planner ?? structuredLlm,
    sql: p.sql ?? structuredLlm,
    executorCode: p.sql ?? llm,
    chart: p.chart ?? structuredLlm,
    repair: p.repair ?? llm,
    verifier: p.verifier ?? llm,
    explainer: p.explainer ?? llm,
    router: p.router ?? structuredLlm,
    /** Deep research scope (DA4.9): the structured brief; not used by the Standard graph. */
    researchScope,
    /** Deep research scope: the concept tool loop (#848). Without a tool map, the phase model with no fallback. */
    researchScopeTools: deps.toolModels?.research_scope ?? { model: researchScope, withoutReasoning: null },
    /** Deep research reflection (DA4.11): one structured decision per sub-run or batch; not used by the Standard graph. */
    researchReflect: p.research_reflect ?? structuredLlm,
    /** Deep research investigation loop (#859): function tools; the same fallback as the scope's. */
    researchInvestigateTools: deps.toolModels?.research_investigate ?? { model: researchInvestigate, withoutReasoning: null },
  };
}
