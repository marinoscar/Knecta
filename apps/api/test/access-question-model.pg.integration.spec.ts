/**
 * #1393 (MDL.7): which model a question runs on, end to end on a real
 * PostgreSQL with two instances of the API. The models are registered ones of
 * two providers, each a stub server on 127.0.0.1 that counts its requests: an
 * answer shows which server it was, and a refusal that none was asked. The
 * ontology has business concepts only, so that no warehouse or graph is needed.
 * Opt-in: ACCESS_CONTROL_IT=1 (access-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import type { PersonActor } from '../src/access/access-actor';
import { PrismaService } from '../src/prisma/prisma.service';
import { createFreshDatabase, describeAccessPg, dropDatabase, migrateDatabase } from './helpers/access-pg.helper';
import { ApiClient, RealApp, bootRealApp, seedDatabase, useEnvironment } from './helpers/auth-pg.helper';
import { storedMcpAuth } from './helpers/mcp-test-utils';
import { startModelServer, structuredReply, type ModelServerStub, type StubRequest } from './helpers/model-server.stub';

const DB = 'knecta_question_model_1393';
const QUESTION = 'What is a Supplier?';
const REFUSED = { status: 403, code: 'MODEL_NOT_AVAILABLE' };
type Name = 'standard' | 'shared' | 'other' | 'hidden';
type Mode = 'standard' | 'deep_research';

describeAccessPg('The model of a question, on PostgreSQL (#1393)', () => {
  jest.setTimeout(60_000);
  const apps: RealApp[] = [];
  const apis: ApiClient[] = [];
  let prisma: PrismaService;
  let servers: Record<'main' | 'second', ModelServerStub>;
  let failing = false;
  let ana: PersonActor;
  let ben: PersonActor;
  let token: string;
  let adminToken: string;
  let ontologyId: string;
  let provider: Record<'main' | 'second', string>;
  let model: Record<Name, string>;

  const of = <T = any>(path: string, name: string, on = 0): T => apps[on].module.get(require(path)[name], { strict: false });

  const reply = (asked: StubRequest) => {
    if (failing) return { status: 401, body: { error: { message: 'refused' } } };
    const structured = asked.body.tool_choice?.function || asked.body.response_format;
    return structured ? structuredReply(asked, { kind: 'definition', needs: [{ phrase: 'Supplier', term: 'Supplier' }] }) : { text: 'A supplier sells goods.' };
  };

  beforeAll(async () => {
    servers = { main: await startModelServer(reply), second: await startModelServer(reply) };
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    // A key in the environment: nothing registered may ever fall back to it
    useEnvironment(DB, { OPENAI_API_KEY: 'sk-environment', ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined });
    for (let i = 0; i < 2; i++) {
      apps.push(await bootRealApp());
      apis.push(new ApiClient(apps[i].app));
    }
    prisma = apps[0].module.get(PrismaService);
    const addUser = async (name: string, role: string) => {
      const { id: roleId } = await prisma.role.findUniqueOrThrow({ where: { name: role } });
      const email = `${name}@example.com`;
      const { id } = await prisma.user.create({ data: { email, displayName: name, userRoles: { create: { roleId } } } });
      return { person: { id, roles: [role] }, token: apps[0].module.get(JwtService).sign({ sub: id, email, roles: [role] }) };
    };
    ({ person: ana, token } = await addUser('ana', 'contributor'));
    ({ person: ben } = await addUser('ben', 'contributor'));
    adminToken = (await addUser('admin', 'admin')).token;

    const made = await apis[0].send('post', '/api/ontologies', { token, body: { name: 'Purchasing' } });
    ontologyId = made.body.data.id;
    const concept = { name: 'Supplier', type: 'EntityType', description: 'A company we buy from.' };
    expect((await apis[0].send('post', `/api/ontologies/${ontologyId}/business/concepts`, { token, body: concept })).status).toBe(201);
  }, 240_000);

  afterAll(async () => {
    for (const app of apps) await app.close();
    for (const server of Object.values(servers ?? {})) await server.close();
    await dropDatabase(DB);
  });

  beforeEach(async () => {
    failing = false;
    await prisma.dataChat.deleteMany();
    await prisma.llmProvider.deleteMany();
    await prisma.userSettings.deleteMany();
    await prisma.auditEvent.deleteMany();
    provider = { main: randomUUID(), second: randomUUID() };
    model = { standard: randomUUID(), shared: randomUUID(), other: randomUUID(), hidden: randomUUID() };
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    const config = (baseUrl: string) => encrypt(JSON.stringify({ baseUrl, structuredOutput: 'tool' }), getEncryptionKey());
    const row = { type: 'openai_compatible', enabled: true };
    await prisma.llmProvider.create({ data: { ...row, id: provider.main, name: 'Main', isDefault: true, encryptedConfig: config(servers.main.baseUrl), createdAt: new Date(1000) } });
    await prisma.llmProvider.create({ data: { ...row, id: provider.second, name: 'Second', encryptedConfig: config(servers.second.baseUrl), createdAt: new Date(2000) } });
    await prisma.llmModel.createMany({
      data: (Object.keys(model) as Name[]).map((name, i) => ({
        id: model[name], name: `The ${name} model`, model: `provider-${name}`, position: i, enabled: true, isDefault: name === 'standard',
        providerId: name === 'standard' || name === 'shared' ? provider.main : provider.second, createdAt: new Date(1000 + i),
      })),
    });
    for (const name of ['shared', 'other'] as const) await grant(name);
    for (const app of apps) await forgetModels(app);
    for (const server of Object.values(servers)) server.requests.length = 0;
  });

  /** The settings of a provider are kept for up to 60 seconds; the rows above were written beside the services. */
  const forgetModels = async (app: RealApp) => {
    const { LlmProviderService } = require('../src/llm/llm-provider.service');
    app.module.get(LlmProviderService, { strict: false }).invalidateCache?.();
  };
  const grant = (name: Name) =>
    prisma.accessGrant.create({ data: { llmModelId: model[name], subject: 'user', userId: ana.id, level: 'use' } as any });
  const revoke = async (name: Name, on: number) => {
    const { id } = await prisma.accessGrant.findFirstOrThrow({ where: { llmModelId: model[name] } });
    expect((await apis[on].send('delete', `/api/llm/models/${model[name]}/access/${id}`, { token: adminToken })).status).toBe(204);
  };

  const call = async (method: 'get' | 'post' | 'patch' | 'put', path: string, body?: object, { on = 0, as = token } = {}) => {
    const res = await apis[on].send(method, `/api${path}`, { token: as, body });
    return { status: res.status, code: res.body?.code as string | undefined, data: res.body?.data, text: res.text };
  };
  const newChat = async (over: object = {}) => (await call('post', '/data-agent/chats', { name: 'Chat', ontologyId, ...over })).data.id as string;
  const send = (chatId: string, body: object = {}, options = {}) => call('post', `/data-agent/chats/${chatId}/messages`, { content: QUESTION, ...body }, options);
  const stream = async (chatId: string, messageId: string, on = 0) => {
    const { status, text } = await call('post', `/data-agent/chats/${chatId}/messages/${messageId}/stream`, undefined, { on });
    expect({ status, text: status === 200 ? '' : text }).toEqual({ status: 200, text: '' });
    const { metadata, ...message } = await prisma.dataChatMessage.findUniqueOrThrow({ where: { id: messageId } });
    return { ...message, metadata: metadata as any };
  };
  /** Asks and reads the answer to its end. */
  const ask = async (chatId: string, body: { modelId?: string; mode?: Mode; content?: string } = {}) => {
    const sent = await send(chatId, body);
    expect(sent.status).toBe(201);
    return { sent: sent.data.assistantMessage, answer: await stream(chatId, sent.data.assistantMessage.id) };
  };
  const setDefault = async (name: Name) => expect((await call('patch', '/user-settings', { defaultModelId: model[name] })).status).toBe(200);
  /** The models the servers were asked for, once each. */
  const asked = () => ({ main: used(servers.main), second: used(servers.second) });
  const used = (server: ModelServerStub) => [...new Set(server.completions().map(({ body }) => body.model))];
  const ranOn = (name: Name, by: 'Main' | 'Second' = name === 'standard' || name === 'shared' ? 'Main' : 'Second') => ({ id: model[name], name: `The ${name} model`, provider: by });
  const notice = (from: Name, to: Name) => ({ code: 'model_unavailable', from: `The ${from} model`, to: `The ${to} model` });
  const nothingRan = async () => {
    expect(asked()).toEqual({ main: [], second: [] });
    expect(await prisma.dataChatMessage.count()).toBe(0);
    expect(await prisma.llmTrace.count()).toBe(0);
  };

  describe.each(['standard', 'deep_research'] as const)('the order, %s', (mode) => {
    it('1. the model the question names; 2. the last one of the chat', async () => {
      await setDefault('shared');
      const chatId = await newChat();
      const first = await ask(chatId, { mode, modelId: model.other });
      expect(first.answer).toMatchObject({ status: 'complete', metadata: { answerModel: ranOn('other') } });
      expect(asked()).toEqual({ main: [], second: ['provider-other'] });
      const second = await ask(chatId, { mode });
      expect(second.answer.metadata.answerModel).toEqual(ranOn('other'));
      for (const { answer } of [first, second]) expect(answer.metadata).not.toHaveProperty('modelNotice');
      expect(asked().main).toEqual([]);
    });

    it('3. the default of the person; 4. the default of the platform', async () => {
      expect((await ask(await newChat(), { mode })).answer.metadata.answerModel).toEqual(ranOn('standard'));
      await setDefault('other');
      expect((await ask(await newChat(), { mode })).answer.metadata.answerModel).toEqual(ranOn('other'));
      expect(asked()).toEqual({ main: ['provider-standard'], second: ['provider-other'] });
    });
  });

  describe('a model that is lost', () => {
    it.each(['web', 'personal access token'])('named in the question, %s: refused like an unknown one; no message, no model call, no trace', async (by) => {
      const as = by === 'web' ? token : (await call('post', '/pat', { name: 'p', durationValue: 1, durationUnit: 'days' })).data.token;
      const chatId = await newChat();
      const before = await prisma.dataChat.findUniqueOrThrow({ where: { id: chatId } });
      const answers = [];
      for (const modelId of [model.hidden, randomUUID()]) {
        const { status, code, text } = await send(chatId, { modelId }, { as });
        expect({ status, code }).toEqual(REFUSED);
        answers.push(text.replace(modelId, '').replace(/"(timestamp|requestId|path)":"[^"]*",?/g, ''));
      }
      expect(answers[0]).toBe(answers[1]);
      expect((await send(chatId, { modelId: 'fast' }, { as })).status).toBe(400);
      expect(await prisma.dataChat.findUniqueOrThrow({ where: { id: chatId } })).toEqual(before);
      await nothingRan();
    });

    it('of the chat: skipped for the default of the person, with a notice in the chat, on the pending answer and in the answer', async () => {
      await setDefault('shared');
      const chatId = await newChat();
      await ask(chatId, { modelId: model.other });
      await revoke('other', 1);
      const chat = (await call('get', `/data-agent/chats/${chatId}`)).data;
      expect(chat).toMatchObject({ model: { id: model.shared, name: 'The shared model' }, modelNotice: notice('other', 'shared') });
      const { sent, answer } = await ask(chatId);
      expect(sent.metadata).toEqual({ modelNotice: notice('other', 'shared') });
      expect(answer.metadata).toMatchObject({ answerModel: ranOn('shared'), modelNotice: notice('other', 'shared') });
      // Said once: the next question goes on with the model that answered
      const next = await ask(chatId);
      expect(next.answer.metadata.answerModel).toEqual(ranOn('shared'));
      expect(next.answer.metadata).not.toHaveProperty('modelNotice');
      expect((await call('get', `/data-agent/chats/${chatId}`)).data).not.toHaveProperty('modelNotice');
    });

    it('of the person: skipped for the default of the platform; deleted, its name is kept', async () => {
      await setDefault('other');
      await prisma.llmModel.delete({ where: { id: model.other } });
      const { answer } = await ask(await newChat());
      expect(answer.metadata).toMatchObject({ answerModel: ranOn('standard'), modelNotice: notice('other', 'standard') });
    });

    it('deleted, of a chat: its name is kept, and the older answer still says what it ran on', async () => {
      const chatId = await newChat();
      const first = await ask(chatId, { modelId: model.other });
      await prisma.llmModel.delete({ where: { id: model.other } });
      const second = await ask(chatId);
      expect(second.answer.metadata).toMatchObject({ answerModel: ranOn('standard'), modelNotice: notice('other', 'standard') });
      const { messages } = (await call('get', `/data-agent/chats/${chatId}`)).data;
      expect(messages.find((m: any) => m.id === first.answer.id).metadata.answerModel).toEqual(ranOn('other'));
    });
  });

  describe('lost between the message and the stream, on the other server', () => {
    it.each([
      ['named in the question', 'access', { named: true }],
      ['named in the question', 'deleted', { named: true }],
      ['named in the question', 'off', { named: true }],
      ['of the chat', 'access', { chat: true }],
      ['of the person', 'access', { person: true }],
    ] as [string, 'access' | 'deleted' | 'off', { named?: boolean; chat?: boolean; person?: boolean }][])('%s (%s): the next in the order answers, with a notice', async (_name, how, was) => {
      const chatId = await newChat();
      if (was.chat) await ask(chatId, { modelId: model.other });
      if (was.person) await setDefault('other');
      for (const server of Object.values(servers)) server.requests.length = 0;
      const { data } = await send(chatId, was.named ? { modelId: model.other } : {});
      expect((await prisma.dataChatMessage.findUniqueOrThrow({ where: { id: data.assistantMessage.id } })).modelChoice).toEqual({ id: model.other, name: 'The other model' });

      if (how === 'access') await revoke('other', 0);
      else if (how === 'deleted') await prisma.llmModel.delete({ where: { id: model.other } });
      else await prisma.llmModel.update({ where: { id: model.other }, data: { enabled: false } });

      const answer = await stream(chatId, data.assistantMessage.id, 1);
      expect(answer.metadata).toMatchObject({ answerModel: ranOn('standard'), modelNotice: notice('other', 'standard') });
      expect(asked()).toEqual({ main: ['provider-standard'], second: [] });
      expect(await prisma.dataChat.findUniqueOrThrow({ where: { id: chatId } })).toMatchObject({ llmModelId: model.standard, lastModelName: 'The standard model' });
    });

    it('the default of the platform, changed meanwhile and not shared: the new default', async () => {
      const chatId = await newChat();
      const { data } = await send(chatId);
      const { makeDefault } = require('../src/llm/provider-models');
      await prisma.$transaction((tx) => makeDefault(tx, { id: model.other, providerId: provider.second }, ana.id));
      expect((await stream(chatId, data.assistantMessage.id, 1)).metadata).toMatchObject({ answerModel: ranOn('other'), modelNotice: notice('standard', 'other') });
      expect(asked()).toEqual({ main: [], second: ['provider-other'] });
    });
  });

  it('the stream takes no model: only the one stored with the message counts', async () => {
    const chatId = await newChat();
    const { data } = await send(chatId);
    const path = `/data-agent/chats/${chatId}/messages/${data.assistantMessage.id}/stream?modelId=${model.other}`;
    await call('post', path, { modelId: model.other, llmProvider: 'openai' });
    expect(asked()).toEqual({ main: ['provider-standard'], second: [] });
  });

  it('two questions of a chat on two models: each records its own, and the second reads the first', async () => {
    const chatId = await newChat();
    await ask(chatId, { modelId: model.shared, content: 'What is a Supplier of ours?' });
    await ask(chatId, { modelId: model.other });
    expect(asked()).toEqual({ main: ['provider-shared'], second: ['provider-other'] });
    expect(JSON.stringify(servers.second.completions()[0].body.messages)).toContain('What is a Supplier of ours?');

    const { messages, model: next } = (await call('get', `/data-agent/chats/${chatId}`)).data;
    expect(messages.filter((m: any) => m.role === 'assistant').map((m: any) => m.metadata.answerModel)).toEqual([ranOn('shared'), ranOn('other')]);
    expect(next).toEqual({ id: model.other, name: 'The other model' });
    expect(JSON.stringify(messages)).not.toContain('modelChoice');

    // A public link has the names, and no id. Links are off in a new installation, and only this test turns them on
    const links = async (enabled: boolean) =>
      expect((await call('patch', '/system-settings', { access: { publicChatLinks: { enabled } } }, { as: adminToken })).status).toBe(200);
    await links(true);
    try {
      const share = await call('post', `/data-agent/chats/${chatId}/share`, {});
      expect(share.status).toBe(201);
      const shared = await call('get', `/data-agent/share/${share.data.shareToken}`);
      expect(shared.data.messages.filter((m: any) => m.role === 'assistant').map((m: any) => m.metadata.answerModel)).toEqual([{ name: 'The shared model' }, { name: 'The other model' }]);
      for (const id of [...Object.values(model), ...Object.values(provider)]) expect(shared.text).not.toContain(id);
    } finally {
      await links(false);
    }
  });

  it('a provider that refuses: only its server is asked, whatever else is registered or in the environment', async () => {
    failing = true;
    for (const mode of ['standard', 'deep_research'] as const) await ask(await newChat(), { modelId: model.other, mode });
    expect(asked()).toEqual({ main: [], second: ['provider-other'] });
    failing = false;
    servers.second.requests.length = 0;
    await ask(await newChat());
    expect(asked()).toEqual({ main: ['provider-standard'], second: [] });
  });

  it('the checks before it: a lost ontology is 403 or 404, one that is switched off 409, whatever model is named; at the cap an unknown model is still 403', async () => {
    const chatId = await newChat();
    const wrong = { modelId: model.hidden };
    await prisma.ontology.update({ where: { id: ontologyId }, data: { dataAgentEnabled: false } });
    try {
      expect(await send(chatId, wrong)).toMatchObject({ status: 409, code: 'ONTOLOGY_NOT_AVAILABLE' });
    } finally {
      await prisma.ontology.update({ where: { id: ontologyId }, data: { dataAgentEnabled: true } });
    }
    expect((await send(randomUUID(), wrong)).status).toBe(404);
    await prisma.user.update({ where: { id: ana.id }, data: { dailyTokenCap: 1000 } });
    await prisma.aiUsageEvent.create({
      data: { userId: ana.id, usageDate: new Date(new Date().toISOString().slice(0, 10)), feature: 'data_agent', kind: 'chat', provider: 'x', model: 'x', inputTokens: 1000, totalTokens: 1000, countsTowardCap: true },
    });
    try {
      expect(await send(chatId, wrong)).toMatchObject(REFUSED);
      const { data } = await send(chatId);
      expect(await call('post', `/data-agent/chats/${chatId}/messages/${data.assistantMessage.id}/stream`)).toMatchObject({ status: 429, code: 'TOKEN_BUDGET_EXCEEDED' });
    } finally {
      await prisma.aiUsageEvent.deleteMany();
      await prisma.user.update({ where: { id: ana.id }, data: { dailyTokenCap: null } });
    }
    expect(asked()).toEqual({ main: [], second: [] });
  });

  describe('from before models could be chosen', () => {
    const oldChat = (llmProvider: string | null) =>
      prisma.dataChat.create({ data: { name: 'Old', ontologyId, ownerId: ana.id, llmProvider } }).then(({ id }) => id);

    it.each([
      ['no provider', () => null, 'standard'],
      ['the id of a provider, renamed since', () => provider.second, 'other'],
      ['a type, whose default provider counts', () => 'openai_compatible', 'standard'],
    ] as [string, () => string | null, Name][])('a chat with %s opens and goes on, without a notice', async (_name, ref, expected) => {
      await prisma.llmProvider.update({ where: { id: provider.second }, data: { name: 'Renamed' } });
      const chatId = await oldChat(ref());
      const opened = (await call('get', `/data-agent/chats/${chatId}`)).data;
      expect(opened).toMatchObject({ llmProvider: ref(), model: { id: model[expected] } });
      expect(opened).not.toHaveProperty('modelNotice');
      const { answer } = await ask(chatId);
      expect(answer.metadata.answerModel).toEqual(ranOn(expected, expected === 'other' ? ('Renamed' as any) : 'Main'));
      expect(answer.metadata).not.toHaveProperty('modelNotice');
    });

    it('a chat whose provider was deleted goes on with the default and says so', async () => {
      const chatId = await oldChat(provider.second);
      await prisma.dataChatMessage.create({ data: { chatId, role: 'assistant', content: 'x', status: 'complete', metadata: { answerModel: { id: null, name: 'An old model', provider: 'Second' } } } });
      await prisma.llmProvider.delete({ where: { id: provider.second } });
      const expected = { code: 'model_unavailable', from: 'An old model', to: 'The standard model' };
      expect((await call('get', `/data-agent/chats/${chatId}`)).data).toMatchObject({ model: { id: model.standard }, modelNotice: expected });
      expect((await ask(chatId)).answer.metadata.modelNotice).toEqual(expected);
    });

    it('a stored defaultProvider is read as its model, also when a server of the version before writes it later', async () => {
      await setDefault('shared');
      const { value } = await prisma.userSettings.findUniqueOrThrow({ where: { userId: ana.id } });
      await prisma.userSettings.update({ where: { userId: ana.id }, data: { value: { ...(value as object), defaultProvider: provider.second } } });
      expect((await call('get', '/user-settings')).data).toMatchObject({ defaultModelId: model.other });
      expect((await ask(await newChat())).answer.metadata.answerModel).toEqual(ranOn('other'));
      await setDefault('shared');
      expect((await ask(await newChat())).answer.metadata.answerModel).toEqual(ranOn('shared'));
    });

    it('an older client: llmProvider and defaultProvider are taken and change nothing', async () => {
      const chatId = await newChat({ llmProvider: 'anthropic' });
      expect((await call('patch', `/data-agent/chats/${chatId}`, { llmProvider: 'anthropic' })).status).toBe(200);
      const settings = (await call('get', '/user-settings')).data;
      expect((await call('put', '/user-settings', { theme: settings.theme, profile: settings.profile, defaultProvider: 'anthropic' })).status).toBe(200);
      expect((await call('patch', '/user-settings', { defaultProvider: 'anthropic' })).status).toBe(200);
      expect((await ask(chatId)).answer.metadata.answerModel).toEqual(ranOn('standard'));
      expect((await prisma.dataChat.findUniqueOrThrow({ where: { id: chatId } })).llmProvider).toBeNull();
    });

    it('a question that a server of the version before took is decided when its stream starts', async () => {
      const chatId = await oldChat(provider.second);
      const { id } = await prisma.dataChatMessage.create({ data: { chatId, role: 'user', content: QUESTION, status: 'complete' } }).then(() =>
        prisma.dataChatMessage.create({ data: { chatId, role: 'assistant', content: '', status: 'generating', metadata: {}, createdAt: new Date(Date.now() + 5) } }),
      );
      expect((await stream(chatId, id)).metadata.answerModel).toEqual(ranOn('other'));
    });
  });

  describe('the default of a person', () => {
    it('is refused when they cannot use it, whether or not it exists', async () => {
      for (const defaultModelId of [model.hidden, randomUUID()]) {
        expect(await call('patch', '/user-settings', { defaultModelId })).toMatchObject({ status: 400, code: 'MODEL_NOT_AVAILABLE' });
      }
      expect((await call('get', '/user-settings')).data.defaultModelId).toBeNull();
    });

    it('is taken away with null, and survives a model that is deleted', async () => {
      await setDefault('other');
      await prisma.llmModel.delete({ where: { id: model.other } });
      expect((await call('get', '/user-settings')).data.defaultModelId).toBeNull();
      expect((await call('patch', '/user-settings', { theme: 'dark' })).status).toBe(200);
      expect((await call('patch', '/user-settings', { defaultModelId: null })).status).toBe(200);
      expect((await ask(await newChat())).answer.metadata).not.toHaveProperty('modelNotice');
    });
  });

  describe('a default that is lost is reported once', () => {
    const saved = async () => {
      const { value, defaultModelId, defaultModelName, version } = await prisma.userSettings.findUniqueOrThrow({ where: { userId: ana.id } });
      return { value: value as any, defaultModelId, defaultModelName, version };
    };
    /** The notice of a question in a new chat, asked on one of the two servers. */
    const reported = async (on = 0, body = {}) => (await send(await newChat(), body, { on })).data.assistantMessage.metadata.modelNotice ?? null;
    const giveBack = () => grant('other');

    it('by a question, never by opening a chat; then silent on both servers, and again after it was back in use', async () => {
      await setDefault('other');
      const { version } = await saved();
      await revoke('other', 1);
      const opened = await newChat();
      for (const on of [0, 1]) expect((await call('get', `/data-agent/chats/${opened}`, undefined, { on })).data.modelNotice).toEqual(notice('other', 'standard'));
      expect(await reported(0)).toEqual(notice('other', 'standard'));
      expect(await saved()).toMatchObject({ defaultModelId: model.other, defaultModelName: null, version });
      for (const on of [1, 0]) expect(await reported(on)).toBeNull();
      expect((await call('get', `/data-agent/chats/${opened}`)).data).not.toHaveProperty('modelNotice');
      expect((await call('get', '/user-settings')).data.defaultModelId).toBe(model.other);

      await giveBack();
      expect((await ask(await newChat())).answer.metadata.answerModel).toEqual(ranOn('other'));
      expect(await saved()).toMatchObject({ defaultModelName: 'The other model', version });
      await revoke('other', 0);
      expect([await reported(1), await reported(1)]).toEqual([notice('other', 'standard'), null]);
    });

    it('a provider that is off for a while costs nobody their default', async () => {
      await setDefault('other');
      await prisma.llmProvider.update({ where: { id: provider.second }, data: { enabled: false } });
      expect([await reported(), await reported()]).toEqual([notice('other', 'standard'), null]);
      await prisma.llmProvider.update({ where: { id: provider.second }, data: { enabled: true } });
      const chat = (await call('get', `/data-agent/chats/${await newChat()}`)).data;
      expect(chat).toMatchObject({ model: { id: model.other } });
      expect(chat).not.toHaveProperty('modelNotice');
    });

    it('deleted, before or after it was reported: nothing is left', async () => {
      await setDefault('other');
      await revoke('other', 0);
      expect(await reported()).toEqual(notice('other', 'standard'));
      await prisma.llmModel.delete({ where: { id: model.other } });
      expect(await reported()).toBeNull();
      expect(await saved()).toMatchObject({ defaultModelId: null, defaultModelName: null });
      await setDefault('shared');
      await prisma.llmModel.delete({ where: { id: model.shared } });
      expect([await reported(), await reported(1)]).toEqual([notice('shared', 'standard'), null]);
      expect(await saved()).toMatchObject({ defaultModelId: null, defaultModelName: null });
    });

    it('lost between the question and its stream on the other server: that answer reported it', async () => {
      await setDefault('other');
      const chatId = await newChat();
      const { data } = await send(chatId);
      await revoke('other', 0);
      expect((await stream(chatId, data.assistantMessage.id, 1)).metadata.modelNotice).toEqual(notice('other', 'standard'));
      expect(await reported()).toBeNull();
    });

    it('questions at the same time on two servers: each has the notice or none, and then it is over', async () => {
      await setDefault('other');
      await revoke('other', 0);
      const all = await Promise.all([0, 1, 0, 1].map((on) => reported(on)));
      expect(all).toContainEqual(notice('other', 'standard'));
      for (const one of all) expect([null, notice('other', 'standard')]).toContainEqual(one);
      expect(await reported()).toBeNull();
    });

    it('a question that is refused reports nothing', async () => {
      await setDefault('other');
      await revoke('other', 0);
      expect(await send(await newChat(), { modelId: model.hidden })).toMatchObject(REFUSED);
      expect(await reported()).toEqual(notice('other', 'standard'));
    });

    it('an earlier defaultProvider: the same, and a server of the version before can write it again', async () => {
      const former = (value: object = {}) =>
        prisma.userSettings.upsert({
          where: { userId: ana.id },
          create: { userId: ana.id, value: { theme: 'dark', profile: { useProviderImage: true }, ...value, defaultProvider: provider.second } },
          update: { value: { theme: 'dark', profile: { useProviderImage: true }, defaultProvider: provider.second }, version: { increment: 1 } },
        });
      const lost = { code: 'model_unavailable', from: 'Second', to: 'The standard model' };
      const off = (enabled: boolean) => prisma.llmProvider.update({ where: { id: provider.second }, data: { enabled } });
      await former();
      await off(false);
      expect((await call('get', `/data-agent/chats/${await newChat()}`)).data.modelNotice).toEqual(lost);
      expect((await saved()).value.defaultProvider).toBe(provider.second);
      expect([await reported(1), await reported(0)]).toEqual([lost, null]);
      const after = await saved();
      expect(after).toMatchObject({ defaultModelId: model.other, defaultModelName: null, version: 1 });
      expect(after.value).toEqual({ theme: 'dark', profile: { useProviderImage: true } });

      await off(true);
      expect((await ask(await newChat())).answer.metadata.answerModel).toEqual(ranOn('other'));
      await former();
      await off(false);
      expect([await reported(), await reported(1)]).toEqual([lost, null]);

      await former();
      await prisma.llmProvider.delete({ where: { id: provider.second } });
      expect([await reported(), await reported(1)]).toEqual([{ ...lost, from: 'The earlier model' }, null]);
      expect(await saved()).toMatchObject({ defaultModelId: null, defaultModelName: null });
    });
  });

  describe('whether a question would be answered', () => {
    /** What the box asks, on both servers, and what home tells an administrator. */
    const answering = async () => {
      for (const app of apps) await forgetModels(app);
      const lists = await Promise.all([0, 1].map((on) => call('get', '/llm/models', undefined, { on })));
      const { attention } = (await call('get', '/home/summary', undefined, { as: adminToken })).data;
      const [here, there] = lists.map(({ data }) => data);
      expect(there).toEqual(here);
      expect(attention.some(({ kind }: any) => kind === 'no_llm_provider')).toBe(!here.available);
      return here;
    };
    const former = (config: object | null, over: object = {}) => {
      const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
      const encryptedConfig = config ? encrypt(JSON.stringify(config), getEncryptionKey()) : 'unreadable';
      return prisma.llmProvider.create({ data: { type: 'openai', name: 'Former', enabled: true, isDefault: true, modelsUpgradePending: true, encryptedConfig, ...over } });
    };

    it('a model that may be used', async () => {
      expect(await answering()).toMatchObject({ available: true, models: { length: 3 } });
    });

    it('only the environment, with a key: yes, with no word of it', async () => {
      await prisma.llmProvider.deleteMany();
      expect(await answering()).toEqual({ models: [], available: true, defaultWebSearch: true });
      expect((await send(await newChat())).status).toBe(201);
    });

    it('a provider that waits for its upgrade: yes; one whose configuration cannot be read: no, though the environment has a key', async () => {
      await prisma.llmProvider.deleteMany();
      const { id } = await former({ apiKey: 'sk-x', model: 'x' });
      expect(await answering()).toEqual({ models: [], available: true, defaultWebSearch: true });
      await prisma.llmProvider.delete({ where: { id } });
      await former(null);
      expect(await answering()).toEqual({ models: [], available: false, defaultWebSearch: false });
    });

    it('is not stopped by a default that is gone, and reports nothing', async () => {
      await setDefault('other');
      await prisma.llmProvider.deleteMany();
      expect(await answering()).toEqual({ models: [], available: true, defaultWebSearch: true });
      expect((await prisma.userSettings.findUniqueOrThrow({ where: { userId: ana.id } })).defaultModelName).toBe('The other model');
    });
  });

  describe('MCP ask_question', () => {
    const tool = async (args: object, person = ana, on = 0) => {
      const auth = await storedMcpAuth(of('../src/auth/auth.service', 'AuthService', on), person.id);
      return of('../src/mcp/mcp-tools.service', 'McpToolsService', on).askQuestion({ ontologyId, question: QUESTION, ...args }, auth);
    };
    const refusal = async (args: object) => tool(args).then(() => null, (error: any) => ({ code: error.code, detail: error.detail }));

    it('takes a display name or an id, and says which model answered; without one, the default of the person', async () => {
      expect((await tool({ model: 'the OTHER model' })).result.structuredContent).toMatchObject({ model: 'The other model' });
      expect((await tool({ model: model.shared, mode: 'deep_research' })).result.structuredContent).toMatchObject({ model: 'The shared model' });
      await setDefault('other');
      const { structuredContent } = (await tool({})).result;
      expect(structuredContent).toMatchObject({ model: 'The other model' });
      expect(JSON.stringify(structuredContent)).not.toContain(model.other);
    });

    it('refuses one the person cannot use with the names of theirs, and stores nothing', async () => {
      await prisma.dataChat.deleteMany();
      for (const name of ['The hidden model', model.hidden, 'nothing like it']) {
        const refused = await refusal({ model: name });
        expect(refused).toMatchObject({ code: 'model_not_available', detail: expect.stringContaining('The standard model; The shared model; The other model') });
        expect(refused!.detail).not.toMatch(/hidden|nothing like it/);
      }
      expect(await prisma.dataChat.count()).toBe(0);
      await nothingRan();
    });

    it('a name at two providers is ambiguous until the provider is named', async () => {
      await prisma.llmModel.update({ where: { id: model.other }, data: { name: 'The shared model' } });
      expect(await refusal({ model: 'The shared model' })).toMatchObject({
        code: 'model_ambiguous',
        detail: expect.stringContaining('The shared model (Main); The shared model (Second)'),
      });
      await nothingRan();
      await tool({ model: 'The shared model (Second)' });
      expect(asked()).toEqual({ main: [], second: ['provider-other'] });
    });

    it('says that another model answered when the default of the person is gone', async () => {
      await setDefault('other');
      await revoke('other', 1);
      expect((await tool({})).result.structuredContent).toMatchObject({ model: 'The standard model', modelNotice: { from: 'The other model', to: 'The standard model' } });
      // Said once, whoever asks next: MCP on the other server, or the web
      expect((await tool({}, ana, 1)).result.structuredContent).not.toHaveProperty('modelNotice');
      expect((await ask(await newChat())).answer.metadata).not.toHaveProperty('modelNotice');
    });
  });

  it('Answers and diagnostics show both names, and the filter takes either', async () => {
    const { answer } = await ask(await newChat(), { modelId: model.other });
    await ask(await newChat());
    const list = async (filter: string) => (await call('get', `/ontologies/${ontologyId}/answers?model=${encodeURIComponent(filter)}`, undefined, { as: adminToken })).data.items;
    for (const filter of ['The other model', 'provider-other']) {
      expect(await list(filter)).toEqual([expect.objectContaining({ messageId: answer.id, modelName: 'The other model', model: 'provider-other' })]);
    }
    expect(await list('The hidden model')).toEqual([]);
    const csv = await call('get', `/ontologies/${ontologyId}/answers/export?format=csv&model=provider-other`, undefined, { as: adminToken });
    expect(csv.text).toContain('The other model,provider-other');
    const one = await call('get', `/ontologies/${ontologyId}/answers/${answer.id}`, undefined, { as: adminToken });
    expect(one.data.message.metadata.answerModel.name).toBe('The other model');
    expect(one.text).not.toContain('modelChoice');
    const bundle = await call('get', `/ontologies/${ontologyId}/diagnostics/${answer.id}?format=json&level=shareable`, undefined, { as: adminToken });
    expect(bundle.text).toMatch(/"answerModel":\s*\{\s*"name":\s*"The other model",\s*"provider":\s*"Second"/);
  });

  it('nothing of it is in an audit row or a log: no display name, provider name or question', async () => {
    await ask(await newChat(), { modelId: model.other });
    await send(await newChat(), { modelId: model.hidden });
    const rows = JSON.stringify(await prisma.auditEvent.findMany());
    for (const text of ['The other model', 'provider-other', QUESTION]) expect(rows).not.toContain(text);
    for (const { output } of apps) for (const text of ['The other model', 'provider-other', QUESTION]) expect(output.text).not.toContain(text);
  });

  describe('what the web chat relies on (MDL.8)', () => {
    const listed = async () => (await call('get', '/llm/models')).data.models.map(({ name }: any) => name);

    it('the list is in the order to show: the older provider first, then the order of its models', async () => {
      expect(await listed()).toEqual(['The standard model', 'The shared model', 'The other model']);
      await prisma.llmModel.update({ where: { id: model.shared }, data: { position: -1 } });
      expect(await listed()).toEqual(['The shared model', 'The standard model', 'The other model']);
    });

    it('the finished message of the stream has the model that answered, which the next question of the chat runs on, also after a fallback', async () => {
      const chatId = await newChat();
      const { data } = await send(chatId, { modelId: model.other });
      await revoke('other', 1);
      const { text } = await call('post', `/data-agent/chats/${chatId}/messages/${data.assistantMessage.id}/stream`);
      const events = [...text.matchAll(/^data: (\{.*\})$/gm)].map(([, json]) => JSON.parse(json));
      const done = events.find(({ type }) => type === 'message_complete');
      expect(done.metadata).toMatchObject({ answerModel: ranOn('standard'), modelNotice: notice('other', 'standard') });
      const chat = (await call('get', `/data-agent/chats/${chatId}`)).data;
      expect(chat.model.id).toBe(done.metadata.answerModel.id);
      expect(chat).not.toHaveProperty('modelNotice');
    });

    it('a refused question can be sent again without a model: the chat holds that one only', async () => {
      const chatId = await newChat();
      expect(await send(chatId, { modelId: model.hidden })).toMatchObject(REFUSED);
      expect((await send(chatId)).status).toBe(201);
      expect((await call('get', `/data-agent/chats/${chatId}`)).data.messages.map((m: any) => m.role)).toEqual(['user', 'assistant']);
    });

    it('defaultModelId with If-Match: written with the version read, 409 with an older one', async () => {
      const { version } = (await call('get', '/user-settings')).data;
      const patch = (defaultModelId: string | null) =>
        apis[0].send('patch', '/api/user-settings', { token, body: { defaultModelId }, headers: { 'If-Match': String(version) } });
      expect((await patch(model.other)).body.data).toMatchObject({ defaultModelId: model.other, version: version + 1 });
      expect((await patch(null)).status).toBe(409);
      expect((await call('get', '/user-settings')).data.defaultModelId).toBe(model.other);
    });

    it('no model is on, but a provider is: an empty list and no model of the chat', async () => {
      await prisma.llmModel.updateMany({ data: { enabled: false, isDefault: false } });
      expect(await listed()).toEqual([]);
      const chatId = await newChat();
      expect((await call('get', `/data-agent/chats/${chatId}`)).data).toMatchObject({ model: null });
      expect((await send(chatId)).status).toBe(201);
    });
  });

  it('another person is not helped by the model of someone else', async () => {
    const usable = await of('../src/llm/model-access.service', 'ModelAccessService').usableModels(ben);
    expect(usable.map((m: any) => m.id)).toEqual([model.standard]);
  });
});
