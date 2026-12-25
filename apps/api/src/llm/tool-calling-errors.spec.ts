import { isToolCallShapeError } from './tool-calling-errors';

const error = (status: number | undefined, message: string) => Object.assign(new Error(message), status === undefined ? {} : { status });

describe('isToolCallShapeError (#848)', () => {
  it.each([
    [
      400,
      "400 On this model, function tools conflict with the requested 'reasoning_effort' in Chat Completions. To disable reasoning in Chat, set 'reasoning_effort' to 'none'. For reasoning across tool turns, check whether /v1/responses supports your model and settings.",
    ],
    [400, '400 Function tools with reasoning_effort are not supported in /v1/chat/completions.'],
    [400, '400 The Responses API is enabled only for api-version 2025-03-01-preview and later'],
    [404, '404 Resource not found'],
  ])('is true for %s %s', (status, message) => {
    expect(isToolCallShapeError(error(status, message))).toBe(true);
  });

  it.each([
    [404, '404 The model `gpt-x` does not exist or you do not have access to it.'],
    [400, "400 Unsupported value: 'reasoning_effort' does not support 'none' with this model."],
    [400, '400 Invalid schema for function tool'],
    [401, '401 Incorrect API key provided'],
    [429, '429 Rate limit reached for tools with reasoning_effort'],
    [500, '500 function tools and reasoning_effort'],
    [undefined, "function tools conflict with the requested 'reasoning_effort'"],
  ])('is false for %s %s', (status, message) => {
    expect(isToolCallShapeError(error(status, message))).toBe(false);
  });

  it('is false for something that is no error object', () => {
    expect(isToolCallShapeError(null)).toBe(false);
    expect(isToolCallShapeError('400 function tools reasoning_effort')).toBe(false);
  });
});
