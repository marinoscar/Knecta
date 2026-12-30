import type { LlmService, SemanticModelPhaseKey } from '../../llm/llm.service';
import { MAX_OUTPUT_TOKENS_DEFAULT } from '../../common/schemas/settings.schema';
import { modelWindowTokens } from '../../llm/model-windows';
import { outputTokenLimit } from '../../llm/output-limit';
import type { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveSemanticModelAgentConfig } from '../domains/domains-llm';
import type { PhaseWindow } from './context-window';

export type PhaseWindows = Partial<Record<SemanticModelPhaseKey, PhaseWindow>>;

/**
 * SCE.20 (#1418): the tokens of a window that are kept for the answer: the limit
 * sent to the model (`semanticModel.llm.maxOutputTokens`), or the default one
 * when the setting is 0, because an answer needs room without a limit too.
 */
export const outputAllowance = (model: string | null | undefined, maxOutputTokens: number | undefined): number =>
  outputTokenLimit(model, maxOutputTokens || MAX_OUTPUT_TOKENS_DEFAULT)!;

/** What a phase knows of its model. */
export const phaseWindow = (phase: string, provider: string, model: string | null | undefined, maxOutputTokens: number | undefined): PhaseWindow => ({
  phase,
  model: model ?? null,
  windowTokens: modelWindowTokens(provider, model),
  outputTokens: outputAllowance(model, maxOutputTokens),
});

/** The model of each phase and its context window, from the settings; it makes no model. Throws without a configured provider. */
export async function readPhaseWindows(
  llmService: LlmService,
  systemSettingsService: SystemSettingsService,
  requested: string | undefined,
  phases: readonly SemanticModelPhaseKey[],
): Promise<PhaseWindows> {
  const { provider, agentConfig, client } = await resolveSemanticModelAgentConfig(llmService, systemSettingsService, requested);
  const windows = await Promise.all(
    phases.map(async (phase) => {
      const { info } = await llmService.resolveSemanticModelPhaseConfig(provider, agentConfig, phase);
      return [phase, phaseWindow(phase, provider, info?.model, client.maxOutputTokens)] as const;
    }),
  );
  return Object.fromEntries(windows);
}
