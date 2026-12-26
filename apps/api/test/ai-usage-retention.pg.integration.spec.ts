/**
 * #994: retention of the AI usage ledger, against a real PostgreSQL through a
 * real Prisma client.
 *
 * It deletes across the whole table, so it makes, migrates and drops its own
 * database. Opt-in, with the switches of helpers/auth-pg.helper.
 *
 *   AUTH_E2E_IT=1 npx jest --config ./test/jest.config.js ai-usage-retention.pg -w 1
 *
 * The database is not in UTC, so a day taken in its own zone would fail.
 */
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import {
  AI_USAGE_RETENTION_BATCH_SIZE as BATCH,
  AiUsageRetentionService,
} from '../src/ai-usage/retention/ai-usage-retention.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { DEFAULT_SYSTEM_SETTINGS } from '../src/common/types/settings.types';
import { createFreshDatabase, describeAuthPg, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/auth-pg.helper';

const DB = 'knecta_ai_usage_retention_994';
const NOW = new Date('2026-12-24T05:20:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
/** The UTC day `days` before `now`. */
const dayBefore = (now: Date, days: number) => new Date(new Date(now.getTime() - days * DAY_MS).toISOString().slice(0, 10));

jest.setTimeout(180_000);

describeAuthPg('AI usage retention on PostgreSQL (#994)', () => {
  let prisma: PrismaClient;
  let service: AiUsageRetentionService;
  const userId = randomUUID();
  let warn: jest.SpyInstance;

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    const admin = await openClient(DB);
    await admin.query(`ALTER DATABASE "${DB}" SET timezone = 'Pacific/Kiritimati'`); // 14 hours ahead of UTC
    await admin.end();
    const url = `postgresql://${pgSettings.user}:${encodeURIComponent(pgSettings.password)}@${pgSettings.host}:${pgSettings.port}/${DB}`;
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await prisma.$connect();
    service = new AiUsageRetentionService(prisma as any, new SystemSettingsService(prisma as any));
    await prisma.user.create({ data: { id: userId, email: 'ana.herrera@example.com' } });
    for (const level of ['log', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await prisma?.$disconnect();
    await dropDatabase(DB);
  });

  beforeEach(async () => {
    warn.mockClear();
    await prisma.aiUsageEvent.deleteMany();
    await prisma.auditEvent.deleteMany();
    await prisma.systemSettings.deleteMany();
  });

  const seed = async (usageDate: Date, count = 1, countsTowardCap = true) =>
    prisma.aiUsageEvent.createMany({
      data: Array.from({ length: count }, () => ({
        usageDate, occurredAt: usageDate, userId, feature: countsTowardCap ? 'data_agent' : 'benchmarks', kind: 'chat',
        provider: 'openai', model: 'gpt-5.5', inputTokens: 100, outputTokens: 20, totalTokens: 120, countsTowardCap,
      })),
    });
  const store = async (retentionDays: unknown) =>
    prisma.systemSettings.create({ data: { key: 'global', value: { ...DEFAULT_SYSTEM_SETTINGS, aiUsage: { retentionDays } } as any } });
  const days = async () =>
    (await prisma.aiUsageEvent.findMany({ orderBy: { usageDate: 'asc' } })).map((row) => row.usageDate.toISOString().slice(0, 10));

  it('with 365, deletes a row of 366 days ago, keeps one of 365, and audits once', async () => {
    await store(365);
    await seed(dayBefore(NOW, 366));
    await seed(dayBefore(NOW, 365));
    await seed(dayBefore(NOW, 0));

    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed', retentionDays: 365, cutoff: '2025-12-24', deleted: 1, batches: 1, complete: true });
    expect(await days()).toEqual(['2025-12-24', '2026-12-24']);
    const audit = await prisma.auditEvent.findMany();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: null, action: 'ai_usage.purged', meta: { cutoff: '2025-12-24', deleted: 1 } });

    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ deleted: 0, batches: 0 });
    expect(await prisma.auditEvent.count()).toBe(1);
  });

  it('with the setting missing, 365 applies', async () => {
    await seed(dayBefore(NOW, 366));
    await seed(dayBefore(NOW, 365));
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ retentionDays: 365, deleted: 1 });
    expect(await days()).toEqual(['2025-12-24']);
  });

  it('with 0, and with an invalid stored value, deletes nothing', async () => {
    await seed(dayBefore(NOW, 4000));
    await store(0);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'disabled' });
    expect(warn).not.toHaveBeenCalled();

    await prisma.systemSettings.deleteMany();
    await store(3);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'settings_unavailable' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(await prisma.aiUsageEvent.count()).toBe(1);
    expect(await prisma.auditEvent.count()).toBe(0);
  });

  /** What a person has used of a day's budget. */
  const countedOn = async (day: Date) =>
    prisma.aiUsageEvent.aggregate({ where: { userId, usageDate: day, countsTowardCap: true }, _sum: { totalTokens: true }, _count: true });

  it('leaves what a person used today as it is, with the shortest period', async () => {
    const now = new Date();
    await store(7);
    await seed(dayBefore(now, 0), 3);
    await seed(dayBefore(now, 0), 2, false);
    await seed(dayBefore(now, 8), 4);
    const before = await countedOn(dayBefore(now, 0));
    expect(before).toEqual({ _sum: { totalTokens: 360 }, _count: 3 });

    await expect(service.purgeExpired({ now })).resolves.toMatchObject({ deleted: 4 });
    expect(await countedOn(dayBefore(now, 0))).toEqual(before);
    expect(await prisma.aiUsageEvent.count()).toBe(5);
  });

  it('never deletes a row of today, even when the cut-off is wrong and lies in the future', async () => {
    const now = new Date();
    await store(7);
    await seed(dayBefore(now, 0), 3);
    await seed(dayBefore(now, 1), 2);
    const before = await countedOn(dayBefore(now, 0));

    // A clock 30 days ahead: the cut-off is 23 days after today
    const result = await service.purgeExpired({ now: new Date(now.getTime() + 30 * DAY_MS) });

    expect(result.cutoff! > now.toISOString().slice(0, 10)).toBe(true);
    expect(result.deleted).toBe(2);
    expect(await countedOn(dayBefore(now, 0))).toEqual(before);
  });

  it('deletes 12,000 expired rows in three batches', async () => {
    await seed(dayBefore(NOW, 400), BATCH);
    await seed(dayBefore(NOW, 401), 7_000);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ deleted: 12_000, batches: 3, complete: true });
    expect(await prisma.aiUsageEvent.count()).toBe(0);
  });
});
