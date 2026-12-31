/**
 * BF.7 (#1234): data gaps through the real HTTP application on a real
 * PostgreSQL: what is recorded for a refusal, an observed attribute and a
 * partial answer, that every other use of the usage tables gives the same with
 * and without `missing` rows, the list and its file, the rebuild, and the time
 * on a business model of 3,000 concepts. Neo4j is the inert stub. No model call.
 *
 * Opt-in: runs only when ANSWER_USAGE_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_*. It creates its own
 * users, models and ontologies and deletes them.
 *   ANSWER_USAGE_IT_DATABASE=appdb POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js 'data-gaps\.pg'
 */
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import { resolve } from 'path';
import { Logger } from '@nestjs/common';
import request from 'supertest';
import { answerMetadata, baseSql } from '../src/data-agent/usage/__tests__/usage.fixture';
import { deleteAnswerUsageBefore, saveAnswerUsage } from '../src/data-agent/usage/answer-usage.store';
import type { AnswerUsage, MissingElement } from '../src/data-agent/usage/usage.types';
import { deleteRestRows } from '../src/ontologies/deletion/deletion-rows';
import { buildLargeBusinessOntology } from './fixtures/large-business-ontology';
import { bootRealApp, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { layerRows } from './helpers/business-concept-reads.fake';
import { watchDataGaps, type DataGapsRead } from './helpers/slow-data-gaps';

const database = process.env.ANSWER_USAGE_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const DAY = 24 * 60 * 60 * 1000;
const run = randomUUID().slice(0, 8);
const MARKERS = { question: 'zzquestion', sql: 'zzsqlalias', value: 'zzvalue', definition: 'zzdefinition', title: 'zztitle', person: 'Zzlucía', email: 'zzemail' };

const CONCEPTS = [
  {
    name: 'Supplier', type: 'EntityType', description: 'A company we buy from.', identify_by: ['code'],
    annotations: { 'knecta:domain': 'Buying' },
    relationships: [
      { name: 'code', roles: [{ concept: 'String' }], verbalizes: ['{Supplier} has {String}'] },
      { name: 'risk_level', roles: [{ concept: 'RiskLevel' }], verbalizes: ['{Supplier} has {RiskLevel}'] },
      { name: 'signs', roles: [{ concept: 'Contract' }], verbalizes: ['{Supplier} signs {Contract}'] },
    ],
  },
  { name: 'Contract', type: 'EntityType', description: 'An agreement.', relationships: [] },
  { name: 'RiskLevel', type: 'ValueType', description: 'How likely it fails.', extends: ['String'], annotations: { 'knecta:display_name': 'Risk level' } },
];
const gap = (kind: string, name: string, over = {}) => ({ kind, name, displayName: name, definition: MARKERS.definition, ...over });
const refusal = (...names: string[]) => ({
  cannotAnswer: { reason: 'no_data_yet', message: MARKERS.value, missing: [MARKERS.value], concepts: names.map((name) => ({ name, displayName: name, definition: MARKERS.definition })) },
});

describeIfDb('Data gaps on PostgreSQL (integration, #1234)', () => {
  jest.setTimeout(120_000);

  let real: RealApp;
  let prisma: any;
  const appLog: string[] = [];
  const tokens: Record<string, string> = {};
  const users: Record<string, string> = {};
  const ontologies: string[] = [];
  const connectionId = randomUUID();
  const semanticModelId = randomUUID();
  const benchmarkId = randomUUID();

  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name], { strict: false });
  const http = () => request(real.app.getHttpServer());
  const get = (path: string, query: Record<string, unknown> = {}, as = 'viewer') => http().get(`/api/ontologies/${path}`).query(query).set('Authorization', `Bearer ${tokens[as]}`);
  const data = async (path: string, query: Record<string, unknown> = {}, as = 'viewer') => {
    const res = await get(path, query, as);
    expect({ status: res.status, body: res.status === 200 ? '' : res.text }).toEqual({ status: 200, body: '' });
    return res.body.data;
  };
  const gaps = (id: string, query: Record<string, unknown> = {}) => data(`${id}/data-gaps`, query);
  const settings = async (dataAgent: Record<string, unknown>) => {
    await http().patch('/api/system-settings').set('Authorization', `Bearer ${tokens.admin}`).send({ dataAgent }).expect(200);
  };

  async function newOntology(name: string, concepts: unknown[] = CONCEPTS, modelId = semanticModelId): Promise<string> {
    const id = randomUUID();
    ontologies.push(id);
    await prisma.ontology.create({ data: { id, name: `bf7-${name}-${run}`, semanticModelId: modelId, status: 'ready', grants: { create: { subject: 'everyone', level: 'use' } } } });
    if (concepts.length > 0) {
      const res = await http()
        .post(`/api/ontologies/${id}/business/import`)
        .set('Authorization', `Bearer ${tokens.admin}`)
        .send({ mode: 'replace', ontology: { version: '0.3.0.dev0', name: 'Buying', concepts } });
      expect({ status: res.status, text: res.status === 200 ? '' : res.text }).toEqual({ status: 200, text: '' });
    }
    return id;
  }
  const mapSupplier = async (id: string) => {
    const res = await http()
      .put(`/api/ontologies/${id}/business/concepts/Supplier/mapping`)
      .set('Authorization', `Bearer ${tokens.admin}`)
      .send({ object_mappings: [{ expression: 'suppliers.code' }], link_mappings: [{ relationship: 'code', object_mapping: { expression: 'suppliers.code' } }] });
    expect({ status: res.status, text: res.status === 200 ? '' : res.text }).toEqual({ status: 200, text: '' });
  };

  /** An ended answer as the API stores it. */
  async function ask(ontologyId: string, metadata: unknown, { owner = 'lucia', at = new Date(Date.now() - DAY), benchmark = false } = {}) {
    const chat = await prisma.dataChat.create({ data: { name: MARKERS.title, ontologyId, ownerId: users[owner], ...(benchmark ? { benchmarkId } : {}) } });
    await prisma.dataChatMessage.create({ data: { chatId: chat.id, role: 'user', content: `Which suppliers ${MARKERS.question}?`, createdAt: at } });
    const message = await prisma.dataChatMessage.create({ data: { chatId: chat.id, role: 'assistant', content: MARKERS.value, status: 'complete', metadata, createdAt: at } });
    return { messageId: message.id, chatId: chat.id, ontologyId, ownerId: users[owner], status: 'complete', metadata, answeredAt: at, benchmarkId: benchmark ? benchmarkId : null };
  }
  const recorder = () => provider('../src/data-agent/usage/answer-usage.recorder', 'AnswerUsageRecorder');
  const answered = async (...args: Parameters<typeof ask>) => {
    const answer = await ask(...args);
    await recorder().record(answer);
    return answer;
  };
  const rowsOf = async (messageId: string) =>
    (await prisma.dataAgentAnswerUsageElement.findMany({ where: { usage: { messageId }, role: 'missing' } })).map((e: any) => `${e.kind} ${e.name}`).sort();
  /** A data answer, its SQL and values with markers. */
  const answer = (extra: Record<string, unknown> = {}) => ({
    toolCalls: [{ phase: 'executor', name: 'query_database', args: { sql: 'SELECT code FROM suppliers' }, result: MARKERS.value }],
    evidence: { v: 1, source: 'parsed_sql', queries: [{ sql: `SELECT code AS ${MARKERS.sql} FROM suppliers WHERE code = '${MARKERS.value}'` }], metrics: [], datasets: [{ name: 'suppliers' }], joins: [], filters: [], columns: ['suppliers.code'] },
    ...extra,
  });

  beforeAll(async () => {
    const env = {
      POSTGRES_HOST: process.env.POSTGRES_HOST || '127.0.0.1',
      POSTGRES_PORT: process.env.POSTGRES_PORT || '5432',
      POSTGRES_USER: process.env.POSTGRES_USER || 'postgres',
      POSTGRES_PASSWORD: process.env.POSTGRES_PASSWORD || 'postgres',
    };
    useEnvironment(database!, env);
    process.env.DATABASE_URL = `postgresql://${encodeURIComponent(env.POSTGRES_USER)}:${encodeURIComponent(env.POSTGRES_PASSWORD)}@${env.POSTGRES_HOST}:${env.POSTGRES_PORT}/${database}`;
    execFileSync(process.execPath, ['scripts/prisma-env.js', 'db', 'seed'], { cwd: resolve(__dirname, '..'), env: { ...process.env, INITIAL_ADMIN_EMAIL: '' }, stdio: 'pipe' });
    real = await bootRealApp();
    const keep = (...args: unknown[]) => void appLog.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    Logger.overrideLogger({ log: keep, warn: keep, error: keep, debug: keep, verbose: keep });
    prisma = provider('../src/prisma/prisma.service', 'PrismaService');
    const auth = provider('../src/auth/auth.service', 'AuthService');
    const signUp = async (key: string, displayName: string, role: string | null) => {
      const found = role ? await prisma.role.findUnique({ where: { name: role } }) : null;
      const user = await prisma.user.create({
        data: { email: `${MARKERS.email}-${key}-${run}@example.test`, displayName, ...(found ? { userRoles: { create: { roleId: found.id } } } : {}) },
        include: { userRoles: { include: { role: true } } },
      });
      users[key] = user.id;
      tokens[key] = (await auth.generateTokens(user)).accessToken;
    };
    await signUp('admin', 'Sofía Morales', 'admin');
    await signUp('viewer', 'Mateo Rojas', 'viewer');
    await signUp('nobody', 'Diego Cruz', null);
    await signUp('lucia', `${MARKERS.person} Herrera`, null);
    await signUp('valentina', 'Valentina Cruz', null);

    await prisma.dataConnection.create({ data: { id: connectionId, name: `bf7-${run}`, dbType: 'postgresql', host: 'localhost', port: 5432 } });
    const field = { name: 'code', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'code' }] } };
    const model = { semantic_model: [{ name: 'buying', datasets: [{ name: 'suppliers', source: 'shop.public.suppliers', primary_key: ['code'], fields: [field] }] }] };
    await prisma.semanticModel.create({
      data: { id: semanticModelId, name: `bf7-${run}`, connectionId, databaseName: 'shop', status: 'ready', model, sources: { create: { key: 'main', connectionId, databaseName: 'shop', position: 0 } } },
    });
    await prisma.benchmark.create({ data: { id: benchmarkId, name: `bf7-${run}`, suiteKey: 'bf7', suiteVersion: '1', config: {} } });
    await settings({ diagnostics: { enabled: true }, usage: { enabled: true } });
  });

  beforeEach(async () => {
    const limited = provider('../src/data-agent/usage/data-gaps.controller', 'DataGapsController');
    await limited.listLimiter.reset();
    await limited.exportLimiter.reset();
  });

  afterAll(async () => {
    if (prisma) {
      await settings({ diagnostics: { enabled: true }, usage: { enabled: true } });
      await prisma.ontology.deleteMany({ where: { id: { in: ontologies } } });
      await prisma.auditEvent.deleteMany({ where: { actorUserId: { in: Object.values(users) } } });
      await prisma.benchmark.deleteMany({ where: { id: benchmarkId } });
      await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
      await prisma.semanticModel.deleteMany({ where: { id: semanticModelId } });
      await prisma.dataConnection.deleteMany({ where: { id: connectionId } });
    }
    await real?.close();
  });

  it('records what a refusal, an observed attribute and a partial answer missed, the same each time', async () => {
    const id = await newOntology('record');
    const refused = await answered(id, refusal('Supplier', 'Supplier.risk_level', 'RiskLevel', 'the moon'));
    const observed = await answered(id, answer({ dataGaps: [gap('attribute', 'Supplier.risk_level'), gap('concept', 'Gone')] }));
    const partial = await answered(id, answer({ dataGaps: [gap('concept', 'Contract')], partialGaps: [gap('relationship', 'Supplier.signs', { leftOut: 'filter' })] }));
    const trial = await answered(id, refusal('Supplier'), { benchmark: true });
    const expected = [['attribute Supplier.risk_level', 'concept Supplier'], ['attribute Supplier.risk_level'], ['concept Contract', 'relationship Supplier.signs'], []];
    const stored = async () => Promise.all([refused, observed, partial, trial].map((a) => rowsOf(a.messageId)));
    expect(await stored()).toEqual(expected);
    for (const a of [refused, observed, partial]) await recorder().record(a);
    expect(await stored()).toEqual(expected);

    const reader = provider('../src/ontologies/business/business-items', 'BusinessItemsReader');
    const { byName } = await reader.itemsOf(id);
    const names = ['Supplier', 'Supplier.code', 'Supplier.risk_level', 'Supplier.signs', 'Contract', 'RiskLevel', 'Supplier.gone', 'Gone'];
    const alone = await reader.itemsNamed(id, names);
    expect(names.map((n) => alone.get(n))).toEqual(names.map((n) => byName.get(n)));
    expect(alone.get('RiskLevel')).toMatchObject({ kind: 'attribute', name: 'Supplier.risk_level' });
  });

  it('every other use of the usage tables gives the same with `missing` rows present', async () => {
    const id = await newOntology('readers');
    const pattern = { v: 1, metrics: [], adaptedMetrics: [], groupBy: ['suppliers.code'], filters: [], time: null, datasets: ['suppliers'], relationships: [] };
    const base: AnswerUsage = {
      mode: 'standard', tier: 'simple', outcome: 'answer', cannotAnswerReason: null, durationMs: 10, llmCalls: 2, tokensTotal: 50, evidenceSource: 'parsed_sql', statementCount: 1,
      sqlFingerprint: 'f'.repeat(64), pattern: pattern as never, patternKey: 'a'.repeat(64), patternStatus: 'complete', patternGaps: [], periodKind: null, verifiedQueryId: null,
      nearestVerifiedQueryId: null, nearestVerifiedScore: null, deriveVersion: 3,
      elements: [{ kind: 'dataset', name: 'suppliers', role: '' }, { kind: 'field', name: 'suppliers.code', role: 'group_by' }, { kind: 'concept', name: 'Contract', role: '' }],
    };
    const refusedUsage: AnswerUsage = { ...base, outcome: 'cannot_answer', cannotAnswerReason: 'no_data_yet', pattern: null, patternKey: null, patternStatus: 'none', sqlFingerprint: null, statementCount: 0, elements: [] };
    const answers = [];
    for (const owner of ['lucia', 'valentina', 'lucia']) answers.push({ ...(await ask(id, answer(), { owner })), usage: base });
    answers.push({ ...(await ask(id, refusal('Supplier'))), usage: refusedUsage });
    // One name both used and missed
    const missing: MissingElement[] = [{ kind: 'concept', name: 'Supplier', role: 'missing' }, { kind: 'concept', name: 'Contract', role: 'missing' }, { kind: 'relationship', name: 'Supplier.signs', role: 'missing' }];
    const save = async (add: MissingElement[]) => {
      for (const { ownerId, usage, ...ids } of answers) {
        const { messageId, chatId, ontologyId, answeredAt } = ids;
        expect(await saveAnswerUsage(prisma, { messageId, chatId, ontologyId, answeredAt, userId: ownerId }, { ...usage, ...(add.length ? { missing: add } : {}) })).toBe(true);
      }
    };
    const usageController = provider('../src/data-agent/usage/answer-usage.controller', 'AnswerUsageController');
    const period = { from: new Date(Date.now() - 5 * DAY).toISOString(), to: new Date().toISOString() };
    const everything = async () => {
      for (const limiter of ['summaryLimiter', 'patternsLimiter', 'elementsLimiter', 'exportLimiter']) await usageController[limiter].reset();
      const seen: Record<string, unknown> = {
        summary: await data(`${id}/answers/usage/summary`, period, 'admin'),
        patterns: await data(`${id}/answers/usage/patterns`, period, 'admin'),
        suggestions: await data(`${id}/answers/suggestions`, period, 'admin'),
        insights: await data(`${id}/answers/insights`, period, 'admin'),
        csv: (await get(`${id}/answers/usage/export`, period, 'admin')).text.split('\n').sort(),
        jsonl: (await get(`${id}/answers/usage/export`, { ...period, format: 'jsonl' }, 'admin')).text.split('\n').sort(),
      };
      for (const kind of ['dataset', 'field', 'metric', 'concept', 'relationship']) {
        for (const used of ['true', 'false']) seen[`${kind} ${used}`] = await data(`${id}/answers/usage/elements`, { ...period, kind, used }, 'admin');
      }
      return seen;
    };

    await save([]);
    const before = await everything();
    // The comparison is of something
    expect(before).toMatchObject({ summary: { answers: 4 }, patterns: { total: 1 }, suggestions: { total: 1 }, 'concept true': { total: 1, items: [{ name: 'Contract', answers: 3 }] } });
    expect((before['concept false'] as any).items.map((i: any) => i.name)).toContain('Supplier');
    await save(missing);
    expect(await prisma.dataAgentAnswerUsageElement.count({ where: { ontologyId: id, role: 'missing' } })).toBe(12);
    expect(await everything()).toEqual(before);

    // Retention and the deletion of the ontology take them with the rest
    const old = answers[0];
    await prisma.dataAgentAnswerUsage.updateMany({ where: { messageId: old.messageId }, data: { answeredAt: new Date(0) } });
    await deleteAnswerUsageBefore(prisma, new Date(1), 10);
    expect(await prisma.dataAgentAnswerUsageElement.count({ where: { ontologyId: id, role: 'missing' } })).toBe(9);
    await deleteRestRows(prisma, id, { beforeBatch: async () => undefined, onProgress: () => undefined });
    expect(await prisma.dataAgentAnswerUsageElement.count({ where: { ontologyId: id } })).toBe(0);
  });

  it('lists the items without data: those asked for first, the rest last, with the totals of the ontology', async () => {
    const id = await newOntology('list');
    await answered(id, refusal('Supplier', 'Supplier.risk_level'), { at: new Date(Date.now() - 3 * DAY) });
    await answered(id, answer({ dataGaps: [gap('attribute', 'Supplier.risk_level')] }), { owner: 'valentina', at: new Date(Date.now() - 2 * DAY) });
    await answered(id, refusal('Contract'), { at: new Date(Date.now() - DAY) });
    await answered(id, refusal('Contract'), { at: new Date(Date.now() - 40 * DAY) });
    await answered(id, refusal('Contract'), { benchmark: true });

    const list = await gaps(id);
    const seen = (l: any) => l.items.map((i: any) => [i.name, i.questions, i.people]);
    expect(seen(list)).toEqual([['Supplier.risk_level', 2, 2], ['Contract', 1, 1], ['Supplier', 1, 1], ['Supplier.code', 0, 0], ['Supplier.signs', 0, 0]]);
    expect(list).toMatchObject({ total: 5, page: 1, pageSize: 25, totalPages: 1, summary: { withoutData: 5, allItems: 5, questions: 3, people: 2 }, domains: ['Buying', 'Unassigned'], countsRecorded: true, countsReason: null });
    expect(list.items[0]).toMatchObject({ kind: 'attribute', concept: 'Supplier', displayName: 'Supplier · Risk level', conceptDisplayName: 'Supplier', domain: 'Buying', lastAskedAt: expect.any(String) });
    expect(list.items[4]).toMatchObject({ kind: 'relationship', displayName: 'Supplier signs Contract', lastAskedAt: null });

    expect(seen(await gaps(id, { sort: 'lastAsked' })).map((i: any) => i[0]).slice(0, 3)).toEqual(['Contract', 'Supplier.risk_level', 'Supplier']);
    expect(seen(await gaps(id, { sort: 'name' })).map((i: any) => i[0])[0]).toBe('Contract');
    const filtered = await gaps(id, { kind: 'concept', domain: 'Unassigned' });
    expect(filtered).toMatchObject({ total: 1, items: [{ name: 'Contract' }], summary: list.summary, domains: list.domains });
    expect(await gaps(id, { page: 2, pageSize: 2 })).toMatchObject({ total: 5, totalPages: 3, items: [{ name: 'Supplier' }, { name: 'Supplier.code' }] });
    expect((await gaps(id, { from: new Date(Date.now() - 50 * DAY).toISOString() })).items.find((i: any) => i.name === 'Contract').questions).toBe(2);
  });

  it('an item leaves the list when data is mapped to it, with no write to what was recorded', async () => {
    const id = await newOntology('mapped');
    await answered(id, refusal('Supplier'));
    await answered(id, refusal('Contract'), { owner: 'valentina' });
    expect((await gaps(id)).items.map((i: any) => i.name)).toContain('Supplier');
    const recorded = () => prisma.dataAgentAnswerUsage.findMany({ where: { ontologyId: id }, include: { elements: true }, orderBy: { id: 'asc' } });
    const before = await recorded();
    await mapSupplier(id);
    const after = await gaps(id);
    expect(after.items.map((i: any) => i.name)).toEqual(['Contract', 'Supplier.risk_level', 'Supplier.signs']);
    // The question about what has data now is not counted any more
    expect(after.summary).toEqual({ withoutData: 3, allItems: 5, questions: 1, people: 1, olderAnswersNotCounted: false });
    expect(await recorded()).toEqual(before);
  });

  it('says why there are no counts, and lists the items all the same', async () => {
    const id = await newOntology('uncounted');
    const without = (countsReason: string) => ({ total: 5, countsRecorded: false, countsReason, summary: { withoutData: 5, allItems: 5, questions: null, people: null } });
    expect(await gaps(id)).toMatchObject(without('nothing_recorded'));
    const { messageId } = await answered(id, refusal('Supplier'));
    // A record from before gaps were recorded does not say that nobody asked
    await prisma.dataAgentAnswerUsage.update({ where: { messageId }, data: { deriveVersion: 2 } });
    expect(await gaps(id)).toMatchObject(without('nothing_recorded'));
    // It says so, for the period of the record only, and also beside counts
    const older = async (query = {}) => (await gaps(id, query)).summary.olderAnswersNotCounted;
    expect(await older()).toBe(true);
    expect(await older({ from: new Date(Date.now() - DAY / 2).toISOString() })).toBe(false);
    const counted = await answered(id, refusal('Contract'));
    expect(await gaps(id)).toMatchObject({ countsRecorded: true, summary: { olderAnswersNotCounted: true } });
    await prisma.dataAgentAnswerUsage.delete({ where: { messageId: counted.messageId } });
    await prisma.dataAgentAnswerUsage.update({ where: { messageId }, data: { deriveVersion: 3 } });
    expect(await older()).toBe(false);
    try {
      await settings({ usage: { enabled: false } });
      const off = await gaps(id);
      expect(off).toMatchObject(without('usage_off'));
      expect(off.items.every((i: any) => i.questions === null && i.people === null && i.lastAskedAt === null)).toBe(true);
      expect((await get(`${id}/data-gaps/export`)).text).toContain('Supplier,concept,Supplier,Buying,,,,Supplier');
    } finally {
      await settings({ usage: { enabled: true } });
    }
    expect(await gaps(id)).toMatchObject({ countsReason: null, items: [{ name: 'Supplier', questions: 1 }, {}, {}, {}, {}] });
    // Nothing of the business model yet
    expect(await gaps(await newOntology('empty', []))).toMatchObject({ total: 0, totalPages: expect.any(Number), items: [], domains: [], summary: { withoutData: 0, allItems: 0 } });
  });

  it('a rebuild records what older answers that still exist missed', async () => {
    const id = await newOntology('rebuild');
    const old = await answered(id, refusal('Supplier'));
    await prisma.dataAgentAnswerUsageElement.deleteMany({ where: { usage: { messageId: old.messageId } } });
    await prisma.dataAgentAnswerUsage.update({ where: { messageId: old.messageId }, data: { deriveVersion: 2 } });
    await http().post(`/api/ontologies/${id}/answers/usage/rebuild`).set('Authorization', `Bearer ${tokens.admin}`).expect(202);
    for (let i = 0; i < 100 && (await rowsOf(old.messageId)).length === 0; i++) await new Promise((done) => setTimeout(done, 100));
    expect(await rowsOf(old.messageId)).toEqual(['concept Supplier']);
    expect((await gaps(id)).items[0]).toMatchObject({ name: 'Supplier', questions: 1 });
  });

  it('a rebuild adds only what was missed to a record of version 2: its key stays, and a dismissed suggestion stays dismissed', async () => {
    const modelId = randomUUID();
    const dialects = (expression: string) => ({ expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } });
    const dataset = (name: string, columns: string[], dates: string[] = [], flag = true) => ({
      name, source: `shop.public.${name}`, primary_key: ['id'],
      fields: [...columns.map((c) => ({ name: c, ...dialects(c) })), ...dates.map((c) => ({ name: c, ...dialects(c), ...(flag ? { dimension: { is_time: true } } : {}) }))],
    });
    const join = (name: string, from: string, column: string, to: string) => ({ name, from, to, from_columns: [column], to_columns: ['id'] });
    const shop = (flag: boolean) => ({
      semantic_model: [{
        name: 'shop',
        datasets: [
          dataset('order_items', ['id', 'order_id', 'amount']),
          dataset('orders', ['id', 'customer_id', 'status'], ['order_date'], flag),
          dataset('customers', ['id', 'region']),
        ],
        relationships: [join('items_order', 'order_items', 'order_id', 'orders'), join('order_customer', 'orders', 'customer_id', 'customers')],
        metrics: [{ name: 'revenue', ...dialects('SUM(order_items.amount)') }],
      }],
    });
    await prisma.semanticModel.create({
      data: {
        id: modelId, name: `bf7-shop-${run}`, connectionId, databaseName: 'shop', status: 'ready', model: shop(true),
        sources: { create: { key: 'main', connectionId, databaseName: 'shop', position: 0 } },
      },
    });
    try {
      const id = await newOntology('version2', CONCEPTS, modelId);
      const metadata = answerMetadata(baseSql(), {
        // An answer that can be saved, so its question is suggested
        extra: { toolCalls: [{ phase: 'executor', name: 'query_database', args: { sql: baseSql() }, result: '' }], dataGaps: [gap('attribute', 'Supplier.risk_level')] },
      });
      const stored = [];
      for (const owner of ['lucia', 'valentina', 'lucia']) stored.push(await answered(id, metadata, { owner }));
      const suggested = async (path = '') => (await data(`${id}/answers/suggestions${path}`, {}, 'admin')).items.map((i: any) => i.patternKey);
      const records = async () => prisma.dataAgentAnswerUsage.findMany({ where: { ontologyId: id }, include: { elements: { select: { kind: true, name: true, role: true }, orderBy: [{ kind: 'asc' }, { name: 'asc' }, { role: 'asc' }] } }, orderBy: { messageId: 'asc' } });
      const rebuild = async () => {
        const auth = { Authorization: `Bearer ${tokens.admin}` };
        const { jobId } = (await http().post(`/api/ontologies/${id}/answers/usage/rebuild`).set(auth).expect(202)).body.data;
        for (let i = 0; i < 100; i++) {
          const { progress } = (await http().get(`/api/ontologies/${id}/answers/usage/rebuild/${jobId}`).set(auth).expect(200)).body.data;
          if (progress.status !== 'running') return progress;
          await new Promise((done) => setTimeout(done, 100));
        }
        throw new Error('the rebuild did not end');
      };

      const before = await records();
      const [key] = await suggested();
      expect(before.map((r: any) => [r.patternKey, r.patternStatus, r.deriveVersion])).toEqual(Array(3).fill([key, 'complete', 3]));
      expect(before[0].elements).toContainEqual({ kind: 'attribute', name: 'Supplier.risk_level', role: 'missing' });
      expect(before[0].elements).toContainEqual({ kind: 'field', name: 'orders.order_date', role: 'time' });
      await http().put(`/api/ontologies/${id}/answers/suggestions/${key}/dismissal`).set('Authorization', `Bearer ${tokens.admin}`).expect(204);

      // As version 2 left them; since then the time flag was removed from the semantic model
      await prisma.dataAgentAnswerUsageElement.deleteMany({ where: { ontologyId: id, role: 'missing' } });
      await prisma.dataAgentAnswerUsage.updateMany({ where: { ontologyId: id }, data: { deriveVersion: 2 } });
      await prisma.semanticModel.update({ where: { id: modelId }, data: { model: shop(false), modelVersion: { increment: 1 } } });
      expect(await rebuild()).toMatchObject({ status: 'completed', counts: { answersRead: 3, recordsWritten: 3, skipped: 0 } });
      expect(await records()).toEqual(before);
      expect(await suggested()).toEqual([]);
      expect(await suggested('/dismissed')).toEqual([key]);
      expect(await rebuild()).toMatchObject({ counts: { recordsWritten: 0, skipped: 3 } });

      // Older ones, and one made while the model could not be read, are derived in full: with this model the key is another
      const [first, second] = stored.map((a) => a.messageId);
      await prisma.dataAgentAnswerUsage.update({ where: { messageId: first }, data: { deriveVersion: 1 } });
      await prisma.dataAgentAnswerUsage.update({ where: { messageId: second }, data: { deriveVersion: 2, patternStatus: 'partial', patternGaps: ['time_fields_unknown'] } });
      expect(await rebuild()).toMatchObject({ counts: { recordsWritten: 2, skipped: 1 } });
      const keyOf = new Map((await records()).map((r: any) => [r.messageId, r.patternKey]));
      expect(keyOf.get(first)).not.toBe(key);
      expect(keyOf.get(second)).toBe(keyOf.get(first));
      expect(keyOf.get(stored[2].messageId)).toBe(key);
    } finally {
      await prisma.ontology.deleteMany({ where: { semanticModelId: modelId } });
      await prisma.semanticModel.deleteMany({ where: { id: modelId } });
    }
  });

  it('a Viewer can read it; no question, SQL, value, definition or person is in the answer, the file, the audit or the log', async () => {
    const id = await newOntology('private');
    await answered(id, answer({ dataGaps: [gap('attribute', 'Supplier.risk_level')] }));
    await answered(id, refusal('Supplier'));
    expect((await get(`${id}/data-gaps`, {}, 'nobody')).status).toBe(403);
    expect((await http().get(`/api/ontologies/${id}/data-gaps`)).status).toBe(401);
    expect((await get(`${randomUUID()}/data-gaps`)).status).toBe(404);
    const list = await gaps(id);
    const csv = await get(`${id}/data-gaps/export`, { domain: 'Buying' });
    expect(csv.headers).toMatchObject({ 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="data-gaps-ontology-${id}.csv"`, 'x-data-gaps-count': '4', 'x-data-gaps-truncated': 'false' });
    expect(csv.text).toContain('item,kind,concept,domain,questions,people,last_asked_at,name');
    const xlsx = await get(`${id}/data-gaps/export`, { format: 'xlsx' }).buffer(true).parse((res: any, done: any) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const sheet = require('xlsx').read(xlsx.body).Sheets['Data gaps'];
    expect(JSON.stringify(sheet)).toContain('Supplier · Risk level');

    // Text that is no domain of the business model is not audited
    await get(`${id}/data-gaps/export`, { domain: 'Zz typed', kind: 'concept' });

    const audits = await prisma.auditEvent.findMany({ where: { targetId: id, action: 'ontology.data_gaps_exported' } });
    expect(audits.map((a: any) => a.meta).sort((a: any, b: any) => a.format.localeCompare(b.format) || b.count - a.count)).toEqual([
      { ontologyId: id, format: 'csv', filters: { from: null, to: null, domain: 'Buying', kind: null }, sort: 'questions', count: 4, truncated: false },
      { ontologyId: id, format: 'csv', filters: { from: null, to: null, domain: 'unknown', kind: 'concept' }, sort: 'questions', count: 0, truncated: false },
      { ontologyId: id, format: 'xlsx', filters: { from: null, to: null, domain: null, kind: null }, sort: 'questions', count: 5, truncated: false },
    ]);
    const rows = await prisma.dataAgentAnswerUsage.findMany({ where: { ontologyId: id }, include: { elements: true } });
    const log = `${real.output.text}\n${appLog.join('\n')}`;
    expect(log).toContain(`Data gaps listed: ontology=${id}`);
    const secrets = [...Object.values(MARKERS), users.lucia];
    for (const [place, text] of Object.entries({ list: JSON.stringify(list), csv: csv.text, xlsx: JSON.stringify(sheet), audits: JSON.stringify(audits), log })) {
      expect({ place, found: secrets.filter((s) => text.includes(s)) }).toEqual({ place, found: [] });
    }
    // The record itself has the id of the person, never the rest
    expect(Object.values(MARKERS).filter((m) => JSON.stringify(rows).includes(m))).toEqual([]);
  });

  it('a business model of 3,000 concepts: read once per version, then from memory', async () => {
    const id = await newOntology('large', []);
    const { document, mappings } = buildLargeBusinessOntology();
    const rows = layerRows(id, document.concepts, mappings);
    const jsonNulls = (list: any[]) => list.map((row) => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null && v !== undefined)));
    await prisma.ontologyBusinessModel.create({ data: { ontologyId: id, name: 'Large', specVersion: '0.3.0.dev0', version: 1 } });
    await prisma.ontologyConcept.createMany({ data: jsonNulls(rows.concepts) });
    await prisma.ontologyConceptRelationship.createMany({ data: jsonNulls(rows.relationships) });
    await prisma.ontologyConceptMapping.createMany({ data: jsonNulls(rows.mappings) });
    const names = document.concepts.filter((c) => c.type === 'EntityType').map((c) => c.name);
    // 2,000 questions, each with five missing concepts
    await prisma.$executeRaw`
      WITH u AS (
        INSERT INTO data_agent_answer_usage (id, ontology_id, message_id, chat_id, user_id, answered_at, mode, outcome, statement_count, pattern_status, derive_version)
        SELECT gen_random_uuid(), ${id}::uuid, gen_random_uuid(), gen_random_uuid(), ${users.lucia}::uuid, now() - interval '1 day', 'standard', 'cannot_answer', 0, 'none', 3
        FROM generate_series(1, 2000) RETURNING id, answered_at
      ), n AS (SELECT id, answered_at, row_number() OVER () AS i FROM u)
      INSERT INTO data_agent_answer_usage_elements (id, usage_id, ontology_id, answered_at, kind, name, role)
      SELECT gen_random_uuid(), n.id, ${id}::uuid, n.answered_at, 'concept', (${names}::text[])[1 + ((n.i * 7 + k * 131) % ${names.length}::int)], 'missing' FROM n, generate_series(1, 5) k`;

    const reads = jest.spyOn(provider('../src/ontologies/business/business-ontology-read.service', 'BusinessOntologyReadService'), 'loadLayer');
    // Each read and its two list statements, in the order they ran, for a slow run (#1456)
    const statements = watchDataGaps(provider('../src/data-agent/usage/data-gaps.service', 'DataGapsListService').prisma);
    const inOrder: DataGapsRead[] = [];
    const timed = async () => {
      const started = performance.now();
      const list = await gaps(id);
      const ms = performance.now() - started;
      inOrder.push({ ms, ...statements.take() });
      return { ms, list };
    };
    let cold: Awaited<ReturnType<typeof timed>>;
    const warm: number[] = [];
    try {
      cold = await timed();
      for (let i = 0; i < 9; i++) warm.push((await timed()).ms);
    } finally {
      statements.restore();
    }
    expect(reads).toHaveBeenCalledTimes(1);
    reads.mockRestore();
    const median = warm.sort((a, b) => a - b)[4];
    const { summary } = cold.list;
    console.info(`data gaps, 3,000 concepts: first ${cold.ms.toFixed(0)} ms, then ${median.toFixed(0)} ms (median of 9); ${summary.withoutData} of ${summary.allItems} items without data, ${summary.questions} questions`);
    if (median >= 500) await statements.report(inOrder);
    const reader = provider('../src/ontologies/business/business-items', 'BusinessItemsReader');
    const { byName } = await reader.itemsOf(id);
    // Of every kind and a value type; read alone they are what the whole layer says
    const some = [...byName.keys()].filter((_n, i) => i % 37 === 0).concat('Gone', 'Gone.gone', document.concepts.find((c) => c.type === 'ValueType')?.name ?? 'Gone');
    const started = performance.now();
    const named = await reader.itemsNamed(id, some.slice(0, 5));
    console.info(`five names alone: ${(performance.now() - started).toFixed(0)} ms`);
    expect([...named.keys()]).toEqual(some.slice(0, 5));
    const alone = await reader.itemsNamed(id, some);
    expect(some.map((n) => alone.get(n))).toEqual(some.map((n) => byName.get(n)));
    expect(summary.withoutData).toBeGreaterThan(500);
    expect(cold.ms).toBeLessThan(5_000);
    expect(median).toBeLessThan(500);
  });
});
