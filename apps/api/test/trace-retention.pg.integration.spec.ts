/**
 * DIAG.5 (#519, epic #514): the trace retention SQL against a real PostgreSQL,
 * through a real Prisma client: which rows are deleted, what happens to the
 * metadata of their messages, batches and atomicity.
 *
 * Retention deletes across the whole database, so the spec never runs against a
 * shared one: like the `auth-*.pg` specs it creates, migrates and drops its own
 * database. Opt-in: runs only with AUTH_E2E_IT=1; the user needs CREATEDB.
 *
 *   AUTH_E2E_IT=1 npx jest --config ./test/jest.config.js trace-retention.pg -w 1
 *   (connection through the AUTH_E2E_PG_* variables, see ./helpers/auth-pg.helper)
 *
 * The database runs in a time zone other than UTC on purpose: a cut-off bound
 * or compared without its zone would move by hours and fail the boundary rows.
 */
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  TRACE_RETENTION_BATCH_SIZE,
  TraceRetentionService,
} from '../src/data-agent/diagnostics/trace-retention.service';
import { AnswerReviewService } from '../src/data-agent/feedback/answer-review.service';
import {
  createFreshDatabase,
  describeAuthPg,
  dropDatabase,
  migrateDatabase,
  openClient,
  pgSettings,
} from './helpers/auth-pg.helper';

const DB = 'knecta_trace_retention_e2e';
const NOW = new Date('2026-12-22T05:00:00.000Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CUTOFF = new Date(NOW.getTime() - 90 * DAY);
/** `n` minutes before (positive) or after (negative) the 90-day cut-off. */
const beforeCutoff = (minutes: number) => new Date(CUTOFF.getTime() - minutes * MINUTE);

describeAuthPg('Trace retention on PostgreSQL (DIAG.5, #519)', () => {
  jest.setTimeout(120_000);

  let prisma: PrismaClient;
  let retentionDays = 90;
  let service: TraceRetentionService;
  const ids = { user: randomUUID(), ontology: randomUUID(), semanticModel: randomUUID(), run: randomUUID() };
  const connectionId = randomUUID();
  const benchmarkId = randomUUID();

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    const admin = await openClient(DB);
    await admin.query(`ALTER DATABASE "${DB}" SET timezone = 'America/Costa_Rica'`);
    await admin.end();

    const url = `postgresql://${pgSettings.user}:${encodeURIComponent(pgSettings.password)}@${pgSettings.host}:${pgSettings.port}/${DB}`;
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await prisma.$connect();
    service = new TraceRetentionService(prisma as any, {
      getStoredRetentionDays: async () => retentionDays,
    } as any);

    await prisma.user.create({ data: { id: ids.user, email: 'ana.herrera@example.com' } });
    await prisma.dataConnection.create({
      data: { id: connectionId, name: 'it', dbType: 'postgresql', host: 'localhost', port: 5432 },
    });
    await prisma.semanticModel.create({
      data: { id: ids.semanticModel, name: 'it', connectionId, databaseName: 'db', sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } } },
    });
    await prisma.ontology.create({ data: { id: ids.ontology, name: 'it', semanticModelId: ids.semanticModel } });
    await prisma.semanticModelRun.create({ data: { id: ids.run, connectionId, databaseName: 'db' } });
    await prisma.benchmark.create({
      data: { id: benchmarkId, name: 'it', suiteKey: 'knecta-fixture', suiteVersion: '1', config: {} },
    });
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await prisma?.$disconnect();
    await dropDatabase(DB);
  });

  beforeEach(async () => {
    retentionDays = 90;
    await prisma.llmTrace.deleteMany();
    await prisma.dataChat.deleteMany();
    await prisma.auditEvent.deleteMany();
  });

  // ── Seeding ──

  async function chat(withBenchmark = false): Promise<string> {
    const row = await prisma.dataChat.create({
      data: {
        name: 'it',
        ontologyId: ids.ontology,
        ownerId: ids.user,
        benchmarkId: withBenchmark ? benchmarkId : null,
      },
    });
    return row.id;
  }

  async function message(chatId: string, metadata: any, createdAt = beforeCutoff(60)): Promise<string> {
    const row = await prisma.dataChatMessage.create({
      data: {
        chatId,
        role: 'assistant',
        content: 'answer',
        createdAt,
        ...(metadata === undefined ? {} : { metadata }),
      },
    });
    return row.id;
  }

  const traceData = (owner: Partial<Prisma.LlmTraceCreateManyInput>, createdAt: Date): Prisma.LlmTraceCreateManyInput => ({
    phase: 'sql',
    callIndex: 0,
    purpose: 'test',
    provider: 'openai',
    model: 'gpt-5.5',
    promptMessages: [],
    responseContent: 'x',
    startedAt: createdAt,
    completedAt: createdAt,
    durationMs: 1,
    createdAt,
    ...owner,
  });

  const trace = async (owner: Partial<Prisma.LlmTraceCreateManyInput>, createdAt = beforeCutoff(30)) =>
    (await prisma.llmTrace.create({ data: traceData(owner, createdAt) as any })).id;

  const traceIds = async () => (await prisma.llmTrace.findMany({ select: { id: true } })).map((t) => t.id).sort();

  /** The stored metadata as the database prints it: whole, and without the two keys retention may change. */
  async function stored(messageId: string) {
    const [row] = await prisma.$queryRaw<
      { whole: string | null; rest: string | null; kind: string | null; activity: boolean | null; diagnostics: any }[]
    >`
      SELECT metadata::text AS whole,
             CASE WHEN jsonb_typeof(metadata) = 'object'
                  THEN ((metadata - 'activity' - 'diagnostics')
                        || jsonb_build_object('d', COALESCE(metadata -> 'diagnostics', '{}'::jsonb)
                             - 'tracesPurgedAt' - 'tracesRetentionDays'))::text
             END AS rest,
             jsonb_typeof(metadata) AS kind,
             jsonb_exists(metadata, 'activity') AS activity,
             metadata -> 'diagnostics' AS diagnostics
      FROM data_chat_messages WHERE id = ${messageId}::uuid
    `;
    return row;
  }

  const MARKER = { tracesPurgedAt: NOW.toISOString(), tracesRetentionDays: 90 };

  const fullMetadata = () => ({
    plan: { complexity: 'simple', steps: [{ id: 1, description: 'Total por región — "ñ"' }] },
    activity: [{ type: 'phase', ms: 12 }],
    diagnostics: { context: { commit: 'abc', mode: 'standard' }, signals: [{ code: 'repair_used' }] },
    stepResults: [{ sql: 'SELECT 1', rows: null, ratio: 0.1234567890123, big: 9007199254740991 }],
    nested: { activity: 'a nested key of the same name stays', empty: {}, list: [] },
    tokensUsed: { total: 10 },
  });

  const auditRows = () => prisma.auditEvent.findMany({ where: { action: 'data_agent.traces_purged' } });

  // ── Tests ──

  it('deletes old message traces only: recent rows and semantic model traces of any age stay', async () => {
    const c = await chat();
    const old = await message(c, fullMetadata());
    const recent = await message(c, fullMetadata(), beforeCutoff(-60));
    const deleted = [await trace({ messageId: old }, beforeCutoff(1)), await trace({ messageId: old }, beforeCutoff(400 * 1440))];
    const kept = [
      await trace({ messageId: recent }, beforeCutoff(-1)),
      await trace({ messageId: recent }, NOW),
      await trace({ semanticModelRunId: ids.run }, beforeCutoff(1)),
      await trace({ semanticModelRunId: ids.run }, beforeCutoff(1000 * 1440)),
      await trace({ semanticModelId: ids.semanticModel }, beforeCutoff(1)),
      await trace({ semanticModelId: ids.semanticModel }, beforeCutoff(1000 * 1440)),
    ];
    const before = { old: await stored(old), recent: await stored(recent) };

    const result = await service.purgeExpired({ now: NOW });

    expect(result).toMatchObject({
      status: 'completed',
      cutoff: CUTOFF.toISOString(),
      tracesDeleted: deleted.length,
      messagesAffected: 1,
      batches: 1,
      complete: true,
    });
    expect(await traceIds()).toEqual([...kept].sort());
    const after = await stored(old);
    expect(after.activity).toBe(false);
    expect(after.rest).toBe(before.old.rest);
    expect(after.diagnostics).toEqual({ ...fullMetadata().diagnostics, ...MARKER });
    expect((await stored(recent)).whole).toBe(before.recent.whole);

    const audit = await auditRows();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: null, targetType: 'data_agent', targetId: 'llm_traces' });
    expect(audit[0].meta).toEqual({
      tracesDeleted: 2,
      messagesAffected: 1,
      cutoff: CUTOFF.toISOString(),
      retentionDays: 90,
      batches: 1,
      complete: true,
    });
  });

  it.each([
    ['SQL NULL', undefined],
    ['SQL NULL (DbNull)', Prisma.DbNull],
    ['JSON null', Prisma.JsonNull],
    ['an empty object', {}],
  ])('metadata that is %s becomes an object holding only the marker', async (_name, metadata) => {
    const id = await message(await chat(), metadata);
    await trace({ messageId: id });

    const result = await service.purgeExpired({ now: NOW });

    expect(result).toMatchObject({ tracesDeleted: 1, messagesAffected: 1 });
    const after = await stored(id);
    expect(JSON.parse(after.whole!)).toEqual({ diagnostics: MARKER });
  });

  it('metadata without diagnostics keeps every key; a diagnostics value that is not an object is replaced', async () => {
    const c = await chat();
    const without = await message(c, { plan: { a: 1 }, activity: [1] });
    const scalar = await message(c, { plan: { a: 1 }, diagnostics: 'garbage' });
    for (const id of [without, scalar]) await trace({ messageId: id });

    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ messagesAffected: 2 });

    for (const id of [without, scalar]) {
      expect(JSON.parse((await stored(id)).whole!)).toEqual({ plan: { a: 1 }, diagnostics: MARKER });
    }
  });

  it('an already marked message is left exactly as it was; its traces are deleted', async () => {
    const earlier = { tracesPurgedAt: '2026-01-01T00:00:00.000Z', tracesRetentionDays: 30 };
    const id = await message(await chat(), { activity: [1], diagnostics: earlier });
    await trace({ messageId: id });
    const before = await stored(id);

    const result = await service.purgeExpired({ now: NOW });

    expect(result).toMatchObject({ tracesDeleted: 1, messagesAffected: 0 });
    expect((await stored(id)).whole).toBe(before.whole);
  });

  it.each([
    ['an array', ['activity', { activity: 1 }]],
    ['a string', 'activity'],
    ['a number', 5],
  ])('metadata that is %s is not touched; its traces are deleted', async (_name, metadata) => {
    const id = await message(await chat(), metadata);
    await trace({ messageId: id });
    const before = await stored(id);

    const result = await service.purgeExpired({ now: NOW });

    expect(result).toMatchObject({ status: 'completed', tracesDeleted: 1, messagesAffected: 0 });
    expect((await stored(id)).whole).toBe(before.whole);
    expect(await traceIds()).toEqual([]);
  });

  it('traces straddling the cut-off: the old go now, the rest later, and the marker is written once', async () => {
    const id = await message(await chat(), fullMetadata(), beforeCutoff(10));
    await trace({ messageId: id }, beforeCutoff(5));
    const late = await trace({ messageId: id }, beforeCutoff(-5));

    await service.purgeExpired({ now: NOW });
    expect(await traceIds()).toEqual([late]);
    const first = await stored(id);
    expect(first.diagnostics).toMatchObject(MARKER);

    const next = await service.purgeExpired({ now: new Date(NOW.getTime() + DAY) });
    expect(next).toMatchObject({ tracesDeleted: 1, messagesAffected: 0 });
    expect(await traceIds()).toEqual([]);
    expect((await stored(id)).whole).toBe(first.whole);
  });

  it('benchmark trial chats follow the same period', async () => {
    const c = await chat(true);
    const old = await message(c, fullMetadata());
    const recent = await message(c, fullMetadata(), beforeCutoff(-60));
    await trace({ messageId: old });
    const kept = await trace({ messageId: recent }, beforeCutoff(-30));

    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ tracesDeleted: 1, messagesAffected: 1 });

    expect(await traceIds()).toEqual([kept]);
    expect((await stored(old)).diagnostics).toMatchObject(MARKER);
  });

  it(`works through several batches of ${TRACE_RETENTION_BATCH_SIZE}, marking each message once`, async () => {
    const c = await chat();
    const total = TRACE_RETENTION_BATCH_SIZE * 2 + 100;
    const perMessage = 100;
    const all: string[] = [];
    for (let i = 0; i < total / perMessage; i++) all.push(await message(c, fullMetadata()));
    await prisma.llmTrace.createMany({
      data: Array.from({ length: total }, (_, i) => traceData({ messageId: all[Math.floor(i / perMessage)] }, beforeCutoff(100_000 - i))),
    });
    const kept = await trace({ semanticModelId: ids.semanticModel }, beforeCutoff(200_000));

    const result = await service.purgeExpired({ now: NOW });

    expect(result).toMatchObject({
      status: 'completed',
      batches: 3,
      tracesDeleted: total,
      messagesAffected: all.length,
      complete: true,
    });
    expect(await traceIds()).toEqual([kept]);
    for (const id of all) expect((await stored(id)).diagnostics).toMatchObject(MARKER);
    expect(await auditRows()).toHaveLength(1);
  });

  it('a batch is atomic: when the metadata update fails, its delete is rolled back', async () => {
    const id = await message(await chat(), fullMetadata());
    const traceId = await trace({ messageId: id });
    const before = await stored(id);
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION refuse_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER refuse_update BEFORE UPDATE ON data_chat_messages FOR EACH ROW EXECUTE FUNCTION refuse_update()`,
    );
    try {
      const result = await service.purgeExpired({ now: NOW });
      expect(result).toMatchObject({ status: 'failed', tracesDeleted: 0, complete: false });
      expect(await traceIds()).toEqual([traceId]);
      expect((await stored(id)).whole).toBe(before.whole);
      expect(await auditRows()).toHaveLength(0);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER refuse_update ON data_chat_messages');
      await prisma.$executeRawUnsafe('DROP FUNCTION refuse_update');
    }
  });

  it('retentionDays 0 deletes nothing and changes no message', async () => {
    retentionDays = 0;
    const id = await message(await chat(), fullMetadata(), beforeCutoff(500_000));
    const traceId = await trace({ messageId: id }, beforeCutoff(500_000));
    const before = await stored(id);

    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'disabled' });

    expect(await traceIds()).toEqual([traceId]);
    expect((await stored(id)).whole).toBe(before.whole);
    expect(await auditRows()).toHaveLength(0);
  });

  it('a second run is a no-op', async () => {
    const id = await message(await chat(), fullMetadata());
    await trace({ messageId: id });
    await service.purgeExpired({ now: NOW });
    const marked = await stored(id);

    const again = await service.purgeExpired({ now: new Date(NOW.getTime() + DAY) });

    expect(again).toMatchObject({ status: 'completed', tracesDeleted: 0, messagesAffected: 0, batches: 0 });
    expect((await stored(id)).whole).toBe(marked.whole);
    expect(await auditRows()).toHaveLength(1);
  });

  describe('kept traces (DIAG2.3, #545)', () => {
    const reviews = () =>
      new AnswerReviewService(prisma as any, { validateQuery: jest.fn() } as any, { existingConceptNames: jest.fn() } as any);

    /** An answer of the review queue with old traces. */
    async function answer(traces = 3) {
      const chatId = await chat();
      const id = await message(chatId, fullMetadata());
      await prisma.dataAgentAnswerFeedback.create({
        data: { messageId: id, chatId, ontologyId: ids.ontology, userId: ids.user, rating: 'down', reason: 'other' },
      });
      for (let i = 0; i < traces; i++) await trace({ messageId: id }, beforeCutoff(30 - i));
      return id;
    }
    const keep = (id: string, keepTraces = true) => reviews().put(ids.ontology, id, ids.user, { rootCause: 'other', keepTraces } as any);
    const countOf = (id: string) => prisma.llmTrace.count({ where: { messageId: id } });

    it('keeps the traces and activity of a kept answer and purges a reviewed one that is not kept', async () => {
      const [kept, reviewed, plain] = [await answer(), await answer(), await answer()];
      await keep(kept);
      await keep(reviewed, false);
      const before = await stored(kept);

      const result = await service.purgeExpired({ now: NOW });

      expect(result).toMatchObject({ status: 'completed', tracesDeleted: 6, messagesAffected: 2, complete: true });
      expect([await countOf(kept), await countOf(reviewed), await countOf(plain)]).toEqual([3, 0, 0]);
      expect((await stored(kept)).whole).toBe(before.whole);
      for (const id of [reviewed, plain]) expect((await stored(id)).diagnostics).toMatchObject(MARKER);
    });

    it.each([
      ['turned off', (id: string) => keep(id, false)],
      ['removed', (id: string) => reviews().remove(ids.ontology, id, ids.user)],
    ])('the answer follows retention again once the mark is %s', async (_name, release) => {
      const id = await answer();
      await keep(id);
      await service.purgeExpired({ now: NOW });
      expect(await countOf(id)).toBe(3);
      await release(id);
      await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ tracesDeleted: 3, messagesAffected: 1 });
      expect((await stored(id)).diagnostics).toMatchObject(MARKER);
    });

    it('more kept rows than a batch, all older, do not stall the run', async () => {
      const kept = await answer(0);
      await prisma.llmTrace.createMany({
        data: Array.from({ length: TRACE_RETENTION_BATCH_SIZE + 10 }, () => traceData({ messageId: kept }, beforeCutoff(50_000))),
      });
      await keep(kept);
      const plain = await answer(2);

      await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ batches: 1, tracesDeleted: 2, complete: true });

      expect(await countOf(kept)).toBe(TRACE_RETENTION_BATCH_SIZE + 10);
      expect(await countOf(plain)).toBe(0);
    });

    it('an answer at the edge of a batch is purged whole in that batch', async () => {
      const id = await answer(0);
      await prisma.llmTrace.createMany({
        data: Array.from({ length: TRACE_RETENTION_BATCH_SIZE + 10 }, (_, i) => traceData({ messageId: id }, beforeCutoff(50_000 - i))),
      });
      await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({
        batches: 1,
        tracesDeleted: TRACE_RETENTION_BATCH_SIZE + 10,
        messagesAffected: 1,
      });
    });

    it('keeping an answer already purged changes nothing of it', async () => {
      const id = await answer();
      await service.purgeExpired({ now: NOW });
      const purged = await stored(id);
      await expect(keep(id)).resolves.toMatchObject({ keepTraces: true });
      await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ batches: 0 });
      expect((await stored(id)).whole).toBe(purged.whole);
    });

    it('a mark saved between the select and the delete is respected', async () => {
      const [kept, plain] = [await answer(), await answer()];
      const before = await stored(kept);
      const racing = new Proxy(prisma, {
        get(target: any, key) {
          if (key === '$transaction') {
            return async (statements: unknown) => {
              // The batch is selected (with both answers) and not yet purged
              await keep(kept);
              return target.$transaction(statements);
            };
          }
          const value = target[key];
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const racingService = new TraceRetentionService(racing as any, { getStoredRetentionDays: async () => 90 } as any);

      await expect(racingService.purgeExpired({ now: NOW })).resolves.toMatchObject({ tracesDeleted: 3, messagesAffected: 1 });

      expect(await countOf(kept)).toBe(3);
      expect((await stored(kept)).whole).toBe(before.whole);
      expect((await stored(plain)).diagnostics).toMatchObject(MARKER);
    });

    it('a mark waits for a batch that holds the answer, which is then purged whole and marked', async () => {
      const id = await answer();
      // Holds the batch open after its delete, before its metadata update
      const gate = await openClient(DB);
      await gate.query('CREATE FUNCTION hold_batch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(545); RETURN NULL; END $$');
      await gate.query('CREATE TRIGGER hold_batch AFTER DELETE ON llm_traces FOR EACH STATEMENT EXECUTE FUNCTION hold_batch()');
      try {
        await gate.query('SELECT pg_advisory_lock(545)');
        const purge = service.purgeExpired({ now: NOW });
        const waiting = async (n: number) => {
          for (let i = 0; i < 100; i++) {
            const { rows } = await gate.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'", [DB]);
            if (rows[0].n >= n) return;
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
          throw new Error(`fewer than ${n} sessions are waiting`);
        };
        await waiting(1);
        let saved = false;
        const mark = keep(id).then(() => (saved = true));
        await waiting(2);
        expect(saved).toBe(false);
        await gate.query('SELECT pg_advisory_unlock(545)');
        await expect(purge).resolves.toMatchObject({ status: 'completed', tracesDeleted: 3, messagesAffected: 1 });
        await mark;
      } finally {
        await gate.query('SELECT pg_advisory_unlock_all()');
        await gate.query('DROP TRIGGER hold_batch ON llm_traces');
        await gate.query('DROP FUNCTION hold_batch');
        await gate.end();
      }
      expect(await countOf(id)).toBe(0);
      expect((await stored(id)).diagnostics).toMatchObject(MARKER);
      expect((await stored(id)).activity).toBe(false);
    });

    it('reviewers saving at once never fail on the unique key, and "traces kept" is audited once', async () => {
      const id = await answer(1);
      const results = await Promise.allSettled(Array.from({ length: 6 }, () => keep(id)));
      expect(results.map((r) => r.status)).toEqual(Array(6).fill('fulfilled'));
      expect(await prisma.dataAgentAnswerReview.count({ where: { messageId: id } })).toBe(1);
      expect(await prisma.auditEvent.count({ where: { action: 'data_agent.traces_kept' } })).toBe(1);
      expect(await prisma.auditEvent.count({ where: { action: 'data_agent.answer_reviewed' } })).toBe(6);
    });

    it('deleting the chat deletes a kept answer with its review and traces', async () => {
      const id = await answer();
      await keep(id);
      const { chatId } = await prisma.dataChatMessage.findUniqueOrThrow({ where: { id } });
      await prisma.dataChat.delete({ where: { id: chatId } });
      expect(await countOf(id)).toBe(0);
      expect(await prisma.dataAgentAnswerReview.count()).toBe(0);
    });
  });
});
