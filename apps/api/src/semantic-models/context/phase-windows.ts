import type { LlmService, SemanticModelPhaseKey } from '../../llm/llm.service';
import { modelWindowTokens } from '../../llm/model-windows';
import type { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveSemanticModelAgentConfig } from '../domains/domains-llm';
import type { PhaseWindow } from './context-window';

export type PhaseWindows = Partial<Record<SemanticModelPhaseKey, PhaseWindow>>;

/** The model of each phase and its context window, from the settings; it makes no model. Throws without a configured provider. */
export async function readPhaseWindows(
  llmService: LlmService,
  systemSettingsService: SystemSettingsService,
  requested: string | undefined,
  phases: readonly SemanticModelPhaseKey[],
): Promise<PhaseWindows> {
  const { provider, agentConfig } = await resolveSemanticModelAgentConfig(llmService, systemSettingsService, requested);
  const windows = await Promise.all(
    phases.map(async (phase) => {
      const { info } = await llmService.resolveSemanticModelPhaseConfig(provider, agentConfig, phase);
      return [phase, { phase, model: info?.model ?? null, windowTokens: modelWindowTokens(provider, info?.model) }] as const;
    }),
  );
  return Object.fromEntries(windows);
}
