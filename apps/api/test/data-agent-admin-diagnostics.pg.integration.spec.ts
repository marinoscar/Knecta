/**
 * DIAG.4 (#518) against a real PostgreSQL: the administrator list's raw SQL
 * (every filter, alone and combined, paging, order, exclusions), a `shareable`
 * export of seeded answers that holds no value-index value, SQL literal or
 * result row (the epic's acceptance criterion), the 500 answer cap, and the
 * permission migration.
 *
 * Opt-in: runs only when DIAG_IT_DATABASE names a database with all migrations
 * applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It creates its own users, connection,
 * semantic model and ontologies and deletes them (cascade) at the end.
 *   DIAG_IT_DATABASE=appdb POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
 *     npx jest --config ./test/jest.config.js data-agent-admin-diagnostics.pg
 *
 * The session time zone is set away from UTC so that a time filter bound
 * without its zone would be caught.
 */
import { AccessService } from '../src/access/access.service';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Prisma, PrismaClient } from '@prisma/client';
import { NotFoundException } from '@nestjs/common';
import { AdminDiagnosticsService } from '../src/data-agent/diagnostics/admin-diagnostics.service';
import { DiagnosticsExportService } from '../src/data-agent/diagnostics/diagnostics-export.service';
import { DiagnosticsService } from '../src/data-agent/diagnostics/diagnostics.service';
import {
  adminDiagnosticsExportQuerySchema,
  adminDiagnosticsListQuerySchema,
} from '../src/data-agent/diagnostics/dto/admin-diagnostics-query.dto';
import { deriveMode, deriveOutcome } from '../src/data-agent/diagnostics/outcome';
import {
  allTraces,
  cannotAnswerInput,
  clarificationInput,
  failedInput,
  PLANTED,
  QUESTION,
  REVIEW,
  researchInput,
  SENSITIVE,
  standardInput,
} from '../src/data-agent/diagnostics/__fixtures__/bundle.fixtures';
import type { PrismaService } from '../src/prisma/prisma.service';

const database = process.env.DIAG_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

describeIfDb('Administrator diagnostics on PostgreSQL (integration)', () => {
  jest.setTimeout(120_000);

  let prisma: PrismaClient;
  let service: AdminDiagnosticsService;

  const run = randomUUID().slice(0, 8);
  const admin = randomUUID();
  const owner1 = randomUUID();
  const owner2 = randomUUID();
  const connectionId = randomUUID();
  const semanticModelId = randomUUID();
  const ontologyA = randomUUID();
  const ontologyB = randomUUID();
  const ontologyBig = randomUUID();
  const benchmarkId = randomUUID();
  const chat1 = randomUUID();
  const chat2 = randomUUID();
  const benchChat = randomUUID();
  const chatB = randomUUID();
  const chatBig = randomUUID();

  /** Assistant messages of ontology A by name: a1..a8 are listed, `generating` and `bench` never. */
  const id: Record<string, string> = {};
  const metadataOf: Record<string, { status: string; metadata: any }> = {};
  const userMessageIds: string[] = [];
  /** Minute `n` of the seeded day. */
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 12, n));
  const COMMENT = 'planted-feedback-comment';

  async function pair(
    name: string,
    chatId: string,
    minute: number,
    status: string,
    metadata: any,
    content = `${PLANTED.resultName} spent ${PLANTED.resultNumber}`,
  ) {
    const userMessage = randomUUID();
    userMessageIds.push(userMessage);
    await prisma.dataChatMessage.create({
      data: { id: userMessage, chatId, role: 'user', content: QUESTION, createdAt: at(minute) },
    });
    id[name] ??= randomUUID();
    metadataOf[name] = { status, metadata };
    await prisma.dataChatMessage.create({
      data: {
        id: id[name],
        chatId,
        role: 'assistant',
        status,
        content,
        metadata: metadata === null ? Prisma.DbNull : metadata,
        createdAt: at(minute),
      },
    });
  }

  async function traces(name: string) {
    await prisma.llmTrace.createMany({
      data: allTraces().map((t) => ({
        messageId: id[name],
        phase: t.phase,
        callIndex: t.callIndex as number,
        stepId: t.stepId ?? null,
        purpose: t.purpose as string,
        provider: t.provider as string,
        model: t.model as string,
        structuredOutput: true,
        promptMessages: t.promptMessages as Prisma.InputJsonValue,
        responseContent: t.responseContent as string,
        reasoningSummary: t.reasoningSummary ?? null,
        toolCalls: t.toolCalls ? (t.toolCalls as Prisma.InputJsonValue) : Prisma.DbNull,
        promptTokens: 100,
        completionTokens: 20,
        totalTokens: 120,
        startedAt: new Date(t.startedAt as Date),
        completedAt: new Date(t.completedAt as Date),
        durationMs: 500,
        error: t.error ?? null,
      })),
    });
  }

  const feedback = (name: string, chatId: string, userId: string, rating: 'up' | 'down', reviewRequested = false) =>
    prisma.dataAgentAnswerFeedback.create({
      data: { messageId: id[name], chatId, ontologyId: name === 'other' ? ontologyB : ontologyA, userId, rating, reviewRequested, comment: COMMENT },
    });

  const values = (ontologyId: string, list: readonly string[]) =>
    prisma.ontologyFieldValue.createMany({
      data: list.map((value) => ({ ontologyId, datasetName: 'orders', fieldName: 'city', value, valueNormalized: value.toLowerCase() })),
    });

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
    const host = process.env.POSTGRES_HOST || '127.0.0.1';
    const url = `postgresql://${user}:${password}@${host}:${process.env.POSTGRES_PORT || '5432'}/${database}?options=${encodeURIComponent('-c TimeZone=Asia/Tokyo')}`;
    prisma = new PrismaClient({ datasourceUrl: url });
    const diagnostics = new DiagnosticsService(prisma as unknown as PrismaService);
    const owners = new DiagnosticsExportService(prisma as unknown as PrismaService, diagnostics, new AccessService(prisma as unknown as PrismaService));
    service = new AdminDiagnosticsService(prisma as unknown as PrismaService, diagnostics, owners);

    for (const [userId, name] of [[admin, 'admin'], [owner1, 'owner1'], [owner2, 'owner2']]) {
      await prisma.user.create({ data: { id: userId, email: `diag518-${name}-${run}@example.test` } });
    }
    await prisma.dataConnection.create({
      data: { id: connectionId, name: `diag518-${run}`, dbType: 'postgresql', host: 'localhost', port: 5432 },
    });
    await prisma.semanticModel.create({
      data: { id: semanticModelId, name: `diag518-${run}`, connectionId, databaseName: 'db', sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } } },
    });
    for (const [ontologyId, name] of [[ontologyA, 'a'], [ontologyB, 'b'], [ontologyBig, 'big']]) {
      await prisma.ontology.create({ data: { id: ontologyId, name: `diag518-${name}-${run}`, semanticModelId } });
    }
    await prisma.benchmark.create({
      data: { id: benchmarkId, name: `diag518-${run}`, suiteKey: 'diag518', suiteVersion: '1', config: {} },
    });
    const chats: Array<[string, string, string, string | null]> = [
      [chat1, ontologyA, owner1, null],
      [chat2, ontologyA, owner2, null],
      [benchChat, ontologyA, owner1, benchmarkId],
      [chatB, ontologyB, owner1, null],
      [chatBig, ontologyBig, owner1, null],
    ];
    for (const [chatId, ontologyId, ownerId, bench] of chats) {
      await prisma.dataChat.create({ data: { id: chatId, name: 'diag518', ontologyId, ownerId, benchmarkId: bench } });
    }

    await values(ontologyA, SENSITIVE);
    await values(ontologyB, ['only-in-b']);

    const standard = standardInput().message.metadata as any;
    await pair('a1', chat1, 1, 'complete', standard);
    await pair('a2', chat1, 2, 'complete', researchInput().message.metadata);
    await pair('a3', chat1, 3, 'complete', cannotAnswerInput().message.metadata);
    await pair('generating', chat1, 4, 'generating', standard);
    await pair('a4', chat2, 5, 'failed', failedInput().message.metadata, `Error: ${PLANTED.errorValue}`);
    // The text of a clarification is the questions, written before any result
    const clarification = clarificationInput().message;
    await pair('a5', chat2, 6, 'clarification_needed', clarification.metadata, clarification.content as string);
    await pair('a6', chat2, 7, 'complete', { error: 'planning_failed', durationMs: 5, diagnostics: { signals: [{ code: 'slow_call' }] } });
    // Two answers of the same instant (the id breaks the tie), with values JavaScript reads as "not set"
    await pair('a7', chat2, 8, 'complete', { mode: 'deep_research', cannotAnswer: false, error: '' });
    await pair('a8', chat2, 8, 'complete', null);
    await pair('bench', benchChat, 9, 'complete', standard);
    await pair('other', chatB, 10, 'complete', standard);
    for (const name of ['a1', 'a2', 'a3', 'a4', 'bench', 'other']) await traces(name);

    await feedback('a1', chat1, owner1, 'down', true);
    await feedback('a1', chat1, admin, 'up');
    await feedback('a2', chat1, owner1, 'up');
    await feedback('bench', benchChat, owner1, 'down');
    await feedback('other', chatB, owner1, 'down');
    await prisma.dataAgentAnswerReview.create({
      data: { ...(REVIEW as any), messageId: id.a1, chatId: chat1, ontologyId: ontologyA, createdById: admin, updatedById: admin },
    });
  });

  afterAll(async () => {
    await prisma.auditEvent.deleteMany({ where: { actorUserId: admin } }).catch(() => undefined);
    // Cascades to the chats, messages, traces, feedback and values
    await prisma.ontology.deleteMany({ where: { semanticModel: { connectionId } } }).catch(() => undefined);
    await prisma.semanticModelRun.deleteMany({ where: { connectionId } }).catch(() => undefined);
    await prisma.semanticModel.deleteMany({ where: { connectionId } }).catch(() => undefined);
    await prisma.dataConnection.delete({ where: { id: connectionId } }).catch(() => undefined);
    await prisma.benchmark.delete({ where: { id: benchmarkId } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: [admin, owner1, owner2] } } }).catch(() => undefined);
    await prisma?.$disconnect();
  });

  const listQuery = (q: Record<string, unknown> = {}) => adminDiagnosticsListQuerySchema.parse(q);
  const exportQuery = (q: Record<string, unknown> = {}) => adminDiagnosticsExportQuerySchema.parse(q);
  const nameOf = (messageId: string) => Object.keys(id).find((k) => id[k] === messageId) ?? messageId;
  const names = async (q: Record<string, unknown> = {}, ontologyId = ontologyA) =>
    (await service.list(ontologyId, listQuery(q))).items.map((i) => nameOf(i.messageId));
  const read = async (chunks: AsyncIterable<string>) => {
    let out = '';
    for await (const chunk of chunks) out += chunk;
    return out;
  };
  const exported = async (q: Record<string, unknown> = {}) => {
    const file = await service.export(ontologyA, admin, exportQuery(q));
    return { file, body: await read(file.chunks) };
  };

  /** The listed answers, newest first; a7 and a8 by id, descending. */
  const all = () => [...['a7', 'a8'].sort((a, b) => (id[a] < id[b] ? 1 : -1)), 'a6', 'a5', 'a4', 'a3', 'a2', 'a1'];
  const only = (...wanted: string[]) => all().filter((n) => wanted.includes(n));

  it('runs with a session time zone other than UTC', async () => {
    const [row] = await prisma.$queryRaw<Array<{ TimeZone: string }>>`SHOW TimeZone`;
    expect(row.TimeZone).toBe('Asia/Tokyo');
  });

  it('lists the finished answers of the ontology newest first, without benchmark, generating, user or other ontology rows', async () => {
    const page = await service.list(ontologyA, listQuery());
    expect(page).toMatchObject({ total: 8, page: 1, pageSize: 50, totalPages: 1 });
    expect(page.items.map((i) => nameOf(i.messageId))).toEqual(all());
    const listed = page.items.map((i) => i.messageId);
    for (const excluded of [id.generating, id.bench, id.other, ...userMessageIds]) expect(listed).not.toContain(excluded);
    expect(await names({}, ontologyB)).toEqual(['other']);
  });

  it('maps each row, agreeing with deriveOutcome and deriveMode on the stored metadata', async () => {
    const items = (await service.list(ontologyA, listQuery())).items;
    for (const item of items) {
      const { status, metadata } = metadataOf[nameOf(item.messageId)];
      expect({ name: nameOf(item.messageId), outcome: item.outcome, mode: item.mode, status: item.status }).toEqual({
        name: nameOf(item.messageId),
        outcome: deriveOutcome(status, metadata),
        mode: deriveMode(metadata),
        status,
      });
    }
    const byName = Object.fromEntries(items.map((i) => [nameOf(i.messageId), i]));
    expect(byName.a1).toEqual({
      messageId: id.a1,
      chatId: chat1,
      userId: owner1,
      createdAt: at(1),
      mode: 'standard',
      outcome: 'answer',
      status: 'complete',
      tier: 'simple',
      durationMs: 12_000,
      llmCalls: 12,
      costUsd: null,
      rating: 'down',
      reviewRequested: true,
      signals: ['repair_used', 'llm_retry'],
    });
    expect(byName.a2).toMatchObject({ mode: 'deep_research', costUsd: 0.1, rating: 'up', reviewRequested: false });
    // No stored call count: the trace rows are counted
    expect(byName.a4.llmCalls).toBe(2);
    expect(byName.a8).toMatchObject({ tier: null, durationMs: null, llmCalls: null, signals: [], rating: null });
  });

  it('holds none of the planted free text', async () => {
    const json = JSON.stringify(await service.list(ontologyA, listQuery()));
    for (const text of [...Object.values(PLANTED).filter((v) => v.length > 2), QUESTION, COMMENT, 'SELECT', 'planning_failed']) {
      expect({ text, listed: json.includes(text) }).toEqual({ text, listed: false });
    }
  });

  it.each([
    [{ outcome: 'answer' }, ['a1', 'a2', 'a7', 'a8']],
    [{ outcome: 'clarification' }, ['a5']],
    [{ outcome: 'cannot_answer' }, ['a3']],
    [{ outcome: 'error' }, ['a4', 'a6']],
    [{ mode: 'deep_research' }, ['a2', 'a7']],
    [{ mode: 'standard' }, ['a1', 'a3', 'a4', 'a5', 'a6', 'a8']],
    [{ rating: 'down' }, ['a1']],
    [{ rating: 'up' }, ['a2']],
    [{ rating: 'none' }, ['a3', 'a4', 'a5', 'a6', 'a7', 'a8']],
    [{ signal: 'repair_used' }, ['a1', 'a2', 'a3']],
    [{ signal: 'slow_call' }, ['a6']],
    [{ signal: 'budget_exhausted' }, []],
  ])('filter %j', async (filter, expected) => {
    expect(await names(filter)).toEqual(only(...expected));
    expect((await service.list(ontologyA, listQuery(filter))).total).toBe(expected.length);
  });

  it('filters by owner and by time, from inclusive and to exclusive, in any zone', async () => {
    expect(await names({ userId: owner1 })).toEqual(only('a1', 'a2', 'a3'));
    expect(await names({ userId: owner2 })).toEqual(only('a4', 'a5', 'a6', 'a7', 'a8'));
    expect(await names({ userId: admin })).toEqual([]);
    expect(await names({ from: at(3).toISOString() })).toEqual(only('a3', 'a4', 'a5', 'a6', 'a7', 'a8'));
    expect(await names({ to: at(3).toISOString() })).toEqual(only('a1', 'a2'));
    expect(await names({ from: at(3).toISOString(), to: at(6).toISOString() })).toEqual(only('a3', 'a4'));
    // The same instants written with an offset
    expect(await names({ from: '2026-01-01T06:03:00-06:00', to: '2026-01-01T21:06:00+09:00' })).toEqual(only('a3', 'a4'));
  });

  it('combines filters', async () => {
    expect(await names({ userId: owner2, outcome: 'error', mode: 'standard' })).toEqual(only('a4', 'a6'));
    expect(await names({ userId: owner2, outcome: 'error', signal: 'slow_call' })).toEqual(only('a6'));
    expect(await names({ rating: 'none', mode: 'deep_research' })).toEqual(only('a7'));
    expect(await names({ rating: 'down', userId: owner2 })).toEqual([]);
    expect(
      await names({
        from: at(1).toISOString(),
        to: at(2).toISOString(),
        outcome: 'answer',
        mode: 'standard',
        rating: 'down',
        signal: 'llm_retry',
        userId: owner1,
      }),
    ).toEqual(['a1']);
  });

  it('pages without overlap or gap', async () => {
    const pages: string[] = [];
    for (const page of [1, 2, 3]) {
      const res = await service.list(ontologyA, listQuery({ page, pageSize: 3 }));
      expect(res).toMatchObject({ total: 8, totalPages: 3, pageSize: 3, page });
      pages.push(...res.items.map((i) => nameOf(i.messageId)));
    }
    expect(pages).toEqual(all());
    expect((await service.list(ontologyA, listQuery({ page: 4, pageSize: 3 }))).items).toEqual([]);
  });

  it('a shareable export holds no value-index value, SQL literal or result row; the question stays', async () => {
    for (const format of ['jsonl', 'md']) {
      const { file, body } = await exported({ format });
      expect(file).toMatchObject({ count: 8, total: 8, truncated: false });
      for (const [key, planted] of Object.entries(PLANTED)) {
        // The two-character value is removed between quotes only, by design
        const needle = key === 'short' ? `'${planted}'` : planted;
        expect({ format, key, leaked: body.toLowerCase().includes(needle.toLowerCase()) }).toEqual({ format, key, leaked: false });
      }
      expect(body).not.toContain(COMMENT);
      // The structure of the SQL stays, its literals do not
      expect(body).toContain('FROM sales.orders');
      expect(body).toContain('Total revenue per region for [value] and [value]');
    }
    const lines = (await exported()).body.trimEnd().split('\n').map((l) => JSON.parse(l));
    expect(lines.map((b) => nameOf(b.header.ids.messageId))).toEqual(all());
    const reviews = Object.fromEntries(lines.map((b) => [nameOf(b.header.ids.messageId), b.review]));
    expect(reviews.a1).toMatchObject({ rootCause: 'wrong_filter_or_date', expectedDatasets: ['orders', 'customers'], tracesKept: true });
    expect(reviews.a1.correctedSql).toContain("WHERE state = '?' AND amount > 0");
    expect(reviews.a2).toBeNull();
    for (const bundle of lines) {
      expect(bundle.header).toMatchObject({ level: 'shareable', benchmark: false, ids: { ontologyId: ontologyA } });
      expect(bundle.question.text).toBe('Total revenue per region for [value] and [value]');
    }
  });

  // Without this the leak check above could pass on an export that never held the strings
  it('a full export does hold them', async () => {
    const { body } = await exported({ level: 'full' });
    for (const planted of [PLANTED.city, PLANTED.sqlLiteral, PLANTED.resultName, PLANTED.resultNumber, PLANTED.reviewNote, PLANTED.reviewLiteral]) {
      expect(body).toContain(planted);
    }
  });

  it('exports what the filters select and audits ids, codes and counts', async () => {
    await prisma.auditEvent.deleteMany({ where: { actorUserId: admin } });
    const { file, body } = await exported({ outcome: 'error', userId: owner2, rating: 'none' });
    expect(file.count).toBe(2);
    expect(body.trimEnd().split('\n').map((l) => nameOf(JSON.parse(l).header.ids.messageId))).toEqual(only('a4', 'a6'));
    const [row] = await prisma.auditEvent.findMany({ where: { actorUserId: admin } });
    expect(row).toMatchObject({ action: 'data_agent.diagnostics_exported', targetType: 'ontology', targetId: ontologyA });
    expect(row.meta).toEqual({
      scope: 'ontology',
      ontologyId: ontologyA,
      level: 'shareable',
      format: 'jsonl',
      count: 2,
      truncated: false,
      filters: { from: null, to: null, outcome: 'error', mode: null, rating: 'none', signal: null, userId: owner2 },
    });
  });

  it('one answer: 404 for another ontology, a benchmark chat and a user message', async () => {
    const one = (ontologyId: string, messageId: string) => service.exportMessage(ontologyId, messageId, admin, 'json', 'shareable');
    const file = await one(ontologyA, id.a1);
    expect(JSON.parse(file.body).header.ids.messageId).toBe(id.a1);
    for (const [ontologyId, messageId] of [
      [ontologyA, id.other],
      [ontologyB, id.a1],
      [ontologyA, id.bench],
      [ontologyA, userMessageIds[0]],
      [ontologyA, randomUUID()],
      [randomUUID(), id.a1],
    ]) {
      await expect(one(ontologyId, messageId)).rejects.toBeInstanceOf(NotFoundException);
    }
  });

  it('lists a stopped answer with outcome stopped, and filters by it (#817)', async () => {
    const messageId = randomUUID();
    await prisma.dataChatMessage.create({
      data: { id: messageId, chatId: chat1, role: 'assistant', status: 'cancelled', content: 'Half', metadata: { durationMs: 5 }, createdAt: at(20) },
    });
    try {
      const stopped = await service.list(ontologyA, listQuery({ outcome: 'stopped' }));
      expect(stopped.items.map((i) => [i.messageId, i.outcome, i.status])).toEqual([[messageId, 'stopped', 'cancelled']]);
      expect(deriveOutcome('cancelled', { durationMs: 5 } as any)).toBe('stopped');
      // It is in no other outcome, and in the unfiltered list
      for (const outcome of ['answer', 'error']) {
        expect((await service.list(ontologyA, listQuery({ outcome }))).items.map((i) => i.messageId)).not.toContain(messageId);
      }
      expect((await service.list(ontologyA, listQuery())).total).toBe(9);
    } finally {
      await prisma.dataChatMessage.delete({ where: { id: messageId } });
    }
  });

  it('keeps the newest 500 answers of 501 and says that more match', async () => {
    const ids = Array.from({ length: 501 }, () => randomUUID());
    await prisma.dataChatMessage.createMany({
      data: ids.map((messageId, i) => ({
        id: messageId,
        chatId: chatBig,
        role: 'assistant',
        content: 'x',
        createdAt: new Date(Date.UTC(2026, 1, 1, 0, 0, i)),
      })),
    });
    const file = await service.export(ontologyBig, admin, exportQuery());
    expect(file).toMatchObject({ count: 500, total: 501, truncated: true });
    const lines = (await read(file.chunks)).trimEnd().split('\n');
    expect(lines.map((l) => JSON.parse(l).header.ids.messageId)).toEqual([...ids].reverse().slice(0, 500));
    await expect(service.list(ontologyBig, listQuery({ pageSize: 100, page: 6 }))).resolves.toMatchObject({
      total: 501,
      totalPages: 6,
      items: [{ messageId: ids[0] }],
    });
  });

  it('the migration gives data_agent:diagnostics to the Admin role only', async () => {
    const sql = readFileSync(
      join(__dirname, '../prisma/migrations/20261222090000_seed_data_agent_diagnostics_permission/migration.sql'),
      'utf8',
    );
    const statements = sql
      .replace(/^--.*$/gm, '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    const rollback = new Error('rollback');
    let granted: string[] = [];
    await prisma
      .$transaction(async (tx) => {
        for (const name of ['admin', 'contributor', 'viewer']) {
          await tx.role.upsert({ where: { name }, update: {}, create: { name, description: name } });
        }
        // Run the migration as on a database that has the roles and not yet the permission
        await tx.permission.deleteMany({ where: { name: 'data_agent:diagnostics' } });
        for (const statement of [...statements, ...statements]) await tx.$executeRawUnsafe(statement);
        const rows = await tx.rolePermission.findMany({
          where: { permission: { name: 'data_agent:diagnostics' } },
          include: { role: true },
        });
        granted = rows.map((r) => r.role.name);
        throw rollback;
      })
      .catch((error) => {
        if (error !== rollback) throw error;
      });
    expect(granted).toEqual(['admin']);
  });
});
