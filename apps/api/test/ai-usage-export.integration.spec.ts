import { get as httpGet, type IncomingMessage } from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';
import { AiUsageExportService, EXPORT_MAX_CALLS } from '../src/ai-usage/ai-usage-export.service';
import { AiUsageController, EXPORTS_PER_MINUTE } from '../src/ai-usage/ai-usage.controller';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser, createMockViewerUser, type TestUser } from './helpers/auth-mock.helper';
import { closeTestApp, createTestApp, type TestContext } from './helpers/test-app.helper';
import { prismaMock, resetPrismaMock } from './mocks/prisma.mock';

const db = prismaMock as any;
const UNKNOWN = '123e4567-e89b-42d3-a456-426614174999';
const PERIOD = 'from=2026-12-01&to=2026-12-25';
const CSV_HEADER = 'date,user_email,calls,input_tokens,cached_input_tokens,output_tokens,reasoning_tokens,embedding_tokens,total_tokens';

const daily = (userEmail: string | null) => ({
  date: '2026-12-25', userEmail, calls: 2, inputTokens: 10, cachedInputTokens: 5, outputTokens: 3, reasoningTokens: 2, embeddingTokens: 0, totalTokens: 20,
});

/** The export of the usage ledger through the HTTP API (#993). Its SQL is tested in ai-usage-export.pg. */
describe('AI usage export (integration)', () => {
  let context: TestContext;
  let admin: TestUser;
  let service: AiUsageExportService;
  let shipped: AiUsageExportService['limits'];
  const defaults = { batchRows: 5_000, maxCalls: 100_000 };

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    service = context.module.get(AiUsageExportService, { strict: false });
    shipped = { ...service.limits };
  }, 60_000);
  afterAll(() => closeTestApp(context));

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    await context.module.get(AiUsageController, { strict: false }).exportLimiter.reset();
    service.limits = { ...defaults };
    admin = await createMockAdminUser(context);
  });

  /** The ledger matches `total` rows, read by `read`. */
  const given = (total: number, read: (limit: number) => object[] | Promise<object[]>) => {
    const reads: number[] = [];
    db.$queryRaw.mockImplementation(async (sql: any) => {
      if (sql.sql.includes('AS total')) return [{ day: '2026-12-25', total }];
      const limit = sql.values[sql.values.length - 1];
      reads.push(limit);
      return read(limit);
    });
    return reads;
  };
  /** The statements on the ledger; the application's own timers send raw statements too (#1459). */
  const ledgerReads = () => db.$queryRaw.mock.calls.filter(([sql]: any[]) => String(sql.strings ?? sql).includes('ai_usage_events'));

  const get = (query: string, status = 200, token = admin.accessToken) =>
    request(context.app.getHttpServer()).get(`/api/ai-usage/export?${query}`).set(authHeader(token)).expect(status);

  it('ships with at most 100,000 calls in one file', () => {
    expect(EXPORT_MAX_CALLS).toBe(100_000);
    expect(shipped.maxCalls).toBe(EXPORT_MAX_CALLS);
  });

  it('is a CSV of daily totals by default, with its headers and one audit row', async () => {
    given(2, () => [daily('=lucia@example.com'), daily(null)]);
    const { text, headers } = await get(PERIOD);
    expect(text.split('\r\n')).toEqual([CSV_HEADER, "2026-12-25,'=lucia@example.com,2,10,5,3,2,0,20", '2026-12-25,,2,10,5,3,2,0,20', '']);
    expect(headers).toMatchObject({
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="knecta-ai-usage-daily-2026-12-01-to-2026-12-25.csv"',
      'cache-control': 'no-store',
      'x-ai-usage-count': '2',
      'x-ai-usage-total': '2',
      'x-ai-usage-truncated': 'false',
    });
    const written = db.auditEvent.create.mock.calls.map(([{ data }]: any) => data).filter((data: any) => data.action === 'ai_usage.exported');
    expect(written).toEqual([
      {
        actorUserId: admin.id, action: 'ai_usage.exported', targetType: 'ai_usage', targetId: 'ai_usage_events',
        meta: { detail: 'daily', format: 'csv', from: '2026-12-01', to: '2026-12-25', userId: null, feature: null, model: null, rows: 2 },
      },
    ]);
  });

  it('is JSON with the filters and the same rows', async () => {
    given(2, () => [daily('lucia@example.com'), daily(null)]);
    const { body, headers } = await get(`${PERIOD}&format=json&feature=data_agent&model=gpt-5`);
    expect(body).toEqual({
      from: '2026-12-01', to: '2026-12-25', detail: 'daily', generatedAt: expect.any(String),
      filters: { userId: null, feature: 'data_agent', model: 'gpt-5' }, truncated: false, rows: [daily('lucia@example.com'), daily(null)],
    });
    expect(headers['content-type']).toBe('application/json; charset=utf-8');
    given(0, () => []);
    expect((await get(`${PERIOD}&format=json`)).body.rows).toEqual([]);
    expect((await get(PERIOD)).text).toBe(`${CSV_HEADER}\r\n`);
  });

  it('writes the audit row before the first row is read, and a failed one does not stop the file', async () => {
    const order: string[] = [];
    given(1, () => {
      order.push('read');
      return [daily(null)];
    });
    db.auditEvent.create.mockImplementation(async () => {
      order.push('audit');
      throw new Error('no audit');
    });
    await get(PERIOD);
    expect(order).toEqual(['audit', 'read']);
  });

  it('reads the rows in batches and never past the most calls of a file', async () => {
    service.limits = { batchRows: 2, maxCalls: 5 };
    const reads = given(9, (limit) => Array.from({ length: limit }, () => ({ occurredAt: '2026-12-25T10:00:00.000Z', userEmail: null, cursorTime: 'secret' })));
    const { text, headers } = await get(`${PERIOD}&detail=calls`);
    expect(reads).toEqual([2, 2, 1]);
    expect(text.trimEnd().split('\r\n')).toHaveLength(6);
    expect(text).not.toContain('secret');
    expect(headers).toMatchObject({ 'x-ai-usage-count': '5', 'x-ai-usage-total': '9', 'x-ai-usage-truncated': 'true' });
  });

  it('needs ai_usage:read, a known person and valid values', async () => {
    const reads = given(0, () => []);
    await get(PERIOD, 403, (await createMockViewerUser(context)).accessToken);
    await get(`${PERIOD}&userId=${UNKNOWN}`, 404);
    for (const query of ['from=2026-02-30', 'from=2024-01-01&to=2025-01-01', 'detail=weekly', 'format=xlsx', 'feature=chat', 'userId=nobody']) await get(query, 400);
    expect(reads).toEqual([]);
    expect(ledgerReads()).toHaveLength(0);
  });

  it(`answers 429 with Retry-After after ${EXPORTS_PER_MINUTE} exports of a person in a minute`, async () => {
    given(0, () => []);
    for (let i = 0; i < EXPORTS_PER_MINUTE; i++) await get(PERIOD);
    const { body, headers } = await get(PERIOD, 429);
    expect(body.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(headers['retry-after'])).toBeGreaterThan(0);
    await get(PERIOD, 200, (await createMockAdminUser(context, 'another.admin@example.com')).accessToken);
  });

  describe('over a socket', () => {
    let port: number;
    beforeAll(async () => {
      const server = context.app.getHttpServer();
      if (!server.listening) await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      port = (server.address() as AddressInfo).port;
    });
    const open = () =>
      new Promise<IncomingMessage>((resolve, reject) => {
        const headers = authHeader(admin.accessToken) as Record<string, string>;
        httpGet({ host: '127.0.0.1', port, path: `/api/ai-usage/export?${PERIOD}&detail=calls`, headers, agent: false }, resolve).on('error', reject);
      });
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const call = { occurredAt: '2026-12-25T10:00:00.000Z', userEmail: 'mateo@example.com', model: 'm'.repeat(100) };

    it('a client that leaves early ends the reads; one that does not read holds them back', async () => {
      const reads = given(100_000, (limit) => Array.from({ length: limit }, () => call));
      service.limits = { batchRows: 1_000, maxCalls: 100_000 };
      const response = await open();
      await new Promise((resolve) => response.once('readable', resolve));
      // The file is about 15 MB; the socket takes a part of it and the rest waits
      await wait(500);
      const held = reads.length;
      expect(held).toBeLessThan(100);
      await wait(200);
      expect(reads).toHaveLength(held);
      response.destroy();
      await wait(300);
      expect(reads.length).toBeLessThanOrEqual(held + 1);
      const left = reads.length;
      await wait(300);
      expect(reads).toHaveLength(left);
    });

    it('a client that leaves during a read ends it after that read', async () => {
      let release = () => {};
      const reads = given(10_000, async (limit) => {
        if (reads.length === 2) await new Promise<void>((resolve) => (release = resolve));
        return Array.from({ length: limit }, () => call);
      });
      service.limits = { batchRows: 10, maxCalls: 10_000 };
      const response = await open();
      response.resume();
      while (reads.length < 2) await wait(10);
      response.destroy();
      await wait(100);
      release();
      await wait(200);
      expect(reads).toHaveLength(2);
    });

    it('a client that leaves while the rows are counted gets no more than the first batches read', async () => {
      let counted = () => {};
      const reads: number[] = [];
      const counting = new Promise<void>((started) => {
        db.$queryRaw.mockImplementation(async (sql: any) => {
          if (!sql.sql.includes('AS total')) return [reads.push(1) && call];
          started();
          await new Promise<void>((resolve) => (counted = resolve));
          return [{ total: 1_000 }];
        });
      });
      service.limits = { batchRows: 1, maxCalls: 1_000 };
      const headers = authHeader(admin.accessToken) as Record<string, string>;
      const sent = httpGet({ host: '127.0.0.1', port, path: `/api/ai-usage/export?${PERIOD}&detail=calls`, headers, agent: false });
      sent.on('error', () => {});
      await counting;
      sent.destroy();
      await wait(100);
      counted();
      await wait(300);
      expect(reads.length).toBeLessThan(5);
    });

    it('a read that fails breaks the download off, so a short file never looks whole', async () => {
      const reads = given(30, async (limit) => {
        if (reads.length === 2) throw new Error('SELECT secret');
        return Array.from({ length: limit }, () => call);
      });
      service.limits = { batchRows: 10, maxCalls: 30 };
      const response = await open();
      const ended = new Promise((resolve) => response.on('error', () => resolve('broken off')).on('end', () => resolve('whole')));
      response.resume();
      expect(await ended).toBe('broken off');
    });
  });
});
