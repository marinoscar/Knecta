/**
 * ANS.3 (#974) against a real PostgreSQL: the spreadsheet of one ontology and
 * of every one: what is left out, the filters against the list, and the pages
 * while answers arrive, are rated and are deleted.
 *
 * Opt-in: runs only when ANSWERS_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It creates its own users, connection,
 * semantic model and ontologies and deletes them (cascade) at the end.
 *   ANSWERS_IT_DATABASE=appdb POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
 *     npx jest --config ./test/jest.config.js data-agent-answers-export.pg
 */
import { AccessService } from '../src/access/access.service';
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { AnswersService } from '../src/data-agent/answers/answers.service';
import {
  allAnswersExportQuerySchema,
  answersExportQuerySchema,
  answersListQuerySchema,
} from '../src/data-agent/answers/dto/answers-query.dto';
import { DiagnosticsExportService } from '../src/data-agent/diagnostics/diagnostics-export.service';
import { DiagnosticsService } from '../src/data-agent/diagnostics/diagnostics.service';
import { VerifiedQueryAnswersService } from '../src/ontologies/verified-queries/verified-query-answers.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const database = process.env.ANSWERS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

describeIfDb('Answers export on PostgreSQL (integration)', () => {
  jest.setTimeout(120_000);

  let prisma: PrismaClient;
  let service: AnswersService;
  /** `dataAgent.diagnostics.retentionDays`; 0 is no history window. */
  let retentionDays = 0;

  const run = randomUUID().slice(0, 8);
  const admin = randomUUID();
  const connectionId = randomUUID();
  const semanticModelId = randomUUID();
  const benchmarkId = randomUUID();
  const ontology = { a: randomUUID(), b: randomUUID(), deleting: randomUUID(), big: randomUUID(), old: randomUUID() };
  const chat = { a: randomUUID(), b: randomUUID(), deleting: randomUUID(), big: randomUUID(), old: randomUUID(), bench: randomUUID() };
  const FROM = '2031-01-01T00:00:00Z';
  /** Second `n` of a day no other data has. */
  const at = (n: number) => new Date(Date.UTC(2031, 0, 1, 0, 0, n));

  /** Ids of the new answers, newest first. `chatOf` spreads them over chats. */
  async function answers(chatOf: string | ((i: number) => string), count: number, status = 'complete', from = 0): Promise<string[]> {
    const ids = Array.from({ length: count }, () => randomUUID());
    await prisma.dataChatMessage.createMany({
      data: ids.flatMap((id, i) => {
        const chatId = typeof chatOf === 'string' ? chatOf : chatOf(i);
        return [
          { chatId, role: 'user', content: `question ${from + i}`, createdAt: at(from + i) },
          { id, chatId, role: 'assistant', status, content: 'planted-answer', metadata: { durationMs: 1000 }, createdAt: at(from + i) },
        ];
      }),
    });
    return ids.reverse();
  }

  /** The cells of the CSV rows. No cell of these answers holds a comma. */
  const rowsOf = (body: Buffer) => body.toString('utf8').trimEnd().split('\r\n').slice(1).map((l) => l.split(','));
  const MESSAGE_ID = 20;

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
    const host = process.env.POSTGRES_HOST || '127.0.0.1';
    prisma = new PrismaClient({ datasourceUrl: `postgresql://${user}:${password}@${host}:${process.env.POSTGRES_PORT || '5432'}/${database}` });
    const db = prisma as unknown as PrismaService;
    service = new AnswersService(db, new DiagnosticsExportService(db, new DiagnosticsService(db), new AccessService(db)), new VerifiedQueryAnswersService(db), {
      getSettings: async () => ({ dataAgent: { diagnostics: { retentionDays } } }),
    } as any);

    await prisma.user.create({ data: { id: admin, email: `ans974-${run}@example.test`, displayName: 'Sofía Morales' } });
    await prisma.dataConnection.create({ data: { id: connectionId, name: `ans974-${run}`, dbType: 'postgresql', host: 'localhost', port: 5432 } });
    await prisma.semanticModel.create({
      data: { id: semanticModelId, name: `ans974-${run}`, connectionId, databaseName: 'db', sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } } },
    });
    await prisma.benchmark.create({ data: { id: benchmarkId, name: `ans974-${run}`, suiteKey: 'ans974', suiteVersion: '1', config: {} } });
    for (const [name, id] of Object.entries(ontology)) {
      await prisma.ontology.create({
        data: { id, name: `ans974-${name}-${run}`, semanticModelId, status: name === 'deleting' ? 'deleting' : 'ready' },
      });
    }
    for (const [name, id] of Object.entries(chat)) {
      const ontologyId = name === 'bench' ? ontology.a : ontology[name as keyof typeof ontology];
      await prisma.dataChat.create({
        data: { id, name: 'ans974', ontologyId, ownerId: admin, benchmarkId: name === 'bench' ? benchmarkId : null },
      });
    }
  });

  afterAll(async () => {
    await prisma.auditEvent.deleteMany({ where: { actorUserId: admin } }).catch(() => undefined);
    await prisma.ontology.deleteMany({ where: { semanticModelId } }).catch(() => undefined);
    await prisma.semanticModel.deleteMany({ where: { id: semanticModelId } }).catch(() => undefined);
    await prisma.dataConnection.deleteMany({ where: { id: connectionId } }).catch(() => undefined);
    await prisma.benchmark.deleteMany({ where: { id: benchmarkId } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: admin } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  it('holds what the list shows; the file of every ontology leaves out one that is being deleted', async () => {
    const a = await answers(chat.a, 3);
    await answers(chat.a, 1, 'generating', 10);
    await answers(chat.bench, 1, 'complete', 20);
    const b = await answers(chat.b, 1, 'complete', 30);
    const deleting = await answers(chat.deleting, 1, 'complete', 40);
    await prisma.dataAgentAnswerFeedback.create({ data: { messageId: a[1], chatId: chat.a, ontologyId: ontology.a, userId: admin, rating: 'up' } });
    await prisma.dataAgentVerifiedQuery.create({
      data: { ontologyId: ontology.a, question: 'q', sql: 'SELECT 1', status: 'active', sourceMessageId: a[1], createdByUserId: admin },
    });

    for (const filters of [{}, { rating: 'up' }, { rating: 'none' }, { verified: 'yes' }, { verified: 'no' }, { to: at(1).toISOString() }]) {
      const listed = await service.list(ontology.a, admin, answersListQuerySchema.parse(filters));
      const file = await service.export(ontology.a, admin, answersExportQuerySchema.parse({ ...filters, format: 'csv' }));
      expect(rowsOf(file.body).map((r) => r[MESSAGE_ID])).toEqual(listed.items.map((i) => i.messageId));
      expect(file).toMatchObject({ count: listed.total, total: listed.total, truncated: false });
    }
    const whole = await service.export(ontology.a, admin, answersExportQuerySchema.parse({ format: 'csv' }));
    expect(rowsOf(whole.body).map((r) => [r[1], r[2], r[6], r[9], r[MESSAGE_ID]])).toEqual([
      ['Sofía Morales', 'question 2', '', '', a[0]],
      ['Sofía Morales', 'question 1', 'up', 'saved', a[1]],
      ['Sofía Morales', 'question 0', '', '', a[2]],
    ]);
    expect(whole.body.toString('utf8')).not.toContain('planted');

    const all = await service.export(null, admin, allAnswersExportQuerySchema.parse({ format: 'csv', from: FROM }));
    expect(rowsOf(all.body).map((r) => r.slice(MESSAGE_ID))).toEqual([
      [b[0], ontology.b, `ans974-b-${run}`],
      ...a.map((id) => [id, ontology.a, `ans974-a-${run}`]),
    ]);
    // Its own file still has it, as its list does
    const own = await service.export(ontology.deleting, admin, answersExportQuerySchema.parse({ format: 'csv' }));
    expect(rowsOf(own.body).map((r) => r[MESSAGE_ID])).toEqual(deleting);
  });

  it('both files leave out what is older than the history, except a kept answer of the period (ANS.4, #975)', async () => {
    const DAY = 86_400_000;
    const now = Date.now();
    const daysAgo = async (days: number) => {
      const id = randomUUID();
      await prisma.dataChatMessage.create({
        data: { id, chatId: chat.old, role: 'assistant', status: 'complete', content: 'a', createdAt: new Date(now - days * DAY) },
      });
      return id;
    };
    const [recent, old, kept] = [await daysAgo(1), await daysAgo(40), await daysAgo(50)];
    await prisma.dataAgentAnswerReview.create({
      data: { messageId: kept, chatId: chat.old, ontologyId: ontology.old, rootCause: 'other', keepTraces: true, createdById: admin, updatedById: admin },
    });
    const file = async (ontologyId: string | null, from?: number) => {
      const query = { format: 'csv', ...(from ? { from: new Date(now - from * DAY).toISOString() } : {}) };
      const { body, count, total } = ontologyId
        ? await service.export(ontologyId, admin, answersExportQuerySchema.parse(query))
        : await service.export(null, admin, allAnswersExportQuerySchema.parse(query));
      const ids = rowsOf(body).map((r) => r[MESSAGE_ID]);
      expect([count, total]).toEqual([ids.length, ids.length]);
      // Other specs may share the database
      return ids.filter((id) => [recent, old, kept].includes(id));
    };
    try {
      for (const scope of [ontology.old, null]) {
        retentionDays = 30;
        expect(await file(scope)).toEqual([recent, kept]);
        expect(await file(scope, 60)).toEqual([recent, kept]);
        expect(await file(scope, 45)).toEqual([recent]);
        retentionDays = 0;
        expect(await file(scope)).toEqual([recent, old, kept]);
      }
    } finally {
      retentionDays = 0;
    }
  });

  it('repeats and skips no answer while others arrive, are rated or deleted; stops at 10,000', async () => {
    // 10 answers per chat
    const chats = Array.from({ length: 1_020 }, () => randomUUID());
    await prisma.dataChat.createMany({ data: chats.map((id) => ({ id, name: 'ans974', ontologyId: ontology.big, ownerId: admin })) });
    const all: string[] = [];
    for (let from = 0; from < 10_200; from += 5_100) {
      all.unshift(...(await answers((i) => chats[Math.floor((from + i) / 10)], 5_100, 'complete', from)));
    }
    const expected = all.slice(0, 10_000);

    // Between two pages: a new answer, and the deletion of one not read yet
    const reader = service as unknown as { readPage: (...args: unknown[]) => Promise<unknown> };
    const readPage = reader.readPage.bind(service);
    let read = 0;
    const spy = jest.spyOn(reader, 'readPage').mockImplementation(async (...args) => {
      const page = await readPage(...args);
      read++;
      await answers(chat.big, 1, 'complete', 20_000 + read);
      if (read === 1) await prisma.dataChatMessage.delete({ where: { id: expected[9_000] } });
      return page;
    });
    const file = await service.export(ontology.big, admin, answersExportQuerySchema.parse({ format: 'csv' }));
    spy.mockRestore();
    expect(rowsOf(file.body).map((r) => r[MESSAGE_ID])).toEqual(expected.filter((_, i) => i !== 9_000));
    // 10,200 at first, 20 more while it read and one deleted
    expect(file).toMatchObject({ count: 9_999, total: 10_219, truncated: true });

    const xlsx = await service.export(ontology.big, admin, answersExportQuerySchema.parse({}));
    expect(xlsx).toMatchObject({ count: 10_000, total: 10_219, truncated: true });
  });
});
