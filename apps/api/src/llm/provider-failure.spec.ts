/** #1370: which provider errors mean a refused key, and what a start without a provider answers. */
import { isRefusedKey, LlmNotConfiguredException } from './provider-failure';

const withStatus = (status: number) => Object.assign(new Error('x'), { status });

describe('isRefusedKey', () => {
  it.each([401, 403])('is true for HTTP %i', (status) => {
    expect(isRefusedKey(withStatus(status))).toBe(true);
  });

  it.each([400, 404, 429, 500, 503])('is false for HTTP %i', (status) => {
    expect(isRefusedKey(withStatus(status))).toBe(false);
  });

  it('is false for an error without a status', () => {
    expect(isRefusedKey(new Error('connect ECONNREFUSED'))).toBe(false);
    expect(isRefusedKey(undefined)).toBe(false);
  });
});

describe('LlmNotConfiguredException', () => {
  it('is 409 LLM_NOT_CONFIGURED and says what the provider is for', () => {
    const error = new LlmNotConfiguredException('semantic model generation');
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toEqual({ code: 'LLM_NOT_CONFIGURED', message: expect.stringContaining('for semantic model generation') });
  });
});
