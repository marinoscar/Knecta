/**
 * QU.6 (#1057) over HTTP against a real PostgreSQL: the suggested verified
 * queries, their dismissal, and what a verified query saved through its own
 * route does to them. Stubbed: who is signed in, the settings, the embedding
 * and the warehouse dry run.
 *
 * Opt-in, like `answer-usage.pg.integration.spec.ts`:
 *   ANSWER_USAGE_IT_DATABASE=appdb POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js 'answer-usage-suggestions\.pg'
 */
import { randomUUID } from 'crypto';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { ZodValidationPipe } from 'nestjs-zod';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { TransformInterceptor } from '../src/common/interceptors/transform.interceptor';
import { DiagnosticsExportService } from '../src/data-agent/diagnostics/diagnostics-export.service';
import { AccessService } from '../src/access/access.service';
import { AnswerSuggestionsController } from '../src/data-agent/usage/answer-suggestions.controller';
import { AnswerSuggestionsService } from '../src/data-agent/usage/answer-suggestions.service';
import { AnswerUsageRecorder } from '../src/data-agent/usage/answer-usage.recorder';
import { saveAnswerUsage } from '../src/data-agent/usage/answer-usage.store';
import { UsageGroupsReader } from '../src/data-agent/usage/usage-groups.reader';
import { UsageModelFactsReader } from '../src/data-agent/usage/usage-model-facts';
import { answerMetadata, baseSql, derive, MODEL } from '../src/data-agent/usage/__tests__/usage.fixture';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { EmbeddingService } from '../src/embedding/embedding.service';
import { VerifiedQueriesController } from '../src/ontologies/verified-queries/verified-queries.controller';
import { VerifiedQueriesService } from '../src/ontologies/verified-queries/verified-queries.service';
import { VerifiedQueryAnswersService } from '../src/ontologies/verified-queries/verified-query-answers.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { openAccess } from './helpers/open-access';

const database = process.env.ANSWER_USAGE_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

/** In what a person or the warehouse wrote: only the question may be returned, in `answer.question`. */
const MARKER = 'MARCADOR_Quesada_4412';
const DAY = 86_400_000;
const READ = 'data_agent:diagnostics';
const WRITE = 'ontologies:write';
const BOTH = [READ, WRITE];

describeIfDb('Suggested verified queries over HTTP (PostgreSQL integration, #1057)', () => {
  jest.setTimeout(60_000);

  let db: PrismaClient;
  let app: NestFastifyApplication;
  let ontologyId: string;
  let dataAgent: Record<string, unknown>;
  const logged: string[] = [];
  const keep = (...args: unknown[]) => void logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  const connectionId = randomUUID();
  const semanticModelId = randomUUID();
  const [ana, luis, admin] = [randomUUID(), randomUUID(), randomUUID()];
  const ontologies: string[] = [];

  const BY_REGION = baseSql({ status: MARKER });
  const BY_SEGMENT = BY_REGION.replace('c.region', 'c.segment');
  const model = {
    semantic_model: [{
      name: 'shop',
      datasets: MODEL.datasets.map((d) => ({
        name: d.name,
        source: d.source,
        fields: [...MODEL.columns.keys()].filter((key) => key.startsWith(`${d.name}.`)).map((key) => ({
          name: key.split('.')[1],
          expression: { dialects: [{ dialect: 'ANSI_SQL', expression: key.split('.')[1] }] },
        })),
      })),
    }],
  };

  /** An answer as a chat leaves it: its question, its message and its usage record. */
  async function answered(sql: string, { daysAgo = 1, userId = ana, rating = null as 'up' | 'down' | null, savable = true, extra = {} as Record<string, unknown> } = {}) {
    const answeredAt = new Date(Date.now() - daysAgo * DAY);
    const chat = await db.dataChat.create({ data: { name: MARKER, ontologyId, ownerId: userId } });
    const toolCalls = [{ phase: 'executor', name: 'query_database', args: { sql }, result: MARKER }];
    const metadata = { ...answerMetadata(sql, { filters: [`status = ${MARKER}`] }), ...(savable ? { toolCalls } : {}), ...extra } as any;
    await db.dataChatMessage.create({ data: { chatId: chat.id, role: 'user', content: `Revenue of ${MARKER}?`, createdAt: new Date(answeredAt.getTime() - 1000) } });
    const message = await db.dataChatMessage.create({ data: { chatId: chat.id, role: 'assistant', status: 'complete', content: MARKER, metadata, createdAt: answeredAt } });
    await saveAnswerUsage(db, { ontologyId, messageId: message.id, chatId: chat.id, userId, answeredAt }, derive(metadata));
    if (rating) await db.dataAgentAnswerFeedback.create({ data: { messageId: message.id, chatId: chat.id, ontologyId, userId, rating, comment: MARKER } });
    return { messageId: message.id, chatId: chat.id };
  }

  async function call(method: 'GET' | 'PUT' | 'DELETE' | 'POST' | 'PATCH', path: string, { permissions = BOTH, payload, ontology = ontologyId }: { permissions?: string[]; payload?: object; ontology?: string } = {}) {
    const response = await app.inject({ method, url: `/ontologies/${ontology}/${path}`, headers: { 'x-permissions': permissions.join(',') }, ...(payload ? { payload } : {}) });
    return { status: response.statusCode, text: response.body, body: response.body ? JSON.parse(response.body) : null };
  }
  const list = async (query = '') => {
    const { status, body } = await call('GET', `answers/suggestions${query}`);
    expect(status).toBe(200);
    return body.data as { items: any[]; total: number };
  };
  const audits = () => db.auditEvent.findMany({ where: { targetId: ontologyId }, orderBy: { createdAt: 'asc' } });

  beforeAll(async () => {
    const { POSTGRES_USER: user = 'postgres', POSTGRES_PASSWORD: password = '', POSTGRES_HOST: host = '127.0.0.1', POSTGRES_PORT: port = '5432' } = process.env;
    db = new PrismaClient({ datasourceUrl: `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}` });
    await db.user.createMany({
      data: [[ana, 'Ana Rojas'], [luis, 'Luis Vega'], [admin, 'Sofía Quesada']].map(([id, displayName]) => ({ id, displayName, email: `${MARKER}-${id}@example.test`.toLowerCase() })),
    });
    await db.dataConnection.create({ data: { id: connectionId, name: `qu6-${connectionId}`, dbType: 'postgresql', host: 'localhost', port: 5432 } });
    await db.semanticModel.create({
      data: { id: semanticModelId, name: `qu6-${semanticModelId}`, connectionId, databaseName: 'shop', model, sources: { create: { key: 'main', connectionId, databaseName: 'shop', position: 0 } } },
    });

    const signedIn = {
      canActivate: (context: any) => {
        const request = context.switchToHttp().getRequest();
        const names = String(request.headers['x-permissions']).split(',');
        request.user = { id: admin, email: 'x', isActive: true, userRoles: [{ role: { name: 'Admin', rolePermissions: names.map((name) => ({ permission: { name } })) } }] };
        return true;
      },
    };
    const module = await Test.createTestingModule({
      controllers: [AnswerSuggestionsController, VerifiedQueriesController],
      providers: [
        { provide: AccessService, useValue: openAccess(db) },
        AnswerSuggestionsService,
        UsageGroupsReader,
        UsageModelFactsReader,
        VerifiedQueriesService,
        VerifiedQueryAnswersService,
        { provide: PrismaService, useValue: db },
        { provide: SystemSettingsService, useValue: { getSettings: async () => ({ dataAgent }) } },
        { provide: DiagnosticsExportService, useFactory: (settings: SystemSettingsService) => new DiagnosticsExportService(db as never, {} as never, {} as never, settings), inject: [SystemSettingsService] },
        { provide: AnswerUsageRecorder, useFactory: (settings: SystemSettingsService) => new AnswerUsageRecorder(db as never, settings, {} as never), inject: [SystemSettingsService] },
        { provide: EmbeddingService, useValue: { getProvider: () => ({ generateEmbedding: async () => [1, 0] }) } },
        { provide: DiscoveryService, useValue: { validateQuery: async () => ({ data: { ok: true } }) } },
        { provide: APP_PIPE, useClass: ZodValidationPipe },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    }).overrideGuard(JwtAuthGuard).useValue(signedIn).setLogger({ log: keep, warn: keep, error: keep, debug: keep, verbose: keep }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  beforeEach(async () => {
    dataAgent = {};
    const controller = app.get(AnswerSuggestionsController);
    for (const limiter of ['listLimiter', 'dismissedLimiter', 'dismissLimiter', 'restoreLimiter'] as const) await controller[limiter].reset();
    ontologyId = randomUUID();
    ontologies.push(ontologyId);
    await db.ontology.create({ data: { id: ontologyId, name: `qu6-${ontologyId}`, semanticModelId, status: 'ready' } });
    logged.length = 0;
  });

  afterAll(async () => {
    await app?.close();
    await db.auditEvent.deleteMany({ where: { actorUserId: admin } });
    await db.ontology.deleteMany({ where: { id: { in: ontologies } } });
    await db.semanticModel.deleteMany({ where: { id: semanticModelId } });
    await db.dataConnection.deleteMany({ where: { id: connectionId } });
    await db.user.deleteMany({ where: { id: { in: [ana, luis, admin] } } });
    await db.$disconnect();
  });

  it('a verified query saved from the suggested answer removes the suggestion; disabling it brings it back', async () => {
    await answered(BY_REGION, { daysAgo: 2 });
    const { messageId } = await answered(BY_REGION, { userId: luis, rating: 'up' });
    const { items, total } = await list();
    expect(total).toBe(1);
    expect(items[0]).toMatchObject({
      answers: 2, people: 2, helpful: 1, notRight: 0, sqlAgreement: { dominant: 2, total: 2 },
      answer: { messageId, question: `Revenue of ${MARKER}?` }, reasons: ['rated_helpful', 'same_query_every_time'],
    });

    const payload = { question: 'Revenue by region', sql: BY_REGION, sourceMessageId: messageId };
    const saved = await call('POST', 'verified-queries', { payload });
    expect(saved.status).toBe(201);
    expect(await list()).toMatchObject({ items: [], total: 0 });

    const patch = (status: string) => call('PATCH', `verified-queries/${saved.body.data.id}`, { payload: { status } });
    expect((await patch('disabled')).status).toBe(200);
    expect((await list()).total).toBe(1);
    expect((await patch('active')).status).toBe(200);
    expect((await list()).total).toBe(0);
  });

  it('a verified query typed by a person covers the group with the same SQL, whatever its literals', async () => {
    await answered(BY_REGION);
    await answered(BY_REGION);
    await answered(BY_SEGMENT, { rating: 'up' });
    // Asked twice before the single helpful answer (#1095)
    expect((await list()).items.map((i) => i.pattern.groupBy.find((f: string) => f.startsWith('customers.')))).toEqual(['customers.region', 'customers.segment']);
    const saved = await call('POST', 'verified-queries', { payload: { question: 'Revenue by region', sql: baseSql({ year: 2020, status: 'open' }) } });
    expect(saved.status).toBe(201);
    expect((await list()).items.map((i) => i.pattern.groupBy.find((f: string) => f.startsWith('customers.')))).toEqual(['customers.segment']);
  });

  it('dismisses and restores, for the permissions it needs', async () => {
    await answered(BY_REGION);
    await answered(BY_REGION);
    const [{ patternKey, label }] = (await list()).items;
    const path = `answers/suggestions/${patternKey}/dismissal`;

    for (const permissions of [[READ], [WRITE]]) {
      for (const method of ['PUT', 'DELETE'] as const) expect((await call(method, path, { permissions })).status).toBe(403);
    }
    for (const read of ['answers/suggestions', 'answers/suggestions/dismissed']) {
      expect((await call('GET', read, { permissions: [WRITE] })).status).toBe(403);
      expect((await call('GET', read, { permissions: [READ] })).status).toBe(200);
    }

    expect(await call('PUT', path)).toMatchObject({ status: 204, text: '' });
    expect((await call('PUT', path)).status).toBe(204);
    expect((await list()).total).toBe(0);
    const { body } = await call('GET', 'answers/suggestions/dismissed');
    expect(body.data).toEqual({
      items: [{ patternKey, label, dismissedBy: 'Sofía Quesada', dismissedAt: expect.any(String) }],
      total: 1, page: 1, pageSize: 20, totalPages: 1,
    });

    expect(await call('DELETE', path)).toMatchObject({ status: 204, text: '' });
    expect((await call('DELETE', path)).status).toBe(204);
    expect((await list()).total).toBe(1);
    // A repeated one changes nothing and is not audited
    expect((await audits()).filter((a) => a.action !== 'data_agent.query_suggestions_listed').map((a) => [a.action, a.meta])).toEqual([
      ['data_agent.query_suggestion_dismissed', { ontologyId, patternKey }],
      ['data_agent.query_suggestion_restored', { ontologyId, patternKey }],
    ]);
  });

  it('400, 404 and 409 of a dismissal', async () => {
    await answered(BY_REGION);
    const { patternKey } = (await db.dataAgentAnswerUsage.findFirst({ where: { ontologyId } }))!;
    const path = (key: string) => `answers/suggestions/${key}/dismissal`;
    const answerOf = async (...args: Parameters<typeof call>) => {
      const { status, body } = await call(...args);
      return [status, body?.code ?? null];
    };
    expect((await answerOf('PUT', path('abc')))[0]).toBe(400);
    expect((await answerOf('DELETE', path('Z'.repeat(64))))[0]).toBe(400);
    expect(await answerOf('PUT', path('0'.repeat(64)))).toEqual([404, 'SUGGESTION_NOT_FOUND']);
    expect((await answerOf('DELETE', path('0'.repeat(64))))[0]).toBe(204);
    for (const method of ['PUT', 'DELETE'] as const) expect((await answerOf(method, path(patternKey!), { ontology: randomUUID() }))[0]).toBe(404);

    await db.ontology.update({ where: { id: ontologyId }, data: { status: 'deleting' } });
    for (const method of ['PUT', 'DELETE'] as const) expect(await answerOf(method, path(patternKey!))).toEqual([409, 'ONTOLOGY_DELETING']);
    expect(await db.dataAgentQuerySuggestionDismissal.count({ where: { ontologyId } })).toBe(0);
  });

  it.each(['diagnostics', 'usage'])('404 on every route while dataAgent.%s.enabled is off', async (name) => {
    dataAgent = { [name]: { enabled: false } };
    const dismissal = `answers/suggestions/${'0'.repeat(64)}/dismissal`;
    const statuses = [
      await call('GET', 'answers/suggestions'),
      await call('GET', 'answers/suggestions/dismissed'),
      await call('PUT', dismissal),
      await call('DELETE', dismissal),
    ].map((r) => r.status);
    expect(statuses).toEqual([404, 404, 404, 404]);
  });

  it('opens only an answer that can be saved and is inside the history', async () => {
    const old = await answered(BY_REGION, { daysAgo: 120, rating: 'up' });
    const period = `?from=${new Date(Date.now() - 200 * DAY).toISOString()}`;
    // Asked again, but the newest cannot be saved, and the other is out of the history
    await answered(BY_REGION, { savable: false });
    expect((await list(period)).total).toBe(0);

    dataAgent = { diagnostics: { retentionDays: 0 } };
    expect((await list(period)).items.map((i) => i.answer.messageId)).toEqual([old.messageId]);
    // Out of the default 90 days, the only answer left is one that cannot be saved
    expect((await list()).total).toBe(0);

    dataAgent = {};
    await db.dataAgentAnswerReview.create({ data: { messageId: old.messageId, chatId: old.chatId, ontologyId, rootCause: 'other', keepTraces: true } });
    expect((await list(period)).total).toBe(1);

    await db.dataChat.delete({ where: { id: old.chatId } });
    expect((await list(period)).total).toBe(0);
    expect(await db.dataAgentAnswerUsage.count({ where: { ontologyId } })).toBe(2);
  });

  /** The steps as the executor stores them: the last one with a result is the answer's. */
  const steps = (...results: Array<{ rowCount: number; rows?: unknown[][] }>) => ({
    stepResults: [...results.map((r, i) => ({ stepId: i + 1, sqlResult: { columns: ['a'], data: MARKER, ...r } })), { stepId: results.length + 1, error: 'x' }],
  });

  it.each<[string, Record<string, unknown>]>([
    ['a last statement with no row', steps({ rowCount: 3 }, { rowCount: 0, rows: [] })],
    ['one row, all null', steps({ rowCount: 1, rows: [[null, null]] })],
    ['a period of the answer without data', { periodCoverage: { overlap: 'none' }, ...steps({ rowCount: 3 }) }],
    ['a period of the last statement without data', { stepResults: [{ stepId: 1, periodCoverage: { overlap: 'none' }, sqlResult: { rowCount: 3 } }] }],
  ])('does not offer an answer that found no data: %s (#1095)', async (_, extra) => {
    await answered(BY_REGION, { extra, rating: 'up', daysAgo: 1 });
    await answered(BY_REGION, { extra, daysAgo: 2 });
    expect(await list()).toMatchObject({ items: [], total: 0, totalPages: 0 });

    // An older one that found a zero is offered
    const { messageId } = await answered(BY_REGION, { daysAgo: 3, extra: steps({ rowCount: 0 }, { rowCount: 1, rows: [[null, 0]] }) });
    const page = await list();
    expect(page.items.map((i) => [i.answers, i.answer.messageId])).toEqual([[3, messageId]]);
    expect(JSON.stringify(page.items.map((i) => ({ ...i, answer: null })))).not.toContain(MARKER);
  });

  it('offers an answer whose question does not count from the newest data first (#1095)', async () => {
    const older = await answered(BY_REGION, { daysAgo: 2 });
    const newer = await answered(BY_REGION, { rating: 'up' });
    expect((await list()).items[0].answer.messageId).toBe(newer.messageId);
    await db.dataAgentAnswerUsage.updateMany({ where: { ontologyId, messageId: newer.messageId }, data: { periodKind: 'recency' } });
    expect((await list()).items[0].answer.messageId).toBe(older.messageId);
  });

  it('pages in a stable order', async () => {
    for (const sql of [BY_REGION, BY_SEGMENT]) await answered(sql, { rating: 'up' });
    const all = (await list()).items.map((i) => i.patternKey);
    const pages = [await list('?pageSize=1'), await list('?pageSize=1&page=2'), await list('?pageSize=1&page=3')];
    expect(pages.map((p) => p.total)).toEqual([2, 2, 2]);
    expect(pages.flatMap((p) => p.items.map((i) => i.patternKey))).toEqual(all);
  });

  it('gives no SQL, value, comment or email anywhere, and the question only in answer.question', async () => {
    await answered(BY_REGION, { rating: 'up' });
    await answered(BY_REGION, { userId: luis, rating: 'down' });
    await answered(BY_REGION, { userId: luis, rating: 'up' });
    const page = await list();
    expect(page.items).toHaveLength(1);
    const { patternKey, answer } = page.items[0];
    expect(answer.question).toContain(MARKER);
    const responses = [JSON.stringify({ ...page, items: page.items.map((i) => ({ ...i, answer: i.answer.messageId })) })];
    responses.push((await call('PUT', `answers/suggestions/${patternKey}/dismissal`)).text);
    responses.push((await call('GET', 'answers/suggestions/dismissed')).text);
    responses.push((await call('DELETE', `answers/suggestions/${patternKey}/dismissal`)).text);

    const events = await audits();
    expect(events.map((e) => e.action)).toEqual(['data_agent.query_suggestions_listed', 'data_agent.query_suggestion_dismissed', 'data_agent.query_suggestion_restored']);
    expect(events[0].meta).toEqual({ ontologyId, filters: { from: null, to: null }, page: 1, pageSize: 20, count: 1, total: 1 });
    expect(logged.join('\n')).toContain('Query suggestions listed');
    for (const text of [...responses, JSON.stringify(events), logged.join('\n')]) {
      expect(text.toLowerCase()).not.toContain(MARKER.toLowerCase());
      expect(text).not.toMatch(/\bSELECT\b|@example\.test/);
    }
  });
});
