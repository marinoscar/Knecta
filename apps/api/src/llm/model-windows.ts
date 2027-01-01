/**
 * Context windows of chat models (SMC.7, #642): the most tokens one call may
 * hold. Used to say, before the first model call, that a generation context
 * does not fit the configured model.
 *
 * Rules:
 * - **Never guess.** A model that is not listed has the window `null`: nothing
 *   is checked, shown as a share or blocked for it.
 * - Only the providers' own APIs are listed. An Azure OpenAI, Snowflake Cortex
 *   or Databricks deployment carries the customer's own name or the platform's
 *   own limit, so it is `null` too.
 * - A name matches exactly or with the date suffix the provider gives a
 *   snapshot (`-20250929`, `-2024-08-06`); never by a longer family name.
 *
 * Checked on 2026-12-23 (`gpt-6.1-terra` on 2027-01-01) against:
 * - Anthropic: https://platform.claude.com/docs/en/models/overview
 * - OpenAI: the model pages under https://developers.openai.com/api/docs/models
 */
import { normaliseOpenAiModelName } from './model-capabilities';
import { ProviderType, TYPE_ALIASES } from './types/provider-config.types';

const MODEL_WINDOWS: Partial<Record<ProviderType, ReadonlyArray<{ tokens: number; models: readonly string[] }>>> = {
  anthropic: [
    {
      tokens: 1_000_000,
      models: [
        'claude-fable-5', 'claude-fable-5-1', 'claude-fable-5-2',
        'claude-mythos-5', 'claude-mythos-5-1', 'claude-mythos-5-2',
        'claude-opus-4-6', 'claude-opus-4-7', 'claude-opus-4-8', 'claude-opus-5', 'claude-opus-5-5', 'claude-opus-5-6',
        'claude-sonnet-4-6', 'claude-sonnet-5', 'claude-sonnet-5-5', 'claude-sonnet-5-6',
        'claude-haiku-5-5',
      ],
    },
    {
      tokens: 200_000,
      models: ['claude-opus-4', 'claude-opus-4-1', 'claude-opus-4-5', 'claude-sonnet-4', 'claude-sonnet-4-5', 'claude-haiku-4-5'],
    },
  ],
  openai: [
    { tokens: 1_050_000, models: ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-5.5', 'gpt-5.5-pro', 'gpt-5.4', 'gpt-5.4-pro'] },
    { tokens: 1_047_576, models: ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4.1-nano'] },
    { tokens: 400_000, models: ['gpt-5.4-mini', 'gpt-5.2', 'gpt-5.2-pro'] },
    { tokens: 128_000, models: ['gpt-5.2-chat-latest', 'gpt-4o'] },
  ],
};

/** The date a provider appends to the name of a snapshot. */
const SNAPSHOT_SUFFIX = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/;

/** The context window of a model in tokens, or null when it is not known. */
export function modelWindowTokens(provider: string | null | undefined, model: string | null | undefined): number | null {
  const key = (provider ?? '').trim().toLowerCase();
  const type = (TYPE_ALIASES[key] ?? key) as ProviderType;
  const entries = MODEL_WINDOWS[type];
  if (!entries || !model) return null;
  const name = (type === 'openai' ? normaliseOpenAiModelName(model) : model.trim().toLowerCase()).replace(SNAPSHOT_SUFFIX, '');
  return entries.find((e) => e.models.includes(name))?.tokens ?? null;
}
