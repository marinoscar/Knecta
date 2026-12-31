/**
 * #1390 (MDL.4): the registered models and the one default, on a real
 * PostgreSQL, with two processes of the API that write at the same time.
 * The provider is faked at `fetch`, so what a test sends is read back.
 *
 * Opt-in: runs with MIGRATION_IT=1, or with SEMANTIC_AUTHORING_IT=1. The
 * connection comes from the AUTH_E2E_PG_* variables; the user needs CREATEDB.
 *
 *   MIGRATION_IT=1 npx jest --config ./test/jest.config.js llm-models-api -w 1
 */
import { Logger } from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import type { Client } from 'pg';
import { resolveLlmSettings } from '../src/common/schemas/settings.schema';
import { AccessService } from '../src/access/access.service';
import { LlmModelsService } from '../src/llm/llm-models.service';
import { ModelAccessService } from '../src/llm/model-access.service';
import { LlmProviderService } from '../src/llm/llm-provider.service';
import { LlmService } from '../src/llm/llm.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { json, responseObject } from './helpers/openai-wire';
import { startModelServer, structuredReply } from './helpers/model-server.stub';
import { createFreshDatabase, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/auth-pg.helper';

const describeIfDb = process.env.MIGRATION_IT === '1' || process.env.SEMANTIC_AUTHORING_IT === '1' ? describe : describe.skip;

const DATABASE = 'k1390_models_api';
const KEY = 'sk-very-secret-key';
const passed = { status: 'passed' };

describeIfDb('Registered LLM models and the default (PostgreSQL, #1390)', () => {
  jest.setTimeout(180_000);

  const environmentBefore = { url: process.env.DATABASE_URL, key: process.env.ENCRYPTION_KEY };
  const logged: string[] = [];
  /** What the fake provider received, and which models refuse tools. */
  const sent: Array<{ url: string; body: any }> = [];
  const refuseTools = new Set<string>();
  let dataAgent: Record<string, unknown> = {};
  /** The stored `llm` block of the system settings. */
  let llmBlock: unknown;
  /** Runs once, while the fake provider answers. */
  let duringTest: (() => Promise<unknown>) | null = null;
  let db: Client;
  let a: ReturnType<typeof instance>;
  let b: ReturnType<typeof instance>;
  let userId: string;

  /** One process of the API. */
  function instance(environment: Record<string, string> = {}) {
    const { user, password, host, port } = pgSettings;
    process.env.DATABASE_URL = `postgresql://${user}:${password}@${host}:${port}/${DATABASE}`;
    const config = { get: (key: string) => ({ 'llm.maxRetries': 0, ...environment })[key] } as any;
    const prisma = new PrismaService();
    const providers = new LlmProviderService(prisma, config);
    const settings = { getSettings: async () => ({ agentConfigs: { dataAgent } }) } as any;
    const llm = new LlmService(config, providers, undefined, { getLlmSettings: async () => resolveLlmSettings(llmBlock) } as any);
    return { prisma, providers, llm, access: new ModelAccessService(prisma, new AccessService(prisma)), models: new LlmModelsService(prisma, providers, llm, settings, new AccessService(prisma)) };
  }

  const provider = (name: string, body: object = {}, on = a) =>
    on.providers.create({ type: 'openai', name, enabled: true, isDefault: false, config: { apiKey: KEY }, ...body } as any, userId);
  /** A model that passed its test and is on. */
  async function ready(providerId: string, model: string) {
    const created = await a.models.create(providerId, { model, name: `Name of ${model}`, test: true } as any, await person());
    return created.enabled ? created : a.models.update(providerId, created.id, { enabled: true }, userId);
  }
  async function person() {
    const id = randomUUID();
    await db.query('INSERT INTO users (id, email, updated_at) VALUES ($1, $2, now())', [id, `${id}@example.com`]);
    return id;
  }
  const code = (work: Promise<unknown>) => work.then(() => 'ok', (error) => error.response?.code ?? error.name);
  const audits = async (action?: string) =>
    (await db.query('SELECT action, target_id, meta FROM audit_events WHERE ($1::text IS NULL OR action = $1) ORDER BY created_at', [action ?? null])).rows;

  /** One statement, so one moment: an enabled model anywhere means one default, on, of the default provider, which is on. */
  async function broken(client: Client): Promise<string | null> {
    const { rows } = await client.query(`
      SELECT (SELECT count(*)::int FROM llm_models m JOIN llm_providers p ON p.id = m.provider_id WHERE m.enabled AND p.enabled) AS usable,
             (SELECT count(*)::int FROM llm_models WHERE is_default) AS defaults,
             (SELECT count(*)::int FROM llm_providers WHERE is_default) AS default_providers,
             (SELECT count(*)::int FROM llm_models m JOIN llm_providers p ON p.id = m.provider_id
               WHERE m.is_default AND m.enabled AND p.is_default AND p.enabled) AS good`);
    const { usable, defaults, default_providers, good } = rows[0];
    const expected = usable > 0 ? 1 : 0;
    return defaults === expected && good === expected && default_providers <= 1 ? null : JSON.stringify(rows[0]);
  }

  /** Starts the writes while the lock is held, so that all of them have begun before the first one decides. */
  async function together(...writes: Array<() => Promise<unknown>>): Promise<string[]> {
    const blocker = await openClient(DATABASE);
    try {
      await blocker.query('BEGIN; LOCK TABLE llm_providers IN SHARE ROW EXCLUSIVE MODE');
      const all = Promise.all(writes.map((write) => code(write())));
      await new Promise((resolve) => setTimeout(resolve, 400));
      await blocker.query('COMMIT');
      return await all;
    } finally {
      await blocker.end();
    }
  }

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init: any) => {
      const body = JSON.parse(init.body);
      sent.push({ url: String(url), body });
      const work = duringTest;
      duringTest = null;
      await work?.();
      const model = /deployments\/([^/]+)/.exec(String(url))?.[1] ?? body.model;
      // Provider type `openai` calls the Responses API (#1562); Azure OpenAI Chat Completions, unless switched on (#1563)
      const responses = String(url).endsWith('/responses');
      const structured = responses ? body.text?.format?.type === 'json_schema' : body.response_format;
      const text = structured ? '{"ok":true}' : body.tools && !refuseTools.has(model) ? null : body.tools ? 'no tools here' : 'hello';
      const call = { name: 'echo', arguments: '{"text":"hello"}' };
      const reply = responses
        ? responseObject('', {
            model,
            output:
              text === null
                ? [{ type: 'function_call', id: 'fc', call_id: 't', status: 'completed', ...call }]
                : [{ type: 'message', id: 'msg', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
          })
        : {
            id: 'c',
            object: 'chat.completion',
            created: 1,
            model,
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text, ...(text === null ? { tool_calls: [{ id: 't', type: 'function', function: call }] } : {}) } }],
          };
      return json(reply);
    });
    await createFreshDatabase(DATABASE);
    migrateDatabase(DATABASE);
    db = await openClient(DATABASE);
    a = instance();
    b = instance();
  });

  beforeEach(async () => {
    await db.query('DELETE FROM llm_providers; DELETE FROM audit_events');
    sent.length = 0;
    logged.length = 0;
    refuseTools.clear();
    dataAgent = {};
    llmBlock = undefined;
    duringTest = null;
    // The limit of tests is per person
    userId = await person();
  });

  afterEach(async () => {
    const text = [JSON.stringify(await audits()), ...logged].join('\n');
    expect(text).not.toMatch(/sk-very|example\.com|gpt-|model-[a-z]\b|Name of/);
  });

  afterAll(async () => {
    await a.prisma.$disconnect();
    await b.prisma.$disconnect();
    await db.end();
    await dropDatabase(DATABASE);
    jest.restoreAllMocks();
    process.env.DATABASE_URL = environmentBefore.url;
    process.env.ENCRYPTION_KEY = environmentBefore.key;
  });

  describe('one default, whatever happens at the same time', () => {
    it('two first models at once: one is the default, the other is off', async () => {
      const [one, two] = [await provider('One'), await provider('Two')];
      const token = async (id: string, model: string) => (await a.models.testUnsaved(id, { model }, userId)).testToken;
      const tokens = [await token(one.id, 'model-a'), await token(two.id, 'model-b')];

      expect(
        await together(
          () => a.models.create(one.id, { model: 'model-a', name: 'A', testToken: tokens[0] } as any, userId),
          () => b.models.create(two.id, { model: 'model-b', name: 'B', testToken: tokens[1] } as any, userId),
        ),
      ).toEqual(['ok', 'ok']);

      const { rows } = await db.query('SELECT enabled, is_default FROM llm_models ORDER BY is_default DESC');
      expect(rows).toEqual([{ enabled: true, is_default: true }, { enabled: false, is_default: false }]);
      expect(await broken(db)).toBeNull();
    });

    it('two providers with a first model at once', async () => {
      const body = (model: string) => ({ firstModel: { model, name: model } });
      expect(await together(() => provider('One', body('model-a')), () => provider('Two', body('model-b'), b))).toEqual(['ok', 'ok']);
      expect((await db.query('SELECT 1 FROM llm_models WHERE enabled')).rowCount).toBe(1);
      expect(await broken(db)).toBeNull();
    });

    it.each<[string, (other: any) => Promise<unknown>, string]>([
      ['switched off', (other) => b.models.update(other.providerId, other.id, { enabled: false }, userId), 'MODEL_NOT_TESTED'],
      ['deleted', (other) => b.models.remove(other.providerId, other.id, userId), 'NotFoundException'],
      ['left without its provider', (other) => b.providers.delete(other.providerId, userId), 'NotFoundException'],
      ['of a provider that is switched off', (other) => b.providers.update(other.providerId, { enabled: false }, userId), 'MODEL_NOT_TESTED'],
    ])('a model made the default while it is %s: the first write wins, the second is refused', async (_what, take, lost) => {
      for (const defaultFirst of [true, false]) {
        await db.query('DELETE FROM llm_providers');
        const [one, two] = [await provider(`One ${defaultFirst}`), await provider(`Two ${defaultFirst}`)];
        await ready(one.id, 'model-a');
        const other = await ready(two.id, 'model-b');
        const choose = () => a.models.setDefault(other.id, userId);
        const outcomes = await together(...(defaultFirst ? [choose, () => take(other)] : [() => take(other), choose]));

        // The lock queue decides which one came first
        expect([['ok', 'MODEL_IS_DEFAULT'].join(), ['ok', lost].join()]).toContain([...outcomes].sort((x) => (x === 'ok' ? -1 : 1)).join());
        expect(await broken(db)).toBeNull();
      }
    });

    it('holds at every moment while two processes write at random', async () => {
      const providers = [await provider('One'), await provider('Two'), await provider('Three')];
      const models: Array<Awaited<ReturnType<typeof ready>>> = [];
      for (const { id } of providers) for (const model of ['model-a', 'model-b']) models.push(await ready(id, model));

      let seed = 1390;
      const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
      const write = (on: typeof a) => {
        const model = models[pick(models.length)];
        const { id } = providers[pick(providers.length)];
        switch (pick(7)) {
          case 0:
          case 1:
            return on.models.setDefault(model.id, userId);
          case 2:
            return on.models.update(model.providerId, model.id, { enabled: false }, userId);
          case 3:
            return on.models.update(model.providerId, model.id, { enabled: true }, userId);
          case 4:
            return on.providers.update(id, { enabled: false }, userId);
          case 5:
            return on.providers.update(id, { enabled: true }, userId);
          default:
            return on.providers.update(id, { isDefault: true }, userId);
        }
      };

      const watcher = await openClient(DATABASE);
      let writing = true;
      let looks = 0;
      const seen = new Set<string>();
      const watching = (async () => {
        while (writing) {
          const problem = await broken(watcher);
          if (problem) seen.add(problem);
          looks++;
        }
      })();
      const outcomes: string[] = [];
      for (let round = 0; round < 40; round++) {
        outcomes.push(...(await Promise.all([a, b, a, b].map((on) => code(write(on))))));
      }
      writing = false;
      await watching;
      await watcher.end();

      expect([...seen]).toEqual([]);
      expect(looks).toBeGreaterThan(40);
      expect(new Set(outcomes)).toEqual(new Set(['ok', 'MODEL_IS_DEFAULT', 'MODEL_NOT_TESTED']));
    });
  });

  describe('the test decides', () => {
    it('sends the given model and steps, not those of the provider, with the Agent configuration below them', async () => {
      const { id } = await provider('One', { config: { apiKey: KEY, model: 'gpt-4o' } });
      await a.models.create(id, { model: 'gpt-4-turbo', name: 'T' } as any, userId);
      dataAgent = { openai: { model: 'gpt-4.1', phases: { router: { model: 'gpt-4.1-mini', temperature: 0.4 } } } };
      await a.models.testUnsaved(id, { model: 'gpt-4', steps: { research_scope: { model: 'gpt-4-turbo', temperature: 0.7 } } }, userId);

      expect(sent.map(({ body }) => [body.model, body.temperature])).toEqual([
        ['gpt-4', 0],
        ['gpt-4', 0.4],
        ['gpt-4-turbo', 0.7],
      ]);
      expect((await a.models.list(id)).map((m) => m.lastTestedAt)).toEqual([null, null]);
    });

    it.each([
      ['by default at its own address', undefined, (deployment: string) => [`https://azure.example.com/openai/deployments/${deployment}/chat/completions?api-version=2024-02-01`, expect.any(String)]],
      ['switched on at the v1 address (#1563)', { azureOpenaiResponsesApi: { enabled: true } }, (deployment: string) => ['https://azure.example.com/openai/v1/responses', deployment]],
    ])('sends an Azure OpenAI test to the deployment, also that of a step, %s', async (_name, stored, request) => {
      llmBlock = stored;
      const { id } = await provider('Azure', { type: 'azure_openai', config: { apiKey: KEY, endpoint: 'https://azure.example.com', deployment: 'prod', model: 'gpt-4o' } });
      await a.models.create(id, { model: 'small', name: 'S' } as any, userId);
      await a.models.testUnsaved(id, { model: 'other', steps: { router: { model: 'small' } } }, userId);
      expect(sent.map(({ url, body }) => [url, body.model])).toEqual(['other', 'small', 'other'].map(request));
    });

    it('a model that failed or was not tested cannot be switched on, nor chosen as the default', async () => {
      const { id } = await provider('One');
      await ready(id, 'model-a');
      refuseTools.add('model-b');
      const failed = await a.models.create(id, { model: 'model-b', name: 'B', test: true } as any, userId);
      const untested = await a.models.create(id, { model: 'model-c', name: 'C', testToken: 'nonsense' } as any, userId);

      // The connection works: that is no pass for a model
      expect(failed).toMatchObject({ enabled: false, lastTestResult: false, needsTest: true, lastTestChecks: { connection: passed, toolCalling: { status: 'failed' } } });
      expect(untested).toMatchObject({ enabled: false, lastTestResult: null, needsTest: true });
      for (const model of [failed, untested]) {
        expect(await code(a.models.update(id, model.id, { enabled: true }, userId))).toBe('MODEL_NOT_TESTED');
        expect(await code(a.models.setDefault(model.id, userId))).toBe('MODEL_NOT_TESTED');
      }
      await expect(a.models.update(id, failed.id, { name: 'Name of B', enabled: true, test: true }, userId)).rejects.toMatchObject({
        response: { code: 'MODEL_NOT_TESTED', details: { checks: { toolCalling: { status: 'failed' } } } },
      });
      expect((await a.models.list(id)).find((m) => m.id === failed.id)!.name).toBe('B');
      expect(await a.models.testUnsaved(id, { model: 'model-b' }, userId)).not.toHaveProperty('testToken');

      expect(await a.models.update(id, untested.id, { enabled: true, test: true }, userId)).toMatchObject({ enabled: true, isDefault: false, needsTest: false });
    });

    it('needs another test after new steps or a new configuration, and goes on working until then', async () => {
      const { id } = await provider('One');
      const model = await ready(id, 'model-a');
      await ready(id, 'model-b');
      const state = async () => (await b.models.list(id)).find((m) => m.id === model.id)!;
      const steps = { sql: { model: 'model-b', temperature: 0 } };

      expect(await a.models.update(id, model.id, { steps, contextWindow: 200_000, prices: { inputPerMTok: 1, outputPerMTok: 2 } }, userId)).toMatchObject({
        enabled: true, isDefault: true, needsTest: true, contextWindow: 200_000, prices: { inputPerMTok: 1, outputPerMTok: 2 },
      });
      // Text, order, window and price are no reason to test again
      await a.models.test(id, model.id, userId);
      expect(await a.models.update(id, model.id, { name: 'New', position: 9, contextWindow: null, prices: null }, userId)).toMatchObject({ needsTest: false, contextWindow: null, prices: null });

      await a.providers.update(id, { name: 'Renamed', config: { apiKey: KEY } }, userId);
      expect((await state()).needsTest).toBe(false);
      await a.providers.update(id, { config: { apiKey: 'sk-very-new' } }, userId);
      expect(await state()).toMatchObject({ needsTest: true, enabled: true, isDefault: true });

      // The passed test of the same steps comes along with them
      const { testToken } = await a.models.testUnsaved(id, { model: 'model-a' }, userId);
      const calls = sent.length;
      expect(await a.models.update(id, model.id, { steps: null, testToken }, userId)).toMatchObject({ needsTest: false, steps: null, lastTestResult: true });
      expect(sent).toHaveLength(calls);
      // The token was for these steps only
      expect(await a.models.update(id, model.id, { steps, testToken }, userId)).toMatchObject({ needsTest: true });
    });

    it('a configuration changed while the test runs is not tested by it', async () => {
      const { id } = await provider('One');
      duringTest = () => b.providers.update(id, { config: { apiKey: 'sk-very-other' } }, userId);
      expect(await a.models.create(id, { model: 'model-a', name: 'A', test: true } as any, userId)).toMatchObject({ enabled: false, lastTestResult: true, needsTest: true });
      const token = async () => (await a.models.testUnsaved(id, { model: 'model-b' }, userId)).testToken;
      duringTest = () => b.providers.update(id, { config: { apiKey: 'sk-very-new' } }, userId);
      expect(await a.models.create(id, { model: 'model-b', name: 'B', testToken: await token() } as any, userId)).toMatchObject({ enabled: false, needsTest: true });
    });

    it('an upgraded model that was never tested goes on working and stays the default', async () => {
      const { id } = await provider('One', { config: { apiKey: KEY, model: 'gpt-4o' } });
      const [upgraded] = await a.models.list(id);
      expect(upgraded).toMatchObject({ enabled: true, isDefault: true, needsTest: true });

      expect(await a.models.setDefault(upgraded.id, userId)).toMatchObject({ isDefault: true, needsTest: true });
      expect(await a.models.update(id, upgraded.id, { name: 'Kept', enabled: true }, userId)).toMatchObject({ enabled: true, isDefault: true });
      expect(await a.access.usableModels({ id: userId, roles: ['viewer'] })).toEqual([{ id: upgraded.id, name: 'Kept', description: null, provider: { id, name: 'One' }, isDefault: true, webSearch: true }]);
      expect((await b.models.create(id, { model: 'gpt-4.1', name: 'Second', test: true } as any, userId)).enabled).toBe(false);
      expect(await broken(db)).toBeNull();
    });

    it('ten tests per person per minute, of saved and unsaved models together', async () => {
      const { id } = await provider('One');
      const who = await person();
      const model = await a.models.create(id, { model: 'model-a', name: 'A' } as any, who);
      for (let i = 0; i < 5; i++) {
        await a.models.test(id, model.id, who);
        await a.models.testUnsaved(id, { model: 'model-b' }, who);
      }
      const calls = sent.length;
      for (const work of [
        () => a.models.test(id, model.id, who),
        () => a.models.testUnsaved(id, { model: 'model-b' }, who),
        () => a.models.create(id, { model: 'model-c', name: 'C', test: true } as any, who),
        () => a.models.update(id, model.id, { test: true }, who),
      ]) expect(await code(work())).toBe('RATE_LIMITED');
      expect(sent).toHaveLength(calls);
      expect(await code(a.models.test(id, model.id, userId))).toBe('ok');
    });
  });

  it('a question that names a provider without a model that is on is refused, while another model is the default', async () => {
    const one = await provider('One', { firstModel: { model: 'model-a', name: 'A' } });
    const two = await provider('Two', { type: 'anthropic', firstModel: { model: 'model-b', name: 'B' } });
    const refs = [two.id, 'anthropic'];
    const answers = (ref: string) => a.llm.resolveProviderModel(ref);
    const refused = async () => {
      for (const ref of refs) expect(await code(answers(ref))).toBe('PROVIDER_NOT_AVAILABLE');
    };
    // Added while there is a default: its model is off
    const [model] = await a.models.list(two.id);
    expect(model).toMatchObject({ enabled: false, needsTest: true });
    await refused();

    await db.query('UPDATE llm_models SET enabled = true WHERE id = $1', [model.id]);
    for (const ref of refs) expect(await answers(ref)).toMatchObject({ modelId: model.id, providerId: two.id });
    // Its last model switched off, then deleted
    await a.models.update(two.id, model.id, { enabled: false }, userId);
    await refused();
    await a.models.remove(two.id, model.id, userId);
    await refused();

    // Everything else that names the provider goes on using its config
    for (const ref of refs) {
      expect(await a.providers.resolveProvider(ref)).toMatchObject({ id: two.id });
      expect(await a.llm.resolveProviderType(ref)).toBe('anthropic');
      expect(await a.llm.getChatModel(ref, { model: 'model-x' })).toMatchObject({ model: 'model-x' });
    }
    // A provider of the environment is none of the database
    expect(await answers('databricks')).toBeNull();

    // One that waits for the upgrade answers as before
    await db.query('UPDATE llm_providers SET models_upgrade_pending = true WHERE id = $1', [two.id]);
    for (const ref of refs) expect(await answers(ref)).toBeNull();
    await db.query('UPDATE llm_providers SET models_upgrade_pending = false');
    // And so does an installation without any default
    await db.query('DELETE FROM llm_models WHERE provider_id = $1', [one.id]);
    for (const ref of refs) expect(await answers(ref)).toBeNull();
  });

  it('a type stands for every provider of it, an id for that one', async () => {
    const other = await provider('Other type', { type: 'anthropic', firstModel: { model: 'model-a', name: 'A' } });
    const [first] = await a.models.list(other.id);
    const empty = await provider('Oldest');
    const second = await provider('Second');
    const third = await provider('Third');
    const late = await ready(third.id, 'model-c');
    expect(await a.llm.resolveProviderModel('openai')).toMatchObject({ modelId: late.id, providerId: third.id });
    const early = await ready(second.id, 'model-b');
    expect(await a.llm.resolveProviderModel('openai')).toMatchObject({ modelId: early.id, providerId: second.id });
    expect(await a.llm.resolveProviderModel(third.id)).toMatchObject({ modelId: late.id });
    expect(await code(a.llm.resolveProviderModel(empty.id))).toBe('PROVIDER_NOT_AVAILABLE');
    await a.models.setDefault(late.id, userId);
    expect(await a.llm.resolveProviderModel('openai')).toMatchObject({ modelId: late.id });
    expect(await a.llm.resolveProviderModel('anthropic')).toMatchObject({ modelId: first.id });
  });

  it('every write through the routes empties the cache an answer reads its model from', async () => {
    const { id } = await provider('One');
    const model = await ready(id, 'model-a');
    const spare = await ready(id, 'model-b');
    let turn = 0;
    /** Reads the model into the cache, changes it behind the cache, and tells whether `write` made it be read again. */
    const seenAfter = async (write: () => Promise<unknown>) => {
      await a.llm.resolveModel(model.id);
      const steps = { sql: { temperature: ++turn / 100 } };
      await db.query('UPDATE llm_models SET steps = $2 WHERE id = $1', [model.id, steps]);
      await write();
      return JSON.stringify((await a.llm.resolveModel(model.id))?.steps) === JSON.stringify(steps);
    };
    expect(await seenAfter(async () => undefined)).toBe(false);
    expect(await seenAfter(() => a.models.testUnsaved(id, { model: 'model-a' }, userId))).toBe(false);
    const added = await a.models.create(id, { model: 'model-c', name: 'C' } as any, userId);
    for (const write of [
      () => a.models.create(id, { model: 'model-d', name: 'D' } as any, userId),
      () => a.models.update(id, spare.id, { name: 'New' }, userId),
      () => a.models.test(id, spare.id, userId),
      () => a.models.setDefault(spare.id, userId),
      () => a.models.remove(id, added.id, userId),
      () => a.providers.update(id, { name: 'Renamed' }, userId),
    ]) expect(await seenAfter(write)).toBe(true);
    // Switched off: gone at once for a new answer
    await a.models.update(id, model.id, { enabled: false }, userId);
    expect(await a.llm.resolveModel(model.id)).toBeNull();
  });

  it('keeps a name of 100 and a description of 200 characters', async () => {
    const { id } = await provider('One');
    const text = { name: 'n'.repeat(100), description: 'd'.repeat(200) };
    expect(await a.models.create(id, { model: 'model-a', ...text } as any, userId)).toMatchObject(text);
  });

  it('refuses a taken name, a step on an unknown model, and the deletion of a model that a step uses', async () => {
    const [one, two] = [await provider('One'), await provider('Two')];
    const first = await ready(one.id, 'model-a');
    await ready(two.id, 'model-z');
    const small = await a.models.create(one.id, { model: 'model-b', name: 'Small' } as any, userId);
    const steps = (model: string) => ({ steps: { sql: { model } } });

    expect(await code(a.models.create(one.id, { model: 'model-b', name: 'Again' } as any, userId))).toBe('MODEL_EXISTS');
    // Of the other provider
    expect(await code(a.models.create(one.id, { model: 'model-c', name: 'C', ...steps('model-z') } as any, userId))).toBe('STEP_MODEL_UNKNOWN');
    expect(await code(a.models.update(one.id, first.id, steps('model-z'), userId))).toBe('STEP_MODEL_UNKNOWN');
    expect(await code(a.models.update(one.id, first.id, { steps: { sql: { lookupModel: 'x' } } }, userId))).toBe('BadRequestException');
    expect(await code(a.models.update(two.id, first.id, { name: 'X' }, userId))).toBe('NotFoundException');

    // A test refuses the same, and calls nothing
    const calls = sent.length;
    await expect(a.models.testUnsaved(one.id, { model: 'model-c', ...steps('model-z') } as any, userId)).rejects.toMatchObject({
      status: 422, response: { code: 'STEP_MODEL_UNKNOWN', details: { steps: [{ step: 'sql', model: 'model-z' }] } },
    });
    expect(sent).toHaveLength(calls);

    await a.models.update(one.id, first.id, steps('model-b'), userId);
    await expect(a.models.remove(one.id, small.id, userId)).rejects.toMatchObject({
      response: { code: 'MODEL_USED_BY_STEPS', details: { models: [{ id: first.id, name: 'Name of model-a' }] } },
    });
    expect(await code(a.models.remove(one.id, first.id, userId))).toBe('MODEL_IS_DEFAULT');
    expect(await code(a.providers.delete(one.id, userId))).toBe('MODEL_IS_DEFAULT');

    // An unregistered name of the upgrade may stay on its row, in any step, and nowhere else
    await db.query(`UPDATE llm_models SET steps = '{"sql":{"model":"model-old"}}' WHERE id = $1`, [first.id]);
    expect(await code(a.models.update(one.id, first.id, { steps: { sql: { model: 'model-old' }, chart: { model: 'model-old' } } }, userId))).toBe('ok');
    expect(await code(a.models.testUnsaved(one.id, { model: 'model-a', steps: { router: { model: 'model-old' } } }, userId))).toBe('ok');
    for (const work of [
      () => a.models.update(one.id, small.id, steps('model-old'), userId),
      () => a.models.testUnsaved(one.id, { model: 'model-b', ...steps('model-old') } as any, userId),
    ]) {
      expect(await code(work())).toBe('STEP_MODEL_UNKNOWN');
    }
    expect(await code(a.models.remove(one.id, small.id, userId))).toBe('ok');
  });

  it('a step that starts to use a model while it is deleted: one of the two is refused', async () => {
    const { id } = await provider('One');
    const first = await ready(id, 'model-a');
    const small = await a.models.create(id, { model: 'model-b', name: 'Small' } as any, userId);
    const outcomes = await together(
      () => a.models.update(id, first.id, { steps: { sql: { model: 'model-b' } } }, userId),
      () => b.models.remove(id, small.id, userId),
    );
    expect(outcomes.filter((outcome) => outcome === 'ok')).toHaveLength(1);
    expect(['MODEL_USED_BY_STEPS', 'STEP_MODEL_UNKNOWN']).toContain(outcomes.find((outcome) => outcome !== 'ok'));
  });

  it('audits ids, field names and outcomes, and empties the caches with every write', async () => {
    const one = await provider('One');
    const first = await ready(one.id, 'model-a');
    const second = await ready(one.id, 'model-b');
    await a.models.update(one.id, second.id, { name: 'Other', steps: { sql: { temperature: 0 } } }, userId);
    await a.models.test(one.id, second.id, userId);
    await a.models.setDefault(second.id, userId);
    await a.models.update(one.id, first.id, { enabled: false }, userId);
    await a.models.remove(one.id, first.id, userId);

    const rows = await audits();
    const outcomes = { connection: 'passed', structuredOutput: 'passed', toolCalling: 'passed' };
    expect(rows.map((row) => row.action.replace('llm_model.', ''))).toEqual([
      'created', 'tested', 'default_changed', // the first, on at once
      'created', 'tested', 'enabled',
      'updated', 'tested', 'default_changed', 'disabled', 'deleted',
    ]);
    expect(rows[6]).toMatchObject({ target_id: second.id, meta: { providerId: one.id, fields: ['name', 'steps'] } });
    expect(rows[7].meta).toEqual({ providerId: one.id, ...outcomes });
    expect(rows[8].meta).toEqual({ providerId: one.id, previousModelId: first.id });

    const cleared = jest.spyOn(a.providers, 'invalidateCache');
    const { testToken } = await a.models.testUnsaved(one.id, { model: 'model-c' }, userId);
    expect(cleared).not.toHaveBeenCalled();
    const third = await a.models.create(one.id, { model: 'model-c', name: 'C', testToken } as any, userId);
    await a.models.test(one.id, third.id, userId);
    await a.models.update(one.id, third.id, { enabled: true }, userId);
    await a.models.setDefault(third.id, userId);
    await a.models.remove(one.id, second.id, userId);
    expect(cleared).toHaveBeenCalledTimes(5);
    cleared.mockRestore();
  });

  it('states facts per provider, and names a model of an own server in the one order (#1390)', async () => {
    const one = await provider('One');
    const model = await ready(one.id, 'model-a');
    expect(await a.llm.modelFacts('openai')).toEqual([]);
    const prices = { inputPerMTok: 1, outputPerMTok: 2 };
    await a.models.update(one.id, model.id, { contextWindow: 32_000, prices }, userId);
    const facts = [{ provider: 'openai', model: 'model-a', contextWindow: 32_000, prices }];
    for (const ref of [undefined, 'openai', one.id]) expect(await a.llm.modelFacts(ref)).toEqual(facts);
    expect(await a.llm.modelFacts('anthropic')).toEqual([]);
    expect(await a.llm.modelFactsOfAnswer(model.id)).toEqual(facts);
    expect(await a.llm.modelFactsOfAnswer(randomUUID())).toEqual([]);

    const server = await a.providers.create({ type: 'openai_compatible', name: 'Own', enabled: true, isDefault: false, config: { baseUrl: 'http://127.0.0.1:9/v1' } } as any, userId);
    for (const [name, position] of [['later', 2], ['first', 1]] as const) {
      await db.query(
        "INSERT INTO llm_models (id, provider_id, model, name, enabled, position, updated_at) VALUES (gen_random_uuid(), $1, $2, $2, true, $3, now())",
        [server.id, name, position],
      );
    }
    a.providers.invalidateCache();
    expect(await a.providers.getDecryptedConfig('openai_compatible')).toMatchObject({ model: 'first' });
  });

  it('an own server: a model test proposes the way to a structured reply that works, saved and unsaved (#1390)', async () => {
    const stub = await startModelServer(({ body }) => {
      // Only a forced tool call gives a structured reply
      if (body.response_format) return { status: 400 };
      if (body.tool_choice) return structuredReply({ body } as any, { ok: true });
      return body.tools ? { tool: { name: body.tools[0].function.name, args: { text: 'hello' } } } : { text: 'hello' };
    });
    try {
      const config = { baseUrl: stub.baseUrl, structuredOutput: 'json_schema' };
      const { id } = await a.providers.create({ type: 'openai_compatible', name: 'Own', enabled: true, isDefault: false, config } as any, userId);
      const bad = await a.models.testUnsaved(id, { model: 'local-model' }, userId);
      expect(bad).toMatchObject({ structuredOutputProposal: 'tool', checks: { connection: passed, structuredOutput: { status: 'failed' }, toolCalling: passed } });
      expect(bad.testToken).toBeFalsy();
      expect(new Set(stub.completions().map(({ body }) => body.model))).toEqual(new Set(['local-model']));

      const off = await a.models.create(id, { model: 'local-model', name: 'Local' } as any, userId);
      expect(await a.models.test(id, off.id, userId)).toMatchObject({ structuredOutputProposal: 'tool' });
      expect(await code(a.models.update(id, off.id, { enabled: true }, userId))).not.toBe('ok');

      await a.providers.update(id, { config: { ...config, structuredOutput: 'tool' } } as any, userId);
      const good = await a.models.testUnsaved(id, { model: 'local-model' }, userId);
      expect(good).toMatchObject({ success: true, checks: { structuredOutput: passed } });
      expect(good).not.toHaveProperty('structuredOutputProposal');
      expect(good.testToken).toBeTruthy();
      await a.models.test(id, off.id, userId);
      expect(await a.models.update(id, off.id, { enabled: true }, userId)).toMatchObject({ enabled: true, isDefault: true, needsTest: false });
      expect(await broken(db)).toBeNull();
    } finally {
      await stub.close();
    }
  });
});
