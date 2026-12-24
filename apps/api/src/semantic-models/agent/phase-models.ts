import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { SemanticModelPhaseKey } from '../../llm/llm.service';

/**
 * Models per semantic model generation phase (SMQ.3, #311), built by
 * `LlmService.getSemanticModelPhaseModels`. `default` is the provider-level
 * model. `repair` is used by `repair_model` (SMQ.9).
 */
export type SemanticModelPhaseModelMap = Partial<Record<SemanticModelPhaseKey, BaseChatModel>>;

/**
 * Graph node → the phase whose model it uses and under which its calls are
 * traced. Today's nodes predate the phase list, so each maps to the closest
 * phase:
 * - `describe_datasets` describes a dataset and its fields → `describe` (SMQ.6)
 * - `generate_relationships` names relationships and model metrics → `relationships`
 * - `cross_source_relationships` reads the context for links between connections and proposes more → `relationships` (#645)
 * - `verify_model` runs the reviewer call over the assembled model → `verifier` (SMQ.9)
 * - `repair_model` proposes the single repair pass → `repair` (SMQ.9)
 * - `propose_metrics` proposes the model's business metrics → `metrics` (SMQ.8)
 * - `check_metrics` repairs, in one call, metrics the warehouse refused → `metrics` (#563)
 * - `validate_model` is the node name before SMQ.9 (kept for traces of older runs)
 * - `suggest_domains` groups the datasets into business domains → `domains` (SMQ.19)
 */
export const NODE_PHASES: Readonly<Record<string, SemanticModelPhaseKey>> = {
  describe_datasets: 'describe',
  generate_relationships: 'relationships',
  cross_source_relationships: 'relationships',
  verify_model: 'verifier',
  repair_model: 'repair',
  validate_model: 'verifier',
  propose_metrics: 'metrics',
  check_metrics: 'metrics',
  suggest_domains: 'domains',
};

/** The phase of a call made inside graph node `node`; `default` outside a known node. */
export function phaseForNode(node: string | undefined): SemanticModelPhaseKey {
  return (node && NODE_PHASES[node]) || 'default';
}

/**
 * The model each LLM node receives. A single model (older callers, tests)
 * serves every node, as before per-phase models.
 */
export function resolveGenerationModels(llm: BaseChatModel | SemanticModelPhaseModelMap): {
  describe: BaseChatModel;
  relationships: BaseChatModel;
  verifier: BaseChatModel;
  metrics: BaseChatModel;
  repair: BaseChatModel;
  domains: BaseChatModel;
} {
  if (isSingleModel(llm)) {
    return { describe: llm, relationships: llm, verifier: llm, metrics: llm, repair: llm, domains: llm };
  }
  const fallback = llm.default as BaseChatModel;
  return {
    describe: llm.describe ?? fallback,
    relationships: llm.relationships ?? fallback,
    verifier: llm.verifier ?? fallback,
    metrics: llm.metrics ?? fallback,
    repair: llm.repair ?? fallback,
    domains: llm.domains ?? fallback,
  };
}

function isSingleModel(llm: BaseChatModel | SemanticModelPhaseModelMap): llm is BaseChatModel {
  return typeof (llm as BaseChatModel).invoke === 'function';
}
