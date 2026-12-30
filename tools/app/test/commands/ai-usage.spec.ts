import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { Command } from 'commander';

/**
 * `app ai-usage …` (AIU.12, #999) through the real API client against a small
 * HTTP server that answers like the API. People and figures are invented.
 */

const config = { apiUrl: '' };
jest.unstable_mockModule('../../src/utils/config.js', () => ({ config }));
jest.unstable_mockModule('../../src/lib/auth-store.js', () => ({
  loadTokens: () => ({ accessToken: 'access', refreshToken: 'refresh' }),
  saveTokens: () => undefined,
  isTokenExpired: () => false,
}));
jest.unstable_mockModule('../../src/lib/device-flow.js', () => ({ refreshAccessToken: () => undefined }));

const { setColorEnabled } = await import('../../src/utils/brand.js');
const { DETAILS, FEATURES, FORMATS, registerAiUsageCommands } = await import('../../src/commands/ai-usage.js');

const LUCIA = '11111111-1111-1111-1111-111111111111';
const MATEO = '22222222-2222-2222-2222-222222222222';
const NOW = Date.parse('2026-12-25T21:46:00.000Z');

const totals = {
  calls: 120,
  inputTokens: 700_000,
  cachedInputTokens: 200_000,
  outputTokens: 80_000,
  reasoningTokens: 15_000,
  embeddingTokens: 5_000,
  totalTokens: 1_000_000,
};
const budget = {
  limit: 2_000_000,
  source: 'user',
  used: 1_640_000,
  remaining: 360_000,
  resetsAt: '2026-12-26T00:00:00.000Z',
  warnAtPercent: 80,
  state: 'warning',
};
const noCap = { ...budget, limit: null, source: 'none', used: 12_345, remaining: null, state: 'none' };
const feature = (code: string, totalTokens: number, countsTowardCap = true) => ({ feature: code, calls: 10, totalTokens, countsTowardCap });
const figures = {
  from: '2026-11-26',
  to: '2026-12-25',
  historyStartsOn: null as string | null,
  totals,
  previousTotalTokens: 900_000,
  byDay: [{ date: '2026-12-25', ...totals }],
  byFeature: [
    feature('data_agent', 500_000),
    feature('deep_research', 200_000),
    feature('benchmarks', 150_000, false),
    feature('ontology_build', 90_000),
    feature('provider_test', 40_000),
    feature('verified_queries', 20_000),
  ],
  byModel: [{ provider: 'anthropic', model: 'model-a', kind: 'chat', calls: 110, totalTokens: 995_000 }],
};
const summary = { ...figures, activeUsers: 2, totalUsers: 9, capsToday: { reached: 1, warning: 3 }, person: null as unknown };
const people = {
  items: [
    { userId: LUCIA, email: 'lucia@example.com', displayName: 'Lucía Vargas', ...totals, today: { used: 1_640_000, limit: 2_000_000, state: 'warning' } },
    { userId: MATEO, email: 'mateo@example.com', displayName: null, ...totals, today: { used: 7, limit: null, state: 'none' } },
    { userId: null, email: null, displayName: null, ...totals, today: { used: 0, limit: null, state: 'none' } },
  ],
  total: 60,
  page: 1,
  pageSize: 25,
  totalPages: 3,
};

type Reply = { status?: number; body?: unknown; raw?: string | Buffer; headers?: Record<string, string> };

describe('app ai-usage', () => {
  let server: Server;
  let routes: Record<string, (query: URLSearchParams) => Reply>;
  let requests: URL[];
  let logs: string[];
  let errs: string[];
  let writes: Buffer[];
  let dir: string;
  const cwd = process.cwd();

  const stdout = (): string => logs.join('\n');
  const stderr = (): string => errs.join('\n');
  const asked = (path: string): URLSearchParams[] => requests.filter((url) => url.pathname === `/api${path}`).map((url) => url.searchParams);
  const query = (path: string): Record<string, string> => Object.fromEntries(asked(path)[0]);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      requests.push(url);
      const handler = routes[url.pathname.replace('/api', '')];
      const reply: Reply = handler
        ? handler(url.searchParams)
        : { status: 404, body: { code: 'NOT_FOUND', message: `Cannot GET ${url.pathname}` } };
      const ok = (reply.status ?? 200) < 400;
      res.writeHead(reply.status ?? 200, reply.headers);
      res.end(reply.raw ?? JSON.stringify(ok ? { data: reply.body, meta: { timestamp: 'now' } } : reply.body));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    config.apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });

  beforeEach(() => {
    setColorEnabled(false);
    requests = [];
    logs = [];
    errs = [];
    writes = [];
    routes = {
      '/ai-usage/me': () => ({ body: { ...figures, budget } }),
      '/ai-usage/summary': () => ({ body: summary }),
      '/ai-usage/users': () => ({ body: people }),
      '/ai-usage/export': (q) => ({
        raw: `${q.get('detail')} ${q.get('format')}\n`,
        headers: {
          'Content-Disposition': `attachment; filename="knecta-ai-usage-${q.get('detail')}-2026-11-26-to-2026-12-25.${q.get('format')}"`,
          'X-AI-Usage-Count': '1234',
          'X-AI-Usage-Total': '1234',
          'X-AI-Usage-Truncated': 'false',
        },
      }),
    };
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    jest.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void logs.push(args.join(' ')));
    jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void errs.push(args.join(' ')));
    jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as typeof process.exit);
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'ai-usage-')));
    process.chdir(dir);
  });
  afterEach(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (...args: string[]): Promise<unknown> => {
    const program = new Command().exitOverride();
    registerAiUsageCommands(program);
    return program.parseAsync(['ai-usage', ...args], { from: 'user' });
  };
  /** Runs a command that must exit 1 and returns what it printed as the error. */
  const failing = async (...args: string[]): Promise<string> => {
    errs = [];
    await expect(run(...args)).rejects.toThrow('exit 1');
    return stderr();
  };

  describe('me', () => {
    it('prints today against the cap, the token types and the top five features', async () => {
      await run('me');
      expect(asked('/ai-usage/me')).toHaveLength(1);
      expect(query('/ai-usage/me')).toEqual({});
      const text = stdout();
      expect(text).toMatch(/Today +1,640,000 of 2,000,000 tokens\n/);
      expect(text).toMatch(/Starts again +12:00 AM UTC, in 2 h 14 min\n/);
      expect(text).toContain('2026-11-26 to 2026-12-25 (UTC days)');
      expect(text).toMatch(/Total +1,000,000 tokens in 120 model calls/);
      expect(text).toMatch(/Input +700,000\nCached input +200,000\nOutput +80,000\nReasoning +15,000\nEmbeddings +5,000/);
      expect(text).toMatch(/Data Agent +data_agent +10 +500,000/);
      expect(text).toContain('Not counted toward caps: Benchmarks');
      expect(text).toContain('Provider test');
      expect(text).not.toContain('Verified queries');
      expect(text).not.toContain('No usage is recorded');
    });

    it('prints "No daily limit" for a person without a cap', async () => {
      routes['/ai-usage/me'] = () => ({ body: { ...figures, historyStartsOn: '2026-12-01', budget: noCap } });
      await run('me');
      expect(stdout()).toMatch(/Today +No daily limit \(12,345 tokens today\)/);
      expect(stdout()).toContain('No usage is recorded before 2026-12-01.');
    });

    it('sends the period and prints the data unchanged with --json', async () => {
      await run('me', '--from', '2026-12-01', '--to', '2026-12-25', '--json');
      expect(query('/ai-usage/me')).toEqual({ from: '2026-12-01', to: '2026-12-25' });
      expect(JSON.parse(stdout())).toEqual({ ...figures, budget });
    });
  });

  it.each([
    [['--from', '25/12/2026'], '--from must be a UTC day YYYY-MM-DD (got "25/12/2026")'],
    [['--from', ''], '--from must be a UTC day YYYY-MM-DD (got "")'],
    [['--to', '2026-12-25T00:00:00Z'], '--to must be a UTC day YYYY-MM-DD'],
    [['--to', '2026-02-31'], '--to is not a day that exists'],
    [['--from', '2026-13-01'], '--from is not a day that exists'],
    [['--from', '2026-12-25', '--to', '2026-12-24'], '--from must not be after --to'],
    [['--from', '2025-12-24', '--to', '2026-12-25'], 'at most 366 days (got 367)'],
  ])('refuses %j before any request', async (args, message) => {
    for (const name of ['me', 'summary', 'export']) expect(await failing(name, ...args)).toContain(message);
    expect(requests).toEqual([]);
  });

  it('takes one day, and 366 days', async () => {
    await run('me', '--from', '2026-12-25', '--to', '2026-12-25');
    await run('me', '--from', '2025-12-25', '--to', '2026-12-25');
    expect(asked('/ai-usage/me')).toHaveLength(2);
  });

  describe('summary', () => {
    it('prints totals, features, models and the first 25 people with use and cap', async () => {
      await run('summary', '--from', '2026-12-01', '--feature', 'data_agent', '--model', 'model-a');
      const filters = { from: '2026-12-01', feature: 'data_agent', model: 'model-a' };
      expect(query('/ai-usage/summary')).toEqual(filters);
      expect(query('/ai-usage/users')).toEqual({ ...filters, pageSize: '25' });
      const text = stdout();
      expect(text).toMatch(/Active people +2 of 9/);
      expect(text).toMatch(/Caps today +1 at their cap, 3 near it/);
      expect(text).toMatch(/Verified queries +verified_queries/);
      expect(text).toMatch(/model-a +anthropic +chat +110 +995,000/);
      expect(text).toMatch(/lucia@example.com +120 +1,000,000 +1,640,000 +2,000,000/);
      expect(text).toMatch(/mateo@example.com +120 +1,000,000 +7 +No limit/);
      expect(text).toMatch(/No person +120 +1,000,000 +- +-/);
      expect(text).toContain('The first 3 of 60');
    });

    it('prints one model call in the singular', async () => {
      routes['/ai-usage/me'] = () => ({ body: { ...figures, totals: { ...totals, calls: 1 }, budget } });
      await run('me');
      expect(stdout()).toMatch(/tokens in 1 model call\n/);
    });

    it('names a registered model with its provider, and any other by its name at the provider', async () => {
      const row = figures.byModel[0];
      const byModel = [{ ...row, displayName: 'Careful', providerName: 'Own server' }, { ...row, model: 'model-b', displayName: null, providerName: null }];
      routes['/ai-usage/summary'] = () => ({ body: { ...summary, byModel } });
      await run('summary');
      expect(stdout()).toMatch(/Careful\s+Own server\s+chat/);
      expect(stdout()).toMatch(/model-b\s+anthropic\s+chat/);
      expect(stdout()).not.toContain('model-a');
    });

    it('prints an empty period', async () => {
      routes['/ai-usage/summary'] = () => ({ body: { ...summary, byFeature: [], byModel: [] } });
      routes['/ai-usage/users'] = () => ({ body: { ...people, items: [], total: 0, totalPages: 0 } });
      await run('summary');
      expect(stdout()).not.toContain('By ');
    });

    it('prints the data unchanged with --json, and asks for no people', async () => {
      await run('summary', '--json');
      expect(JSON.parse(stdout())).toEqual(summary);
      expect(asked('/ai-usage/users')).toEqual([]);
    });

    it('--user <id> asks for that person without a lookup and shows their budget', async () => {
      routes['/ai-usage/summary'] = () => ({ body: { ...summary, person: { userId: LUCIA, email: 'lucia@example.com', displayName: null, budget, daysAtCap: 4 } } });
      await run('summary', '--user', LUCIA);
      expect(requests.map((url) => url.pathname)).toEqual(['/api/ai-usage/summary']);
      expect(query('/ai-usage/summary')).toEqual({ userId: LUCIA });
      expect(stdout()).toContain('lucia@example.com');
      expect(stdout()).toMatch(/Today +1,640,000 of 2,000,000 tokens/);
      expect(stdout()).toMatch(/Days at the cap +4/);
    });

    it('refuses an unknown feature and empty filters before any request', async () => {
      expect(await failing('summary', '--feature', 'chat')).toContain('--feature must be one of: data_agent, deep_research');
      for (const name of ['user', 'feature', 'model']) expect(await failing('summary', `--${name}`, ' ')).toContain(`--${name} is empty`);
      expect(requests).toEqual([]);
    });
  });

  describe('--user by email', () => {
    type User = { id: string; email: string; status?: string };
    const listed = (...pages: User[][]): void => {
      routes['/users'] = (q) => {
        const page = Number(q.get('page'));
        return { body: { items: pages[page - 1] ?? [], total: pages.flat().length, page, pageSize: 100, totalPages: pages.length } };
      };
    };

    it('finds the person whatever the case, among longer emails', async () => {
      listed([{ id: MATEO, email: 'ana.lucia@example.com' }, { id: LUCIA, email: 'Lucia@example.com' }]);
      await run('export', '--user', 'lucia@example.com');
      expect(query('/users')).toEqual({ search: 'lucia@example.com', page: '1', pageSize: '100' });
      expect(query('/ai-usage/export').userId).toBe(LUCIA);
    });

    it('reads the next page when the person is not on the first', async () => {
      listed([{ id: MATEO, email: 'ana.lucia@example.com' }], [{ id: LUCIA, email: 'lucia@example.com' }]);
      await run('summary', '--user', 'lucia@example.com');
      expect(asked('/users')).toHaveLength(2);
      expect(query('/ai-usage/summary')).toEqual({ userId: LUCIA });
    });

    it('takes the account, not an invitation with the same email', async () => {
      const invitation = { id: 'invite:1', email: 'lucia@example.com', status: 'invited' };
      listed([{ id: LUCIA, email: 'lucia@example.com', status: 'active' }, invitation]);
      await run('summary', '--user', 'lucia@example.com');
      expect(query('/ai-usage/summary')).toEqual({ userId: LUCIA });
      listed([invitation]);
      expect(await failing('summary', '--user', 'lucia@example.com')).toContain('has not signed in yet');
    });

    it('says so when nobody or several people match, and never takes a near match', async () => {
      listed([]);
      expect(await failing('summary', '--user', 'nadie@example.com')).toContain('No person matches "nadie@example.com"');
      listed([{ id: LUCIA, email: 'ana.lucia@example.com' }]);
      expect(await failing('summary', '--user', 'lucia@example.com')).toContain('Did you mean ana.lucia@example.com?');
      listed([{ id: LUCIA, email: 'lucia@example.com' }, { id: MATEO, email: 'mateo@example.com' }]);
      expect(await failing('summary', '--user', 'example.com')).toContain(
        'Several people match "example.com": lucia@example.com, mateo@example.com. Give the whole email'
      );
      listed([{ id: LUCIA, email: 'lucia@example.com' }, { id: MATEO, email: 'Lucia@example.com' }]);
      expect(await failing('summary', '--user', 'lucia@example.com')).toContain('Several people have the email');
      expect(asked('/ai-usage/summary')).toEqual([]);
    });
  });

  describe('export', () => {
    const cases = ['daily', 'daily_feature_model', 'calls'].flatMap((detail) => ['csv', 'json'].map((format) => [detail, format]));

    it.each(cases)('saves %s as %s under the name the API gives', async (detail, format) => {
      await run('export', '--detail', detail, '--format', format);
      const path = join(dir, `knecta-ai-usage-${detail}-2026-11-26-to-2026-12-25.${format}`);
      expect(readFileSync(path, 'utf-8')).toBe(`${detail} ${format}\n`);
      expect(stdout()).toContain(`Wrote ${path}`);
      expect(stdout()).toMatch(/Rows: +1,234$/);
    });

    it('is daily CSV by default; --out names the file and its extension the format', async () => {
      await run('export');
      expect(query('/ai-usage/export')).toEqual({ detail: 'daily', format: 'csv' });
      await run('export', '--out', 'mine.json');
      expect(readFileSync(join(dir, 'mine.json'), 'utf-8')).toBe('daily json\n');
    });

    it('writes the bytes as they came', async () => {
      const raw = Buffer.from('\ufeffdate,user_email\n2026-12-25,"ñ"\n');
      routes['/ai-usage/export'] = () => ({ raw });
      await run('export', '--out', 'x.csv');
      expect(readFileSync(join(dir, 'x.csv')).equals(raw)).toBe(true);
      expect(stdout()).toContain('not reported');
    });

    it('says when the file is cut; with --out - only on stderr', async () => {
      routes['/ai-usage/export'] = () => ({
        raw: 'x\n',
        headers: { 'X-AI-Usage-Count': '100000', 'X-AI-Usage-Total': '123456', 'X-AI-Usage-Truncated': 'true' },
      });
      const cut = 'The file holds the newest 100,000 of 123,456 rows. Narrow the filters to get the rest.';
      await run('export', '--detail', 'calls');
      expect(existsSync(join(dir, 'knecta-ai-usage-calls.csv'))).toBe(true);
      expect(stdout()).toContain(cut);

      logs = [];
      const write = jest.spyOn(process.stdout, 'write').mockImplementation(((chunk: Uint8Array) => {
        writes.push(Buffer.from(chunk));
        return true;
      }) as typeof process.stdout.write);
      await run('export', '--out', '-');
      write.mockRestore();
      expect(Buffer.concat(writes).toString()).toBe('x\n');
      expect(logs).toEqual([]);
      expect(stderr()).toBe(cut);
    });

    it('does not overwrite a file without --force', async () => {
      writeFileSync(join(dir, 'a.csv'), 'old');
      expect(await failing('export', '--out', 'a.csv')).toContain('Use --force');
      expect(requests).toEqual([]);
      await run('export', '--out', 'a.csv', '--force');
      expect(readFileSync(join(dir, 'a.csv'), 'utf-8')).toBe('daily csv\n');
    });

    it('refuses an unknown detail or format', async () => {
      expect(await failing('export', '--detail', 'hourly')).toContain('--detail must be one of: daily, daily_feature_model, calls');
      expect(await failing('export', '--format', 'xlsx')).toContain('--format must be one of: csv, json');
    });
  });

  describe('errors', () => {
    const refuse = (status: number, body: unknown): void => {
      for (const path of ['/ai-usage/me', '/ai-usage/summary', '/ai-usage/export']) routes[path] = () => ({ status, body });
    };

    it('prints the 403 sentence of the API', async () => {
      refuse(403, { code: 'FORBIDDEN', message: 'Missing permissions: ai_usage:read' });
      for (const name of ['summary', 'export']) expect(await failing(name)).toBe('✖ Missing permissions: ai_usage:read');
      expect(readdirSync(dir)).toEqual([]);
    });

    it('prints another 429, an older API and an answer without a body', async () => {
      refuse(429, { code: 'TOO_MANY_REQUESTS', message: 'Too many exports; try again later' });
      expect(await failing('export')).toBe('✖ Too many exports; try again later [TOO_MANY_REQUESTS]');
      routes = {};
      expect(await failing('me')).toContain('Update Knecta');
      refuse(502, undefined);
      expect(await failing('me')).toContain('Failed to read your AI usage (HTTP 502)');
    });
  });

  it('has the feature codes, details and formats of the API', () => {
    const api = join(cwd, '../../apps/api/src/ai-usage');
    const codes = (file: string, list: RegExp): string[] => {
      const [, body] = list.exec(readFileSync(join(api, file), 'utf-8')) ?? [];
      return [...(body ?? '').matchAll(/'(\w+)'/g)].map(([, code]) => code);
    };
    expect(Object.keys(FEATURES)).toEqual(codes('ai-usage-features.ts', /AI_FEATURES = \[([^\]]+)\]/));
    expect(DETAILS).toEqual(codes('dto/ai-usage-query.dto.ts', /AI_USAGE_EXPORT_DETAILS = \[([^\]]+)\]/));
    expect(FORMATS).toEqual(codes('dto/ai-usage-query.dto.ts', /AI_USAGE_EXPORT_FORMATS = \[([^\]]+)\]/));
  });

  it('names the three commands in the help', () => {
    const program = new Command();
    registerAiUsageCommands(program);
    expect(program.helpInformation()).toContain('ai-usage');
    expect(program.commands[0].commands.map((command) => command.name())).toEqual(['me', 'summary', 'export']);
  });
});
