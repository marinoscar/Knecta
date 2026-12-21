import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { SemanticModelPhaseKey } from '../../llm/llm.service';

/**
 * Models per semantic model generation phase (SMQ.3, #311), built by
 * `LlmService.getSemanticModelPhaseModels`. `default` is the provider-level
 * model. `metrics` and `repair` are resolved but no node uses them yet.
 */
export type SemanticModelPhaseModelMap = Partial<Record<SemanticModelPhaseKey, BaseChatModel>>;

/**
 * Graph node → the phase whose model it uses and under which its calls are
 * traced. Today's nodes predate the phase list, so each maps to the closest
 * phase:
 * - `discover_and_generate` describes a dataset and its metrics → `describe`
 * - `generate_relationships` names relationships and model metrics → `relationships`
 * - `validate_model` runs the LLM quality review of the assembled model → `verifier`
 */
export const NODE_PHASES: Readonly<Record<string, SemanticModelPhaseKey>> = {
  discover_and_generate: 'describe',
  generate_relationships: 'relationships',
  validate_model: 'verifier',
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
} {
  if (isSingleModel(llm)) {
    return { describe: llm, relationships: llm, verifier: llm };
  }
  const fallback = llm.default as BaseChatModel;
  return {
    describe: llm.describe ?? fallback,
    relationships: llm.relationships ?? fallback,
    verifier: llm.verifier ?? fallback,
  };
}

function isSingleModel(llm: BaseChatModel | SemanticModelPhaseModelMap): llm is BaseChatModel {
  return typeof (llm as BaseChatModel).invoke === 'function';
}
