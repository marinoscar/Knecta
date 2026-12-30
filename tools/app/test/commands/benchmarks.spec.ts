import { describe, expect, it, jest, beforeAll, beforeEach, afterEach } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

/**
 * `app benchmarks …` against a fake API (BM.23, #260): `apiRequest` is
 * replaced by a router over method and path that answers like the Benchmarks
 * API (`{ data }` envelope, `{ code, message }` errors, export as a file).
 */

type Handler = (init: RequestInit | undefined, url: URL) => { status?: number; body?: unknown; text?: string };

class FakeApi {
  routes = new Map<string, Handler | Handler[]>();
  calls: Array<{ method: string; path: string; body: unknown }> = [];

  on(method: string, path: string, handler: Handler | Handler[]): this {
    this.routes.set(`${method} ${path}`, handler);
    return this;
  }

  async request(path: string, init?: RequestInit): Promise<Response> {
    const url = new URL(path, 'http://api.test');
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    this.calls.push({ method, path, body });
    const entry = this.routes.get(`${method} ${url.pathname}`);
    if (!entry) return new Response(JSON.stringify({ code: 'NOT_FOUND', message: `No route ${method} ${url.pathname}` }), { status: 404 });
    const handler = Array.isArray(entry) ? (entry.length > 1 ? entry.shift()! : entry[0]) : entry;
    const out = handler(init, url);
    if (out.text !== undefined) return new Response(out.text, { status: out.status ?? 200 });
    if ((out.status ?? 200) === 204) return new Response(null, { status: 204 });
    return new Response(JSON.stringify(out.body), { status: out.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  }
}

let api: FakeApi;
const mockApiRequest = jest.fn<any>();

jest.unstable_mockModule('../../src/lib/api-client.js', () => ({
  apiRequest: mockApiRequest,
}));

const MODEL_A = '11111111-1111-4111-8111-111111111111';
const MODEL_B = '22222222-2222-4222-8222-222222222222';
const MODEL_C = '33333333-3333-4333-8333-333333333333';

const ok = (data: unknown, status = 200) => () => ({ status, body: { data } });

function benchmark(over: Record<string, unknown> = {}) {
  return {
    id: 'b1',
    name: 'Nightly',
    status: 'queued',
    suiteKey: 'knecta-fixture',
    suiteVersion: '3',
    semanticsState: 'factory',
    arms: [{ ref: 'arm-1', label: 'openai · gpt-5.5', provider: 'openai', model: 'gpt-5.5', mode: 'ontology', semantics: 'gold' }],
    progress: { total: 10, done: 0, byVerdict: { pass: 0, fail: 0, error: 0, skipped: 0 } },
    budgetUsd: 20,
    spentUsd: 0,
    costKnown: true,
    topArm: null,
    headlineWithheld: false,
    headlineWithheldReason: null,
    ontologyLift: null,
    errorMessage: null,
    commit: 'abc1234',
    startedAt: null,
    completedAt: null,
    createdAt: '2026-12-21T00:00:00Z',
    ...over,
  };
}

function scorecard(over: Record<string, unknown> = {}) {
  return {
    format: 'benchmark-scorecard',
    version: 2,
    health: { executedTrials: 10, errorTrials: 0, errorRate: 0, maxErrorRate: 0.05, headlineWithheld: false, reason: null },
    arms: [
      {
        ref: 'arm-1',
        label: 'openai · gpt-5.5',
        mode: 'ontology',
        control: false,
        trials: 10,
        errors: 0,
        skipped: 0,
        accuracy: { passes: 8, fails: 2, judged: 10, rate: 0.8, interval: { low: 0.49, high: 0.94 } },
        allTrialsPass: { questions: 8, of: 10, share: 0.8 },
        reliabilityScore: 0.6,
        cost: { totalUsd: 0.5, perCorrectUsd: 0.0625, atLeast: false },
        latency: { medianMs: 12000, p90Ms: 20000 },
        medianLlmCalls: 6,
        ranking: { rank: 1, tied: false, provisional: true },
        failureReasons: [{ reason: 'wrong_result', count: 2 }],
      },
    ],
    ontologyLift: null,
    ...over,
  };
}

describe('benchmarks commands', () => {
  let cmd: typeof import('../../src/commands/benchmarks.js');
  let logs: string[];
  const noSleep = async () => undefined;
  const printed = () => logs.join('\n');

  beforeAll(async () => {
    const brand = await import('../../src/utils/brand.js');
    brand.setColorEnabled(false);
    cmd = await import('../../src/commands/benchmarks.js');
  });

  beforeEach(() => {
    api = new FakeApi();
    mockApiRequest.mockImplementation((path: string, init?: RequestInit) => api.request(path, init));
    logs = [];
    jest.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.join(' '));
    });
    process.exitCode = undefined;
  });

  afterEach(() => {
    process.exitCode = undefined;
  });

  describe('suites', () => {
    it('lists the suites with their state', async () => {
      api.on('GET', '/benchmarks/suites', ok([{ key: 'knecta-fixture', version: 3, title: 'Knecta fixture', state: 'factory', counts: { questions: 83 } }]));
      const suites = await cmd.listSuites();
      expect(suites).toHaveLength(1);
      expect(printed()).toContain('knecta-fixture');
      expect(printed()).toContain('factory');
      expect(printed()).toContain('83');
    });

    it('throws the API message and code on an error', async () => {
      api.on('GET', '/benchmarks/suites', () => ({ status: 403, body: { code: 'FORBIDDEN', message: 'Missing permission benchmarks:read' } }));
      await expect(cmd.listSuites()).rejects.toThrow('Missing permission benchmarks:read [FORBIDDEN]');
    });
  });

  describe('install and restore', () => {
    it('starts an install and, with --wait, polls until the suite is ready', async () => {
      api
        .on('POST', '/benchmarks/suites/knecta-fixture/install', () => ({ status: 202, body: { data: { key: 'knecta-fixture', status: 'installing' } } }))
        .on('GET', '/benchmarks/suites/knecta-fixture', [
          ok({ key: 'knecta-fixture', version: 3, title: 't', state: 'installing' }),
          ok({ key: 'knecta-fixture', version: 3, title: 't', state: 'factory' }),
        ]);
      const suite = (await cmd.installSuite('knecta-fixture', { wait: true, sleep: noSleep })) as { state: string };
      expect(suite.state).toBe('factory');
      expect(api.calls.filter((c) => c.method === 'GET')).toHaveLength(2);
      expect(printed()).toContain('Suite knecta-fixture is factory');
      expect(process.exitCode).toBeUndefined();
    });

    it('prints the admin SQL and sets exit code 1 when the install failed', async () => {
      api
        .on('POST', '/benchmarks/suites/knecta-fixture/install', ok({ key: 'knecta-fixture', status: 'installing' }, 202))
        .on('GET', '/benchmarks/suites/knecta-fixture', ok({ key: 'knecta-fixture', version: 3, title: 't', state: 'failed', install: { errorMessage: 'permission denied to create database', adminSql: 'ALTER ROLE knecta CREATEDB;' } }));
      await cmd.installSuite('knecta-fixture', { wait: true, sleep: noSleep });
      expect(printed()).toContain('permission denied to create database');
      expect(printed()).toContain('ALTER ROLE knecta CREATEDB;');
      expect(process.exitCode).toBe(1);
    });

    it('uninstalls and, with --wait, prints each step until nothing is left', async () => {
      const progress = { percent: 40, stepIndex: 2, stepCount: 5, steps: [{ key: 'delete_generated', state: 'skipped' }, { key: 'delete_ontology', state: 'running' }] };
      const busy = ok({ key: 'knecta-fixture', version: 3, title: 't', state: 'uninstalling', progress });
      api
        .on('DELETE', '/benchmarks/suites/knecta-fixture', ok({ key: 'knecta-fixture', status: 'uninstalling' }, 202))
        .on('GET', '/benchmarks/suites/knecta-fixture', [busy, busy, ok({ key: 'knecta-fixture', version: 3, title: 't', state: 'not_installed' })]);
      await cmd.uninstallSuite('knecta-fixture', { wait: true, sleep: noSleep });
      expect(logs.filter((line) => line.includes('Step 2 of 5: delete ontology (40%)'))).toHaveLength(1);
      expect(printed()).toContain('Suite knecta-fixture is uninstalled');
      expect(process.exitCode).toBeUndefined();
    });

    it('restores with removeGenerated only when asked', async () => {
      api.on('POST', '/benchmarks/suites/knecta-fixture/restore', ok({ key: 'knecta-fixture', status: 'restoring' }, 202));
      await cmd.restoreSuite('knecta-fixture');
      await cmd.restoreSuite('knecta-fixture', { removeGenerated: true });
      expect(api.calls[0].body).toBeUndefined();
      expect(api.calls[1].body).toEqual({ removeGenerated: true });
    });
  });

  describe('checks', () => {
    const run = (status: string, results: unknown = null) => ({
      id: 'c1',
      suiteKey: 'knecta-fixture',
      suiteVersion: '3',
      status,
      startedAt: '2026-12-21T00:00:00Z',
      completedAt: null,
      results,
    });

    it('starts a run and waits for its results', async () => {
      api
        .on('POST', '/benchmarks/checks', ok(run('running'), 202))
        .on('GET', '/benchmarks/checks/c1', ok(run('completed', { checks: [
          { name: 'join_paths', outcome: 'passed', total: 43, passed: 43 },
          { name: 'value_index_matches', outcome: 'inconclusive', total: 0, passed: 0, reason: 'value_index_off' },
        ] })));
      const result = await cmd.runChecks('knecta-fixture', { wait: true, sleep: noSleep });
      expect(api.calls[0].body).toEqual({ suite: 'knecta-fixture' });
      expect(result.status).toBe('completed');
      expect(printed()).toContain('join_paths');
      expect(printed()).toContain('43/43');
      expect(printed()).toContain('value_index_off');
    });

    it('shows the latest run without starting one', async () => {
      api.on('GET', '/benchmarks/checks/latest', (_i, url) => {
        expect(url.searchParams.get('suite')).toBe('knecta-fixture');
        return { body: { data: run('failed', { error: 'boom' }) } };
      });
      await cmd.runChecks('knecta-fixture', { latest: true });
      expect(api.calls.map((c) => c.method)).toEqual(['GET']);
      expect(process.exitCode).toBe(1);
    });
  });

  describe('list', () => {
    it('passes paging and shows the headline, or "Headline withheld"', async () => {
      api.on('GET', '/benchmarks', ok({
        items: [
          benchmark({ status: 'completed', progress: { total: 10, done: 10, byVerdict: {} }, topArm: { ref: 'arm-1', label: 'x', accuracy: 0.8, interval: [0.49, 0.94], provisional: true } }),
          benchmark({ id: 'b2', status: 'completed', headlineWithheld: true, headlineWithheldReason: 'error rate 20% above 5%' }),
        ],
        total: 2,
        page: 2,
        pageSize: 5,
        totalPages: 2,
      }));
      await cmd.listBenchmarks({ page: 2, limit: 5 });
      expect(api.calls[0].path).toBe('/benchmarks?page=2&pageSize=5');
      expect(printed()).toContain('80.0% [49.0%, 94.0%] provisional');
      expect(printed()).toContain('Headline withheld (error rate 20% above 5%)');
    });
  });

  describe('parseArm and the start body', () => {
    it('parses the shorthand and key=value forms', () => {
      expect(cmd.parseArm('openai')).toEqual({ provider: 'openai', mode: 'ontology' });
      expect(cmd.parseArm('anthropic:claude-sonnet-4-5')).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4-5', mode: 'ontology' });
      expect(cmd.parseArm('provider=openai,model=gpt-5.5,mode=schema_only,label=GPT')).toEqual({
        provider: 'openai',
        model: 'gpt-5.5',
        mode: 'schema_only',
        label: 'GPT',
      });
      expect(cmd.parseArm('providerId=p1,semantics=generated')).toEqual({ providerId: 'p1', mode: 'ontology', semantics: 'generated' });
    });

    it('refuses an arm without a provider, an unknown key or a bad mode', () => {
      expect(() => cmd.parseArm('model=gpt-5.5')).toThrow('names no provider');
      expect(() => cmd.parseArm('provider=openai,colour=red')).toThrow('Unknown --arm key');
      expect(() => cmd.parseArm('provider=openai,mode=judge')).toThrow('mode must be ontology or schema_only');
    });

    it('parses a registered model by id or by name, alone or with settings (#1395)', () => {
      expect(cmd.parseArm(`model:${MODEL_A}`)).toEqual({ modelId: MODEL_A, mode: 'ontology' });
      expect(cmd.parseArm('model: Large, fast (t=0) ')).toEqual({ modelName: 'Large, fast (t=0)', mode: 'ontology' });
      expect(cmd.parseArm('model:Large,mode=schema_only,label=Control')).toEqual({ modelName: 'Large', mode: 'schema_only', label: 'Control' });
      expect(cmd.parseArm(`modelId=${MODEL_A},semantics=generated`)).toEqual({ modelId: MODEL_A, mode: 'ontology', semantics: 'generated' });
      expect(() => cmd.parseArm('model:')).toThrow('names no model');
      expect(() => cmd.parseArm(`modelId=${MODEL_A},provider=openai`)).toThrow('use either modelId, or a provider and a model');
      expect(() => cmd.parseArm('model:Large,mode=judge')).toThrow('mode must be ontology or schema_only');
    });

    it('builds the body, with a control twin per ontology arm', () => {
      const body = cmd.buildStartBody({
        suite: 'knecta-fixture',
        name: 'Release',
        arms: ['openai:gpt-5.5'],
        control: true,
        categories: ['join_2'],
        trials: 1,
        budget: 5,
        baseline: 'b0',
      });
      expect(body).toEqual({
        name: 'Release',
        suite: 'knecta-fixture',
        arms: [
          { provider: 'openai', model: 'gpt-5.5', mode: 'ontology' },
          { provider: 'openai', model: 'gpt-5.5', mode: 'schema_only' },
        ],
        categories: ['join_2'],
        trialsPerQuestion: 1,
        budgetUsd: 5,
        baselineId: 'b0',
      });
      expect(() => cmd.buildStartBody({ suite: 'knecta-fixture', arms: [] })).toThrow('At least one --arm');
    });

    it('parses --agent-mode (DRD.2)', () => {
      expect(cmd.parseAgentMode('standard')).toBe('standard');
      expect(cmd.parseAgentMode('deep_research')).toBe('deep_research');
      expect(() => cmd.parseAgentMode('research')).toThrow('--agent-mode must be standard or deep_research');
    });

    it('--agent-mode deep_research goes on every ontology arm, never on a control arm', () => {
      const body = cmd.buildStartBody({
        suite: 'knecta-fixture',
        name: 'Research',
        arms: ['openai:gpt-5.5', 'anthropic'],
        control: true,
        agentMode: 'deep_research',
      });
      expect(body.arms).toEqual([
        { provider: 'openai', model: 'gpt-5.5', mode: 'ontology', agentMode: 'deep_research' },
        { provider: 'anthropic', mode: 'ontology', agentMode: 'deep_research' },
        { provider: 'openai', model: 'gpt-5.5', mode: 'schema_only' },
        { provider: 'anthropic', mode: 'schema_only' },
      ]);
    });

    it('--agent-mode standard leaves the body as before; deep_research with only control arms is refused', () => {
      const standard = cmd.buildStartBody({ suite: 'knecta-fixture', name: 'S', arms: ['openai'], agentMode: 'standard' });
      expect(standard.arms).toEqual([{ provider: 'openai', mode: 'ontology' }]);
      expect(() =>
        cmd.buildStartBody({ suite: 'knecta-fixture', arms: ['provider=openai,mode=schema_only'], agentMode: 'deep_research' }),
      ).toThrow('needs an ontology arm');
    });
  });

  describe('run', () => {
    it('only estimates with --estimate', async () => {
      api.on('POST', '/benchmarks/estimate', ok({
        trials: 166, questions: 83, trialsPerQuestion: 1,
        spendUsd: { low: 4.1, high: 6.4 }, costKnown: true,
        durationSeconds: { low: 3600, high: 5400 }, budgetUsd: 20, mayExceedBudget: false,
        basis: { description: 'Pack defaults' },
      }));
      const { benchmark: b, exitCode } = await cmd.runBenchmark({ suite: 'knecta-fixture', arms: ['openai'], control: true, estimate: true });
      expect(b).toBeNull();
      expect(exitCode).toBe(0);
      expect(api.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /benchmarks/estimate']);
      expect(printed()).toContain('166 (83 questions × 1)');
      expect(printed()).toContain('$4.10 to $6.40');
    });

    it('--estimate with --agent-mode deep_research sends research arms and prints the research basis', async () => {
      api.on('POST', '/benchmarks/estimate', ok({
        trials: 2, questions: 1, trialsPerQuestion: 1,
        spendUsd: { low: 0.1, high: 2 }, costKnown: true,
        durationSeconds: { low: 60, high: 600 }, budgetUsd: 20, mayExceedBudget: false,
        basis: { description: 'Pack defaults', research: { description: 'Deep research arms: the research caps' } },
      }));
      await cmd.runBenchmark({ suite: 'knecta-fixture', arms: ['openai'], control: true, agentMode: 'deep_research', estimate: true });
      const sent = api.calls[0].body as { arms: Array<Record<string, unknown>> };
      expect(sent.arms).toEqual([
        { provider: 'openai', mode: 'ontology', agentMode: 'deep_research' },
        { provider: 'openai', mode: 'schema_only' },
      ]);
      expect(printed()).toContain('Deep research arms: the research caps');
    });

    describe('with a registered model (#1395)', () => {
      const providers = [
        { id: 'p1', name: 'Own server', models: [{ id: MODEL_A, name: 'Large', enabled: true }, { id: MODEL_B, name: 'Trial', enabled: false }] },
        { id: 'p2', name: 'Second server', models: [{ id: MODEL_C, name: 'large ', enabled: true }] },
      ];
      const run = (...arms: string[]) => cmd.runBenchmark({ suite: 'knecta-fixture', arms, control: true });
      const sent = () => (api.calls.find((call) => call.method === 'POST')?.body as { arms: unknown } | undefined)?.arms;
      beforeEach(() => {
        api.on('GET', '/llm/providers', ok({ providers })).on('POST', '/benchmarks', ok(benchmark(), 201));
      });

      it('sends an id as it is and reads no list', async () => {
        await run(`model:${MODEL_A}`);
        expect(sent()).toEqual([{ modelId: MODEL_A, mode: 'ontology' }, { modelId: MODEL_A, mode: 'schema_only' }]);
        expect(api.calls).toHaveLength(1);
      });

      it('finds a name whatever its case, also of a model that is off, beside an arm by provider', async () => {
        await run('model:TRIAL,label=T', 'openai');
        expect(api.calls[0].path).toBe('/llm/providers?scope=all');
        expect(sent()).toEqual([
          { modelId: MODEL_B, mode: 'ontology', label: 'T' },
          { provider: 'openai', mode: 'ontology' },
          { modelId: MODEL_B, mode: 'schema_only' },
          { provider: 'openai', mode: 'schema_only' },
        ]);
      });

      it('refuses a name of two models, or of none, with the list, and starts nothing', async () => {
        await expect(run('model:Large')).rejects.toThrow(
          `Several models are named "Large". Use the id of one:\n  Large (Own server): model:${MODEL_A}\n  large  (Second server): model:${MODEL_C}`
        );
        await expect(run('model:Missing')).rejects.toThrow(`Trial (Own server, off): model:${MODEL_B}`);
        expect(sent()).toBeUndefined();
      });

      it('without the right to list every model, looks at those the person may use', async () => {
        api
          .on('GET', '/llm/providers', () => ({ status: 403, body: { code: 'FORBIDDEN', message: 'No' } }))
          .on('GET', '/llm/models', ok({ models: [{ id: MODEL_A, name: 'Large', provider: { id: 'p1', name: 'Own server' } }] }));
        await run('model:Large');
        expect(sent()).toEqual([{ modelId: MODEL_A, mode: 'ontology' }, { modelId: MODEL_A, mode: 'schema_only' }]);
        api.on('GET', '/llm/models', ok({ models: [] }));
        await expect(run('model:Large')).rejects.toThrow('there is no model that you can see');
      });

      it('passes any other refusal on', async () => {
        api.on('GET', '/llm/providers', () => ({ status: 401, body: { code: 'UNAUTHORIZED', message: 'Sign in again' } }));
        await expect(run('model:Large')).rejects.toThrow('Sign in again [UNAUTHORIZED]');
      });
    });

    it('--estimate says that a cost is unknown, never 0 (#1395)', async () => {
      api.on('POST', '/benchmarks/estimate', ok({
        trials: 1, questions: 1, trialsPerQuestion: 1,
        spendUsd: null, costKnown: false,
        durationSeconds: { low: 60, high: 60 }, budgetUsd: 20, mayExceedBudget: null,
        basis: { description: 'Pack defaults' },
      }));
      await cmd.runBenchmark({ suite: 'knecta-fixture', arms: ['openai'], estimate: true });
      expect(printed()).toMatch(/Spend.*unknown/);
      expect(printed()).toContain('the budget does not count it');
      expect(printed()).not.toContain('$0');
    });

    it('starts without waiting', async () => {
      api.on('POST', '/benchmarks', ok(benchmark(), 201));
      const { benchmark: b, exitCode } = await cmd.runBenchmark({ suite: 'knecta-fixture', arms: ['openai'] });
      expect(b?.status).toBe('queued');
      expect(exitCode).toBe(0);
      expect(api.calls).toHaveLength(1);
      expect(printed()).toContain('app benchmarks show b1');
    });

    it('with --wait polls until completed and exits 0', async () => {
      api
        .on('POST', '/benchmarks', ok(benchmark(), 201))
        .on('GET', '/benchmarks/b1', [
          ok(benchmark({ status: 'running', progress: { total: 10, done: 4, byVerdict: { pass: 3, fail: 1 } } })),
          ok(benchmark({ status: 'running', progress: { total: 10, done: 4, byVerdict: { pass: 3, fail: 1 } } })),
          ok(benchmark({ status: 'completed', progress: { total: 10, done: 10, byVerdict: { pass: 8, fail: 2 } }, topArm: { ref: 'arm-1', label: 'x', accuracy: 0.8, interval: [0.49, 0.94], provisional: false } })),
        ]);
      const sleep = jest.fn(async (_ms: number) => undefined);
      const { benchmark: b, exitCode } = await cmd.runBenchmark({ suite: 'knecta-fixture', arms: ['openai'], wait: true, intervalMs: 1000, sleep });
      expect(b?.status).toBe('completed');
      expect(exitCode).toBe(0);
      expect(sleep).toHaveBeenCalledTimes(2);
      expect(sleep).toHaveBeenCalledWith(1000);
      // Progress printed once per change, not once per poll.
      expect(logs.filter((l) => l.includes('running · 4/10')).length).toBe(1);
      expect(printed()).toContain('Benchmark b1 completed · 80.0% [49.0%, 94.0%]');
    });

    it.each(['failed', 'cancelled'])('with --wait exits 1 when the benchmark ends %s', async (status) => {
      api
        .on('POST', '/benchmarks', ok(benchmark(), 201))
        .on('GET', '/benchmarks/b1', ok(benchmark({ status, errorMessage: status === 'failed' ? 'five errors in a row' : null })));
      const { exitCode } = await cmd.runBenchmark({ suite: 'knecta-fixture', arms: ['openai'], wait: true, sleep: noSleep });
      expect(exitCode).toBe(1);
      expect(printed()).toContain(`Benchmark b1 ${status}`);
      if (status === 'failed') expect(printed()).toContain('five errors in a row');
    });

    it('passes the API refusal on (for example a live benchmark)', async () => {
      api.on('POST', '/benchmarks', () => ({ status: 409, body: { code: 'BENCHMARK_RUNNING', message: 'A benchmark is already queued or running' } }));
      await expect(cmd.runBenchmark({ suite: 'knecta-fixture', arms: ['openai'] })).rejects.toThrow('[BENCHMARK_RUNNING]');
    });

    it('maps statuses to exit codes', () => {
      expect(cmd.exitCodeFor('completed')).toBe(0);
      expect(cmd.exitCodeFor('failed')).toBe(1);
      expect(cmd.exitCodeFor('cancelled')).toBe(1);
    });
  });

  describe('show', () => {
    it('prints the benchmark and the scorecard figures the API returned', async () => {
      api.on('GET', '/benchmarks/b1', ok(benchmark({ status: 'completed', spentUsd: 0.5 }))).on('GET', '/benchmarks/b1/scorecard', ok(scorecard()));
      await cmd.showBenchmark('b1');
      const text = printed();
      expect(text).toContain('knecta-fixture v3 (factory)');
      expect(text).toContain('80.0% [49.0%, 94.0%]');
      expect(text).toContain('provisional');
      expect(text).toContain('$0.0625');
      expect(text).toContain('Not measured');
    });

    it('says that a cost is unknown, never 0 (#1395)', async () => {
      const card = scorecard() as { arms: Array<Record<string, unknown>> };
      card.arms = card.arms.map((arm) => ({ ...arm, cost: { totalUsd: null, perCorrectUsd: null, atLeast: true } }));
      api
        .on('GET', '/benchmarks/b1', ok(benchmark({ status: 'completed', spentUsd: null, costKnown: false })))
        .on('GET', '/benchmarks/b1/scorecard', ok(card));
      await cmd.showBenchmark('b1');
      expect(printed()).toMatch(/Spend.*unknown of \$20\.00/);
      expect(printed()).toMatch(/80\.0%.*unknown/);
      expect(printed()).not.toContain('$0');
    });

    it('withholds the accuracy on an unhealthy run', async () => {
      api
        .on('GET', '/benchmarks/b1', ok(benchmark({ status: 'completed' })))
        .on('GET', '/benchmarks/b1/scorecard', ok(scorecard({ health: { executedTrials: 10, errorTrials: 3, errorRate: 0.3, maxErrorRate: 0.05, headlineWithheld: true, reason: 'error rate above limit' } })));
      await cmd.showBenchmark('b1');
      expect(printed()).toContain('Headline withheld: error rate above limit');
      expect(printed()).not.toContain('80.0%');
    });

    it('shows the ontology lift when measured', async () => {
      api
        .on('GET', '/benchmarks/b1', ok(benchmark({ status: 'completed' })))
        .on('GET', '/benchmarks/b1/scorecard', ok(scorecard({ ontologyLift: [{ controlArmRef: 'arm-2', ontologyArmRef: 'arm-1', accuracyDeltaPoints: 23.5, fixedQuestionIds: ['q1', 'q2'], brokenQuestionIds: [] }] })));
      await cmd.showBenchmark('b1');
      expect(printed()).toContain('arm-1 vs arm-2: +23.5 points (fixed 2, broken 0)');
    });
  });

  describe('compare', () => {
    it('asks for the given baseline and shows deltas within noise as neutral', async () => {
      const delta = (baseline: number, current: number, direction: string, withinNoise: boolean) => ({ baseline, current, delta: current - baseline, direction, withinNoise });
      api.on('GET', '/benchmarks/b1/compare', (_i, url) => {
        expect(url.searchParams.get('baseline')).toBe('b0');
        return {
          body: {
            data: {
              current: { id: 'b1', name: 'After', commit: 'def', semanticsState: 'modified' },
              baseline: { id: 'b0', name: 'Before', commit: 'abc', semanticsState: 'factory' },
              settingsDifferences: ['dataAgent.fastPath.enabled'],
              arms: [{
                current: { ref: 'arm-1', label: 'GPT' },
                baseline: { ref: 'arm-1', label: 'GPT' },
                matchedBy: 'ref',
                deltas: { accuracy: delta(0.75, 0.9, 'better', true), latencyMedianMs: delta(20000, 10000, 'better', false) },
                comparedQuestions: 10,
                flipped: { fixed: [{ questionId: 'q12' }], broken: [] },
              }],
              unmatchedArms: { current: [], baseline: [{ ref: 'arm-2', label: 'Claude' }] },
            },
          },
        };
      });
      await cmd.compareBenchmarks('b1', { baseline: 'b0' });
      const text = printed();
      expect(text).toContain('75.0% → 90.0% (within noise)');
      expect(text).toContain('20.0s → 10.0s (better)');
      expect(text).toContain('q12');
      expect(text).toContain('dataAgent.fastPath.enabled');
      expect(text).toContain('Unmatched arms: baseline Claude');
    });

    it('uses the stored baseline when none is given', async () => {
      api.on('GET', '/benchmarks/b1/compare', () => ({ status: 400, body: { code: 'NO_BASELINE', message: 'No baseline given or stored' } }));
      await expect(cmd.compareBenchmarks('b1')).rejects.toThrow('No baseline given or stored [NO_BASELINE]');
      expect(api.calls[0].path).toBe('/benchmarks/b1/compare');
    });
  });

  describe('export', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'bm-export-'));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('writes the file the API sent, unchanged', async () => {
      const csv = 'scope,arm_ref\r\narm,arm-1\r\n';
      api.on('GET', '/benchmarks/b1/export', (_i, url) => {
        expect(url.searchParams.get('format')).toBe('csv');
        return { text: csv };
      });
      const file = join(dir, 'out.csv');
      const result = await cmd.exportBenchmark('b1', { format: 'csv', output: file });
      expect(result.path).toBe(file);
      expect(readFileSync(file, 'utf-8')).toBe(csv);
    });

    it('reports the rate limit', async () => {
      api.on('GET', '/benchmarks/b1/export', () => ({ status: 429, body: { code: 'TOO_MANY_REQUESTS', message: 'Too many exports; try again later' } }));
      await expect(cmd.exportBenchmark('b1', { output: join(dir, 'x.json') })).rejects.toThrow('Too many exports');
    });

    it('refuses an unknown format before calling the API', async () => {
      await expect(cmd.exportBenchmark('b1', { format: 'xml' as 'csv' })).rejects.toThrow('--format must be json or csv');
      expect(api.calls).toHaveLength(0);
    });
  });

  describe('cancel', () => {
    it('cancels and prints the new status', async () => {
      api.on('POST', '/benchmarks/b1/cancel', ok(benchmark({ status: 'cancelled' })));
      const b = await cmd.cancelBenchmark('b1');
      expect(b.status).toBe('cancelled');
      expect(printed()).toContain('Benchmark b1 cancelled');
    });

    it('passes on BENCHMARK_NOT_LIVE', async () => {
      api.on('POST', '/benchmarks/b1/cancel', () => ({ status: 409, body: { code: 'BENCHMARK_NOT_LIVE', message: 'The benchmark already ended' } }));
      await expect(cmd.cancelBenchmark('b1')).rejects.toThrow('[BENCHMARK_NOT_LIVE]');
    });
  });

  describe('registration', () => {
    it('registers every subcommand', async () => {
      const { Command } = await import('commander');
      const program = new Command();
      cmd.registerBenchmarkCommands(program);
      const group = program.commands.find((c) => c.name() === 'benchmarks')!;
      expect(group.commands.map((c) => c.name())).toEqual([
        'suites', 'install', 'restore', 'uninstall', 'checks', 'list', 'run', 'show', 'compare', 'export', 'cancel',
      ]);
    });
  });
});
