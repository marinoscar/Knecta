import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { SemanticModelPhaseKey } from '../../llm/llm.service';

/**
 * Models per semantic model generation phase (SMQ.3, #311), built by
 * `LlmService.getSemanticModelPhaseModels`. `default` is the provider-level
 * model. `repair` is resolved but no node uses it yet.
 */
export type SemanticModelPhaseModelMap = Partial<Record<SemanticModelPhaseKey, BaseChatModel>>;

/**
 * Graph node → the phase whose model it uses and under which its calls are
 * traced. Today's nodes predate the phase list, so each maps to the closest
 * phase:
 * - `describe_datasets` describes a dataset and its fields → `describe` (SMQ.6)
 * - `generate_relationships` names relationships and model metrics → `relationships`
 * - `validate_model` runs the LLM quality review of the assembled model → `verifier`
 * - `propose_metrics` proposes the model's business metrics → `metrics` (SMQ.8)
 */
export const NODE_PHASES: Readonly<Record<string, SemanticModelPhaseKey>> = {
  describe_datasets: 'describe',
  generate_relationships: 'relationships',
  validate_model: 'verifier',
  propose_metrics: 'metrics',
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
} {
  if (isSingleModel(llm)) {
    return { describe: llm, relationships: llm, verifier: llm, metrics: llm };
  }
  const fallback = llm.default as BaseChatModel;
  return {
    describe: llm.describe ?? fallback,
    relationships: llm.relationships ?? fallback,
    verifier: llm.verifier ?? fallback,
    metrics: llm.metrics ?? fallback,
  };
}

function isSingleModel(llm: BaseChatModel | SemanticModelPhaseModelMap): llm is BaseChatModel {
  return typeof (llm as BaseChatModel).invoke === 'function';
}
