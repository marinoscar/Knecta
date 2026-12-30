import { ConflictException, HttpException, HttpStatus, UnprocessableEntityException } from '@nestjs/common';
import type { ProviderTestChecks } from './provider-test';

export const modelIsDefault = (message = 'This is the default model. Choose another default model first.') =>
  new ConflictException({ code: 'MODEL_IS_DEFAULT', message });

export const providerHasDefault = () =>
  modelIsDefault('This provider has the default model. Choose a default model of another provider first.');

export const modelNotTested = (message = 'The model must pass its test first. Test it, then try again.', checks?: ProviderTestChecks) =>
  new ConflictException({ code: 'MODEL_NOT_TESTED', message, ...(checks ? { details: { checks } } : {}) });

export const modelExists = () =>
  new ConflictException({ code: 'MODEL_EXISTS', message: 'This provider already has a model with this name at the provider.' });

export const modelUsedBySteps = (models: Array<{ id: string; name: string }>) =>
  new ConflictException({
    code: 'MODEL_USED_BY_STEPS',
    message: 'The step settings of another model use this model. Change them first.',
    details: { models },
  });

export const stepModelUnknown = (steps: Array<{ step: string; model: string }>) =>
  new UnprocessableEntityException({
    code: 'STEP_MODEL_UNKNOWN',
    message: 'A step names a model that is not registered on this provider.',
    details: { steps },
  });

export const tooManyTests = (retryAfterSeconds: number) =>
  new HttpException(
    { code: 'RATE_LIMITED', message: 'Too many model tests. Try again in a moment.', details: { retryAfterSeconds } },
    HttpStatus.TOO_MANY_REQUESTS,
  );
