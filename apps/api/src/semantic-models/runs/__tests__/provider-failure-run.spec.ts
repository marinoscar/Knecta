/**
 * #1370: a generation run that fails because of the AI provider says so. The
 * real job service, agent service, `LlmService`, graph and tracer run; the
 * provider is stood in for at the network edge, the warehouse and Prisma are
 * stubs. The provider quotes the key it was given, which must be kept nowhere.
 */
import { randomBytes } from 'crypto';
import { ConflictException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmService } from '../../../llm/llm.service';
import { LlmProviderService } from '../../../llm/llm-provider.service';
import { AgentService } from '../../agent/agent.service';
import { stubDiscovery, stubLlm, stubPrisma } from '../../agent/__tests__/helpers/generation-stubs';
import { SemanticRunJobs } from '../semantic-run-jobs.service';
import { INTERNAL_FAILURE, runProgressView, shownFailure } from '../run-steps';
import { runStore } from './helpers/run-store';

const KEY = `sk-proj-${randomBytes(24).toString('hex')}`;
const TABLES = ['public.orders', 'public.customers'];

/** What api.openai.com answers, for every call. */
type Provider = (body: any) => { status: number; body: unknown };
const failing = (status: number, message: string): Provider => () => ({ status, body: { error: { message, type: 'error' } } });

let provider: Provider;
let served: string[];
const logged: unknown[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
  served = [];
  logged.length = 0;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(typeof input === 'string' ? input : (input.url ?? input.href));
    if (url.hostname !== 'api.openai.com') throw new Error(`no network: ${url.hostname}`);
    const answer = provider(JSON.parse(String(init?.body ?? '{}')));
    const text = JSON.stringify(answer.body);
    served.push(text);
    return new Response(text, { status: answer.status, headers: { 'content-type': 'application/json', 'x-should-retry': 'false' } });
  }) as typeof fetch;
  for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
  }
});
afterEach(() => {
  globalThis.fetch = realFetch;
  jest.restoreAllMocks();
});

interface Options {
  /** Stubbed chat models in place of the real ones, for answers that are not errors. */
  models?: unknown;
  discovery?: unknown;
  configured?: boolean;
}

function setup(opts: Options = {}) {
  const state = { configured: opts.configured ?? true };
  const traces: any[] = [];
  const usage: any[] = [];
  const llmService = new LlmService(
    { get: (key: string) => (key === 'llm.maxRetries' ? 0 : undefined) } as unknown as ConfigService,
    {
      getDecryptedConfig: async (type: string) => (state.configured && type === 'openai' ? { apiKey: KEY, model: 'gpt-5.2' } : null),
      getDefaultProviderType: async () => (state.configured ? 'openai' : null),
      getModelFacts: async () => [],
      getEnabledProviders: async () => [],
    } as unknown as LlmProviderService,
    { record: jest.fn(async (row: unknown) => void usage.push(row)) } as never,
  );
  if (opts.models) jest.spyOn(llmService, 'getSemanticModelPhaseModels').mockResolvedValue({ models: opts.models, info: {} } as never);
  const store = runStore();
  const generation = stubPrisma();
  const prisma: any = {
    ...generation,
    ...store.prisma,
    semanticModel: generation.semanticModel,
    llmTrace: { create: jest.fn(async ({ data }: any) => (traces.push(data), { id: `trace-${traces.length}` })) },
  };
  prisma.$transaction = jest.fn(async (fn: (tx: any) => unknown) => fn(prisma));
  const discovery = opts.discovery ?? stubDiscovery();
  const agent = new AgentService(discovery as never, prisma, llmService, { getSettings: async () => ({}) } as never, { getSpecText: async () => '' } as never);
  const jobs = new SemanticRunJobs(prisma, agent);

  const start = (attach?: () => Promise<void>) =>
    jobs.start({
      userId: 'u1',
      severalConnections: false,
      auditMeta: { tableCount: TABLES.length },
      attach,
      data: { name: 'Shop', connectionId: 'conn-1', databaseName: 'shop', selectedSchemas: ['public'], selectedTables: TABLES },
    });
  const run = async (attach?: () => Promise<void>) => {
    const started = await start(attach);
    await started.done;
    const row = store.rows[0];
    return { row, view: runProgressView(row), step: (key: string) => runProgressView(row).steps.find((s) => s.key === key)! };
  };
  /** Everything that was stored or logged. */
  const kept = () => JSON.stringify({ rows: store.rows, audits: store.audits, traces, usage, logged });
  return { ...store, prisma, generation, agent, state, traces, usage, start, run, kept };
}

const failedReasons = (row: any) => row.report.datasets.failed.map((f: any) => f.reasonCode);

describe('a start without a provider', () => {
  it('is 409 LLM_NOT_CONFIGURED and writes nothing', async () => {
    const t = setup({ configured: false });
    const attach = jest.fn();

    const refused = await t.start(attach).then(
      () => {
        throw new Error('expected a refusal');
      },
      (e) => e,
    );

    expect(refused).toBeInstanceOf(ConflictException);
    expect(refused.getResponse().code).toBe('LLM_NOT_CONFIGURED');
    expect(t.rows).toEqual([]);
    expect(t.audits).toEqual([]);
    expect(attach).not.toHaveBeenCalled();
    expect(t.prisma.semanticModelRun.create).not.toHaveBeenCalled();
  });
});

describe('a provider that goes away after the start', () => {
  it('ends the run with llm_not_configured', async () => {
    const t = setup();

    const { row, view } = await t.run(async () => void (t.state.configured = false));

    expect(row.status).toBe('failed');
    expect(view.errorCode).toBe('llm_not_configured');
    expect(served).toEqual([]);
    expect(t.generation.semanticModel.create).not.toHaveBeenCalled();
  });
});

describe('a provider that fails every description', () => {
  const quoting = `Incorrect API key provided: ${KEY}. You can find your API key in your account.`;

  it.each([
    ['a refused key (401)', 401, quoting, 'llm_key_refused', 'No table could be described: the AI provider refused the key'],
    ['a key without the right (403)', 403, `Project does not have access, key ${KEY}`, 'llm_key_refused', 'No table could be described: the AI provider refused the key'],
    ['a server error (500)', 500, `Upstream failed for Authorization: Bearer ${KEY}`, 'llm_error', 'No table could be described: the calls to the AI provider failed'],
  ])('%s ends the run with its code and a fixed sentence', async (_name, status, message, code, sentence) => {
    provider = failing(status, message);
    const t = setup();

    const { row, view, step } = await t.run();

    expect(served.join()).toContain(KEY);
    expect(row).toMatchObject({ status: 'failed', errorMessage: sentence });
    expect(view.errorCode).toBe(code);
    expect(step('describe_datasets')).toMatchObject({ state: 'failed', errorCode: code });
    expect(failedReasons(row)).toEqual([code, code]);
    expect(view.failedTables.sort()).toEqual([...TABLES].sort());
    // Nothing is saved, and the steps after describing do not work
    expect(t.generation.semanticModel.create).not.toHaveBeenCalled();
    expect(t.traces.every((trace) => trace.phase === 'describe')).toBe(true);
  });

  it('keeps the key in no run row, audit row, trace, usage row or log, and says what the provider said in the trace', async () => {
    provider = failing(401, quoting);
    const t = setup();

    await t.run();

    expect(t.traces.length).toBeGreaterThan(0);
    for (const trace of t.traces) {
      expect(trace.error).toContain('401');
      expect(trace.error).toContain('Incorrect API key provided: [hidden]');
    }
    expect(t.kept()).not.toContain(KEY);
    // Not a part of it either
    expect(t.kept()).not.toContain(KEY.slice(8, 24));
  });
});

/** Stubbed models whose description of a table is what `answer` says. */
function describing(answer: (table: string) => 'ok' | 'garbage' | Error) {
  const llm = stubLlm({});
  const structured = llm.withStructuredOutput;
  llm.withStructuredOutput = jest.fn((schema: unknown, opts?: { name?: string }) => {
    const real = structured(schema, opts);
    if (opts?.name !== 'describe_dataset') return real;
    return {
      invoke: jest.fn(async (messages: Array<{ content: unknown }>) => {
        const table = /Table: (?:\w+\.)?(\w+)/.exec(String(messages[0]?.content ?? ''))![1];
        const what = answer(table);
        if (what instanceof Error) throw what;
        if (what === 'garbage') return { parsed: null, raw: { content: 'no idea' } };
        return real.invoke(messages);
      }),
    };
  }) as never;
  return llm;
}
const refused = () => Object.assign(new Error('Unauthorized'), { status: 401 });
const broken = () => Object.assign(new Error('Bad gateway'), { status: 502 });

describe('the code of a run without a dataset', () => {
  it.each([
    ['answers that cannot be used', () => 'garbage' as const, 'no_tables_described', ['invalid_response', 'invalid_response']],
    ['one refused call among failed ones', (t: string) => (t === 'orders' ? refused() : broken()), 'llm_key_refused', ['llm_error', 'llm_key_refused']],
    ['one failed call among unusable answers', (t: string) => (t === 'orders' ? broken() : ('garbage' as const)), 'llm_error', ['invalid_response', 'llm_error']],
  ])('%s', async (_name, answer, code, reasons) => {
    const t = setup({ models: describing(answer) });

    const { row, view } = await t.run();

    expect(row.status).toBe('failed');
    expect(view.errorCode).toBe(code);
    expect(failedReasons(row).sort()).toEqual(reasons);
    expect(t.generation.semanticModel.create).not.toHaveBeenCalled();
  });

  it('a run with one table described is saved as before, and names the other', async () => {
    const t = setup({ models: describing((table) => (table === 'orders' ? refused() : 'ok')) });

    const { row, view } = await t.run();

    expect(row).toMatchObject({ status: 'completed' });
    expect(row.errorMessage).toBeUndefined();
    expect(view.status).not.toBe('failed');
    expect(t.generation.semanticModel.create).toHaveBeenCalledTimes(1);
    expect(row.report.datasets.failed).toEqual([expect.objectContaining({ table: 'public.orders', reasonCode: 'llm_key_refused' })]);
  });

  it('is no_tables_read when the data source gives no table, with no model call', async () => {
    const discovery = stubDiscovery();
    discovery.listColumns.mockRejectedValue(new Error('permission denied'));
    const models = stubLlm({});
    const t = setup({ models, discovery });

    const { row, view } = await t.run();

    expect(row).toMatchObject({ status: 'failed', errorMessage: 'No table could be read from the data source' });
    expect(view.errorCode).toBe('no_tables_read');
    expect(models.withStructuredOutput.mock.results.flatMap((r: any) => r.value.invoke.mock.calls)).toEqual([]);
  });
});

describe('a run whose graph throws', () => {
  it('stores a sentence of its own, never the text of the error, in the row, the report and the log', async () => {
    const t = setup();
    const error = Object.assign(new Error(`401 Incorrect API key provided: ${KEY}.`), { status: 401 });
    jest.spyOn(t.agent, 'createAgentGraph').mockResolvedValue({ graph: { invoke: async () => Promise.reject(error) }, initialState: {} } as never);

    const { row, view } = await t.run();

    expect(row.status).toBe('failed');
    expect(row.errorMessage).toBe(INTERNAL_FAILURE);
    expect(row.report.validation.fatal).toEqual([INTERNAL_FAILURE]);
    expect(view.errorCode).toBe('internal');
    expect(t.kept()).not.toContain('Incorrect API key');
    expect(t.kept()).not.toContain(KEY);
  });
});

describe('a poll between the failed row and the stored code', () => {
  const step = (key: string, state: string, errorCode: string | null = null) => ({ key, state, errorCode, done: null, total: null });
  const view = (errorCode: string | null, steps: object[]) =>
    runProgressView({ status: 'failed', progress: { steps, errorCode }, createdAt: new Date() });

  it.each([
    ['describe_datasets', 'llm_key_refused'],
    ['describe_datasets', 'llm_error'],
    ['profile_tables', 'no_tables_read'],
  ])('a failed %s with %s gives that code, never internal', (key, code) => {
    expect(view(null, [step(key, 'failed', code), step('verify_and_save', 'waiting')]).errorCode).toBe(code);
  });

  it('the stored code wins over that of a step', () => {
    expect(view('context_exceeds_model_window', [step('describe_datasets', 'failed', 'llm_error')]).errorCode).toBe('context_exceeds_model_window');
  });

  it('is internal when no table step failed', () => {
    expect(view(null, [step('verify_and_save', 'running')]).errorCode).toBe('internal');
  });
});

describe('what a person reads of a failed run (#1379)', () => {
  const fatal = (...lines: string[]) => ({ outcome: 'failed', validation: { fatal: lines, warnings: [] } });

  it('does not repeat the stored text of an error without a code, in the message or the report', () => {
    const shown = shownFailure({ errorMessage: 'connect ECONNREFUSED db.example.com:5432', report: fatal('connect ECONNREFUSED db.example.com:5432', 'Our own line') }, 'internal');
    expect(shown).toEqual({ errorMessage: INTERNAL_FAILURE, report: fatal(INTERNAL_FAILURE, 'Our own line') });
  });

  it.each(['model_invalid', 'llm_key_refused', 'no_tables_read', null])('keeps our own sentence of %s', (code) => {
    const row = { errorMessage: 'A sentence of ours', report: fatal('A sentence of ours') };
    expect(shownFailure(row, code)).toEqual(row);
  });

  it('leaves a run without a message as it is', () => {
    expect(shownFailure({ errorMessage: null }, 'internal')).toEqual({ errorMessage: null, report: null });
  });
});
