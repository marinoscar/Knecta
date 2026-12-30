/**
 * QU.5 (#1056, epic #1051): the Questions API through the real HTTP application
 * on a real PostgreSQL: the switches and the permission, the counts of a small
 * seed computed by hand, benchmark chats on the real recording path, deleted
 * chats and the Answers history window, what never leaves the chat, the
 * download, and 50,000 records within the request budget. Neo4j is the inert
 * stub of the shared boot helper. No model call.
 *
 * Opt-in: runs only when ANSWER_USAGE_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It runs the database seed (roles and
 * permissions), creates its own users, models and ontologies and deletes them.
 *   ANSWER_USAGE_IT_DATABASE=appdb POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js 'answer-usage-api\.pg'
 */
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { Logger } from '@nestjs/common';
import { load } from 'js-yaml';
import request from 'supertest';
import { buildEvidence } from '../src/data-agent/agent/evidence/build-evidence';
import { saveAnswerUsage } from '../src/data-agent/usage/answer-usage.store';
import type { AnswerUsage, UsageElement, UsagePattern } from '../src/data-agent/usage/usage.types';
import { bootRealApp, useEnvironment, type RealApp } from './helpers/auth-pg.helper';

const database = process.env.ANSWER_USAGE_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const DAY = 24 * 60 * 60 * 1000;
const MODEL_FILE = join(__dirname, '../src/sample-data/adventure-works/semantic-model.yaml');
const run = randomUUID().slice(0, 8);

/** `days` before today, at midnight UTC. */
const daysAgo = (days: number) => new Date(Math.floor(Date.now() / DAY - days) * DAY);
const plus = (date: Date, ms: number) => new Date(date.getTime() + ms);

describeIfDb('Questions API on PostgreSQL (integration, #1056)', () => {
  jest.setTimeout(60_000);

  let real: RealApp;
  /** Every line of the application logger, which a test module leaves silent otherwise. */
  const appLog: string[] = [];
  let prisma: any;
  let admin: string;
  let adminId: string;
  let viewer: string;
  let contributor: string;
  /** People who ask, by name. */
  const people: Record<string, string> = {};
  const emails: Record<string, string> = {};
  const users: string[] = [];
  const ontologies: string[] = [];
  const connectionId = randomUUID();
  const semanticModelId = randomUUID();
  const benchmarkId = randomUUID();
  const model = load(readFileSync(MODEL_FILE, 'utf8')) as any;

  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name]);
  const controller = () => provider('../src/data-agent/usage/answer-usage.controller', 'AnswerUsageController');
  const usageService = () => provider('../src/data-agent/usage/answer-usage.service', 'AnswerUsageService');

  const http = () => request(real.app.getHttpServer());
  const call = (ontologyId: string, path: string, query: Record<string, unknown> = {}, token = admin) =>
    http().get(`/api/ontologies/${ontologyId}/answers/usage/${path}`).query(query).set('Authorization', `Bearer ${token}`);
  const ok = async (ontologyId: string, path: string, query: Record<string, unknown> = {}) => {
    const res = await call(ontologyId, path, query);
    expect({ status: res.status, body: res.status === 200 ? '' : res.text }).toEqual({ status: 200, body: '' });
    return res.body.data;
  };
  const download = async (ontologyId: string, query: Record<string, unknown> = {}) => {
    const res = await call(ontologyId, 'export', query);
    expect(res.status).toBe(200);
    return res;
  };
  const jsonLines = (text: string) => text.split('\n').filter(Boolean).map((line) => JSON.parse(line));

  const settings = async (dataAgent: Record<string, unknown>) => {
    const res = await http().patch('/api/system-settings').set('Authorization', `Bearer ${admin}`).send({ dataAgent });
    expect(res.status).toBe(200);
  };

  async function newOntology(name: string): Promise<string> {
    const id = randomUUID();
    ontologies.push(id);
    await prisma.ontology.create({ data: { id, name: `qu5-${name}-${run}`, semanticModelId, status: 'ready' } });
    return id;
  }

  /** A chat with one question and its answer, both at `at`. */
  async function chatWith(ontologyId: string, at: Date, options: { question?: string; owner?: string; title?: string } = {}) {
    const chat = await prisma.dataChat.create({
      data: { name: options.title ?? 'qu5', ontologyId, ownerId: options.owner ?? people.lucia },
    });
    await prisma.dataChatMessage.create({ data: { chatId: chat.id, role: 'user', content: options.question ?? 'qu5 question', createdAt: at } });
    const message = await prisma.dataChatMessage.create({ data: { chatId: chat.id, role: 'assistant', content: 'x', status: 'complete', createdAt: at } });
    return { chatId: chat.id as string, messageId: message.id as string };
  }

  const patternOf = (over: Partial<UsagePattern> = {}): UsagePattern => ({
    v: 1,
    metrics: ['net_sales_revenue'],
    adaptedMetrics: [],
    groupBy: ['salesorderheader.onlineorderflag'],
    filters: [],
    time: null,
    datasets: ['salesorderdetail', 'salesorderheader'],
    relationships: [],
    ...over,
  });

  const usageOf = (over: Partial<AnswerUsage> = {}): AnswerUsage => ({
    mode: 'standard',
    tier: 'simple',
    outcome: 'answer',
    cannotAnswerReason: null,
    durationMs: null,
    llmCalls: null,
    tokensTotal: null,
    evidenceSource: 'parsed_sql',
    statementCount: 1,
    sqlFingerprint: null,
    pattern: patternOf(),
    patternKey: 'p1'.padEnd(64, '0'),
    patternStatus: 'complete',
    patternGaps: [],
    periodKind: null,
    verifiedQueryId: null,
    nearestVerifiedQueryId: null,
    nearestVerifiedScore: null,
    deriveVersion: 1,
    elements: [],
    ...over,
  });

  /** One stored answer and its usage record, written by the only writer of the usage tables. */
  async function record(
    ontologyId: string,
    at: Date,
    over: Partial<AnswerUsage> = {},
    options: { owner?: string; question?: string } = {},
  ) {
    const userId = options.owner ?? people.lucia;
    const ids = await chatWith(ontologyId, at, { owner: userId, question: options.question });
    await expect(saveAnswerUsage(prisma, { ontologyId, ...ids, userId, answeredAt: at }, usageOf(over))).resolves.toBe(true);
    return ids;
  }

  const rate = (ontologyId: string, ids: { chatId: string; messageId: string }, userId: string, rating: 'up' | 'down', comment?: string) =>
    prisma.dataAgentAnswerFeedback.create({ data: { ...ids, ontologyId, userId, rating, ...(comment ? { comment } : {}) } });

  beforeAll(async () => {
    const env = {
      POSTGRES_HOST: process.env.POSTGRES_HOST || '127.0.0.1',
      POSTGRES_PORT: process.env.POSTGRES_PORT || '5432',
      POSTGRES_USER: process.env.POSTGRES_USER || 'postgres',
      POSTGRES_PASSWORD: process.env.POSTGRES_PASSWORD || 'postgres',
    };
    useEnvironment(database!, env);
    process.env.DATABASE_URL =
      `postgresql://${encodeURIComponent(env.POSTGRES_USER)}:${encodeURIComponent(env.POSTGRES_PASSWORD)}` +
      `@${env.POSTGRES_HOST}:${env.POSTGRES_PORT}/${database}`;
    execFileSync(process.execPath, ['scripts/prisma-env.js', 'db', 'seed'], {
      cwd: resolve(__dirname, '..'),
      env: { ...process.env, INITIAL_ADMIN_EMAIL: '' },
      stdio: 'pipe',
    });
    real = await bootRealApp();
    const keep = (...args: unknown[]) => void appLog.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    Logger.overrideLogger({ log: keep, warn: keep, error: keep, debug: keep, verbose: keep });
    prisma = provider('../src/prisma/prisma.service', 'PrismaService');
    const auth = provider('../src/auth/auth.service', 'AuthService');

    const signUp = async (key: string, displayName: string, role: string | null) => {
      const found = role ? await prisma.role.findUnique({ where: { name: role } }) : null;
      const email = `qu5-zzemail-${key}-${run}@example.test`;
      const user = await prisma.user.create({
        data: { email, displayName, ...(found ? { userRoles: { create: { roleId: found.id } } } : {}) },
        include: { userRoles: { include: { role: true } } },
      });
      users.push(user.id);
      emails[key] = email;
      return { id: user.id as string, token: (await auth.generateTokens(user)).accessToken as string };
    };
    ({ id: adminId, token: admin } = await signUp('admin', 'Sofía Morales', 'admin'));
    viewer = (await signUp('viewer', 'Mateo Rojas', 'viewer')).token;
    contributor = (await signUp('contributor', 'Camila Ortega', 'contributor')).token;
    people.lucia = (await signUp('lucia', 'Lucía Herrera', null)).id;
    people.diego = (await signUp('diego', 'Diego Fernández', null)).id;
    people.valentina = (await signUp('valentina', 'Valentina Cruz', null)).id;

    await prisma.dataConnection.create({ data: { id: connectionId, name: `qu5-${run}`, dbType: 'postgresql', host: 'localhost', port: 5432 } });
    await prisma.semanticModel.create({
      data: {
        id: semanticModelId,
        name: `qu5-${run}`,
        connectionId,
        databaseName: 'adventureworks',
        status: 'ready',
        model,
        sources: { create: { key: 'main', connectionId, databaseName: 'adventureworks', position: 0 } },
      },
    });
    await prisma.benchmark.create({ data: { id: benchmarkId, name: `qu5-${run}`, suiteKey: 'qu5', suiteVersion: '1', config: {} } });
    await settings({ diagnostics: { enabled: true, retentionDays: 90 }, usage: { enabled: true } });
  });

  beforeEach(async () => {
    const limited = controller();
    for (const name of ['summaryLimiter', 'patternsLimiter', 'elementsLimiter', 'exportLimiter']) await limited[name].reset();
  });

  afterAll(async () => {
    if (prisma) {
      await settings({ diagnostics: { enabled: true, retentionDays: 90 }, usage: { enabled: true } });
      await prisma.ontology.deleteMany({ where: { id: { in: ontologies } } });
      await prisma.auditEvent.deleteMany({ where: { actorUserId: { in: users } } });
      await prisma.benchmark.deleteMany({ where: { id: benchmarkId } });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
      await prisma.semanticModel.deleteMany({ where: { id: semanticModelId } });
      await prisma.dataConnection.deleteMany({ where: { id: connectionId } });
    }
    await real?.close();
  });

  describe('who may read', () => {
    const paths: Array<[string, Record<string, unknown>]> = [['summary', {}], ['patterns', {}], ['elements', { kind: 'metric' }], ['export', {}]];
    const statuses = async (ontologyId: string, token = admin) => {
      const out: number[] = [];
      for (const [path, query] of paths) out.push((await call(ontologyId, path, query, token)).status);
      return out;
    };

    it('answers 404 on all four routes while either switch is off', async () => {
      const id = await newOntology('switch');
      expect(await statuses(id)).toEqual([200, 200, 200, 200]);
      try {
        await settings({ diagnostics: { enabled: false } });
        expect(await statuses(id)).toEqual([404, 404, 404, 404]);
        await settings({ diagnostics: { enabled: true }, usage: { enabled: false } });
        expect(await statuses(id)).toEqual([404, 404, 404, 404]);
      } finally {
        await settings({ diagnostics: { enabled: true }, usage: { enabled: true } });
      }
      expect(await statuses(id)).toEqual([200, 200, 200, 200]);
    });

    it('needs data_agent:diagnostics, and an ontology that exists', async () => {
      const id = await newOntology('permission');
      expect(await statuses(id, viewer)).toEqual([403, 403, 403, 403]);
      expect(await statuses(id, contributor)).toEqual([403, 403, 403, 403]);
      expect(await statuses(randomUUID())).toEqual([404, 404, 404, 404]);
      expect((await http().get(`/api/ontologies/${id}/answers/usage/summary`)).status).toBe(401);
    });
  });

  describe('counts of a seed computed by hand', () => {
    /** Ten days inside the default history window. */
    const from = daysAgo(20);
    const to = plus(from, 10 * DAY);
    const period = { from: from.toISOString(), to: to.toISOString() };
    const day = (n: number) => plus(from, n * DAY);
    const key = (n: number) => `p${n}`.padEnd(64, '0');
    let ontology: string;
    let other: string;
    let ids: Record<string, { chatId: string; messageId: string }>;

    const elements = (...list: Array<[UsageElement['kind'], string, string?]>): UsageElement[] =>
      list.map(([kind, name, role]) => ({ kind, name, role: (role ?? '') as UsageElement['role'] }));
    const header = 'salesorderheader';
    const detail = 'salesorderdetail';
    const relationship = 'salesorderdetail_to_salesorderheader';

    beforeAll(async () => {
      ontology = await newOntology('counts');
      other = await newOntology('counts-other');
      const gone = await prisma.user.create({ data: { email: `qu5-gone-${run}@example.test`, displayName: 'Javier Mendoza' } });
      users.push(gone.id);

      const p2 = patternOf({ metrics: ['average_order_value'], groupBy: [], datasets: ['product'] });
      const p3 = patternOf({ metrics: [], datasets: ['product'], sqlFingerprint: 'f'.repeat(64) });
      const partial = { pattern: p3, patternKey: key(3), patternStatus: 'partial' as const, sqlFingerprint: 'F4' };
      const threshold = 0.75;

      ids = {
        // Exactly at `from`: counted
        r1: await record(ontology, from, {
          tokensTotal: 100, llmCalls: 3, durationMs: 1000, nearestVerifiedScore: 0.9, periodKind: 'stated', sqlFingerprint: 'F1',
          elements: elements(
            ['dataset', detail], ['dataset', header], ['relationship', relationship], ['metric', 'net_sales_revenue', 'verbatim'],
            ['field', `${header}.onlineorderflag`, 'group_by'], ['field', `${header}.onlineorderflag`, 'filter'], ['field', `${header}.orderdate`, 'time'],
          ),
        }),
        r2: await record(ontology, day(1), {
          tokensTotal: 200, llmCalls: 5, durationMs: 3000, nearestVerifiedScore: threshold, periodKind: 'recency', sqlFingerprint: 'F1',
          elements: elements(['dataset', detail], ['metric', 'net_sales_revenue', 'verbatim'], ['field', `${header}.onlineorderflag`, 'group_by']),
        }, { owner: people.diego }),
        r3: await record(ontology, day(2), {
          llmCalls: 4, durationMs: 2000, nearestVerifiedScore: threshold - 0.0001, periodKind: 'none', sqlFingerprint: 'F2',
          elements: elements(['dataset', detail], ['metric', 'net_sales_revenue', 'adapted']),
        }),
        r4: await record(ontology, day(3), {
          tier: 'complex', tokensTotal: 500, llmCalls: 8, durationMs: 4000, verifiedQueryId: randomUUID(), nearestVerifiedScore: 0.95,
          periodKind: 'stated', sqlFingerprint: 'F3', pattern: p2, patternKey: key(2), elements: elements(['dataset', 'product']),
        }, { owner: gone.id }),
        r5: await record(ontology, day(4), {
          ...partial, tokensTotal: 50, llmCalls: 2, patternGaps: ['no_model_metric'], elements: elements(['dataset', 'product']),
        }, { owner: people.diego }),
        r6: await record(ontology, day(5), {
          ...partial, tokensTotal: 70, llmCalls: 2, durationMs: 500, periodKind: 'stated', patternGaps: ['unmapped_column', 'no_model_metric'],
          elements: elements(['dataset', 'product']),
        }, { owner: people.diego }),
        // An answer without a pattern, and one that could not be answered
        r7: await record(ontology, day(6), {
          tier: null, statementCount: 0, evidenceSource: null, pattern: null, patternKey: null, patternStatus: 'none', patternGaps: ['no_sql'],
        }),
        r8: await record(ontology, day(7), {
          tier: null, outcome: 'cannot_answer', cannotAnswerReason: 'no_matching_data', statementCount: 0, evidenceSource: null,
          pattern: null, patternKey: null, patternStatus: 'none', periodKind: 'stated',
        }),
      };
      // Outside the period: just before `from`, and exactly at `to`
      const outside = { sqlFingerprint: 'F9', tokensTotal: 1_000_000, elements: elements(['dataset', 'salesperson'], ['metric', 'discount_rate', 'verbatim']) };
      await record(ontology, plus(from, -1), { ...outside, pattern: p2, patternKey: key(2) });
      await record(ontology, to, outside);
      // Another ontology with the same key and elements
      await record(other, day(1), outside);

      await rate(ontology, ids.r1, people.lucia, 'up');
      await rate(ontology, ids.r2, people.diego, 'up');
      await rate(ontology, ids.r2, adminId, 'down');
      await prisma.user.delete({ where: { id: gone.id } });
    });

    it('summary', async () => {
      expect(await ok(ontology, 'summary', period)).toEqual({
        period,
        answers: 8,
        dataAnswers: 6,
        patterns: { complete: 4, partial: 2, none: 1, distinct: 3 },
        repeated: { answers: 5, patterns: 2 },
        gaps: [{ code: 'no_model_metric', answers: 2 }, { code: 'no_sql', answers: 1 }, { code: 'unmapped_column', answers: 1 }],
        nearVerified: { matched: 1, high: 1, medium: 1, low: 1, none: 2 },
        byTier: [
          { tier: 'simple', answers: 5, tokensTotal: 420, answersWithTokens: 4, llmCalls: 16, medianDurationMs: 1500 },
          { tier: null, answers: 2, tokensTotal: 0, answersWithTokens: 0, llmCalls: 0, medianDurationMs: null },
          { tier: 'complex', answers: 1, tokensTotal: 500, answersWithTokens: 1, llmCalls: 8, medianDurationMs: 4000 },
        ],
        periodKinds: [{ kind: 'stated', answers: 4 }, { kind: null, answers: 2 }, { kind: 'none', answers: 1 }, { kind: 'recency', answers: 1 }],
      });
    });

    it('question groups: figures, sort orders, status and pages', async () => {
      const all = await ok(ontology, 'patterns', period);
      expect(all).toMatchObject({ total: 3, page: 1, pageSize: 50, totalPages: 1 });
      expect(all.items.map((g: any) => g.patternKey)).toEqual([key(1), key(3), key(2)]);
      const [first, second, third] = all.items;
      expect(first).toMatchObject({
        answers: 3, people: 2, helpful: 1, notRight: 1, verified: 0, tokensPerAnswer: 150, medianDurationMs: 2000, sqlFingerprints: 2,
        patternStatus: 'complete', gaps: [], label: 'net_sales_revenue by salesorderheader.onlineorderflag',
        firstAskedAt: from.toISOString(), lastAskedAt: day(2).toISOString(),
        example: { messageId: ids.r3.messageId, question: 'qu5 question' },
      });
      expect(second).toMatchObject({
        answers: 2, people: 1, tokensPerAnswer: 60, medianDurationMs: 500, sqlFingerprints: 1, patternStatus: 'partial',
      });
      expect([...second.gaps].sort()).toEqual(['no_model_metric', 'unmapped_column']);
      // Asked by a user who was deleted
      expect(third).toMatchObject({ answers: 1, people: 0, verified: 1, tokensPerAnswer: 500 });

      const order = async (sort: string) => (await ok(ontology, 'patterns', { ...period, sort })).items.map((g: any) => g.patternKey);
      expect(await order('answers')).toEqual([key(1), key(3), key(2)]);
      expect(await order('people')).toEqual([key(1), key(3), key(2)]);
      // Totals of the group: 500, 300 and 120
      expect(await order('tokens')).toEqual([key(2), key(1), key(3)]);

      const page2 = await ok(ontology, 'patterns', { ...period, pageSize: 2, page: 2 });
      expect(page2).toMatchObject({ total: 3, page: 2, pageSize: 2, totalPages: 2 });
      expect(page2.items.map((g: any) => g.patternKey)).toEqual([key(2)]);
      const onlyPartial = await ok(ontology, 'patterns', { ...period, status: 'partial' });
      expect(onlyPartial).toMatchObject({ total: 1 });
      expect(onlyPartial.items.map((g: any) => g.patternKey)).toEqual([key(3)]);
    });

    it('elements used: two datasets in one answer, a field in two roles, people without the deleted one', async () => {
      const used = async (kind: string) => ok(ontology, 'elements', { ...period, kind });
      const datasets = await used('dataset');
      expect(datasets).toMatchObject({ total: 3, modelTotal: model.semantic_model[0].datasets.length, usedInModel: 3, truncated: false });
      expect(datasets.items).toEqual([
        { name: 'product', answers: 3, people: 1, lastUsedAt: day(5).toISOString() },
        { name: detail, answers: 3, people: 2, lastUsedAt: day(2).toISOString() },
        { name: header, answers: 1, people: 1, lastUsedAt: from.toISOString() },
      ]);

      const fields = await used('field');
      expect(fields).toMatchObject({ total: 3, usedInModel: 2 });
      expect(fields.items).toEqual([
        { name: `${header}.onlineorderflag`, role: 'group_by', answers: 2, people: 2, lastUsedAt: day(1).toISOString() },
        { name: `${header}.onlineorderflag`, role: 'filter', answers: 1, people: 1, lastUsedAt: from.toISOString() },
        { name: `${header}.orderdate`, role: 'time', answers: 1, people: 1, lastUsedAt: from.toISOString() },
      ]);
      const metrics = await used('metric');
      expect(metrics.items.map((m: any) => [m.name, m.role, m.answers, m.people])).toEqual([
        ['net_sales_revenue', 'verbatim', 2, 2],
        ['net_sales_revenue', 'adapted', 1, 1],
      ]);
      expect(metrics.usedInModel).toBe(1);

      const paged = await ok(ontology, 'elements', { ...period, kind: 'dataset', pageSize: 2, page: 2 });
      expect(paged).toMatchObject({ total: 3, totalPages: 2 });
      expect(paged.items.map((d: any) => d.name)).toEqual([header]);
    });

    it('elements never used: the rest of the model', async () => {
      const metricNames: string[] = model.semantic_model[0].metrics.map((m: any) => m.name);
      const metrics = await ok(ontology, 'elements', { ...period, kind: 'metric', used: 'false' });
      // Used outside the period only: discount_rate
      expect(metrics.items.map((m: any) => m.name)).toEqual(metricNames.filter((n) => n !== 'net_sales_revenue').sort());
      expect(metrics).toMatchObject({ total: metricNames.length - 1, modelTotal: metricNames.length, usedInModel: 1 });

      const joins = await ok(ontology, 'elements', { ...period, kind: 'relationship', used: 'false', pageSize: 100 });
      expect(joins.items.map((r: any) => r.name)).not.toContain(relationship);
      expect(joins.total).toBe(model.semantic_model[0].relationships.length - 1);
      const datasets = await ok(ontology, 'elements', { ...period, kind: 'dataset', used: 'false', pageSize: 100 });
      expect(datasets.items.map((d: any) => d.name)).toContain('productreview');
      expect(datasets.total).toBe(model.semantic_model[0].datasets.length - 3);
    });

    it('the download has one row per answer of the period, newest first', async () => {
      const newestFirst = ['r8', 'r7', 'r6', 'r5', 'r4', 'r3', 'r2', 'r1'].map((n) => ids[n].messageId);
      const csv = await download(ontology, period);
      expect(csv.headers['x-usage-truncated']).toBe('false');
      const lines = csv.text.replace(/^\uFEFF/, '').split('\r\n').filter(Boolean);
      expect(lines[0]).toBe(
        'ontology_id,message_id,chat_id,user_id,answered_at,mode,tier,outcome,cannot_answer_reason,duration_ms,llm_calls,tokens_total,' +
          'evidence_source,statement_count,sql_fingerprint,pattern,pattern_key,pattern_status,pattern_gaps,period_kind,' +
          'verified_query_id,nearest_verified_query_id,nearest_verified_score,derive_version,created_at',
      );
      expect(lines.slice(1).map((l) => l.split(',')[1])).toEqual(newestFirst);

      const jsonl = await download(ontology, { ...period, format: 'jsonl' });
      const rows = jsonLines(jsonl.text);
      expect(rows.map((r) => r.message_id)).toEqual(newestFirst);
      expect(rows[7]).toMatchObject({ ontology_id: ontology, answered_at: from.toISOString(), tokens_total: 100, pattern_gaps: [] });
      expect(JSON.parse(rows[7].pattern)).toEqual(patternOf());
      expect(rows.find((r) => r.message_id === ids.r4.messageId).user_id).toBeNull();
    });

    it('an empty period counts nothing', async () => {
      const empty = { from: day(8).toISOString(), to: day(9).toISOString() };
      expect(await ok(ontology, 'summary', empty)).toEqual({
        period: empty,
        answers: 0,
        dataAnswers: 0,
        patterns: { complete: 0, partial: 0, none: 0, distinct: 0 },
        repeated: { answers: 0, patterns: 0 },
        gaps: [],
        nearVerified: { matched: 0, high: 0, medium: 0, low: 0, none: 0 },
        byTier: [],
        periodKinds: [],
      });
      expect(await ok(ontology, 'patterns', empty)).toEqual({ items: [], total: 0, page: 1, pageSize: 50, totalPages: expect.any(Number) });
      expect(await ok(ontology, 'elements', { ...empty, kind: 'metric' })).toMatchObject({ items: [], total: 0, usedInModel: 0 });
      expect((await download(ontology, { ...empty, format: 'jsonl' })).text).toBe('');
    });

    it('never counts another ontology', async () => {
      expect(await ok(other, 'summary', period)).toMatchObject({ answers: 1 });
      expect((await ok(other, 'patterns', period)).items.map((g: any) => [g.patternKey, g.answers])).toEqual([[key(1), 1]]);
      expect((await ok(other, 'elements', { ...period, kind: 'dataset' })).items.map((d: any) => d.name)).toEqual(['salesperson']);
      expect(jsonLines((await download(other, { ...period, format: 'jsonl' })).text)).toHaveLength(1);
    });
  });

  describe('the download in batches', () => {
    it('loses and repeats no row where batches meet at one time, and says when it is cut', async () => {
      const id = await newOntology('batches');
      const at = daysAgo(3);
      const messages: string[] = [];
      for (const when of [at, at, at, at, at, plus(at, 1), plus(at, -1), plus(at, -1)]) messages.push((await record(id, when)).messageId);
      const service = usageService();
      const limits = service.exportLimits;
      try {
        for (const batchRows of [1, 2, 3, 8]) {
          service.exportLimits = { maxRows: 50_000, batchRows };
          const res = await download(id, { format: 'jsonl' });
          const got = jsonLines(res.text).map((r) => r.message_id);
          expect([...got].sort()).toEqual([...messages].sort());
          expect(res.headers['x-usage-truncated']).toBe('false');
          expect(got[0]).toBe(messages[5]);
          expect(got.slice(6).sort()).toEqual(messages.slice(6).sort());
          await controller().exportLimiter.reset();
        }
        service.exportLimits = { maxRows: 3, batchRows: 2 };
        for (const format of ['jsonl', 'csv']) {
          const res = await download(id, { format });
          expect(res.headers['x-usage-truncated']).toBe('true');
          expect(res.text.split('\n').filter(Boolean)).toHaveLength(format === 'csv' ? 4 : 3);
        }
      } finally {
        service.exportLimits = limits;
      }
    });
  });

  describe('deleted chats and the history window', () => {
    const summaryAndGroup = async (ontologyId: string) => {
      const query = { from: '1970-01-01T00:00:00Z' };
      const answers = (await ok(ontologyId, 'summary', query)).answers;
      const [group] = (await ok(ontologyId, 'patterns', query)).items;
      return { answers, group: group.answers, example: group.example?.messageId ?? null };
    };

    it('keeps counting a deleted chat, and takes an older answer as the example', async () => {
      const id = await newOntology('deleted');
      const chats = [];
      for (const n of [1, 2, 3]) chats.push(await record(id, daysAgo(n)));
      const service = provider('../src/data-agent/data-agent.service', 'DataAgentService');
      expect(await summaryAndGroup(id)).toEqual({ answers: 3, group: 3, example: chats[0].messageId });
      await service.deleteChat(chats[0].chatId, people.lucia);
      expect(await summaryAndGroup(id)).toEqual({ answers: 3, group: 3, example: chats[1].messageId });
      await service.deleteChat(chats[1].chatId, people.lucia);
      await service.deleteChat(chats[2].chatId, people.lucia);
      expect(await summaryAndGroup(id)).toEqual({ answers: 3, group: 3, example: null });
      expect(jsonLines((await download(id, { from: '1970-01-01T00:00:00Z', format: 'jsonl' })).text)).toHaveLength(3);
    });

    it('counts an answer older than the history window but shows it only when a review keeps it', async () => {
      const id = await newOntology('history');
      await record(id, daysAgo(120));
      const older = await record(id, daysAgo(200));
      const recent = await record(id, daysAgo(1));
      expect(await summaryAndGroup(id)).toEqual({ answers: 3, group: 3, example: recent.messageId });
      await prisma.dataChat.delete({ where: { id: recent.chatId } });
      expect(await summaryAndGroup(id)).toEqual({ answers: 3, group: 3, example: null });
      await prisma.dataAgentAnswerReview.create({ data: { ...older, ontologyId: id, rootCause: 'other', keepTraces: true } });
      expect(await summaryAndGroup(id)).toEqual({ answers: 3, group: 3, example: older.messageId });
    });
  });

  describe('answers that end in a chat', () => {
    const sql = (year: number, status: string, alias = 'revenue') =>
      `SELECT h.onlineorderflag, SUM(d.orderqty * d.unitprice * (1 - d.unitpricediscount)) AS ${alias} ` +
      'FROM main.salesorderdetail d JOIN main.salesorderheader h ON d.salesorderid = h.salesorderid ' +
      `WHERE h.accountnumber = '${status}' AND h.orderdate >= '${year}-01-01' AND h.orderdate < '${year + 1}-01-01' GROUP BY 1`;

    /** The metadata the agent stores for an answer that ran this statement, with the real evidence builder. */
    const metadata = (statement: string, filterText: string) => {
      const metric = model.semantic_model[0].metrics.find((m: any) => m.name === 'net_sales_revenue');
      const expression = metric.expression.dialects[0].expression as string;
      const datasets = ['salesorderdetail', 'salesorderheader'].map((name) => ({
        name, source: `adventureworks.main.${name}`, description: '', yaml: '', role: 'candidate' as const,
        matchedFields: [], score: 1, reasons: ['retrieved' as const], trimmed: false,
      }));
      const evidence = buildEvidence({
        contextPack: {
          datasets,
          metrics: [{ name: metric.name, expression, description: '', expressions: { ANSI_SQL: expression }, synonyms: [], aiContext: '', datasets: [], unresolved: false, matched: true }],
          relationships: [{ relationshipName: 'salesorderdetail_to_salesorderheader', fromDataset: 'salesorderdetail', toDataset: 'salesorderheader', fromColumns: ['salesorderid'], toColumns: ['salesorderid'] }],
          valueMatches: [],
        },
        plan: { timeWindow: '2013', filters: [filterText], grain: 'channel', steps: [] },
        querySpecs: [{ stepId: 1, description: 'step', fullSql: statement, expectedColumns: [], notes: '', measureDatasets: [], groupByColumns: [] }],
        stepResults: [{ stepId: 1, description: 'step', strategy: 'sql', sqlResult: { rowCount: 2, columns: ['a'], data: 'a\n---\n1', truncated: false }, executedAt: '2026-12-21T10:00:00.000Z' }],
        verificationReport: null,
        joinPlan: null,
        caveats: [],
        databaseType: 'postgresql',
      });
      return {
        routing: { tier: 'simple' },
        evidence,
        executedQueries: [{ id: 'q1', kind: 'answer', sql: statement }],
        durationMs: 2400,
        llmCallCount: 3,
        tokensUsed: { prompt: 900, completion: 120, total: 1020 },
      };
    };

    /** A question asked and answered as the chat does it: the recorder runs after the answer is stored. */
    async function ask(ontologyId: string, owner: string, question: string, meta: Record<string, unknown>, chat: { title?: string; benchmarkId?: string } = {}) {
      const service = provider('../src/data-agent/data-agent.service', 'DataAgentService');
      const options = chat.benchmarkId ? { benchmarkId: chat.benchmarkId } : {};
      const { id: chatId } = await service.createChat({ name: chat.title ?? 'Sales questions', ontologyId }, { id: owner, roles: ['admin'] }, options);
      const { assistantMessage } = await service.createMessagePair(chatId, question, { id: owner, roles: ['admin'] }, {});
      await service.updateAssistantMessage(assistantMessage.id, 'The answer.', meta, 'complete');
      return { chatId: chatId as string, messageId: assistantMessage.id as string };
    }

    const recorded = async (messageId: string) => {
      for (let tries = 0; tries < 200; tries++) {
        const row = await prisma.dataAgentAnswerUsage.findUnique({ where: { messageId } });
        if (row) return row;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error('No usage record');
    };

    it('never shows a benchmark chat', async () => {
      const id = await newOntology('benchmark');
      const meta = metadata(sql(2013, 'AW-1'), 'account is AW-1');
      const trial = await ask(id, people.lucia, 'Net sales by sales channel in 2013?', meta, { benchmarkId });
      // What the answer service calls, awaited for the benchmark chat
      await provider('../src/data-agent/usage/answer-usage.recorder', 'AnswerUsageRecorder').record({
        ...trial, ontologyId: id, ownerId: people.lucia, status: 'complete', metadata: meta, answeredAt: new Date(), benchmarkId,
      });
      // The same answer in an ordinary chat is recorded
      const normal = await ask(id, people.lucia, 'Net sales by sales channel in 2013?', meta);
      await recorded(normal.messageId);

      expect((await prisma.dataAgentAnswerUsage.findMany({ where: { ontologyId: id } })).map((r: any) => r.messageId)).toEqual([normal.messageId]);
      expect(await prisma.dataAgentAnswerUsageElement.count({ where: { ontologyId: id, usage: { messageId: trial.messageId } } })).toBe(0);
      expect(await ok(id, 'summary')).toMatchObject({ answers: 1 });
      expect((await ok(id, 'patterns')).items).toMatchObject([{ answers: 1, example: { messageId: normal.messageId } }]);
      expect(jsonLines((await download(id, { format: 'jsonl' })).text).map((r) => r.message_id)).toEqual([normal.messageId]);
    });

    it('puts a question in the example only, and no SQL, value, comment, title or email anywhere', async () => {
      const id = await newOntology('markers');
      const marker = {
        question: 'zzquestion', sql: 'zzsqlalias', value: 'zzfiltervalue', comment: 'zzcomment', title: 'zztitle', email: 'zzemail',
      };
      const meta = metadata(sql(2013, marker.value, marker.sql), `account is ${marker.value}`);
      // The markers are in what the answer stored
      for (const text of [marker.sql, marker.value]) expect(JSON.stringify(meta)).toContain(text);
      const asked = await ask(id, people.lucia, `Net sales by sales channel in 2013 ${marker.question}?`, meta, { title: `Chat ${marker.title}` });
      await recorded(asked.messageId);
      await rate(id, asked, people.lucia, 'down', `Not right ${marker.comment}`);
      expect(emails.lucia).toContain(marker.email);

      const summary = await ok(id, 'summary');
      const groups = await ok(id, 'patterns');
      expect(groups.items).toMatchObject([{ patternStatus: 'complete', notRight: 1 }]);
      expect(groups.items[0].example.question).toContain(marker.question);

      const elements: unknown[] = [];
      for (const kind of ['dataset', 'field', 'metric', 'concept', 'relationship']) {
        for (const used of ['true', 'false']) elements.push(await ok(id, 'elements', { kind, used, pageSize: 100 }));
      }
      const csv = (await download(id)).text;
      const jsonl = (await download(id, { format: 'jsonl' })).text;
      const rows = await prisma.dataAgentAnswerUsage.findMany({ where: { ontologyId: id }, include: { elements: true } });
      const audits = await prisma.auditEvent.findMany({ where: { OR: [{ targetId: id }, { actorUserId: { in: users } }] } });
      // The log is captured, so that its silence about the markers means something
      const log = `${real.output.text}\n${appLog.join('\n')}`;
      expect(log).toContain(`Usage summary: ontology=${id}`);
      expect(log).toContain(`Question groups listed: ontology=${id}`);

      const withoutExample = { ...groups, items: groups.items.map((g: any) => ({ ...g, example: { ...g.example, question: null } })) };
      const places = {
        summary: JSON.stringify(summary),
        groups: JSON.stringify(withoutExample),
        elements: JSON.stringify(elements),
        csv,
        jsonl,
        records: JSON.stringify(rows),
        audits: JSON.stringify(audits),
        log,
      };
      for (const [place, text] of Object.entries(places)) {
        expect({ place, found: Object.values(marker).filter((m) => text.includes(m)) }).toEqual({ place, found: [] });
      }

      const audit = (action: string) => audits.filter((a: any) => a.action === action && a.targetId === id);
      expect(audit('data_agent.question_groups_listed')).toMatchObject([
        {
          actorUserId: adminId,
          targetType: 'ontology',
          meta: { ontologyId: id, filters: { from: null, to: null, status: null }, sort: 'answers', page: 1, pageSize: 50, count: 1, total: 1 },
        },
      ]);
      // The rows come back in any order: compare by format, which differs between the two downloads
      expect(audit('data_agent.usage_exported').map((a: any) => a.meta).sort((a: any, b: any) => a.format.localeCompare(b.format))).toEqual(
        ['csv', 'jsonl'].map((format) => ({ ontologyId: id, format, filters: { from: null, to: null }, count: 1, truncated: false })),
      );
      // Summary and elements are not audited
      expect(audits.filter((a: any) => a.targetId === id && a.action.includes('usage')).map((a: any) => a.action)).toEqual([
        'data_agent.usage_exported',
        'data_agent.usage_exported',
      ]);
    });
  });

  describe('50,000 records', () => {
    const ROWS = 50_000;
    const GROUPS = 500;
    /** Generous for a shared CI machine; the request budget is 50 s. */
    const LIMIT_MS = 5_000;
    let id: string;

    beforeAll(async () => {
      id = await newOntology('scale');
      const askers = Object.values(people);
      // Group sizes are skewed: a few questions are asked far more than the rest
      await prisma.$executeRawUnsafe(
        `INSERT INTO data_agent_answer_usage
           (id, ontology_id, message_id, chat_id, user_id, answered_at, mode, tier, outcome, duration_ms, llm_calls, tokens_total,
            evidence_source, statement_count, sql_fingerprint, pattern, pattern_key, pattern_status, pattern_gaps, period_kind,
            nearest_verified_score, derive_version)
         SELECT gen_random_uuid(), $1::uuid, gen_random_uuid(), gen_random_uuid(), ($2::uuid[])[1 + i % 3],
           date_trunc('milliseconds', now() - interval '25 days' * random()), 'standard',
           (ARRAY['simple','analytical','complex'])[1 + i % 3], 'answer', 500 + i % 9000, 2 + i % 6, 800 + i % 20000,
           'parsed_sql', 1, md5('s' || g || '-' || (i % 3)),
           jsonb_build_object('v', 1, 'metrics', jsonb_build_array('net_sales_revenue'), 'adaptedMetrics', '[]'::jsonb,
             'groupBy', jsonb_build_array('product.color'), 'filters', jsonb_build_array(jsonb_build_object('field', 'salesterritory.name', 'op', '=')),
             'time', jsonb_build_object('field', 'salesorderheader.orderdate', 'grain', 'month'), 'datasets', jsonb_build_array('salesorderdetail', 'product'), 'relationships', '[]'::jsonb),
           md5('p' || g) || md5('q' || g),
           CASE WHEN g % 5 = 0 THEN 'partial' ELSE 'complete' END,
           CASE WHEN g % 5 = 0 THEN ARRAY['no_model_metric'] ELSE ARRAY[]::text[] END,
           (ARRAY['stated','recency','none'])[1 + i % 3], (i % 100) / 100.0, 1
         FROM (SELECT i, floor(power(random(), 2) * ${GROUPS})::int AS g FROM generate_series(1, ${ROWS}) AS i) s`,
        id,
        askers,
      );
      await prisma.$executeRawUnsafe(
        `INSERT INTO data_agent_answer_usage_elements (id, usage_id, ontology_id, answered_at, kind, name, role)
         SELECT gen_random_uuid(), u.id, u.ontology_id, u.answered_at, e.kind, e.name, e.role
         FROM data_agent_answer_usage u CROSS JOIN (VALUES
           ('dataset', 'salesorderdetail', ''), ('dataset', 'product', ''), ('metric', 'net_sales_revenue', 'verbatim'),
           ('field', 'product.color', 'group_by'), ('field', 'salesterritory.name', 'filter')) AS e(kind, name, role)
         WHERE u.ontology_id = $1::uuid`,
        id,
      );
      await prisma.$executeRawUnsafe('ANALYZE data_agent_answer_usage');
      await prisma.$executeRawUnsafe('ANALYZE data_agent_answer_usage_elements');
    });

    afterAll(async () => {
      // Deleted here, in two statements: the cascade of 50,000 records is slower
      await prisma.$executeRawUnsafe('DELETE FROM data_agent_answer_usage_elements WHERE ontology_id = $1::uuid', id);
      await prisma.$executeRawUnsafe('DELETE FROM data_agent_answer_usage WHERE ontology_id = $1::uuid', id);
    });

    it('summary, the first page of groups in every order and the elements answer well inside the request budget', async () => {
      const timed: Record<string, number> = {};
      const measure = async (name: string, path: string, query: Record<string, unknown> = {}) => {
        const started = Date.now();
        const data = await ok(id, path, query);
        timed[name] = Date.now() - started;
        return data;
      };
      expect(await measure('summary', 'summary')).toMatchObject({ answers: ROWS, dataAnswers: ROWS });
      // No message of these records exists: the worst case of the example lookup, which then tries every answer of a group
      for (const sort of ['answers', 'people', 'tokens']) {
        const page = await measure(`patterns sort=${sort}`, 'patterns', { sort });
        expect(page.items).toHaveLength(50);
        expect(page.total).toBeGreaterThan(GROUPS * 0.9);
      }
      expect((await measure('elements used', 'elements', { kind: 'field' })).items).toHaveLength(2);
      await measure('elements never used', 'elements', { kind: 'field', used: 'false' });
      process.stdout.write(`Question usage, ${ROWS} records, times in ms: ${JSON.stringify(timed)}\n`);
      for (const [name, ms] of Object.entries(timed)) expect({ name, slow: ms > LIMIT_MS }).toEqual({ name, slow: false });
    });
  });
});
