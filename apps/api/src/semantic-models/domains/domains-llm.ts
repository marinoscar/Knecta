/**
 * What the two domain suggestion endpoints share (SMQ.19 #482 for a semantic
 * model, SMQ.20 #483 for a business ontology): the `domains` chat model, the
 * 409 when none is configured, and the per-user rate limit.
 */
import { ConflictException, HttpException, HttpStatus, type Logger } from '@nestjs/common';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { ChatClientOptions, LlmService } from '../../llm/llm.service';
import type { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import type { RateLimiter } from '../../oauth/rate-limiter';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { contextWindowOf } from '../../llm/registered-model-facts';
import type { PhaseWindow } from '../context/context-window';

/** A domain suggestion spends tokens: at most this many per user per minute. */
export const DOMAIN_SUGGEST_RATE_LIMIT = 10;
export const DOMAIN_SUGGEST_RATE_WINDOW_MS = 60_000;

/** Provider aliases that share one `agentConfigs.semanticModel` entry ('azure' is the env name). */
export const PROVIDER_ALIASES: Record<string, string> = { azure: 'azure_openai', azure_openai: 'azure' };

/**
 * The provider a semantic model call answers on (the default provider when
 * none is given), its `agentConfigs.semanticModel` entry, and the client
 * options of such a call (`semanticModel.llm`): the output-token limit
 * (DA6.1) and, for a call made inside a request, the time limit of
 * `callTimeoutSeconds` (#828; absent when there is none). `facts` are the
 * stated context windows of the provider's models (#1389), read here once.
 */
export async function resolveSemanticModelAgentConfig(
  llmService: Pick<LlmService, 'getDefaultProvider' | 'modelFacts'>,
  systemSettingsService: Pick<SystemSettingsService, 'getSettings'>,
  llmProvider?: string,
) {
  const provider = llmProvider || (await llmService.getDefaultProvider());
  const systemSettings = await systemSettingsService.getSettings();
  const configs = systemSettings.agentConfigs?.semanticModel ?? {};
  const alias = PROVIDER_ALIASES[provider];
  const agentConfig = configs[provider] || (alias ? configs[alias] : undefined) || undefined;
  const { callTimeoutSeconds, maxOutputTokens } = resolveSemanticModelSettings(systemSettings.semanticModel).llm;
  const client: ChatClientOptions = { maxOutputTokens, ...(callTimeoutSeconds > 0 ? { timeoutMs: callTimeoutSeconds * 1000 } : {}) };
  return { provider, agentConfig, client, facts: await llmService.modelFacts(provider) };
}

type AgentConfig = Awaited<ReturnType<typeof resolveSemanticModelAgentConfig>>;

/** The chat model of the `domains` phase; 409 `LLM_NOT_CONFIGURED` when none can be built. */
export async function domainsChatModel(
  llmService: Pick<LlmService, 'resolveSemanticModelPhaseConfig' | 'getChatModel'>,
  resolveConfig: () => Promise<AgentConfig>,
  logger: Pick<Logger, 'warn'>,
): Promise<BaseChatModel> {
  return (await domainsChatModelWithWindow(llmService, resolveConfig, logger)).llm;
}

/** The same model with its name and context window (SMC.7). */
export async function domainsChatModelWithWindow(
  llmService: Pick<LlmService, 'resolveSemanticModelPhaseConfig' | 'getChatModel'>,
  resolveConfig: () => Promise<AgentConfig>,
  logger: Pick<Logger, 'warn'>,
): Promise<{ llm: BaseChatModel; window: PhaseWindow }> {
  try {
    const { provider, agentConfig, client, facts } = await resolveConfig();
    const { config, info } = await llmService.resolveSemanticModelPhaseConfig(provider, agentConfig, 'domains');
    return {
      llm: await llmService.getChatModel(provider, config, client),
      window: { phase: 'domains', model: info?.model, windowTokens: contextWindowOf(provider, info?.model, facts) },
    };
  } catch (error) {
    logger.warn(`No chat model for the domains phase (${(error as Error)?.name ?? 'Error'})`);
    throw new ConflictException({
      code: 'LLM_NOT_CONFIGURED',
      message: 'No LLM provider is configured for domain suggestions. Add or enable one under Administration, LLM providers.',
    });
  }
}

/** Counts one suggestion for the user; 429 (`details.retryAfterSeconds`) over the limit. */
export async function hitDomainSuggestRateLimit(limiter: RateLimiter, userId: string): Promise<void> {
  const hit = await limiter.hit(userId);
  if (!hit.allowed) {
    throw new HttpException(
      { code: 'RATE_LIMITED', message: 'Too many domain suggestions; try again later', details: { retryAfterSeconds: hit.retryAfterSeconds } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
