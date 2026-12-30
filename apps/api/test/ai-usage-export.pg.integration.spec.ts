/**
 * #993 against a real PostgreSQL: the rows, the order and the totals of each
 * file of the usage export, read in small batches.
 *
 * Opt-in: runs with SEMANTIC_AUTHORING_IT=1. The connection comes from the
 * AUTH_E2E_PG_* variables; the user needs CREATEDB: the spec creates, migrates
 * and drops a database of its own.
 *
 *   SEMANTIC_AUTHORING_IT=1 npx jest --config ./test/jest.config.js ai-usage-export.pg -w 1
 */
import { PrismaClient } from '@prisma/client';
import { AiUsageExportService } from '../src/ai-usage/ai-usage-export.service';
import { AiUsageStatsService } from '../src/ai-usage/ai-usage-stats.service';
import { aiUsageExportQuerySchema } from '../src/ai-usage/dto/ai-usage-query.dto';
import { TokenBudgetService } from '../src/ai-usage/token-budget.service';
import { addDays, usageDayOf } from '../src/ai-usage/usage-day';
import { ModelNamesService } from '../src/llm/model-names.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { createFreshDatabase, dropDatabase, migrateDatabase, pgSettings } from './helpers/auth-pg.helper';
import { usageRow } from './helpers/usage-ledger.helper';

const describeIfDb = process.env.SEMANTIC_AUTHORING_IT === '1' ? describe : describe.skip;

const DB = 'knecta_993_usage_export';
const ACTOR = '00000000-0000-4000-8000-000000000001';
const EMAILS = ['lucia.fernandez', 'Mateo.vargas', 'ximena.rojas', '=1+1', '+suma', '-resta', '@mencion', 'coma,y"comillas'].map((name) => `${name}@example.com`);
const id = (i: number) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
const TOKENS = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens', 'embeddingTokens', 'totalTokens'] as const;
const SNAKE_TOKENS = 'input_tokens,cached_input_tokens,output_tokens,reasoning_tokens,embedding_tokens,total_tokens';

describeIfDb('AI usage export on PostgreSQL (#993)', () => {
  jest.setTimeout(180_000);
  const to = addDays(usageDayOf(new Date()), -1);
  const from = addDays(to, -9);
  let prisma: PrismaClient;
  let service: AiUsageExportService;
  let stats: AiUsageStatsService;

  const open = (query: object = {}) => service.export(ACTOR, aiUsageExportQuerySchema.parse({ from, to, ...query }));
  const read = async (query: object = {}) => {
    const file = await open(query);
    let text = '';
    for await (const chunk of file.chunks) text += chunk;
    return { ...file, text };
  };
  const rowsOf = async (query: object) => JSON.parse((await read({ ...query, format: 'json' })).text).rows as any[];

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    const { host, port, user, password } = pgSettings;
    prisma = new PrismaClient({ datasources: { db: { url: `postgresql://${user}:${password}@${host}:${port}/${DB}` } } });
    const db = prisma as unknown as PrismaService;
    const settings = new SystemSettingsService(db);
    stats = new AiUsageStatsService(db, settings, new TokenBudgetService(db, settings), new ModelNamesService(db));
    await prisma.user.createMany({ data: EMAILS.map((email, i) => ({ id: id(i), email })) });
    await prisma.aiUsageEvent.createMany({
      data: Array.from({ length: 600 }, (_, i) => {
        const day = addDays(to, -(i % 10));
        const row = usageRow(day, i % 9 === 8 ? null : id(i % 9), { inputTokens: i, cachedInputTokens: i % 7, outputTokens: 3 * i }, {
          feature: i % 4 ? 'data_agent' : 'deep_research',
          model: i % 3 ? 'gpt-5' : 'gpt-5-mini',
        });
        // Several calls at the same moment
        return { ...row, occurredAt: new Date(Date.parse(day) + (i % 5) * 3_600_000), estimated: i % 2 === 0 };
      }),
    });
  });
  beforeEach(() => {
    service = new AiUsageExportService(prisma as unknown as PrismaService, new ModelNamesService(prisma as unknown as PrismaService));
    service.limits.batchRows = 7;
  });
  afterAll(async () => {
    await prisma?.$disconnect();
    await dropDatabase(DB);
  });

  it('has the columns of each detail in order, and prints the first lines', async () => {
    const files = {
      daily: `date,user_email,calls,${SNAKE_TOKENS}`,
      daily_feature_model: `date,user_email,feature,provider,model,calls,${SNAKE_TOKENS},model_display_name,provider_name`,
      calls: `occurred_at,user_email,feature,kind,provider,model,${SNAKE_TOKENS},counts_toward_cap,estimated,model_display_name,provider_name`,
    };
    for (const [detail, header] of Object.entries(files)) {
      const { text, count, total, truncated } = await read({ detail });
      const lines = text.trimEnd().split('\r\n');
      expect(lines[0]).toBe(header);
      expect([lines.length - 1, total, truncated]).toEqual([count, count, false]);
      // JSON has the same fields in the same order
      const rows = await rowsOf({ detail });
      expect(rows).toHaveLength(count);
      expect(Object.keys(rows[0]).join().replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)).toBe(header);
      process.stdout.write(`${lines.slice(0, 3).join('\n')}\n`);
    }
  });

  it('names the registered model of the calls in the last two columns, and changes no row (#1395)', async () => {
    const before = await prisma.aiUsageEvent.findMany({ orderBy: { id: 'asc' } });
    const row = await prisma.llmProvider.create({
      data: { name: 'Main account', type: 'openai', encryptedConfig: 'none', models: { create: { model: 'gpt-5-mini', name: 'Fast model' } } },
    });
    for (const detail of ['daily_feature_model', 'calls']) {
      const rows = await rowsOf({ detail });
      expect(new Set(rows.map((r) => [r.model, r.modelDisplayName, r.providerName].join()))).toEqual(new Set(['gpt-5-mini,Fast model,Main account', 'gpt-5,,']));
      expect((await read({ detail })).text).toContain(',Fast model,Main account\r\n');
    }
    const { byModel } = await stats.getSummary(aiUsageExportQuerySchema.parse({ from, to }));
    expect(Object.fromEntries(byModel.map((m) => [m.model, [m.displayName, m.providerName]]))).toEqual({ 'gpt-5-mini': ['Fast model', 'Main account'], 'gpt-5': [null, null] });
    expect(await prisma.aiUsageEvent.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
    await prisma.llmProvider.delete({ where: { id: row.id } });
  });

  it('adds up to the totals of the summary, with every filter', async () => {
    for (const filter of [{}, { userId: id(2) }, { feature: 'deep_research' }, { model: 'gpt-5' }, { userId: id(4), feature: 'data_agent', model: 'gpt-5-mini' }, { model: 'none' }]) {
      const { totals } = await stats.getSummary(aiUsageExportQuerySchema.parse({ from, to, ...filter }));
      for (const detail of ['daily', 'daily_feature_model', 'calls']) {
        const rows = await rowsOf({ ...filter, detail });
        const sum = (name: string) => rows.reduce((all, row) => all + row[name], 0);
        expect(detail === 'calls' ? rows.length : sum('calls')).toBe(totals.calls);
        for (const name of TOKENS) expect(sum(name)).toBe(totals[name]);
      }
    }
  });

  it('orders days by date and email and calls newest first, each row once whatever the batch', async () => {
    const byDay = (await rowsOf({ detail: 'daily_feature_model' })).map((r) => [r.date, r.userEmail ?? '', r.feature, r.provider, r.model].join(' '));
    expect(byDay).toEqual([...new Set(byDay)].sort());
    const times = (await rowsOf({ detail: 'calls' })).map((r) => r.occurredAt);
    expect(times).toEqual([...times].sort().reverse());
    for (const detail of ['daily', 'daily_feature_model', 'calls']) {
      const small = await rowsOf({ detail });
      service.limits.batchRows = 5_000;
      expect(await rowsOf({ detail })).toEqual(small);
      service.limits.batchRows = 7;
    }
  });

  it('neutralises an email that a spreadsheet would run, and leaves a deleted person empty', async () => {
    const lines = (await read({ from: to })).text.split('\r\n');
    const cells = lines.slice(1, -1).map((line) => line.slice(line.indexOf(',') + 1));
    for (const start of ["'=1+1@", "'+suma@", "'-resta@", "'@mencion@", '"coma,y""comillas@', ',']) {
      expect(cells.filter((cell) => cell.startsWith(start))).toHaveLength(1);
    }
    expect(lines.some((line) => /,[=+\-@]/.test(line))).toBe(false);
  });

  it('cuts the calls at the limit, keeping the newest, and never cuts the days', async () => {
    const all = await rowsOf({ detail: 'calls' });
    service.limits.maxCalls = 20;
    expect(await open({ detail: 'calls' })).toMatchObject({ count: 20, total: 600, truncated: true });
    expect(await rowsOf({ detail: 'calls' })).toEqual(all.slice(0, 20));
    expect(await open({ detail: 'daily' })).toMatchObject({ count: 90, total: 90, truncated: false });
  });

  it('reads a batch only when the reader asks for it', async () => {
    const query = jest.spyOn(prisma, '$queryRaw');
    const { chunks } = await open({ detail: 'calls' });
    expect(query).toHaveBeenCalledTimes(1); // the count
    await chunks.next(); // the header
    expect(query).toHaveBeenCalledTimes(1);
    await chunks.next();
    expect(query).toHaveBeenCalledTimes(2);
    await chunks.next();
    expect(query).toHaveBeenCalledTimes(3);
    await chunks.return();
    expect(query).toHaveBeenCalledTimes(3);
    // 9 people a day: a day in two batches of at most 7, and 10 days
    query.mockClear();
    await read({ detail: 'daily' });
    expect(query).toHaveBeenCalledTimes(1 + 20);
    // Three days fit in a batch of 30: four batches
    service.limits.batchRows = 30;
    query.mockClear();
    await read({ detail: 'daily' });
    expect(query).toHaveBeenCalledTimes(1 + 4);
    query.mockRestore();
  });

  it('leaves out a call that ends after the export started', async () => {
    const file = await open({ detail: 'calls' });
    const late = await prisma.aiUsageEvent.create({ data: { ...usageRow(to, id(0), { inputTokens: 1 }), occurredAt: new Date(Date.now() + 60_000) } });
    let text = '';
    for await (const chunk of file.chunks) text += chunk;
    expect(text.trimEnd().split('\r\n')).toHaveLength(601);
    await prisma.aiUsageEvent.delete({ where: { id: late.id } });
  });
});
