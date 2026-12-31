/**
 * OSL.14 (#1536): a semantic model checked and imported from YAML or JSON in the
 * background, through the real API and a real PostgreSQL, with a second database
 * as the warehouse.
 *
 * Opt-in: runs only when EXCEL_IMPORT_IT_DATABASE names a database this spec may
 * drop, create, migrate and drop again (`_doc` and `_doc_wh` are appended), on
 * the server of the AUTH_E2E_PG_* variables.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { dump, load } from 'js-yaml';
import { join } from 'path';
import { monitorEventLoopDelay } from 'perf_hooks';
import request from 'supertest';
import { bootRealApp, createFreshDatabase, dropDatabase, migrateDatabase, openClient, pgSettings, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { ResponseSchemas } from './helpers/response-schema.helper';
import { prismaFor } from './helpers/semantic-sources-pg.helper';

const base = process.env.EXCEL_IMPORT_IT_DATABASE;
const describeIfDb = base ? describe : describe.skip;
const database = `${base}_doc`;
const warehouse = `${base}_doc_wh`;

jest.setTimeout(240_000);

describeIfDb('Semantic model documents as jobs (PostgreSQL, #1536)', () => {
  let real: RealApp;
  let db: PrismaClient;
  let token: string;
  let userId: string;
  let connectionId: string;
  let schemas: ResponseSchemas;

  // Without its query dataset, which needs a stored source key that the file does not have
  const adventureWorks = () => {
    const document = load(readFileSync(join(__dirname, '../../../examples/adventure-works/semantic-model.yaml'), 'utf8')) as any;
    const model = document.semantic_model[0];
    const query = 'salesperson_quota_performance';
    model.datasets = model.datasets.filter((d: any) => d.name !== query);
    model.relationships = model.relationships.filter((r: any) => r.from !== query && r.to !== query);
    model.metrics = model.metrics.filter((m: any) => !JSON.stringify(m).includes(query));
    return document;
  };
  const small = (description = 'Orders of the shop.') => ({
    version: '0.1.1',
    semantic_model: [
      {
        name: 'sales',
        description,
        datasets: [
          {
            name: 'orders',
            source: `${warehouse}.main.orders`,
            primary_key: ['id'],
            fields: [{ name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] } }],
          },
        ],
      },
    ],
  });
  const file = (document: unknown) => Buffer.from(dump(document));

  const http = () => request(real.app.getHttpServer());
  const api = (method: 'get' | 'post', path: string, as = token) => http()[method](`/api/semantic-models${path}`).set('Authorization', `Bearer ${as}`);
  const at = (id: string | null) => (id ? `/${id}/document` : '/document');

  async function ended(id: string | null, jobId: string) {
    let job: any;
    for (let i = 0; i < 1800; i++) {
      job = (await api('get', `${at(id)}/jobs/${jobId}`).expect(200)).body.data;
      if (job.progress.status !== 'running') return job;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return job;
  }

  const startCheck = (id: string, bytes: Buffer, mode = 'merge', name = 'Quarterly_review.yaml', sourceMap?: unknown) => {
    const req = api('post', `/${id}/document/check`).field('mode', mode);
    if (sourceMap) req.field('sourceMap', JSON.stringify(sourceMap));
    return req.attach('file', bytes, name);
  };

  async function checked(id: string, bytes: Buffer, mode?: string) {
    const started = (await startCheck(id, bytes, mode).expect(202)).body.data;
    const job = await ended(id, started.jobId);
    expect([job.progress.status, job.progress.errorCode]).toEqual(['completed', null]);
    return { jobId: started.jobId as string, job, report: job.report };
  }

  async function imported(id: string, checkJobId: string) {
    const started = (await api('post', `/${id}/document/import`).send({ checkJobId }).expect(202)).body.data;
    return ended(id, started.jobId);
  }

  const newCheck = (input: { bytes?: Buffer; checkJobId?: string; name: string; sourceMap?: unknown }) => {
    const req = api('post', '/document/check').field('name', input.name);
    if (input.sourceMap) req.field('sourceMap', JSON.stringify(input.sourceMap));
    if (input.checkJobId) req.field('checkJobId', input.checkJobId);
    return input.bytes ? req.attach('file', input.bytes, 'New_model.yaml') : req;
  };

  async function makeModel(name: string, document: unknown = small(), source = { key: 'main', database: warehouse }): Promise<string> {
    const id = randomUUID();
    await db.semanticModel.create({
      data: {
        id,
        name,
        status: 'ready',
        connectionId,
        databaseName: source.database,
        ownerUserId: userId,
        sources: { create: [{ connectionId, databaseName: source.database, key: source.key, position: 0 }] },
        model: document as any,
      },
    });
    return id;
  }

  const modelOf = (id: string) => db.semanticModel.findUniqueOrThrow({ where: { id } });
  const reviewStates = async (id: string) =>
    (await db.semanticModelElement.findMany({ where: { semanticModelId: id }, orderBy: [{ kind: 'asc' }, { key: 'asc' }] })).map((e) => [
      e.kind,
      e.key,
      e.origin,
      e.reviewStatus,
    ]);

  const service = <T = any>(path: string, name: string): T => real.module.get(require(path)[name], { strict: false });
  const DOCUMENT = '../src/semantic-models/document';

  beforeAll(async () => {
    useEnvironment(database, {});
    await createFreshDatabase(database);
    await createFreshDatabase(warehouse);
    migrateDatabase(database);
    seedDatabase(database);
    const wh = await openClient(warehouse);
    await wh.query(
      'CREATE SCHEMA main; CREATE TABLE main.orders (id int PRIMARY KEY); CREATE TABLE main.salesorderheader (salesorderid int PRIMARY KEY)',
    );
    await wh.end();
    real = await bootRealApp({ multipart: true });
    db = prismaFor(database);
    const { buildOpenApiDocument } = require('../src/openapi/openapi-document');
    schemas = new ResponseSchemas(buildOpenApiDocument(real.app));
    const role = await db.role.findUniqueOrThrow({ where: { name: 'contributor' } });
    userId = (
      await db.user.create({ data: { email: 'ana.morales@example.test', displayName: 'Ana Morales', userRoles: { create: { roleId: role.id } } } })
    ).id;
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    token = real.module.get(JwtService, { strict: false }).sign({ sub: userId, email: 'ana.morales@example.test', roles: ['contributor'] });
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    connectionId = randomUUID();
    await db.dataConnection.create({
      data: {
        id: connectionId,
        name: 'Ventas',
        dbType: 'postgresql',
        host: pgSettings.host,
        port: pgSettings.port,
        databaseName: warehouse,
        username: pgSettings.user,
        encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()),
        useSsl: false,
        lastTestResult: true,
        ownerUserId: userId,
      },
    });
  });

  // Checks and imports are each limited to ten per person and minute: every test starts anew
  beforeEach(async () => {
    await db.rateLimitWindow.deleteMany();
    await db.excelJob.deleteMany();
  });

  afterAll(async () => {
    await real?.close();
    await db?.$disconnect();
    if (base) {
      await dropDatabase(database);
      await dropDatabase(warehouse);
    }
  });

  it('checks and imports a changed file with the diff, problems, impact and stored model of the old route', async () => {
    const changed = () => {
      const document = adventureWorks();
      const model = document.semantic_model[0];
      model.datasets[0].description = 'Another description.';
      model.datasets[0].fields.pop();
      model.metrics.pop();
      return document;
    };
    const source = { key: 'adventureworks', database: 'adventureworks' };
    const byRoute = await makeModel('by the route', adventureWorks(), source);
    const byJob = await makeModel('by a job', adventureWorks(), source);
    // Rows of the elements, so that a changed one can be seen to go back to review
    for (const id of [byRoute, byJob]) await api('get', `/${id}/elements/summary`).expect(200);
    await db.semanticModelElement.updateMany({ data: { reviewStatus: 'accepted' } });

    const route = (body: object) => api('post', `/${byRoute}/import`).set('If-Match', '1').send({ document: dump(changed()), mode: 'replace', ...body });
    const dry = (await route({ dryRun: true }).expect((r) => expect([200, 201]).toContain(r.status))).body.data;
    const before = await modelOf(byJob);
    const { jobId, report, job } = await checked(byJob, file(changed()), 'replace');
    expect((await modelOf(byJob)).model).toEqual(before.model);
    expect(job.progress.steps.map((s: any) => [s.key, s.state])).toEqual([
      ['read_file', 'done'],
      ['check_document', 'done'],
      ['look_up_tables', 'done'],
      ['compare', 'done'],
    ]);
    const body = (await api('get', `/${byJob}/document/jobs/${jobId}`).expect(200)).body;
    expect(schemas.problems('get', '/api/semantic-models/{id}/document/jobs/{jobId}', 200, body)).toEqual([]);

    expect(report).toMatchObject({ kind: 'semantic_model', mode: 'replace', valid: true, specVersion: dry.specVersion, lossy: dry.lossy });
    expect(report.impact).toEqual(dry.impact);
    expect(report.sources).toEqual(dry.sources);
    expect(report.problems.map((p: any) => [p.severity, p.pointer, p.message])).toEqual(
      expect.arrayContaining([...dry.problems, ...dry.warnings].map((p: any) => [p.severity, p.pointer, p.message])),
    );
    expect(report.problemsTotal).toBe(dry.problems.length + dry.warnings.length);
    for (const kind of ['dataset', 'field', 'relationship', 'metric']) {
      for (const change of ['added', 'changed', 'removed']) {
        const keys = report.changes.filter((c: any) => c.kind === kind && c.change === change).map((c: any) => c.key);
        expect([kind, change, keys.sort()]).toEqual([kind, change, [...dry.diff[kind][change]].sort()]);
      }
    }
    expect(report.changes).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'dataset', change: 'changed', fields: ['Description'] })]));

    await route({}).expect((r) => expect([200, 201]).toContain(r.status));
    const done = await imported(byJob, jobId);
    expect([done.progress.status, done.progress.errorCode]).toEqual(['completed', null]);
    expect(done.progress.steps.map((s: any) => [s.key, s.state])).toEqual([
      ['read_file', 'done'],
      ['check_document', 'done'],
      ['look_up_tables', 'done'],
      ['save', 'done'],
    ]);
    expect((await modelOf(byJob)).model).toEqual((await modelOf(byRoute)).model);
    expect(await reviewStates(byJob)).toEqual(await reviewStates(byRoute));
    expect(done.report.modelVersion).toBe((await modelOf(byRoute)).modelVersion);
    expect(done.report.needsReview).toBeGreaterThan(0);

    const audit = await db.auditEvent.findFirstOrThrow({ where: { targetId: byJob, action: 'semantic_model.imported' } });
    expect(audit.meta).toMatchObject({ format: 'yaml' });
    expect(real.output.text).not.toMatch(/Quarterly_review|Another description|salesorderheader/);
    const row = await db.excelJob.findFirstOrThrow({ where: { semanticModelId: byJob, kind: 'import' } });
    expect(JSON.stringify([row.progress, row.counts])).not.toMatch(/Quarterly_review|Another description|salesorder/);
  });

  it('refuses a version that moved, a check with problems and another person, and says what a file is not', async () => {
    const id = await makeModel('refusals');
    const { jobId } = await checked(id, file(small('New text.')));
    await db.semanticModel.update({ where: { id }, data: { modelVersion: { increment: 1 } } });
    await api('post', `/${id}/document/import`)
      .send({ checkJobId: jobId })
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('MODEL_VERSION_STALE'));

    const bad = small() as any;
    delete bad.semantic_model[0].datasets[0].source;
    const failed = await checked(id, file(bad));
    expect(failed.report).toMatchObject({ valid: false, changesTotal: 0 });
    expect(failed.report.problems[0]).toMatchObject({ severity: 'error', sheet: null, row: null });
    await api('post', `/${id}/document/import`)
      .send({ checkJobId: failed.jobId })
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('CHECK_HAS_PROBLEMS'));

    const newer = await checked(id, file({ ...small(), version: '9.9.9' }));
    expect(newer.report).toMatchObject({ valid: false, problems: [expect.objectContaining({ severity: 'error' })] });

    const unreadable = (await startCheck(id, Buffer.from('a: [b')).expect(202)).body.data;
    expect((await ended(id, unreadable.jobId)).progress).toMatchObject({ status: 'failed', errorCode: 'document_unreadable' });
    await startCheck(id, file(small()), 'merge', 'model.txt').expect(400);

    const role = await db.role.findUniqueOrThrow({ where: { name: 'contributor' } });
    const other = await db.user.create({ data: { email: 'luis.ortega@example.test', userRoles: { create: { roleId: role.id } } } });
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    const theirs = real.module.get(JwtService, { strict: false }).sign({ sub: other.id, email: other.email, roles: ['contributor'] });
    await api('get', `/${id}/document/jobs/${jobId}`, theirs).expect(404);
    await api('get', `/document/jobs/${jobId}`, theirs).expect(404);
    // A workbook route does not know a document job
    await api('get', `/${id}/excel/jobs/${jobId}`).expect(404);
  });

  it('creates a new model once each source has a connection, as the old route does', async () => {
    const document = small() as any;
    document.semantic_model[0].datasets[0].source = 'shop.main.orders';
    const bytes = file(document);
    const first = (await newCheck({ bytes, name: 'From a file' }).expect(202)).body.data;
    const asked = await ended(null, first.jobId);
    expect([asked.progress.status, asked.progress.errorCode]).toEqual(['completed', null]);
    expect(asked.report).toMatchObject({ valid: false, unmapped: [{ key: 'shop', datasets: ['orders'], databases: ['shop'] }] });

    const sourceMap = { shop: { connectionId, database: warehouse } };
    const second = (await newCheck({ checkJobId: first.jobId, name: 'From a file', sourceMap }).expect(202)).body.data;
    const ready = await ended(null, second.jobId);
    expect(ready.report).toMatchObject({ valid: true, databasesChanged: [{ from: 'shop', to: warehouse, datasets: 1 }] });
    expect(await db.semanticModel.count({ where: { name: 'From a file' } })).toBe(0);

    const started = (await api('post', '/document/import').send({ checkJobId: second.jobId }).expect(202)).body.data;
    const job = await ended(null, started.jobId);
    expect([job.progress.status, job.progress.errorCode]).toEqual(['completed', null]);
    expect(job.report).toMatchObject({ modelVersion: 1, needsReview: 2 });
    const route = await api('post', '/import')
      .send({ name: 'From the route', document: dump(document), sourceMap })
      .expect(201);
    const [a, b] = [await modelOf(job.semanticModelId), await modelOf(route.body.data.semanticModel.id)];
    expect((a.model as any).semantic_model[0].datasets).toEqual((b.model as any).semantic_model[0].datasets);
    expect(await reviewStates(a.id)).toEqual(await reviewStates(b.id));
    expect((await api('get', '/document/jobs/latest?kind=import').expect(200)).body.data.jobId).toBe(started.jobId);
  });

  it('says which connection did not answer, and stops when asked, saving nothing', async () => {
    const discovery = service('../src/discovery/discovery.service', 'DiscoveryService');
    const importer = service(`${DOCUMENT}/semantic-model-document-import.service`, 'SemanticModelDocumentImportService');
    const list = discovery.listTables;
    const limit = importer.listingLimitMs;
    const id = await makeModel('slow');
    try {
      discovery.listTables = () => new Promise(() => undefined);
      importer.listingLimitMs = 500;
      const slow = (await startCheck(id, file(small('New text.'))).expect(202)).body.data;
      const job = await ended(id, slow.jobId);
      expect(job.progress).toMatchObject({ status: 'failed', errorCode: 'source_unavailable' });
      expect(job.report).toMatchObject({ valid: false, unavailable: [{ connectionId, connectionName: 'Ventas' }] });

      importer.listingLimitMs = limit;
      const waiting = (await startCheck(id, file(small('New text.'))).expect(202)).body.data;
      await new Promise((resolve) => setTimeout(resolve, 500));
      await api('post', `/${id}/document/jobs/${waiting.jobId}/cancel`).expect(202);
      expect((await ended(id, waiting.jobId)).progress.status).toBe('cancelled');
    } finally {
      discovery.listTables = list;
      importer.listingLimitMs = limit;
    }

    const { jobId } = await checked(id, file(small('New text.')));
    const before = await modelOf(id);
    let release!: () => void;
    let reached!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const atLookUp = new Promise<void>((resolve) => (reached = resolve));
    try {
      discovery.listTables = async (...args: unknown[]) => {
        reached();
        await released;
        return list.apply(discovery, args);
      };
      const started = (await api('post', `/${id}/document/import`).send({ checkJobId: jobId }).expect(202)).body.data;
      await atLookUp;
      await api('post', `/${id}/document/jobs/${started.jobId}/cancel`).expect(202);
      expect((await ended(id, started.jobId)).progress.status).toBe('cancelled');
    } finally {
      release();
      discovery.listTables = list;
    }
    expect(await modelOf(id)).toEqual(before);
  });

  it('checks and imports a 10 MB document while the API goes on answering', async () => {
    const big = small() as any;
    const dataset = big.semantic_model[0].datasets[0];
    const fields = 5000;
    dataset.fields = Array.from({ length: fields }, (_, i) => ({
      name: i === 0 ? 'id' : `column_${i}`,
      description: 'x'.repeat(1800),
      expression: { dialects: [{ dialect: 'ANSI_SQL', expression: i === 0 ? 'id' : `column_${i}` }] },
    }));
    const bytes = Buffer.from(JSON.stringify(big));
    expect(bytes.length).toBeGreaterThan(9_500_000);
    expect(bytes.length).toBeLessThanOrEqual(10 * 1024 * 1024);
    const id = await makeModel('big');

    let longest = 0;
    let running = true;
    const health = (async () => {
      while (running) {
        const started = Date.now();
        await http().get('/api/health/live').expect(200);
        longest = Math.max(longest, Date.now() - started);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    })();
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    const started = (await startCheck(id, bytes, 'merge', 'big.json').expect(202)).body.data;
    const check = await ended(id, started.jobId);
    const done = check.report?.valid ? await imported(id, started.jobId) : null;
    delay.disable();
    running = false;
    await health;
    process.stdout.write(`10 MB model document (${bytes.length} bytes): health at most ${longest} ms, event loop held at most ${Math.round(delay.max / 1e6)} ms\n`);
    expect([check.progress.status, check.progress.errorCode]).toEqual(['completed', null]);
    expect([done?.progress.status, done?.progress.errorCode]).toEqual(['completed', null]);
    expect(longest).toBeLessThan(1000);
    // A wait between two health calls is not in `longest`: nothing holds the loop for a second either
    expect(delay.max / 1e6).toBeLessThan(1000);
  });
});
