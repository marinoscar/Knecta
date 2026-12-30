/**
 * SMC.7 (#642) against a real PostgreSQL: the parts of a generation context as
 * rows (order, the unique position, the version guard under concurrent writes,
 * the foreign keys), a context over 500,000 characters read back identical,
 * and the backfill statement of the migration.
 *
 * Opt-in: runs with ELEMENT_AUTHORING_IT=1 (the spec creates, migrates and
 * drops a database of its own; the user needs CREATEDB) or with
 * CONTEXT_IT_DATABASE=<an already migrated database>, which it only adds its
 * own rows to and removes them. The connection comes from the AUTH_E2E_PG_*
 * variables.
 *
 *   ELEMENT_AUTHORING_IT=1 npx jest --config ./test/jest.config.js semantic-model-context.pg -w 1
 */
import { randomBytes, randomUUID } from 'crypto';
import { readFileSync, readdirSync } from 'fs';
import { join, resolve } from 'path';
import { HttpException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { createFreshDatabase, dropDatabase, migrateDatabase, pgSettings } from './helpers/doctor-pg.helper';
import { GenerationContextService } from '../src/semantic-models/context/generation-context.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { AgentService } from '../src/semantic-models/agent/agent.service';
import { stubLlm } from '../src/semantic-models/agent/__tests__/helpers/generation-stubs';
import { NO_PROGRESS } from '../src/semantic-models/agent/run-progress';
import { ContextImpactService } from '../src/semantic-models/context/context-impact.service';
import { SchemaTablesService } from '../src/semantic-models/context/schema-tables.service';
import { createRegenerationRunSchema } from '../src/semantic-models/dto/create-regeneration-run.dto';
import { loadRegenerationContext } from '../src/semantic-models/regeneration/load-context';
import { SemanticModelRegenerationService } from '../src/semantic-models/regeneration/regeneration.service';
import { storedRuns } from '../src/semantic-models/runs/__tests__/helpers/stored-runs';
import { SemanticModelsService } from '../src/semantic-models/semantic-models.service';
import { selectionOfRun } from '../src/semantic-models/sources/run-selection';
import { asAdmin } from './helpers/people';

const PROVIDED = process.env.CONTEXT_IT_DATABASE;
const describeIf = PROVIDED || process.env.ELEMENT_AUTHORING_IT === '1' ? describe : describe.skip;
const DATABASE = PROVIDED || 'knecta_context_it';
const MIGRATIONS = resolve(__dirname, '../prisma/migrations');

/** The backfill INSERT as the migration ships it. */
function backfillStatement(): string {
  const folder = readdirSync(MIGRATIONS).find((name) => name.includes('context_parts'))!;
  const sql = readFileSync(join(MIGRATIONS, folder, 'migration.sql'), 'utf8');
  return sql.match(/INSERT INTO "semantic_model_context_parts"[\s\S]*?;/)![0];
}

describeIf('Generation context parts on PostgreSQL (SMC.7)', () => {
  let prisma: PrismaClient;
  let service: GenerationContextService;
  const users: string[] = [];
  const models: string[] = [];
  let connectionId: string;
  let author: string;

  /** Over 500,000 characters of one, two and four byte characters, with spaces and line breaks at both ends. */
  const LONG = `  \n\tInicio año ${'é🚀x\r\n## Task\n'.repeat(60_000)}fin \n  `;

  const newUser = async () => {
    const user = await prisma.user.create({ data: { email: `ctx-${randomUUID()}@example.com`, displayName: 'Ana' } });
    users.push(user.id);
    return user.id;
  };
  const asContributor = () => ({ id: author, roles: ['contributor'] });
  const newModel = async (data: Record<string, unknown> = {}) => {
    const model = await prisma.semanticModel.create({ data: { name: 'ctx-it', connectionId, databaseName: 'db', sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } }, ...data } });
    models.push(model.id);
    return model.id;
  };
  const version = async (id: string) => (await prisma.semanticModel.findUniqueOrThrow({ where: { id } })).modelVersion;
  const rows = (semanticModelId: string) => prisma.semanticModelContextPart.findMany({ where: { semanticModelId }, orderBy: { position: 'asc' } });
  const content = (parts: Array<{ kind: string; title: string; text: string }>) => parts.map(({ kind, title, text }) => ({ kind, title, text }));

  beforeAll(async () => {
    if (!PROVIDED) {
      await createFreshDatabase(DATABASE);
      migrateDatabase(DATABASE);
    }
    prisma = new PrismaClient({
      datasourceUrl: `postgresql://${pgSettings.user}:${pgSettings.password}@${pgSettings.host}:${pgSettings.port}/${DATABASE}`,
    });
    await prisma.$connect();
    service = new GenerationContextService(prisma as unknown as PrismaService);
    author = await newUser();
    connectionId = (await prisma.dataConnection.create({ data: { name: `ctx-it-${randomUUID()}`, dbType: 'postgresql', host: 'none', port: 1 } })).id;
  }, 180_000);

  afterAll(async () => {
    if (prisma) {
      await prisma.auditEvent.deleteMany({ where: { targetId: { in: models } } });
      await prisma.semanticModel.deleteMany({ where: { id: { in: models } } });
      await prisma.dataConnection.deleteMany({ where: { id: connectionId } });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
      await prisma.$disconnect();
    }
    if (!PROVIDED) await dropDatabase(DATABASE);
  }, 60_000);

  it('reads a context over 500,000 characters back identical', async () => {
    expect(LONG.length).toBeGreaterThan(500_000);
    const id = await newModel();
    await service.put(id, { context: LONG }, 1, author);
    const out = await service.get(id);
    expect(out.context === LONG).toBe(true);
    expect(out.parts).toHaveLength(1);
    expect(out.parts[0].text === LONG).toBe(true);
    expect(out.length).toBe(LONG.length);
    expect((await prisma.semanticModel.findUniqueOrThrow({ where: { id } })).generationContext === LONG).toBe(true);
    const audit = await prisma.auditEvent.findMany({ where: { targetId: id } });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain('Inicio');
  });

  it('reorders in one write without colliding on the position, and keeps who added a kept part', async () => {
    const id = await newModel();
    const parts = ['one', 'two', 'three'].map((text) => ({ kind: 'file' as const, title: `${text}.md`, text: ` ${text} ` }));
    const first = await service.put(id, { parts }, 1, author);
    const other = await newUser();
    const reversed = [...first.parts].reverse().map((p) => ({ id: p.id, kind: p.kind, title: p.title, text: p.text }));
    const second = await service.put(id, { parts: reversed }, 2, other);
    expect(second.parts.map((p) => [p.id, p.text, p.addedBy?.id])).toEqual([...first.parts].reverse().map((p) => [p.id, p.text, author]));
    expect((await rows(id)).map((r) => r.position)).toEqual([0, 1, 2]);
    expect(await version(id)).toBe(3);
  });

  it('of two writes on the same version one is 409 and leaves nothing behind', async () => {
    const id = await newModel();
    await service.put(id, { context: 'before' }, 1, author);
    const results = await Promise.allSettled([
      service.put(id, { context: 'first writer' }, 2, author),
      service.put(id, { context: 'second writer' }, 2, author),
    ]);
    const won = results.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<any>[];
    const lost = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect([won.length, lost.length]).toEqual([1, 1]);
    expect((lost[0].reason as HttpException).getStatus()).toBe(409);
    expect(await version(id)).toBe(3);
    expect(content(await rows(id))).toEqual([{ kind: 'text', title: '', text: won[0].value.context }]);
    expect(await prisma.auditEvent.count({ where: { targetId: id } })).toBe(2);
  });

  it('a deleted user leaves the part with no author, and a deleted model takes its parts', async () => {
    const id = await newModel();
    const gone = await newUser();
    await service.put(id, { context: 'kept' }, 1, gone);
    await prisma.user.delete({ where: { id: gone } });
    expect((await service.get(id)).parts).toEqual([expect.objectContaining({ text: 'kept', addedBy: null })]);
    await prisma.semanticModel.delete({ where: { id } });
    expect(await rows(id)).toEqual([]);
  });

  it('the migration backfill copies a stored context byte for byte, with its author and time', async () => {
    const editor = await newUser();
    const edited = new Date('2026-01-02T03:04:05.000Z');
    const withEditor = await newModel({
      generationContext: LONG,
      generationContextCreatedById: author,
      generationContextUpdatedById: editor,
      generationContextUpdatedAt: edited,
    });
    const creatorOnly = await newModel({ generationContext: '   ', generationContextCreatedById: author });
    const empty = await newModel({ generationContext: '' });
    const none = await newModel();

    const ids = [withEditor, creatorOnly, empty, none];
    let copied: any[] = [];
    const undo = new Error('undo');
    // Rolled back: the backfill runs over every model of the database
    await expect(
      prisma.$transaction(
        async (tx) => {
          await tx.semanticModelContextPart.deleteMany();
          await tx.$executeRawUnsafe(backfillStatement());
          copied = await tx.semanticModelContextPart.findMany({ where: { semanticModelId: { in: ids } } });
          throw undo;
        },
        { timeout: 60_000 },
      ),
    ).rejects.toBe(undo);

    const of = (id: string) => copied.filter((p) => p.semanticModelId === id);
    const createdAt = (await prisma.semanticModel.findUniqueOrThrow({ where: { id: creatorOnly } })).createdAt;
    expect(of(withEditor)).toHaveLength(1);
    expect(of(withEditor)[0]).toMatchObject({ kind: 'text', title: '', position: 0, addedById: editor, addedAt: edited });
    expect(Buffer.from(of(withEditor)[0].text).equals(Buffer.from(LONG))).toBe(true);
    expect(of(creatorOnly)).toEqual([expect.objectContaining({ text: '   ', addedById: author, addedAt: createdAt })]);
    expect(of(empty)).toEqual([]);
    expect(of(none)).toEqual([]);
  });

  // SCE.7 (#1341): the real run, discovery and merge on a warehouse in the same database; the chat model is a stub
  describe('what a changed context updates (#1341)', () => {
    const SCHEMA = 'sce_change';
    const settings = { getSettings: async () => ({}) } as any;
    let discovery: DiscoveryService;
    let regeneration: SemanticModelRegenerationService;
    let warehouseId: string;

    const metric = (name: string, expression: string, dataset: string) => ({
      name, expression, datasets: [dataset], description: `${name} metric`, question: `What is ${name}?`, synonyms: [],
    });
    const metrics = (orders: string, customers: string) => ({
      metrics: [metric('average_order', orders, 'orders'), metric('customer_reach', customers, 'customers')],
    });
    const BEFORE = metrics(
      'SUM(orders.amount) / NULLIF(COUNT(DISTINCT orders.customer_id), 0)',
      'SUM(LENGTH(customers.name)) / NULLIF(COUNT(customers.id), 0)',
    );
    const AFTER = metrics(
      'SUM(orders.amount) / NULLIF(COUNT(orders.id), 0)',
      'MAX(LENGTH(customers.name)) / NULLIF(COUNT(customers.id), 0)',
    );

    /** The stubbed chat model; `suffix` ends every description it writes, so a new version differs. */
    function chatModel(suffix: string, proposed: unknown, described: string[]) {
      const llm = stubLlm({}, proposed);
      const structured = llm.withStructuredOutput;
      (llm as any).withStructuredOutput = (schema: unknown, options?: { name?: string }) => {
        const runnable = structured(schema, options);
        if (options?.name !== 'describe_dataset') return runnable;
        return {
          invoke: async (messages: Array<{ content: unknown }>) => {
            const out: any = await runnable.invoke(messages);
            described.push(out.parsed.dataset.name);
            out.parsed.dataset.description += suffix;
            for (const field of out.parsed.fields) field.description += suffix;
            return out;
          },
        };
      };
      return llm;
    }

    async function execute(runId: string, llm: ReturnType<typeof chatModel>) {
      const run = await prisma.semanticModelRun.findUniqueOrThrow({ where: { id: runId } });
      const agent = new AgentService(
        discovery,
        prisma as unknown as PrismaService,
        { getDefaultProvider: async () => 'openai', modelFacts: async () => [], getSemanticModelPhaseModels: async () => ({ models: llm, info: {} }) } as any,
        settings,
        { getSpecText: async () => '' } as any,
      );
      const loaded = await loadRegenerationContext(prisma as unknown as PrismaService, run);
      const { graph, initialState } = await agent.createAgentGraph(
        selectionOfRun(run), author, runId, NO_PROGRESS, () => undefined, undefined, run.name ?? undefined, undefined, loaded,
      );
      await graph.invoke(initialState as any);
      return prisma.semanticModelRun.findUniqueOrThrow({ where: { id: runId } });
    }

    beforeAll(async () => {
      process.env.ENCRYPTION_KEY ||= randomBytes(32).toString('base64');
      await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
      for (const statement of [
        `CREATE SCHEMA ${SCHEMA}`,
        `CREATE TABLE ${SCHEMA}.customers (id integer PRIMARY KEY, name varchar(100))`,
        `CREATE TABLE ${SCHEMA}.orders (id integer PRIMARY KEY, customer_id integer REFERENCES ${SCHEMA}.customers (id), status varchar(30), amount numeric(10,2))`,
        `INSERT INTO ${SCHEMA}.customers SELECT i, 'Cliente ' || i FROM generate_series(1, 3) i`,
        `INSERT INTO ${SCHEMA}.orders SELECT i, 1 + i % 3, 'open', 10 * i FROM generate_series(1, 9) i`,
      ]) {
        await prisma.$executeRawUnsafe(statement);
      }
      warehouseId = (
        await prisma.dataConnection.create({
          data: {
            name: `ctx-change-${randomUUID()}`, dbType: 'postgresql', host: pgSettings.host, port: pgSettings.port, databaseName: DATABASE,
            username: pgSettings.user, encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()), useSsl: false, lastTestResult: true, ownerUserId: author,
          },
        })
      ).id;
      discovery = new DiscoveryService(prisma as unknown as PrismaService);
      regeneration = new SemanticModelRegenerationService(
        prisma as unknown as PrismaService,
        discovery,
        new SemanticModelsService(prisma as unknown as PrismaService),
        service,
        storedRuns(prisma),
      );
    }, 60_000);

    afterAll(async () => {
      if (!warehouseId) return;
      const built = await prisma.semanticModel.findMany({ where: { connectionId: warehouseId }, select: { id: true } });
      models.push(...built.map((m) => m.id));
      await prisma.semanticModelRun.deleteMany({ where: { connectionId: warehouseId } });
      await prisma.semanticModel.deleteMany({ where: { connectionId: warehouseId } });
      await prisma.dataConnection.deleteMany({ where: { id: warehouseId } });
      await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    }, 60_000);

    it('regenerates only the affected datasets and their metrics; an accepted element stays and its new version waits', async () => {
      const described: string[] = [];
      const { id: firstRun } = await new SemanticModelsService(prisma as unknown as PrismaService, undefined, undefined, undefined, storedRuns(prisma))
        .createRun(
          { name: `ctx-change-${randomUUID()}`, selection: ['orders', 'customers'].map((table) => ({ connectionId: warehouseId, database: DATABASE, schema: SCHEMA, table })) } as any,
          asAdmin(author),
        );
      const first = await execute(firstRun, chatModel('', BEFORE, described));
      expect(first.status).toBe('completed');
      expect(described.sort()).toEqual(['customers', 'orders']);
      const modelId = first.semanticModelId!;
      const stored = async () => (await prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } })) as any;
      const definition = async () => (await stored()).model.semantic_model[0];
      const datasetOf = async (name: string) => (await definition()).datasets.find((d: any) => d.name === name);
      const metricOf = async (name: string) => (await definition()).metrics.find((m: any) => m.name === name);
      const amountRow = () =>
        prisma.semanticModelElement.findUniqueOrThrow({ where: { semanticModelId_kind_key: { semanticModelId: modelId, kind: 'field', key: 'orders.amount' } } });
      await prisma.semanticModelElement.update({ where: { id: (await amountRow()).id }, data: { reviewStatus: 'accepted' } });
      const customers = await datasetOf('customers');
      const reach = await metricOf('customer_reach');
      const average = await metricOf('average_order');
      const amount = (await datasetOf('orders')).fields.find((f: any) => f.name === 'amount');
      expect([reach, average, amount]).not.toContain(undefined);

      const parts = [{ kind: 'file' as const, title: 'orders.md', text: `## Table ${SCHEMA}.orders\n\nAmounts in ${SCHEMA}.orders are in colones.\n` }];
      const impacts = new ContextImpactService(
        prisma as unknown as PrismaService,
        service,
        new SchemaTablesService(prisma as unknown as PrismaService, discovery),
      );
      const impact = await impacts.impact(modelId, parts, asAdmin(author));
      expect(impact).toMatchObject({ everything: false, datasets: ['orders'], metrics: ['average_order'], unchanged: false });

      const saved = await service.put(modelId, { parts }, (await stored()).modelVersion, author);
      const run = await regeneration.createRun(
        modelId,
        createRegenerationRunSchema.parse({ scope: 'context_change', datasets: impact.datasets }),
        asAdmin(author),
        saved.modelVersion,
      );
      expect((await prisma.semanticModelRun.findUniqueOrThrow({ where: { id: run.id } })).plan).toMatchObject({
        kind: 'regeneration', scope: 'context_change', datasets: ['orders'], tables: [`${SCHEMA}.orders`], includeMetrics: true,
      });

      described.length = 0;
      const second = await execute(run.id, chatModel(' (in colones)', AFTER, described));

      expect(second.status).toBe('completed');
      expect((second.report as any).regeneration).toMatchObject({ scope: 'context_change', datasets: ['orders'] });
      expect(described).toEqual(['orders']);
      // The other dataset and its metric are as they were
      expect(await datasetOf('customers')).toEqual(customers);
      expect(await metricOf('customer_reach')).toEqual(reach);
      // What nobody decided on is the new version, the metric of the affected dataset too
      const orders = await datasetOf('orders');
      expect(orders.fields.find((f: any) => f.name === 'status').description).toContain('(in colones)');
      expect((await metricOf('average_order')).expression).not.toEqual(average.expression);
      // The accepted field did not change; its new version waits to be compared
      expect(orders.fields.find((f: any) => f.name === 'amount')).toEqual(amount);
      const row = await amountRow();
      expect(row.reviewStatus).toBe('accepted');
      expect(row.proposal).toMatchObject({ source: 'regeneration', runId: run.id });
      expect(JSON.stringify((row.proposal as any).fragment)).toContain('(in colones)');

      // Two versions of the history: the context change with its counts, then the update
      const versions = await prisma.changeVersion.findMany({ where: { semanticModelId: modelId }, orderBy: { version: 'desc' }, take: 2 });
      expect(versions.map((v) => v.action)).toEqual(['regenerated', 'context_updated']);
      expect(versions[0].summary).toMatchObject({ regenerationScope: 'context_change' });
      expect(versions[0].summary).not.toHaveProperty('contextChange');
      expect((versions[1].summary as any).contextChange).toEqual({
        notesAdded: 0, notesChanged: 0, notesRemoved: 0, filesAdded: 1, filesReplaced: 0, filesRemoved: 0,
      });
    });
  });
});
