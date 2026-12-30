/**
 * SMQ.16 (#324) against a real PostgreSQL: schema drift of a stored model on
 * the fixture database (new table, new column, removed column, changed type)
 * through the real discovery service and PostgreSQL driver, and the creation
 * of a regeneration run through Prisma (plan, If-Match, one live run, scope
 * errors, audit with counts only). No model call.
 *
 * Opt-in: runs only when SMQ_REGEN_IT_DATABASE names a throwaway database with
 * all migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT
 * / POSTGRES_USER / POSTGRES_PASSWORD. The same database plays the warehouse:
 * the test drops and recreates the schema knecta_bench in it, and creates and
 * deletes its own user, connection and semantic model (cascade).
 *   SMQ_REGEN_IT_DATABASE=smq_324 POSTGRES_HOST=127.0.0.1 POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js semantic-model-regeneration.pg
 */
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import { HttpException } from '@nestjs/common';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { buildFixtureData, insertStatements, TABLE_ORDER, FIXTURE_SCHEMA } from '../src/benchmarks/packs/knecta-fixture/data';
import { buildOsiModel } from '../src/benchmarks/packs/knecta-fixture/osi-model';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { definitionOf } from '../src/semantic-models/elements/element-document';
import { SemanticModelsService } from '../src/semantic-models/semantic-models.service';
import { loadRegenerationContext } from '../src/semantic-models/regeneration/load-context';
import { SemanticRunJobs } from '../src/semantic-models/runs/semantic-run-jobs.service';
import { SemanticModelRegenerationService } from '../src/semantic-models/regeneration/regeneration.service';
import { GenerationContextService } from '../src/semantic-models/context/generation-context.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { asAdmin } from './helpers/people';

const database = process.env.SMQ_REGEN_IT_DATABASE;
/** The work of a run never ends here: these tests look at what a request stores. */
const idle = { createAgentGraph: () => new Promise(() => undefined), describeLlm: async () => null, assertLlmConfigured: async () => undefined };

const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

async function sql(statements: string) {
  const client = new Client({ ...pg, database });
  await client.connect();
  try {
    await client.query(statements);
  } finally {
    await client.end();
  }
}

async function errorOf(p: Promise<unknown>): Promise<{ status: number; body: any }> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException) return { status: e.getStatus(), body: e.getResponse() };
    throw e;
  }
  throw new Error('expected an error');
}

describeIfDb('Regeneration and schema drift on PostgreSQL (integration, no model call)', () => {
  jest.setTimeout(120000);
  let prisma: PrismaClient;
  let service: SemanticModelRegenerationService;
  let userId: string;
  let connectionId: string;
  let modelId: string;

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'smq-324-regen-it-key-32-bytes!!!';
    const schemaSql = fs.readFileSync(path.join(__dirname, '../src/benchmarks/packs/knecta-fixture/schema.sql'), 'utf8');
    const data = buildFixtureData();
    await sql(schemaSql);
    for (const name of TABLE_ORDER) for (const statement of insertStatements(data[name])) await sql(statement);

    const url = `postgresql://${encodeURIComponent(pg.user)}:${encodeURIComponent(pg.password)}@${pg.host}:${pg.port}/${database}`;
    prisma = new PrismaClient({ datasourceUrl: url });
    userId = randomUUID();
    connectionId = randomUUID();
    modelId = randomUUID();
    await prisma.user.create({ data: { id: userId, email: `smq16-${userId}@example.test` } as any });
    await prisma.dataConnection.create({
      data: {
        id: connectionId, name: 'smq16-it', dbType: 'postgresql', host: pg.host, port: pg.port, databaseName: database,
        username: pg.user, encryptedCredential: encrypt(pg.password, getEncryptionKey()), useSsl: false,
      } as any,
    });
    const discovery = new DiscoveryService(prisma as any);

    // The fixture model, with the live column types of orders as its data types
    const raw = JSON.parse(JSON.stringify(buildOsiModel())) as any;
    const columns = (await discovery.listColumns(connectionId, database!, FIXTURE_SCHEMA, 'orders')).data;
    const orders = definitionOf(raw)!.datasets.find((d: any) => d.name === 'orders');
    for (const f of orders.fields) {
      const c = columns.find((x) => x.name === f.name);
      if (c) f.ai_context = { ...(typeof f.ai_context === 'object' && f.ai_context ? f.ai_context : {}), data_type: c.dataType };
    }
    validateAndFixModel(raw);
    const checked = checkOssieDocument(raw);
    expect(checked.schema.valid).toBe(true);
    await prisma.semanticModel.create({
      data: { id: modelId, name: 'smq16', connectionId, databaseName: database!, sources: { create: { connectionId, databaseName: database!, key: 'shop', position: 0 } }, model: checked.document as any, status: 'ready' },
    });

    const models = new SemanticModelsService(prisma as unknown as PrismaService);
    service = new SemanticModelRegenerationService(
      prisma as unknown as PrismaService,
      discovery,
      models,
      new GenerationContextService(prisma as unknown as PrismaService),
      new SemanticRunJobs(prisma as unknown as PrismaService, idle as never),
    );

    // The warehouse moves on: a new table, a new column, a removed column, a changed type
    await sql(`
      CREATE TABLE ${FIXTURE_SCHEMA}.returns (return_id INTEGER PRIMARY KEY, order_id INTEGER, reason VARCHAR(40));
      ALTER TABLE ${FIXTURE_SCHEMA}.orders ADD COLUMN channel VARCHAR(20);
      ALTER TABLE ${FIXTURE_SCHEMA}.orders DROP COLUMN employee_id;
      ALTER TABLE ${FIXTURE_SCHEMA}.orders ALTER COLUMN status TYPE TEXT;
    `);
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.semanticModel.deleteMany({ where: { id: modelId } });
    await prisma.auditEvent.deleteMany({ where: { actorUserId: userId } });
    await prisma.semanticModelRun.deleteMany({ where: { connectionId } });
    await prisma.semanticModel.deleteMany({ where: { connectionId } });
    await prisma.dataConnection.deleteMany({ where: { id: connectionId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    await sql(`DROP SCHEMA IF EXISTS ${FIXTURE_SCHEMA} CASCADE`);
  });

  it('lists the new table, the new column, the removed column and the changed type', async () => {
    const drift = await service.drift(modelId, asAdmin());
    expect(drift.status).toBe('checked');
    expect(drift.newTables).toEqual([expect.objectContaining({ table: `${FIXTURE_SCHEMA}.returns`, previouslyFailed: false })]);
    expect(drift.newColumns).toEqual([expect.objectContaining({ dataset: 'orders', column: 'channel' })]);
    expect(drift.removedColumns).toEqual([expect.objectContaining({ dataset: 'orders', field: 'orders.employee_id', column: 'employee_id' })]);
    expect(drift.changedTypes).toEqual([expect.objectContaining({ field: 'orders.status', column: 'status', liveType: 'text' })]);
    expect(drift.removedTables).toEqual([]);
    expect(drift.inconclusiveTables).toEqual([]);
    expect(drift.counts).toMatchObject({ newTables: 1, newColumns: 1, removedColumns: 1, changedTypes: 1 });
  });

  it('changes nothing: the model version and document stay as they were', async () => {
    const m = await prisma.semanticModel.findUnique({ where: { id: modelId } });
    expect(m!.modelVersion).toBe(1);
    expect(await prisma.semanticModelRun.count({ where: { semanticModelId: modelId } })).toBe(0);
  });

  it('refuses an unknown dataset, a table already in the model and a stale version', async () => {
    expect(await errorOf(service.createRun(modelId, { scope: 'datasets', datasets: ['nope'] } as any, asAdmin(userId)))).toMatchObject({
      status: 400, body: { code: 'UNKNOWN_DATASETS', details: { keys: ['nope'] } },
    });
    expect(await errorOf(service.createRun(modelId, { scope: 'new_tables', tables: [`${FIXTURE_SCHEMA}.orders`] } as any, asAdmin(userId)))).toMatchObject({
      status: 409, body: { code: 'TABLES_IN_MODEL' },
    });
    expect(await errorOf(service.createRun(modelId, { scope: 'failed_tables' } as any, asAdmin(userId)))).toMatchObject({
      status: 409, body: { code: 'NO_FAILED_TABLES' },
    });
    expect(await errorOf(service.createRun(modelId, { scope: 'datasets', datasets: ['orders'] } as any, asAdmin(userId), 7))).toMatchObject({
      status: 409, body: { code: 'MODEL_VERSION_STALE' },
    });
  });

  it('creates a run bound to the model with the scope as its plan, then refuses a second one', async () => {
    const run: any = await service.createRun(modelId, { scope: 'datasets', datasets: ['orders'], includeMetrics: false } as any, asAdmin(userId), 1);
    expect(run).toMatchObject({ semanticModelId: modelId, status: 'executing', selectedSchemas: [FIXTURE_SCHEMA], selectedTables: [`${FIXTURE_SCHEMA}.orders`] });
    const stored = await prisma.semanticModelRun.findUnique({ where: { id: run.id } });
    expect(stored!.plan).toEqual({
      kind: 'regeneration', scope: 'datasets', datasets: ['orders'], tables: [`${FIXTURE_SCHEMA}.orders`], includeMetrics: false, baseModelVersion: 1,
    });
    const ctx = await loadRegenerationContext(prisma as unknown as PrismaService, stored as any);
    expect(ctx).toMatchObject({ semanticModelId: modelId, datasets: ['orders'] });
    // No element row yet (never reviewed): nothing is protected; persist creates the rows
    expect(ctx!.baseRows).toEqual([]);

    const audit = await prisma.auditEvent.findFirst({ where: { action: 'semantic_models:run:create', targetId: run.id } });
    expect(audit!.meta).toEqual({
      semanticModelId: modelId, scope: 'datasets', datasets: 1, tables: 1, includeMetrics: false, baseModelVersion: 1,
      contextMode: 'model', contextLength: 0, contextSaved: false,
    });

    expect(await errorOf(service.createRun(modelId, { scope: 'new_tables', tables: [`${FIXTURE_SCHEMA}.returns`] } as any, asAdmin(userId)))).toMatchObject({
      status: 409, body: { code: 'RUN_IN_PROGRESS', details: { runId: run.id } },
    });
  });

  it('accepts a new table once the run ended, and offers a failed table for retry', async () => {
    await prisma.semanticModelRun.updateMany({
      where: { semanticModelId: modelId },
      data: { status: 'completed', report: { datasets: { failed: [{ table: `${FIXTURE_SCHEMA}.returns`, reasonCode: 'llm_error', message: 'The model call failed' }] } } },
    });
    const failed = await service.failedTables(modelId);
    expect(failed).toEqual([expect.objectContaining({ table: `${FIXTURE_SCHEMA}.returns`, reasonCode: 'llm_error' })]);
    const drift = await service.drift(modelId, asAdmin());
    expect(drift.newTables).toEqual([expect.objectContaining({ table: `${FIXTURE_SCHEMA}.returns`, previouslyFailed: true })]);

    const run: any = await service.createRun(modelId, { scope: 'failed_tables' } as any, asAdmin(userId));
    expect(run.selectedTables).toEqual([`${FIXTURE_SCHEMA}.returns`]);
    const stored = await prisma.semanticModelRun.findUnique({ where: { id: run.id } });
    expect(stored!.plan).toMatchObject({ scope: 'failed_tables', datasets: [], tables: [`${FIXTURE_SCHEMA}.returns`] });
  });
});
