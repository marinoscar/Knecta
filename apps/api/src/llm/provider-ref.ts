import { ConflictException } from '@nestjs/common';

/**
 * What names a provider in a request: its id, or a type or its alias as
 * before (`openai`, `azure`). `LlmProviderService.resolveProvider` is the only
 * place that turns one into a provider.
 */
export type ProviderRef = string;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function isProviderId(ref: ProviderRef | null | undefined): ref is string {
  return typeof ref === 'string' && UUID.test(ref);
}

/**
 * A provider named by its id is switched off or was deleted. Unlike a type, an
 * id never falls back to another provider or to the environment variables.
 * Also a question that names a provider without a model that is on (#1390).
 */
export class ProviderNotAvailableException extends ConflictException {
  constructor(message = 'This LLM provider is switched off or was deleted. Choose another one.') {
    super({ code: 'PROVIDER_NOT_AVAILABLE', message });
  }
}
