import { modelWindowTokens } from './model-windows';
import { DEFAULT_MODELS } from './types/provider-config.types';

describe('modelWindowTokens (SMC.7)', () => {
  it('knows exact names of the providers own APIs', () => {
    expect(modelWindowTokens('anthropic', 'claude-sonnet-4-5')).toBe(200_000);
    expect(modelWindowTokens('anthropic', 'claude-sonnet-5')).toBe(1_000_000);
    expect(modelWindowTokens('openai', 'gpt-4o')).toBe(128_000);
    expect(modelWindowTokens('openai', 'gpt-4.1-mini')).toBe(1_047_576);
    expect(modelWindowTokens('Anthropic', ' Claude-Sonnet-4-5 ')).toBe(200_000);
  });

  it('takes a dated snapshot of a listed name', () => {
    expect(modelWindowTokens('anthropic', 'claude-sonnet-4-5-20250929')).toBe(200_000);
    expect(modelWindowTokens('openai', 'gpt-4o-2024-08-06')).toBe(128_000);
  });

  it.each([
    ['openai', 'gpt-4o-mini'],
    ['openai', 'gpt-5.4-nano'],
    ['openai', 'gpt-4'],
    ['anthropic', 'claude-sonnet'],
    ['anthropic', 'claude-sonnet-4-5-latest'],
    ['anthropic', 'claude-opus-4-9'],
    ['openai', 'claude-sonnet-4-5'],
  ])('never matches by a family prefix (%s %s)', (provider, model) => {
    expect(modelWindowTokens(provider, model)).toBeNull();
  });

  it.each(['azure', 'azure_openai', 'snowflake_cortex', 'databricks', 'unheard_of'])('is null for %s deployments', (provider) => {
    expect(modelWindowTokens(provider, 'gpt-4o')).toBeNull();
    expect(modelWindowTokens(provider, 'claude-sonnet-4-5')).toBeNull();
  });

  it('knows the default OpenAI model', () => {
    expect(modelWindowTokens('openai', DEFAULT_MODELS.openai)).toBe(1_050_000);
  });

  it('is null without a provider or a model', () => {
    expect(modelWindowTokens(null, 'gpt-4o')).toBeNull();
    expect(modelWindowTokens('openai', null)).toBeNull();
    expect(modelWindowTokens('openai', '')).toBeNull();
  });
});
