/**
 * #1007 on a real PostgreSQL: installing and removing the sample data as a
 * Knecta database user that is no superuser (CREATEDB and CREATEROLE only).
 *
 * The app is the real one; Neo4j, the embeddings and the download are stand-ins,
 * so it uses no network and no model. The files are three rows per table, with
 * the tables, columns and keys of the sample: only the pinned checksum and row
 * count of each file are replaced.
 *
 * Opt-in (SAMPLE_DATA_IT=1): POSTGRES_USER must be a superuser. The spec makes
 * a user and a database of its own for Knecta and applies the migrations to it.
 * It refuses to start on a server that already has the sample's database or
 * login, whose names are fixed.
 *   SAMPLE_DATA_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_PASSWORD=... \
 *     npx jest --config ./test/jest.config.js 'sample-data\.pg'
 */
import { execFileSync } from 'child_process';
import { randomBytes } from 'crypto';
import { readdirSync } from 'fs';
import { tmpdir } from 'os';
import { basename, resolve } from 'path';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { AiUsageRecorder } from '../src/ai-usage/ai-usage-recorder';
import { RecordingEmbeddingProvider } from '../src/ai-usage/recording-embedding-provider';
import { ConnectionsService } from '../src/connections/connections.service';
import { EmbeddingService } from '../src/embedding/embedding.service';
import { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { NeoOntologyService } from '../src/ontologies/neo-ontology.service';
import { sampleQuestions } from '../src/sample-data/adventure-works/kit';
import { TABLES } from '../src/sample-data/adventure-works/tables';
import { SampleDatabase } from '../src/sample-data/sample-database';
import { SampleDataService } from '../src/sample-data/sample-data.service';
import type { SampleDataView } from '../src/sample-data/sample-data.responses';
import { fakeEmbeddingProvider } from './helpers/recording-embeddings';
import { closeTestApp, createTestApp, type TestContext } from './helpers/test-app.helper';

jest.mock('../src/sample-data/adventure-works/tables', () => {
  const real = jest.requireActual('../src/sample-data/adventure-works/tables');
  const { createHash } = jest.requireActual('crypto');
  const files = new Map<string, Buffer>();
  const value = (column: any, n: number) => {
    if (column.skip) return 'x';
    if (column.uuid) return `{00000000-0000-0000-0000-00000000000${n}}`;
    if (column.type === 'date') return `2014-01-0${n} 00:00:00`;
    if (column.type === 'boolean') return '1';
    if (column.type === 'text') return `v${n}`;
    return String(n);
  };
  const tables = real.TABLES.map((table: any) => {
    const text = [1, 2, 3].map((n) => `${table.columns.map((column: any) => value(column, n)).join('\t')}\r\n`).join('');
    const bytes = Buffer.from(text, table.utf16 ? 'utf16le' : 'utf8');
    files.set(table.file, bytes);
    return { ...table, rows: 3, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  return { ...real, TABLES: tables, FILES: files };
});
const FILES: Map<string, Buffer> = jest.requireMock('../src/sample-data/adventure-works/tables').FILES;

const describeIf = process.env.SAMPLE_DATA_IT === '1' ? describe : describe.skip;

const DATABASE = 'knecta_sample_adventureworks';
const LOGIN = `${DATABASE}_ro`;
const NAME = 'Adventure Works (sample)';
const SUFFIX = randomBytes(6).toString('hex');
/** Knecta's own database and its user, both of this run. */
const KNECTA = `knecta_sample_it_${SUFFIX}`;
const KNECTA_SECRET = randomBytes(18).toString('hex');

const server = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: Number(process.env.POSTGRES_PORT || 5432),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD,
};

describeIf('Sample data (PostgreSQL integration, #1007)', () => {
  jest.setTimeout(180_000);

  const realFetch = globalThis.fetch;
  let ctx: TestContext;
  let db: any;
  let service: SampleDataService;
  let userId: string;
  let guarded = false;
  /** The file that arrives damaged. */
  let damaged: string | null = null;
  let embeddings = false;
  /** Every password given to a connection, and every line Nest logged. */
  const passwords: string[] = [];
  const logged: string[] = [];

  /** One statement as the superuser. */
  async function admin<T = any>(sql: string, database = 'postgres'): Promise<T[]> {
    const client = new Client({ ...server, database });
    await client.connect();
    try {
      return (await client.query(sql)).rows as T[];
    } finally {
      await client.end();
    }
  }
  const databaseThere = async () => (await admin(`SELECT 1 FROM pg_database WHERE datname = '${DATABASE}'`)).length === 1;
  const loginThere = async () => (await admin(`SELECT 1 FROM pg_roles WHERE rolname = '${LOGIN}'`)).length === 1;
  const row = () => db.sampleDataInstall.findFirst();
  const made = async () => ({
    database: await databaseThere(),
    login: await loginThere(),
    connections: await db.dataConnection.count(),
    models: await db.semanticModel.count(),
    ontologies: await db.ontology.count(),
    questions: await db.dataAgentVerifiedQuery.count(),
    installs: await db.sampleDataInstall.count(),
  });
  const NOTHING = { database: false, login: false, connections: 0, models: 0, ontologies: 0, questions: 0, installs: 0 };
  const tempFolders = () => readdirSync(tmpdir()).filter((name) => name.startsWith('knecta-sample-'));
  const refusal = (work: Promise<unknown>) => work.then(() => ({ code: 'none' }) as any, (error) => error.getResponse?.() ?? error);

  /** The view once the job has ended. */
  async function ended(): Promise<SampleDataView> {
    for (let i = 0; i < 600; i++) {
      const view = await service.getView();
      if (view.progress?.status !== 'running') return view;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('the job did not end');
  }
  const install = async () => (await service.install({ id: userId, roles: ['admin'] }), ended());
  const remove = async () => (await service.remove(userId), ended());
  const stepsOf = (view: SampleDataView) => Object.fromEntries(view.progress!.steps.map((s: any) => [s.key, s.errorCode ?? s.state]));

  beforeAll(async () => {
    const taken = await admin(`SELECT datname AS name FROM pg_database WHERE datname = '${DATABASE}' UNION SELECT rolname FROM pg_roles WHERE rolname = '${LOGIN}'`);
    if (taken.length > 0) throw new Error(`The server already has ${DATABASE} or ${LOGIN}. This spec drops them: use a server of its own.`);
    guarded = true;

    await admin(`CREATE ROLE ${KNECTA} LOGIN NOSUPERUSER CREATEDB CREATEROLE PASSWORD '${KNECTA_SECRET}'`);
    await admin(`CREATE DATABASE ${KNECTA} OWNER ${KNECTA}`);
    Object.assign(process.env, {
      POSTGRES_HOST: server.host,
      POSTGRES_PORT: String(server.port),
      POSTGRES_USER: KNECTA,
      POSTGRES_PASSWORD: KNECTA_SECRET,
      POSTGRES_DB: KNECTA,
      POSTGRES_SSL: 'false',
      DATABASE_URL: `postgresql://${KNECTA}:${KNECTA_SECRET}@${server.host}:${server.port}/${KNECTA}`,
    });
    execFileSync('node', ['scripts/prisma-env.js', 'migrate', 'deploy'], { cwd: resolve(__dirname, '..'), env: { ...process.env }, stdio: 'pipe' });

    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
    ctx = await createTestApp({ useMockDatabase: false });
    db = ctx.prisma;
    service = ctx.module.get(SampleDataService);
    userId = (await db.user.create({ data: { email: `ana-${SUFFIX}@example.test`, providerDisplayName: 'Ana Morales' } })).id;

    // No Neo4j: a graph that is always empty, and fully embedded
    Object.assign(ctx.module.get(BusinessProjectionService) as any, {
      whenIdle: async () => undefined,
      countNodes: async () => 0,
      removeAll: async () => undefined,
    });
    Object.assign(ctx.module.get(NeoOntologyService) as any, {
      countNodes: async () => 0,
      countGraph: async () => 0,
      deleteGraphBatches: async () => undefined,
      getGroundingCatalog: async () => ({ datasets: [{ embedded: true }], fieldCount: 1, embeddedFieldCount: 1 }),
    });
    const vector = () => Array(1536).fill(0.1);
    const provider = new RecordingEmbeddingProvider(
      { ...fakeEmbeddingProvider(vector), generateEmbeddingsWithUsage: async (texts) => ({ vectors: texts.map(vector), tokens: 1 }) },
      ctx.module.get(AiUsageRecorder, { strict: false }),
    );
    const embedding = ctx.module.get(EmbeddingService);
    jest.spyOn(embedding, 'getEnabledProviders').mockImplementation(() => (embeddings ? [{ name: embedding.getDefaultProvider() }] : []) as any);
    jest.spyOn(embedding, 'getProvider').mockReturnValue(provider);

    const connections = ctx.module.get(ConnectionsService);
    const create = connections.create.bind(connections);
    const update = connections.update.bind(connections);
    jest.spyOn(connections, 'create').mockImplementation((dto: any, by: string) => (passwords.push(dto.password), create(dto, by)));
    jest.spyOn(connections, 'update').mockImplementation((id: string, dto: any, by: string) => (dto.password && passwords.push(dto.password), update(id, dto, by)));

    globalThis.fetch = (async (url: unknown) => {
      const file = basename(String(url));
      const bytes = FILES.get(file);
      if (!bytes) throw new Error(`no network in this spec: ${String(url)}`);
      return new Response(new Uint8Array(file === damaged ? Buffer.concat([bytes, Buffer.from('x')]) : bytes));
    }) as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    if (ctx) await closeTestApp(ctx);
    if (!guarded) return;
    await admin(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`);
    await admin(`DROP ROLE IF EXISTS ${LOGIN}`);
    await admin(`DROP DATABASE IF EXISTS ${KNECTA} WITH (FORCE)`);
    await admin(`DROP ROLE IF EXISTS ${KNECTA}`);
  });

  it('is refused, with nothing written, while the database user lacks a privilege', async () => {
    await admin(`ALTER ROLE ${KNECTA} NOCREATEDB NOCREATEROLE`);
    const { blocker } = await service.getView();
    expect(blocker).toMatchObject({ code: 'insufficient_privilege', missing: [expect.stringContaining('CREATEDB'), expect.stringContaining('CREATEROLE')] });
    expect(await refusal(service.install({ id: userId, roles: ['admin'] }))).toMatchObject({
      code: 'INSUFFICIENT_PRIVILEGE',
      details: { missing: blocker!.missing, adminSql: blocker!.adminSql },
    });
    expect(await made()).toEqual(NOTHING);

    // The SQL it gives is enough
    await admin(blocker!.adminSql!);
    expect((await service.getView()).blocker).toBeNull();
  });

  it("leaves somebody else's database of that name untouched, on install and on removal", async () => {
    await admin(`CREATE DATABASE ${DATABASE} OWNER ${KNECTA}`);
    // Empty, and no mark: with no install of ours it is still not ours
    expect((await service.getView()).blocker).toMatchObject({ code: 'database_exists' });
    expect(await refusal(service.install({ id: userId, roles: ['admin'] }))).toMatchObject({ code: 'DATABASE_EXISTS' });
    expect(await refusal(service.remove(userId))).toMatchObject({ code: 'SAMPLE_DATA_NOT_INSTALLED' });
    expect(await made()).toEqual({ ...NOTHING, database: true });
    await admin(`DROP DATABASE ${DATABASE}`);

    // One that appears after a failed install: that install can be removed, and the database stays
    damaged = TABLES[0].file;
    expect((await install()).errorCode).toBe('checksum_mismatch');
    damaged = null;
    await admin(`CREATE DATABASE ${DATABASE}`);
    await admin('CREATE TABLE ventas (id int)', DATABASE);
    expect(await refusal(service.install({ id: userId, roles: ['admin'] }))).toMatchObject({ code: 'DATABASE_EXISTS' });
    expect((await remove()).state).toBe('not_installed');
    expect(await made()).toEqual({ ...NOTHING, database: true });
    expect(await admin('SELECT count(*)::int AS n FROM ventas', DATABASE)).toEqual([{ n: 0 }]);
    await admin(`DROP DATABASE ${DATABASE}`);
  });

  it("leaves somebody else's login of that name untouched, on install and on removal", async () => {
    const theirs = () => admin(`SELECT rolcanlogin, rolpassword, rolconnlimit, shobj_description(oid, 'pg_authid') AS comment FROM pg_authid WHERE rolname = '${LOGIN}'`);
    await admin(`CREATE ROLE ${LOGIN} LOGIN PASSWORD '${randomBytes(12).toString('hex')}'`);
    const before = await theirs();
    expect((await service.getView()).blocker).toMatchObject({ code: 'database_exists' });
    expect(await refusal(service.install({ id: userId, roles: ['admin'] }))).toMatchObject({ code: 'DATABASE_EXISTS' });
    expect(await made()).toEqual({ ...NOTHING, login: true });

    await admin(`DROP ROLE ${LOGIN}`);
    damaged = TABLES[0].file;
    await install();
    damaged = null;
    await admin(`CREATE ROLE ${LOGIN} LOGIN PASSWORD '${randomBytes(12).toString('hex')}'`);
    const after = await theirs();
    expect(await refusal(service.install({ id: userId, roles: ['admin'] }))).toMatchObject({ code: 'DATABASE_EXISTS' });
    expect((await remove()).state).toBe('not_installed');
    expect(await theirs()).toEqual(after);
    expect(after[0].comment).toBe(before[0].comment);
    await admin(`DROP ROLE ${LOGIN}`);
  });

  it('creates nothing when a file does not have its checksum', async () => {
    const before = tempFolders();
    damaged = TABLES[TABLES.length - 1].file;
    const view = await install();
    damaged = null;
    expect(view).toMatchObject({ state: 'failed', errorCode: 'checksum_mismatch', connection: null, semanticModel: null, ontology: null });
    expect(stepsOf(view)).toMatchObject({ download: 'checksum_mismatch', verify: 'waiting', create_database: 'waiting' });
    expect(await made()).toEqual({ ...NOTHING, installs: 1 });
    expect((await row()).databaseOwned).toBe(false);
    expect(tempFolders()).toEqual(before);
    expect((await remove()).state).toBe('not_installed');
    expect(await made()).toEqual(NOTHING);
  });

  it('goes on after a stop between creating the database and marking it, and ends partial without embeddings', async () => {
    const create = SampleDatabase.prototype.ensureDatabase;
    const stop = jest.spyOn(SampleDatabase.prototype, 'ensureDatabase').mockImplementationOnce(async function (this: SampleDatabase) {
      await create.call(this);
      throw new Error('the process stopped here');
    });
    expect((await install()).errorCode).toBe('internal');
    stop.mockRestore();
    expect(await admin(`SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = '${DATABASE}'`)).toEqual([{ comment: null }]);
    expect((await row()).databaseOwned).toBe(true);

    const view = await install();
    expect(view).toMatchObject({ state: 'ready', complete: false, errorCode: null, embeddingsAvailable: false, ontology: null, questionsAdded: 0 });
    expect(view.progress!.status).toBe('partial');
    expect(stepsOf(view)).toMatchObject({ create_model: 'done', build_ontology: 'embeddings_unavailable', add_questions: 'embeddings_unavailable' });
    expect(await made()).toEqual({ ...NOTHING, database: true, login: true, connections: 1, models: 1, installs: 1 });
    for (const table of TABLES) {
      expect(await admin(`SELECT count(*)::int AS n FROM main."${table.name}"`, DATABASE)).toEqual([{ n: 3 }]);
    }
  });

  it('gives a login that reads the sample and cannot write it, nor read Knecta', async () => {
    const flags = await admin(`SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication FROM pg_roles WHERE rolname = '${LOGIN}'`);
    expect(flags).toEqual([{ rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false }]);

    const login = { host: server.host, port: server.port, user: LOGIN, password: passwords.at(-1) };
    const client = new Client({ ...login, database: DATABASE });
    await client.connect();
    try {
      expect((await client.query('SELECT count(*)::int AS n FROM main.salesorderheader')).rows).toEqual([{ n: 3 }]);
      // Read-only by default, and without the rights when that is switched off
      await client.query('SET default_transaction_read_only = off');
      for (const sql of [
        'DELETE FROM main.salesorderheader',
        'UPDATE main.product SET productid = productid',
        'INSERT INTO main.currencyrate SELECT * FROM main.currencyrate',
        'TRUNCATE main.currencyrate',
        'DROP TABLE main.product',
        'CREATE TABLE main.otra (id int)',
        'CREATE TABLE public.otra (id int)',
        'CREATE TEMP TABLE otra (id int)',
        'CREATE SCHEMA otra',
      ]) {
        await expect(client.query(sql)).rejects.toMatchObject({ code: '42501' });
      }
    } finally {
      await client.end();
    }
    const knecta = new Client({ ...login, database: KNECTA });
    await knecta.connect();
    try {
      await expect(knecta.query('SELECT * FROM users')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await knecta.end();
    }
  });

  it('is held to the daily token cap of the administrator, and goes on afterwards (#1043)', async () => {
    embeddings = true;
    const cap = 1000;
    /** What the administrator used today, and nothing else. */
    const used = async (totalTokens: number) => {
      await db.aiUsageEvent.deleteMany({});
      const usageDate = new Date(new Date().toISOString().slice(0, 10));
      await db.aiUsageEvent.create({
        data: { userId, usageDate, feature: 'data_agent', kind: 'chat', provider: 'openai', model: 'm', inputTokens: totalTokens, totalTokens, countsTowardCap: true },
      });
    };
    await db.user.update({ where: { id: userId }, data: { dailyTokenCap: cap } });
    await used(cap);
    const [before, install0] = [await made(), await row()];
    expect(await refusal(service.install({ id: userId, roles: ['admin'] }))).toMatchObject({ code: 'TOKEN_BUDGET_EXCEEDED', details: { limit: cap, used: cap } });
    expect(await made()).toEqual(before);
    expect((await row()).updatedAt).toEqual(install0.updatedAt);

    // Reached during the build: the ontology is kept, and is built again
    await used(0);
    const connections = ctx.module.get(ConnectionsService);
    const test = connections.testExisting.bind(connections);
    const beforeBuild = jest.spyOn(connections, 'testExisting').mockImplementation(async (id, by) => {
      const result = await test(id, by);
      await used(cap);
      return result;
    });
    let view = await install();
    expect(view).toMatchObject({ state: 'failed', errorCode: 'TOKEN_BUDGET_EXCEEDED', ontology: { status: 'ready' }, questionsAdded: 0 });
    expect(stepsOf(view)).toMatchObject({ build_ontology: 'TOKEN_BUDGET_EXCEEDED', add_questions: 'waiting' });
    beforeBuild.mockRestore();
    const { ontologyId } = await row();

    // Reached during the questions: those already added are kept
    await used(cap - 20);
    view = await install();
    expect(view).toMatchObject({ state: 'failed', errorCode: 'TOKEN_BUDGET_EXCEEDED' });
    expect(stepsOf(view)).toMatchObject({ build_ontology: 'done', add_questions: 'TOKEN_BUDGET_EXCEEDED' });
    expect(view.questionsAdded).toBeGreaterThan(0);
    expect(view.questionsAdded).toBeLessThan(40);
    expect((await row()).ontologyId).toBe(ontologyId);
    const calls = await db.aiUsageEvent.groupBy({ by: ['feature', 'sourceType', 'sourceId'], where: { kind: 'embedding', userId }, orderBy: { feature: 'asc' } });
    const source = { sourceType: 'sample_data_install', sourceId: (await row()).id };
    expect(calls).toEqual([{ feature: 'ontology_build', ...source }, { feature: 'verified_queries', ...source }]);

    await db.user.update({ where: { id: userId }, data: { dailyTokenCap: null } });
  });

  it('is finished once there are embeddings and tokens, without loading the data again', async () => {
    const { connectionId, semanticModelId } = await row();
    embeddings = true;
    const view = await install();
    expect(view).toMatchObject({ state: 'ready', complete: true, errorCode: null, questionsAdded: 40, blocker: null });
    expect(view.ontology).toMatchObject({ name: NAME, status: 'ready' });
    expect(stepsOf(view)).toMatchObject({
      download: 'unchanged',
      load_data: 'unchanged',
      create_connection: 'done',
      create_model: 'unchanged',
      build_ontology: 'unchanged',
      add_questions: 'done',
    });
    expect(await row()).toMatchObject({ connectionId, semanticModelId });
    expect(await db.dataAgentVerifiedQuery.count({ where: { status: 'active' } })).toBe(40);
  });

  it('changes nothing a person edited when it is installed again', async () => {
    const { connectionId, semanticModelId, ontologyId } = await row();
    await db.dataConnection.update({ where: { id: connectionId }, data: { name: 'Bicicletas' } });
    await db.semanticModel.update({ where: { id: semanticModelId }, data: { name: 'Modelo de Ana', description: 'Editado' } });
    await db.ontology.update({ where: { id: ontologyId }, data: { name: 'Ontología de Ana' } });
    const [edited, deleted] = await db.dataAgentVerifiedQuery.findMany({ orderBy: { question: 'asc' }, take: 2 });
    await db.dataAgentVerifiedQuery.update({ where: { id: edited.id }, data: { notes: 'Revisado por Ana', status: 'disabled' } });
    const snapshot = async () => ({
      connection: await db.dataConnection.findUnique({ where: { id: connectionId } }),
      model: await db.semanticModel.findUnique({ where: { id: semanticModelId } }),
      ontology: await db.ontology.findUnique({ where: { id: ontologyId } }),
      edited: await db.dataAgentVerifiedQuery.findUnique({ where: { id: edited.id } }),
    });

    // Complete: returned unchanged, no job
    const [before, install0] = [await snapshot(), await row()];
    expect((await install()).complete).toBe(true);
    expect(await snapshot()).toEqual(before);
    expect((await row()).updatedAt).toEqual(install0.updatedAt);

    // A question is gone: only it is added again, and the edits stay
    await db.dataAgentVerifiedQuery.delete({ where: { id: deleted.id } });
    expect(await service.getView()).toMatchObject({ complete: false, questionsAdded: 39 });
    expect(await install()).toMatchObject({ state: 'ready', complete: true, questionsAdded: 40 });
    const after = await snapshot();
    expect(after.model).toEqual(before.model);
    expect(after.ontology).toEqual(before.ontology);
    expect(after.edited).toEqual(before.edited);
    expect(after.connection.name).toBe('Bicicletas');
    expect(await made()).toMatchObject({ connections: 1, models: 1, ontologies: 1, questions: 40 });
  });

  it('is not removed while another ontology or model uses it', async () => {
    const { connectionId, semanticModelId } = await row();
    const before = await made();
    const ontology = await db.ontology.create({ data: { name: 'Ventas', semanticModelId, status: 'ready' } });
    const model = await db.semanticModel.create({ data: { name: 'Compras', connectionId, databaseName: DATABASE, status: 'ready', model: {} } });
    expect(await refusal(service.remove(userId))).toMatchObject({
      code: 'SAMPLE_DATA_IN_USE',
      details: { semanticModels: [{ id: model.id, name: 'Compras' }], ontologies: [{ id: ontology.id, name: 'Ventas' }] },
    });
    await db.ontology.delete({ where: { id: ontology.id } });
    await db.semanticModel.delete({ where: { id: model.id } });
    expect(await made()).toEqual(before);
    expect((await service.getView()).state).toBe('ready');
  });

  it('goes on with a removal that failed, and leaves no database, login or row', async () => {
    const fail = jest.spyOn(ctx.module.get(ConnectionsService), 'delete').mockRejectedValueOnce(new Error('the server went away'));
    const failed = await remove();
    expect(failed).toMatchObject({ state: 'failed', errorCode: 'internal' });
    expect(stepsOf(failed)).toEqual({ delete_ontology: 'done', delete_model: 'done', delete_connection: 'internal', drop_database: 'waiting' });
    expect(await made()).toMatchObject({ database: true, login: true, connections: 1, models: 0, ontologies: 0, installs: 1 });
    fail.mockRestore();

    expect((await remove()).state).toBe('not_installed');
    expect(await made()).toEqual(NOTHING);
  });

  it('audits and logs ids, codes and counts: no password, question or SQL', async () => {
    const audits = await db.auditEvent.findMany();
    const actions = new Set(audits.map((a: any) => a.action));
    expect([...actions]).toEqual(expect.arrayContaining(['sample_data.installed', 'sample_data.install_failed', 'sample_data.removed']));
    const written = `${JSON.stringify(audits)}\n${logged.join('\n')}`;
    expect(logged.length).toBeGreaterThan(0);
    expect(passwords.length).toBeGreaterThan(0);
    for (const secret of [...passwords, KNECTA_SECRET]) expect(written).not.toContain(secret);
    for (const { question, sql } of sampleQuestions()) {
      expect(written).not.toContain(question);
      expect(written).not.toContain(sql);
    }
  });

  // Another API process, or anybody, can hold a session of the sample's login.
  // PostgreSQL lets only a superuser, a member of that login or
  // pg_signal_backend end it, so DROP DATABASE ... WITH (FORCE) is refused.
  it('removes the sample while a session of its login is open', async () => {
    embeddings = false;
    expect((await install()).state).toBe('ready');
    const other = new Client({ host: server.host, port: server.port, user: LOGIN, password: passwords.at(-1), database: DATABASE });
    other.on('error', () => undefined);
    await other.connect();
    try {
      const view = await remove();
      expect({ state: view.state, errorCode: view.errorCode }).toEqual({ state: 'not_installed', errorCode: null });
    } finally {
      await other.end().catch(() => undefined);
    }
  });
});
