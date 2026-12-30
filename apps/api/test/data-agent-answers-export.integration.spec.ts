import request from 'supertest';
import { randomUUID } from 'crypto';
import * as XLSX from 'xlsx';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { OutputCapture } from './helpers/auth-pg.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockSystemSettings } from './fixtures/test-data.factory';
import {
  TestUser,
  createMockAdminUser,
  createMockContributorUser,
  createMockViewerUser,
  authHeader,
} from './helpers/auth-mock.helper';
import { buildOpenApiDocument } from '../src/openapi/openapi-document';
import { DiagnosticsExportLimiter } from '../src/data-agent/diagnostics/export-limiter';

/**
 * ANS.3 (#974): the spreadsheet of answers over HTTP with a mocked database:
 * permission, the switch, validation, headers, the cap, the shared rate limit,
 * the audit row, and no planted text in the audit rows or logs. What the SQL
 * selects is proved by `data-agent-answers-export.pg.integration.spec.ts`.
 */

type Row = Record<string, any>;

const QUESTION = '=planted-question how much did ZZ-Customer spend';
const COMMENT = 'planted-comment';
const SQL = 'planted-sql';
const ANSWER = 'planted-answer';
const EMAIL = 'planted-email@example.com';
const ONTOLOGY_NAME = 'Ventas';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

describe('Answers export (Integration)', () => {
  let context: TestContext;
  let admin: TestUser;
  const ontologyId = randomUUID();
  const chatId = randomUUID();
  const ownerId = randomUUID();
  let answerId: string;
  /** Ids the export query "selects", newest first. */
  let selected: string[];
  let total: number;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomUUID().replace(/-/g, '');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(() => closeTestApp(context));

  const sqlText = (sql: any): string => sql.strings.join('?');
  const statements = () => context.prismaMock.$queryRaw.mock.calls.map((c: any) => c[0]).filter((s: any) => s?.strings);
  const pages = () => statements().filter((s: any) => sqlText(s).includes('AS "messageId"'));

  const row = (messageId: string) => ({
    messageId,
    chatId,
    userId: ownerId,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    status: 'complete',
    deepResearch: false,
    hasCannotAnswer: false,
    hasError: false,
    tier: 'simple',
    durationMs: 1500,
    llmCallCount: 3,
    signals: [{ code: 'llm_retry' }, { code: 'slow_call' }],
    tokensUsed: { prompt: 10, completion: 5, total: 15 },
    provider: 'openai',
    modelsByPhase: { default: { model: 'gpt-5.5' } },
    usedVerifiedQuery: false,
    usedVerifiedQueryId: null,
    // Columns the statement does not read, in case it ever does
    content: ANSWER,
    sql: SQL,
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    await context.app.get(DiagnosticsExportLimiter).reset();
    answerId = randomUUID();
    selected = [answerId];
    total = 1;
    const p = context.prismaMock;
    p.ontology.findUnique.mockImplementation((async ({ where }: Row) => (where.id === ontologyId ? { id: ontologyId } : null)) as any);
    p.$queryRaw.mockImplementation((async (sql: any) => {
      if (!sql?.strings) return [{ 1: 1 }];
      if (sqlText(sql).includes('count(*)::int AS "total"')) return [{ total }];
      if (sqlText(sql).includes('AS "messageId"')) {
        const asked = sql.values.find((v: unknown) => Array.isArray(v)) ?? [];
        return selected.filter((id) => asked.includes(id)).map(row);
      }
      return selected.map((id) => ({ id }));
    }) as any);
    p.dataChatMessage.findMany.mockImplementation((async () => [
      { chatId, content: QUESTION, createdAt: new Date('2026-12-01T10:00:00Z') },
    ]) as any);
    p.dataAgentAnswerFeedback.findMany.mockImplementation((async () => [
      { messageId: answerId, rating: 'down', reason: 'wrong_number', comment: COMMENT, reviewRequested: true, reviewStatus: 'open' },
    ]) as any);
    p.dataAgentVerifiedQuery.findMany.mockResolvedValue([]);
    p.user.findMany.mockResolvedValue([{ id: ownerId, displayName: EMAIL, providerDisplayName: null }] as any);
    p.dataChat.findMany.mockResolvedValue([{ id: chatId, ontology: { id: ontologyId, name: ONTOLOGY_NAME } }] as any);
    admin = await createMockAdminUser(context, 'admin@example.com');
  });

  afterEach(() => jest.restoreAllMocks());

  const one = `/api/ontologies/${ontologyId}/answers/export`;
  const all = '/api/data-agent/answers/export';
  const get = (url: string, user: TestUser | string = admin) =>
    request(context.app.getHttpServer())
      .get(url)
      .set(authHeader(typeof user === 'string' ? user : user.accessToken))
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
  const text = (res: request.Response) => (res.body as Buffer).toString('utf8');
  const audits = () =>
    context.prismaMock.auditEvent.create.mock.calls.map((c: any) => c[0].data).filter((d: any) => d.action === 'data_agent.answers_exported');
  const switchOff = () => {
    const settings: any = createMockSystemSettings();
    context.prismaMock.systemSettings.findUnique.mockResolvedValue({
      ...settings,
      value: { ...settings.value, dataAgent: { diagnostics: { enabled: false } } },
    });
  };
  const line = (id: string) =>
    `2026-12-01T10:00:00.000Z,${ownerId},'${QUESTION},false,standard,answer,down,wrong_number,true,,openai,,gpt-5.5,10,5,15,1.5,3,llm_retry; slow_call,${chatId},${id}`;

  it('sends the answers of one ontology as CSV', async () => {
    const res = await get(`${one}?format=csv`).expect(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="answers-ontology-${ontologyId}.csv"`);
    expect(res.headers['cache-control']).toBe('no-store');
    expect([res.headers['x-answers-count'], res.headers['x-answers-total'], res.headers['x-answers-truncated']]).toEqual(['1', '1', 'false']);
    const [header, first, end] = text(res).split('\r\n');
    expect(header).toBe(
      '\uFEFFasked_at,asked_by,question,follow_up,mode,outcome,rating,reason,review_requested,verified,provider,model_name,model,' +
        'tokens_prompt,tokens_completion,tokens_total,duration_seconds,model_calls,signals,chat_id,message_id',
    );
    expect(first).toBe(line(answerId));
    expect(end).toBe('');
    for (const planted of [COMMENT, SQL, ANSWER, EMAIL]) expect(text(res)).not.toContain(planted);
  });

  it('sends Excel by default; a question that starts with = is text', async () => {
    const res = await get(one).expect(200);
    expect(res.headers['content-type']).toBe(XLSX_TYPE);
    expect(res.headers['content-disposition']).toBe(`attachment; filename="answers-ontology-${ontologyId}.xlsx"`);
    const ws = XLSX.read(res.body, { type: 'buffer', cellFormula: true }).Sheets.Answers;
    expect(ws.C2).toMatchObject({ t: 's', v: QUESTION });
    expect(ws.C2.f).toBeUndefined();
    const cells = JSON.stringify(XLSX.utils.sheet_to_json(ws, { header: 1 }));
    for (const planted of [COMMENT, SQL, ANSWER, EMAIL]) expect(cells).not.toContain(planted);
  });

  it('sends the answers of every ontology with the ontology columns, and ignores the other filters', async () => {
    const res = await get(`${all}?format=csv&from=2026-01-01T00:00:00Z&rating=up`).expect(200);
    expect(res.headers['content-disposition']).toBe('attachment; filename="answers-all.csv"');
    const [header, first] = text(res).split('\r\n');
    expect(header.endsWith(',message_id,ontology_id,ontology')).toBe(true);
    expect(first).toBe(`${line(answerId)},${ontologyId},${ONTOLOGY_NAME}`);
    for (const sql of statements()) {
      expect(sqlText(sql)).toContain('c.benchmark_id IS NULL');
      expect(sqlText(sql)).toContain("m.status <> 'generating'");
      expect(sqlText(sql)).toContain("o.status = 'deleting'");
      expect(sqlText(sql)).not.toContain('c.ontology_id =');
    }
    expect(audits()).toEqual([
      expect.objectContaining({
        targetType: 'ontology',
        targetId: 'all',
        meta: {
          scope: 'all',
          ontologyId: null,
          filters: {
            from: '2026-01-01T00:00:00.000Z', to: null, outcome: null, mode: null, rating: null, signal: null, userId: null, verified: null, savable: null, model: null,
          },
          format: 'csv',
          count: 1,
          truncated: false,
        },
      }),
    ]);
  });

  it('reads 10,000 at most, in pages of 500 of the ids selected once', async () => {
    selected = Array.from({ length: 10_001 }, () => randomUUID());
    total = 12_345;
    const res = await get(`${one}?format=csv&rating=down&verified=no`).expect(200);
    expect([res.headers['x-answers-count'], res.headers['x-answers-total'], res.headers['x-answers-truncated']]).toEqual(['10000', '12345', 'true']);
    const ids = text(res).trimEnd().split('\r\n').slice(1).map((l) => l.split(',').pop());
    expect(ids).toEqual(selected.slice(0, 10_000));
    expect(pages()).toHaveLength(20);
    expect(audits()[0].meta).toMatchObject({ count: 10_000, truncated: true, filters: { rating: 'down', verified: 'no' } });
    // The ids behind the rating and verified filters are read once, not per page
    const idReads = (calls: any[]) => calls.filter(([args]) => args.where.ontologyId === ontologyId);
    expect(idReads(context.prismaMock.dataAgentAnswerFeedback.findMany.mock.calls)).toHaveLength(1);
    expect(idReads(context.prismaMock.dataAgentVerifiedQuery.findMany.mock.calls)).toHaveLength(1);
  });

  it('both files leave out what is older than the history, except what a review keeps (ANS.4, #975)', async () => {
    const settings: any = createMockSystemSettings();
    context.prismaMock.systemSettings.findUnique.mockResolvedValue({
      ...settings,
      value: { ...settings.value, dataAgent: { diagnostics: { retentionDays: 30 } } },
    });
    const kept = randomUUID();
    context.prismaMock.dataAgentAnswerReview.findMany.mockResolvedValue([{ messageId: kept }] as any);
    for (const url of [one, all]) await get(`${url}?format=csv&from=2020-01-01T00:00:00Z`).expect(200);
    const [first, ...others] = statements();
    expect(others.length).toBeGreaterThanOrEqual(3);
    for (const sql of [first, ...others]) {
      expect(sqlText(sql)).toContain('(m.created_at >= ? OR m.id = ANY(?::uuid[]))');
      expect(sql.values).toContainEqual([kept]);
    }
    // The period asked for still bounds the kept answers
    expect(first.values).toContainEqual(new Date('2020-01-01T00:00:00Z'));
  });

  it('with no matching answer the file holds the header only', async () => {
    selected = [];
    const res = await get(`${one}?format=csv`).expect(200);
    expect(text(res).split('\r\n')).toHaveLength(2);
    expect(res.headers['x-answers-count']).toBe('0');
    await get(one).expect(200);
  });

  it('counts what the file holds when an answer is deleted meanwhile', async () => {
    const query = context.prismaMock.$queryRaw.getMockImplementation() as any;
    context.prismaMock.$queryRaw.mockImplementation((async (sql: any) => (pages().includes(sql) ? [] : query(sql))) as any);
    const res = await get(`${one}?format=csv`).expect(200);
    expect([res.headers['x-answers-count'], res.headers['x-answers-total']]).toEqual(['0', '0']);
  });

  it('401 without a token; 403 for a Contributor and a Viewer; nothing is read or audited', async () => {
    for (const url of [one, all]) await request(context.app.getHttpServer()).get(url).expect(401);
    for (const create of [createMockContributorUser, createMockViewerUser]) {
      const user = await create(context, 'someone@example.com');
      for (const url of [one, all]) await get(url, user).expect(403);
    }
    expect(statements()).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it('404 while Answers is switched off, before validation, and for an unknown ontology', async () => {
    await get(`/api/ontologies/${randomUUID()}/answers/export`).expect(404);
    switchOff();
    for (const url of [one, all, `${one}?format=nope`]) await get(url).expect(404);
    expect(audits()).toHaveLength(0);
  });

  it('400 for a format or filter that is not valid', async () => {
    const bad = ['format=xls', 'from=2026-01-01', 'from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z'];
    for (const url of [one, all]) for (const query of bad) await get(`${url}?${query}`).expect(400);
    for (const query of ['outcome=nope', 'verified=maybe', 'savable=maybe', 'model=%20']) await get(`${one}?${query}`).expect(400);
    await get('/api/ontologies/not-a-uuid/answers/export').expect(400);
    expect(audits()).toHaveLength(0);
  });

  it('429 on the 11th download of a minute, counted together with the diagnostics export', async () => {
    const diagnostics = `/api/ontologies/${ontologyId}/diagnostics/export`;
    selected = [];
    const urls = [one, all, diagnostics];
    for (let i = 0; i < 10; i++) await get(urls[i % 3]).expect(200);
    for (const url of urls) {
      const res = await get(url).expect(429);
      expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      expect(text(res)).toContain('TOO_MANY_REQUESTS');
    }
    await get(one, await createMockAdminUser(context, 'admin2@example.com')).expect(200);
  });

  it('audit rows and logs hold ids, filters and counts only', async () => {
    const calls: unknown[][] = [];
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void calls.push(args));
    }
    const output = new OutputCapture();
    output.start();
    try {
      for (const url of [one, all]) for (const format of ['xlsx', 'csv']) await get(`${url}?format=${format}`).expect(200);
      context.prismaMock.auditEvent.create.mockRejectedValueOnce(new Error(QUESTION));
      await get(one).expect(200);
    } finally {
      output.stop();
    }
    const logged = JSON.stringify(calls) + output.text;
    expect(logged).toContain('Answers exported');
    expect(logged).toContain('not written');
    expect(audits()).toHaveLength(5);
    for (const planted of ['planted', 'ZZ-Customer', ONTOLOGY_NAME]) {
      expect(logged).not.toContain(planted);
      expect(JSON.stringify(audits())).not.toContain(planted);
    }
  });

  it('is in the API reference with its file types, headers and errors', () => {
    const document = buildOpenApiDocument(context.app);
    for (const path of ['/api/ontologies/{id}/answers/export', all]) {
      const operation = document.paths[path].get!;
      expect(operation.tags).toEqual(['Answers']);
      expect(Object.keys(operation.responses)).toEqual(expect.arrayContaining(['200', '400', '403', '404', '429']));
      const ok = operation.responses['200'] as any;
      expect(ok.content[XLSX_TYPE].schema).toEqual({ type: 'string', format: 'binary' });
      expect(Object.keys(ok.content).sort()).toEqual([XLSX_TYPE, 'text/csv']);
      expect(Object.keys(ok.headers)).toEqual(['X-Answers-Count', 'X-Answers-Total', 'X-Answers-Truncated']);
    }
  });
});
