import type { LlmService, SemanticModelPhaseKey } from '../../llm/llm.service';
import { MAX_OUTPUT_TOKENS_DEFAULT } from '../../common/schemas/settings.schema';
import { outputTokenLimit, type OutputModel } from '../../llm/output-limit';
import { windowOf, type AnsweringModel } from '../../llm/registered-model-facts';
import type { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveSemanticModelAgentConfig } from '../domains/domains-llm';
import type { PhaseWindow } from './context-window';

export type PhaseWindows = Partial<Record<SemanticModelPhaseKey, PhaseWindow>>;

/**
 * SCE.20 (#1418): the tokens of a window that are kept for the answer: the limit
 * sent to the model (`semanticModel.llm.maxOutputTokens`, lowered as in every
 * request, #1455), or that of the default setting when the setting is 0,
 * because an answer needs room without a limit too.
 */
export const outputAllowance = (model: OutputModel, maxOutputTokens: number | undefined): number =>
  outputTokenLimit(model, maxOutputTokens || MAX_OUTPUT_TOKENS_DEFAULT)!;

/** What a phase knows of its model. */
export const phaseWindow = (phase: string, answering: AnsweringModel, maxOutputTokens: number | undefined): PhaseWindow => {
  const window = windowOf(answering);
  return { phase, model: window.model, windowTokens: window.windowTokens, outputTokens: outputAllowance(window, maxOutputTokens) };
};

/** The model of each phase and its context window, from the settings; it makes no model. Throws without a configured provider. */
export async function readPhaseWindows(
  llmService: LlmService,
  systemSettingsService: SystemSettingsService,
  requested: string | undefined,
  phases: readonly SemanticModelPhaseKey[],
): Promise<PhaseWindows> {
  const { provider, agentConfig, client, facts } = await resolveSemanticModelAgentConfig(llmService, systemSettingsService, requested);
  const windows = await Promise.all(
    phases.map(async (phase) => {
      const { info } = await llmService.resolveSemanticModelPhaseConfig(provider, agentConfig, phase);
      return [phase, phaseWindow(phase, { provider, info, facts }, client.maxOutputTokens)] as const;
    }),
  );
  return Object.fromEntries(windows);
}
