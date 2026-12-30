import type { AnswerModel, LlmModelConfig } from '../../src/llm/llm.service';

/** What an answer runs on when a spec names a provider and a configuration itself, or nothing. */
export function testAnswerModel(provider?: string, config?: LlmModelConfig): AnswerModel {
  const type = provider ?? 'openai';
  return { id: null, name: config?.model ?? 'test-model', provider: { type, name: type }, ref: provider, config };
}

/** What an answer runs on: a registered model. */
export function testRegisteredModel(patch: Partial<AnswerModel> = {}): AnswerModel {
  return {
    id: '7d3c4e8a-0b0e-4a43-9d3c-2f8a5a7c1e01',
    name: 'Fast model',
    provider: { type: 'openai', name: 'Main account' },
    ref: '1f0c2b1e-0d0f-4a55-9d43-0c8d8f3a1b2c',
    config: { model: 'gpt-registered' },
    ...patch,
  };
}
