/**
 * #741: retention of the traces of AI suggestions and drafts on a semantic
 * model, against a real PostgreSQL through a real Prisma client.
 *
 * It deletes across the whole database, so it makes, migrates and drops its
 * own. Opt-in like `trace-retention.pg`: AUTH_E2E_IT=1, a user with CREATEDB,
 * and the AUTH_E2E_PG_* variables of ./helpers/auth-pg.helper.
 *
 *   AUTH_E2E_IT=1 npx jest --config ./test/jest.config.js semantic-model-trace-retention.pg -w 1
 *
 * The database is not in UTC, so a cut-off compared without its zone would fail the boundary rows.
 */
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  SEMANTIC_MODEL_TRACE_RETENTION_BATCH_SIZE as BATCH,
  SemanticModelTraceRetentionService,
} from '../src/semantic-models/trace-retention/semantic-model-trace-retention.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { DEFAULT_SYSTEM_SETTINGS } from '../src/common/types/settings.types';
import { createFreshDatabase, describeAuthPg, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/auth-pg.helper';

const DB = 'knecta_sm_trace_retention_e2e';
const NOW = new Date('2026-12-24T05:10:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
/** `days` before the 90-day cut-off; negative is after it. */
const beforeCutoff = (days: number) => new Date(NOW.getTime() - (90 + days) * DAY_MS);
const MINUTE = 1 / 1440;

jest.setTimeout(180_000);

describeAuthPg('semantic model trace retention on PostgreSQL (#741)', () => {
  let prisma: PrismaClient;
  let settings: SystemSettingsService;
  let service: SemanticModelTraceRetentionService;
  const ids = { user: randomUUID(), connection: randomUUID(), model: randomUUID(), run: randomUUID(), ontology: randomUUID(), chat: randomUUID(), message: randomUUID() };

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    const admin = await openClient(DB);
    await admin.query(`ALTER DATABASE "${DB}" SET timezone = 'America/Costa_Rica'`);
    await admin.end();
    const url = `postgresql://${pgSettings.user}:${encodeURIComponent(pgSettings.password)}@${pgSettings.host}:${pgSettings.port}/${DB}`;
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await prisma.$connect();
    settings = new SystemSettingsService(prisma as any);
    service = new SemanticModelTraceRetentionService(prisma as any, settings);

    await prisma.user.create({ data: { id: ids.user, email: 'ana.herrera@example.com' } });
    await prisma.dataConnection.create({ data: { id: ids.connection, name: 'it', dbType: 'postgresql', host: 'localhost', port: 5432 } });
    await prisma.semanticModel.create({
      data: { id: ids.model, name: 'it', connectionId: ids.connection, databaseName: 'db', sources: { create: { key: 'main', connectionId: ids.connection, databaseName: 'db', position: 0 } } },
    });
    await prisma.semanticModelRun.create({ data: { id: ids.run, connectionId: ids.connection, databaseName: 'db' } });
    await prisma.ontology.create({ data: { id: ids.ontology, name: 'it', semanticModelId: ids.model } });
    await prisma.dataChat.create({ data: { id: ids.chat, name: 'it', ontologyId: ids.ontology, ownerId: ids.user } });
    await prisma.dataChatMessage.create({ data: { id: ids.message, chatId: ids.chat, role: 'assistant', content: 'answer' } });
    for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await prisma?.$disconnect();
    await dropDatabase(DB);
  });

  beforeEach(async () => {
    await prisma.llmTrace.deleteMany();
    await prisma.auditEvent.deleteMany();
    await prisma.systemSettings.deleteMany();
  });

  type Owner = Pick<Prisma.LlmTraceCreateManyInput, 'semanticModelId' | 'semanticModelRunId' | 'messageId'>;
  const seed = async (owner: Owner, createdAt: Date, count = 1, phase = 'queryDraft') =>
    prisma.llmTrace.createMany({
      data: Array.from({ length: count }, (_, callIndex) => ({
        ...owner, phase, callIndex, purpose: 'test', provider: 'openai', model: 'gpt-5.5', promptMessages: [], responseContent: 'x',
        startedAt: createdAt, completedAt: createdAt, durationMs: 1, createdAt,
      })),
    });

  /** Rows older than the cut-off, and the rest, per owner. */
  const counts = async () => {
    const [row] = await prisma.$queryRaw<Record<string, number>[]>`
      SELECT count(*) FILTER (WHERE semantic_model_id IS NOT NULL AND created_at < ${beforeCutoff(0)}::timestamptz)::int AS "oldModel",
             count(*) FILTER (WHERE semantic_model_id IS NOT NULL AND created_at >= ${beforeCutoff(0)}::timestamptz)::int AS "recentModel",
             count(*) FILTER (WHERE semantic_model_run_id IS NOT NULL)::int AS "run",
             count(*) FILTER (WHERE message_id IS NOT NULL)::int AS "message"
      FROM llm_traces`;
    return row;
  };

  it('deletes old draft and suggestion traces; run, message and recent traces stay', async () => {
    await seed({ semanticModelId: ids.model }, beforeCutoff(MINUTE), 3);
    await seed({ semanticModelId: ids.model }, beforeCutoff(400), 2, 'suggest');
    await seed({ semanticModelId: ids.model }, beforeCutoff(0), 1); // exactly the cut-off is not older than it
    await seed({ semanticModelId: ids.model }, beforeCutoff(-MINUTE), 3);
    await seed({ semanticModelRunId: ids.run }, beforeCutoff(400), 2, 'describe');
    await seed({ messageId: ids.message }, beforeCutoff(400), 2, 'sql');
    const before = await counts();
    expect(before).toEqual({ oldModel: 5, recentModel: 4, run: 2, message: 2 });

    // No settings row: the default of 90 days
    const result = await service.purgeExpired({ now: NOW });

    expect(result).toMatchObject({ status: 'completed', retentionDays: 90, cutoff: beforeCutoff(0).toISOString(), tracesDeleted: 5, batches: 1, complete: true });
    const after = await counts();
    expect(after).toEqual({ oldModel: 0, recentModel: 4, run: 2, message: 2 });
    process.stdout.write(`semantic model trace retention: before ${JSON.stringify(before)}, after ${JSON.stringify(after)}\n`);

    const audit = await prisma.auditEvent.findMany();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: null, action: 'semantic_model.traces_purged', targetId: 'llm_traces' });
    expect(audit[0].meta).toEqual({ tracesDeleted: 5, cutoff: beforeCutoff(0).toISOString(), retentionDays: 90, batches: 1, complete: true });

    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ tracesDeleted: 0, batches: 0 });
    expect(await prisma.auditEvent.count()).toBe(1);
  });

  it('follows the setting an administrator patches, and 0 keeps everything', async () => {
    await prisma.systemSettings.create({ data: { key: 'global', value: DEFAULT_SYSTEM_SETTINGS as any } });
    await seed({ semanticModelId: ids.model }, beforeCutoff(400), 2);
    await seed({ semanticModelId: ids.model }, beforeCutoff(-80), 1); // 10 days old

    await settings.patchSettings({ semanticModel: { traces: { retentionDays: 0 } } } as any, ids.user);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'disabled' });
    expect(await prisma.llmTrace.count()).toBe(3);

    // A patch of another block leaves the period as it is
    await settings.patchSettings({ semanticModel: { domains: { max: 5 } } } as any, ids.user);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'disabled' });

    await settings.patchSettings({ semanticModel: { traces: { retentionDays: 7 } } } as any, ids.user);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ retentionDays: 7, tracesDeleted: 3 });
    expect(await prisma.llmTrace.count()).toBe(0);
  });

  it(`works through several batches of ${BATCH}`, async () => {
    await seed({ semanticModelId: ids.model }, beforeCutoff(1), BATCH);
    await seed({ semanticModelId: ids.model }, beforeCutoff(2), 7);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ tracesDeleted: BATCH + 7, batches: 2, complete: true });
    expect(await prisma.llmTrace.count()).toBe(0);
  });
});
