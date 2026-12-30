/**
 * #1395 (MDL.9): a benchmark arm on a registered model runs on the model as it
 * was at the start. Real PostgreSQL, two API processes (each with its own
 * caches) and two model servers as stubs on 127.0.0.1: the first process keeps
 * the model, the second runs the trial after the model changed.
 *
 * Opt-in: MIGRATION_IT=1 or SEMANTIC_AUTHORING_IT=1.
 *   MIGRATION_IT=1 npx jest --config ./test/jest.config.js benchmark-registered-models -w 1
 */
import { HumanMessage } from '@langchain/core/messages';
import { Logger } from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import { z } from 'zod';
import { pricesOfModel, readArmModels, snapshotModel } from '../src/benchmarks/model-arms';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { pinnedAnswerModel } from '../src/data-agent/agent/answer-model';
import { LlmProviderService } from '../src/llm/llm-provider.service';
import { LlmService } from '../src/llm/llm.service';
import { ProviderNotAvailableException } from '../src/llm/provider-ref';
import { PrismaService } from '../src/prisma/prisma.service';
import { createFreshDatabase, dropDatabase, migrateDatabase, pgSettings } from './helpers/auth-pg.helper';
import { startModelServer, structuredReply, type ModelServerStub, type StubRequest } from './helpers/model-server.stub';

const describeIfDb = process.env.MIGRATION_IT === '1' || process.env.SEMANTIC_AUTHORING_IT === '1' ? describe : describe.skip;
const DB = 'knecta_1395_model_arms';
const REPLY = z.object({ ok: z.boolean() });
const KEY = 'k-secret-1395';
const HEADER = 'header-secret-1395';

describeIfDb('Benchmark arms on a registered model (PostgreSQL, #1395)', () => {
  jest.setTimeout(60_000);
  const environmentBefore = { url: process.env.DATABASE_URL, key: process.env.ENCRYPTION_KEY };
  let prisma: PrismaService;
  let first: LlmService;
  let second: LlmService;
  let servers: { main: ModelServerStub; other: ModelServerStub };
  let providerId: string;
  let modelId: string;

  const reply = (asked: StubRequest) => (asked.body.tools || asked.body.response_format ? structuredReply(asked, { ok: true }) : { text: 'Hello' });
  /** A process that has read nothing yet. */
  const newProcess = () => {
    // A key in the environment: a model that cannot run must never fall back to it
    const config = { get: (key: string) => ({ 'llm.openai.apiKey': 'sk-environment', 'llm.defaultProvider': 'openai' })[key] } as any;
    return new LlmService(config, new LlmProviderService(prisma, config));
  };
  const stored = (config: object) => encrypt(JSON.stringify(config), getEncryptionKey());
  const providerConfig = (over: object = {}) => ({
    baseUrl: servers.main.baseUrl,
    apiKey: KEY,
    headers: { 'X-Team': HEADER },
    structuredOutput: 'tool',
    sendsReasoningEffort: true,
    ...over,
  });
  const setProvider = (over: object) => prisma.llmProvider.update({ where: { id: providerId }, data: { encryptedConfig: stored(providerConfig(over)) } });

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    const { user, password, host, port } = pgSettings;
    process.env.DATABASE_URL = `postgresql://${user}:${password}@${host}:${port}/${DB}`;
    prisma = new PrismaService();
    servers = { main: await startModelServer(reply), other: await startModelServer(reply) };
  }, 240_000);

  afterAll(async () => {
    for (const server of Object.values(servers ?? {})) await server.close();
    await prisma?.$disconnect();
    await dropDatabase(DB);
    jest.restoreAllMocks();
    process.env.DATABASE_URL = environmentBefore.url;
    process.env.ENCRYPTION_KEY = environmentBefore.key;
  });

  beforeEach(async () => {
    await prisma.llmProvider.deleteMany();
    providerId = randomUUID();
    modelId = randomUUID();
    await prisma.llmProvider.create({
      data: { id: providerId, type: 'openai_compatible', name: 'Own server', enabled: true, encryptedConfig: stored(providerConfig()) },
    });
    // Also a second provider, on and the default: what another model or provider in its place would be
    const otherId = randomUUID();
    await prisma.llmProvider.create({
      data: { id: otherId, type: 'openai_compatible', name: 'Other', enabled: true, isDefault: true, encryptedConfig: stored({ baseUrl: servers.other.baseUrl }) },
    });
    await prisma.llmModel.create({ data: { providerId: otherId, model: 'other', name: 'Other', enabled: true, isDefault: true } });
    await prisma.llmModel.create({
      data: {
        id: modelId,
        providerId,
        model: 'llama-large',
        name: 'Large',
        enabled: true,
        contextWindow: 32_000,
        prices: { inputPerMTok: 1, outputPerMTok: 2 },
        steps: { sql: { model: 'llama-code', reasoningLevel: 'high' }, explainer: { temperature: 0.4 } },
      },
    });
    first = newProcess();
    second = newProcess();
    for (const server of Object.values(servers)) server.requests.length = 0;
  });

  /** What the start of a benchmark stores, read back as a trial reads it. */
  const start = async () => {
    const models = await readArmModels(first, [{ modelId }]);
    return JSON.parse(JSON.stringify({ models }));
  };
  const answerModel = (snapshot: unknown) => {
    const pinned = snapshotModel(snapshot, modelId)!;
    return pinnedAnswerModel(modelId, pinned, {}, undefined, pricesOfModel([], pinned));
  };
  /** One call of three steps, as `address model effort temperature way of a structured reply`. */
  const run = async (llm: LlmService, snapshot: unknown) => {
    const { ref, config } = answerModel(snapshot);
    const { models } = await llm.getPhaseModels(ref, config, { maxRetries: 0 });
    for (const server of Object.values(servers)) server.requests.length = 0;
    await models.router.withStructuredOutput(REPLY).invoke([new HumanMessage('Hello')]);
    for (const step of ['sql', 'explainer'] as const) await models[step].invoke([new HumanMessage('Hello')]);
    expect(servers.other.requests).toEqual([]);
    return servers.main.completions().map(({ body, headers }) => ({
      model: body.model,
      effort: body.reasoning_effort,
      temperature: body.temperature,
      structured: body.tools ? 'tool' : (body.response_format?.type ?? null),
      key: headers.authorization,
    }));
  };

  it('keeps the model without its key, address or headers', async () => {
    const snapshot = await start();
    expect(snapshot.models[modelId]).toMatchObject({
      provider: { id: providerId, type: 'openai_compatible', name: 'Own server' },
      model: 'llama-large',
      name: 'Large',
      steps: { sql: { model: 'llama-code', reasoningLevel: 'high' }, explainer: { temperature: 0.4 } },
      outputMode: 'tool',
      contextWindow: 32_000,
      prices: { inputPerMTok: 1, outputPerMTok: 2 },
    });
    const text = JSON.stringify(snapshot);
    for (const secret of [KEY, HEADER, 'X-Team', '127.0.0.1', String(servers.main.port)]) expect(text).not.toContain(secret);
  });

  it('changed, switched off or deleted after the start: the trials send the same requests, on another server too', async () => {
    const snapshot = await start();
    const before = await run(second, snapshot);
    expect(before.map(({ model, effort, temperature, structured }) => [model, effort, temperature, structured])).toEqual([
      ['llama-large', undefined, 0, 'tool'],
      ['llama-code', 'high', 0, null],
      ['llama-large', undefined, 0.4, null],
    ]);
    const prices = answerModel(snapshot).priceOverrides;

    await prisma.llmModel.update({
      where: { id: modelId },
      data: { model: 'llama-small', name: 'Small', steps: { sql: { model: 'llama-tiny' } }, prices: { inputPerMTok: 9, outputPerMTok: 9 }, contextWindow: 8_000 },
    });
    await setProvider({ structuredOutput: 'json_schema', sendsReasoningEffort: false });
    expect(await run(newProcess(), snapshot)).toEqual(before);

    await prisma.llmModel.update({ where: { id: modelId }, data: { enabled: false } });
    expect(await run(newProcess(), snapshot)).toEqual(before);

    await prisma.llmModel.delete({ where: { id: modelId } });
    expect(await run(newProcess(), snapshot)).toEqual(before);
    expect(answerModel(snapshot).priceOverrides).toEqual(prices);
  });

  it('a model that is off can start; an unknown one and one whose provider is off cannot', async () => {
    await prisma.llmModel.update({ where: { id: modelId }, data: { enabled: false } });
    expect(Object.keys((await start()).models)).toEqual([modelId]);
    await prisma.llmProvider.update({ where: { id: providerId }, data: { enabled: false } });
    await expect(start()).rejects.toMatchObject({ response: { code: 'PROVIDER_NOT_CONFIGURED', details: { modelId } } });
    await expect(readArmModels(first, [{ modelId: randomUUID() }])).rejects.toMatchObject({ response: { code: 'MODEL_NOT_FOUND' } });
  });

  it('a new key is used', async () => {
    const snapshot = await start();
    await setProvider({ apiKey: 'k-new' });
    expect((await run(second, snapshot)).map(({ key }) => key)).toEqual(Array(3).fill('Bearer k-new'));
  });

  it.each([
    ['switched off', () => prisma.llmProvider.update({ where: { id: providerId }, data: { enabled: false } })],
    ['deleted', () => prisma.llmProvider.delete({ where: { id: providerId } })],
    ['moved to another address', () => setProvider({ baseUrl: servers.other.baseUrl })],
  ] as [string, () => Promise<unknown>][])('a provider that was %s: refused, and no other one is asked', async (_name, change) => {
    const snapshot = await start();
    await change();
    const { ref, config } = answerModel(snapshot);
    await expect(second.getChatModel(ref, config)).rejects.toBeInstanceOf(ProviderNotAvailableException);
    await expect(second.getPhaseModels(ref, config)).rejects.toBeInstanceOf(ProviderNotAvailableException);
    for (const server of Object.values(servers)) expect(server.requests).toEqual([]);
  });
});
