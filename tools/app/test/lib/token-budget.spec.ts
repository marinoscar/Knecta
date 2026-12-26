/** The refusal of a used-up AI budget (AIU.12, #999), as every request of the CLI meets it. */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Command } from 'commander';

jest.unstable_mockModule('../../src/utils/config.js', () => ({ config: { apiUrl: 'http://api.test/api' } }));
jest.unstable_mockModule('../../src/lib/auth-store.js', () => ({
  loadTokens: () => ({ accessToken: 'access', refreshToken: 'refresh' }),
  saveTokens: () => undefined,
  isTokenExpired: () => false,
}));
jest.unstable_mockModule('../../src/lib/device-flow.js', () => ({ refreshAccessToken: () => undefined }));

const { setColorEnabled } = await import('../../src/utils/brand.js');
const { apiRequest, apiUploadFile } = await import('../../src/lib/api-client.js');
const { refusalText, resetText } = await import('../../src/lib/token-budget.js');
const { registerBenchmarkCommands } = await import('../../src/commands/benchmarks.js');
const { registerDataAgentCommands } = await import('../../src/commands/data-agent.js');
const { registerUserCommands } = await import('../../src/commands/users.js');

const NOW = Date.parse('2026-12-25T21:46:00.000Z');
const BODY = {
  statusCode: 429,
  code: 'TOKEN_BUDGET_EXCEEDED',
  message: "You reached today's AI budget. You can try again at 12:00 AM UTC.",
  details: { limit: 2_000_000, used: 2_000_000, resetsAt: '2026-12-26T00:00:00.000Z' },
};
const TEXT = 'Daily AI budget reached (2,000,000 of 2,000,000 tokens).\nYou can try again at 12:00 AM UTC, in 2 h 14 min.';

const realFetch = globalThis.fetch;
const answer = (status: number, body: unknown, headers: Record<string, string> = {}): void => {
  globalThis.fetch = (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers })) as typeof fetch;
};

beforeEach(() => {
  setColorEnabled(false);
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('the text', () => {
  it('is two lines: the figures, then when to try again', () => {
    expect(refusalText(BODY.details, NOW)).toBe(TEXT);
  });

  it.each([
    ['2026-12-25T00:00:00.000Z', '12:00 AM UTC, in 24 h'],
    ['2026-12-25T23:00:00.000Z', '12:00 AM UTC, in 1 h'],
    ['2026-12-25T23:46:00.001Z', '12:00 AM UTC, in 14 min'],
    ['2026-12-25T23:59:59.000Z', '12:00 AM UTC, in 1 min'],
    ['2026-12-26T00:00:00.000Z', '12:00 AM UTC'],
    ['2026-12-26T00:03:00.000Z', '12:00 AM UTC'],
  ])('at %s the count starts again at %s', (now, text) => {
    expect(resetText('2026-12-26T00:00:00.000Z', Date.parse(now))).toBe(text);
  });
});

describe('the shared request path', () => {
  it('throws the two lines for a request, a download and a stream', async () => {
    answer(429, BODY);
    await expect(apiRequest('/benchmarks', { method: 'POST', body: '{}' })).rejects.toThrow(TEXT);
    await expect(apiRequest('/data-agent/chats/c/messages/m/stream', { method: 'POST' })).rejects.toThrow(TEXT);
  });

  it('throws them for an upload', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'budget-'));
    try {
      const file = join(dir, 'a.csv');
      writeFileSync(file, 'a\n1\n');
      answer(429, BODY);
      await expect(apiUploadFile(file)).rejects.toThrow(TEXT);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('falls back to the sentence of the API without usable details', async () => {
    for (const details of [undefined, null, { limit: 5 }, { ...BODY.details, resetsAt: 'soon' }]) {
      answer(429, { ...BODY, details });
      await expect(apiRequest('/x')).rejects.toThrow(BODY.message);
    }
  });

  it.each([
    ['another 429', 429, { code: 'TOO_MANY_REQUESTS', message: 'Too many exports; try again later' }],
    ['a 429 that is not JSON', 429, 'slow down'],
    ['a 429 of null', 429, null],
    ['the code on another status', 409, BODY],
  ])('leaves %s to the command, unread', async (_name, status, body) => {
    answer(status, body);
    const response = await apiRequest('/x');
    expect(response.status).toBe(status);
    expect(await response.text()).toBe(typeof body === 'string' ? body : JSON.stringify(body));
  });
});

describe('commands', () => {
  let printed: string[];

  beforeEach(() => {
    printed = [];
    const keep = (...args: unknown[]): void => void printed.push(args.join(' '));
    jest.spyOn(console, 'log').mockImplementation(keep);
    jest.spyOn(console, 'error').mockImplementation(keep);
    jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as typeof process.exit);
  });

  const run = (args: string[]): Promise<unknown> => {
    const program = new Command().exitOverride();
    registerBenchmarkCommands(program);
    registerDataAgentCommands(program);
    registerUserCommands(program);
    return program.parseAsync(args, { from: 'user' });
  };

  it.each([
    ['a start', ['benchmarks', 'checks']],
    ['a download', ['benchmarks', 'export', 'b1']],
    ['a download that explains its own 429', ['data-agent', 'diagnostics', 'chat', 'c1']],
    ['a plain list', ['users', 'list']],
  ])('%s prints the two lines and exits 1', async (_name, args) => {
    answer(429, BODY, { 'Retry-After': '8040' });
    await expect(run(args)).rejects.toThrow('exit 1');
    expect(printed.join('\n')).toBe(`✖ ${TEXT}`);
  });

  it('prints another 429 as before', async () => {
    answer(429, { code: 'TOO_MANY_REQUESTS', message: 'Too many exports; try again later' }, { 'Retry-After': '41' });
    await expect(run(['benchmarks', 'export', 'b1'])).rejects.toThrow('exit 1');
    await expect(run(['data-agent', 'diagnostics', 'chat', 'c1'])).rejects.toThrow('exit 1');
    expect(printed).toEqual([
      '✖ Too many exports; try again later [TOO_MANY_REQUESTS]',
      '✖ Too many downloads. Try again in 41 seconds.',
    ]);
  });
});
