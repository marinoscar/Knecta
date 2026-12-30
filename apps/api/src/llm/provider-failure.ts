/** What went wrong with the AI provider, for work that has to say so (#1370). Never the provider's message: it can quote the key. */
import { ConflictException } from '@nestjs/common';
import { classifyEmbeddingError } from '../embedding/embed-in-batches';

/** 409 `LLM_NOT_CONFIGURED`: there is no provider, or the default one is incomplete. `purpose` follows "for". */
export class LlmNotConfiguredException extends ConflictException {
  constructor(purpose: string) {
    super({
      code: 'LLM_NOT_CONFIGURED',
      message: `No AI provider is configured for ${purpose}. Add or enable one under Administration, LLM providers, or ask an administrator.`,
    });
  }
}

/** The provider refused the credentials (401) or what they may do (403). The clients of both kinds of model throw the same errors. */
export const isRefusedKey = (error: unknown): boolean => classifyEmbeddingError(error) === 'refused_key';
