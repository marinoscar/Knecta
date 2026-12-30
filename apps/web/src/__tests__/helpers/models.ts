// The models of the examples: `GET /api/llm/models` as the API answers it (#1394).
import type { AvailableModel } from '../../types';

const anthropic = { id: 'prov-1', name: 'Anthropic' };
const azure = { id: 'prov-2', name: 'Azure OpenAI, East US' };

export const SONNET: AvailableModel = { id: 'm-sonnet', name: 'Claude Sonnet', description: 'Balanced, for everyday questions', provider: anthropic, isDefault: true };
export const OPUS: AvailableModel = { id: 'm-opus', name: 'Claude Opus', description: 'Best for hard analysis', provider: anthropic, isDefault: false };
export const GPT: AvailableModel = { id: 'm-gpt', name: 'GPT', description: null, provider: azure, isDefault: false };

export const MODELS = [SONNET, OPUS, GPT];
