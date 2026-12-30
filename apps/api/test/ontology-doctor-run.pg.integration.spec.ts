/**
 * OD.6 (#574, epic #565): check-ups end to end, through the real HTTP API on a
 * real PostgreSQL that is both the application database and the source
 * warehouse (the benchmark fixture's `knecta_bench` schema). Neo4j is the inert
 * stub of the shared boot helper, and the graph check gets counts that match
 * PostgreSQL. No model call.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1 (see ./helpers/doctor-pg.helper).
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import type { Client } from 'pg';
import { bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { createFreshDatabase, describeDoctorPg, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';

const DB = `od_574_doctor_run_${process.pid}`;
const WAREHOUSE_SQL = join(__dirname, '../src/benchmarks/packs/knecta-fixture/schema.sql');
const MISSING_ID = '00000000-0000-4000-8000-000000000000';
/** Texts that must reach no finding, log, audit row or list response. */
const SECRET = {
  value: 'zzvalue-Lucia-Hernandez',
  question: 'zzquestion how many stores sold?',
  literal: 'zzliteral',
  expression: 'zzexpression',
  description: 'zzdescription',
};

type Severity = 'breaking' | 'degraded' | 'inconclusive' | 'info';
const zero = { breaking: 0, degraded: 0, inconclusive: 0, info: 0 };
const counts = (over: Partial<Record<Severity, number>> = {}) => ({ ...zero, ...over });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describeDoctorPg('Ontology Doctor check-ups on PostgreSQL (OD.6, #574)', () => {
  jest.setTimeout(180_000);

  let real: RealApp;
  let client: Client;
  let prisma: any;
  let runs: any;
  let admin: string;
  let viewer: string;
  let adminId: string;
  let connectionId: string;
  let model: any;
  let modelHash: string;
  let modelId: string;
  let ontologyId: string;
  const spies: jest.SpyInstance[] = [];
  const releases: (() => Promise<void>)[] = [];

  // ─── HTTP ─────────────────────────────────────────────────────────────────

  const http = () => request(real.app.getHttpServer());
  const get = (path: string, token: string | null = admin) => {
    const call = http().get(`/api/ontologies/${path}`);
    return token ? call.set('Authorization', `Bearer ${token}`) : call;
  };
  const post = (path: string, body?: object, token: string | null = admin) => {
    const call = http().post(`/api/ontologies/${path}`);
    if (token) call.set('Authorization', `Bearer ${token}`);
    return body === undefined ? call : call.send(body);
  };
  const data = async (path: string, token = admin) => {
    const res = await get(path, token);
    expect({ path, status: res.status }).toEqual({ path, status: 200 });
    return res.body.data;
  };
  const doctor = (id = ontologyId) => `${id}/doctor`;
  const runData = (runId: string, id = ontologyId) => data(`${doctor(id)}/runs/${runId}`);
  const findings = (runId: string, query = '') => data(`${doctor()}/runs/${runId}/findings${query}`);
  const findingOf = (runId: string, findingId: string, token = admin) => data(`${doctor()}/runs/${runId}/findings/${findingId}`, token);

  const startOnly = async (id = ontologyId): Promise<string> => {
    const res = await post(`${doctor(id)}/runs`);
    expect([res.status, res.body.data?.status]).toEqual([202, 'queued']);
    return res.body.data.runId;
  };
  /** Starts a run and waits until this process has ended it. */
  const check = async (id = ontologyId): Promise<string> => {
    const runId = await startOnly(id);
    await runs.waitForIdle(runId);
    return runId;
  };

  // ─── Fixture ──────────────────────────────────────────────────────────────

  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name]);

  const spy = <T extends object>(target: T, method: string) => {
    const s = jest.spyOn(target as any, method);
    spies.push(s);
    return s;
  };

  /** Holds the catalog stage of every run until `release`. */
  function holdCatalog() {
    const reader = provider('../src/ontologies/doctor/catalog-reader.service', 'CatalogReader');
    const read = reader.read.bind(reader);
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const left: Promise<unknown>[] = [];
    spy(reader, 'read').mockImplementation((...args: any[]) => {
      const result = gate.then(() => read(...args));
      left.push(result.catch(() => undefined));
      return result;
    });
    const release = async () => {
      open();
      await Promise.all(left);
    };
    releases.push(release);
    return release;
  }

  const stepOf = (run: any, key: string) => run.progress.steps.find((s: any) => s.key === key);
  const statesOf = (run: any) => run.progress.steps.map((s: any) => s.state);

  async function waitForStage(runId: string, stage: string) {
    for (let i = 0; i < 200; i++) {
      const run = await runData(runId);
      if (run.status === 'running' && stepOf(run, stage).state === 'running') return run;
      await sleep(25);
    }
    throw new Error(`Run ${runId} never reached stage ${stage}`);
  }

  /** A run service that holds none of this process's runs, as another API process would. */
  function otherProcess() {
    const { DoctorRunService } = require('../src/ontologies/doctor/doctor-run.service');
    const { DoctorPipeline } = require('../src/ontologies/doctor/doctor-pipeline.service');
    const { SystemSettingsService } = require('../src/settings/system-settings/system-settings.service');
    return new DoctorRunService(prisma, real.module.get(SystemSettingsService), real.module.get(DoctorPipeline));
  }

  async function createOntology(name: string, document: unknown = model) {
    const semantic = await prisma.semanticModel.create({
      data: { name, connectionId, databaseName: DB, sources: { create: { key: 'main', connectionId, databaseName: DB, position: 0 } }, status: 'ready', model: document, createdByUserId: adminId },
    });
    const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
    const ontology = await prisma.ontology.create({
      // Not only for its administrator
      data: { name, semanticModelId: semantic.id, status: 'ready', sourceModelHash: hashSemanticModel(document), createdByUserId: adminId, grants: { create: { subject: 'everyone', level: 'use' } } },
    });
    return { ontologyId: ontology.id as string, modelId: semantic.id as string, hash: hashSemanticModel(document) as string };
  }

  const addQuery = (question: string, sql: string, id = ontologyId) =>
    prisma.dataAgentVerifiedQuery.create({ data: { ontologyId: id, question, sql } });

  const addFailedElement = (kind: 'relationship' | 'metric', key: string, reasonCode = 'join_empty') =>
    prisma.semanticModelElement.create({
      data: { semanticModelId: modelId, kind, key, checkStatus: 'failed', reasonCode, inModel: true, origin: 'user' },
    });

  const warehouse = (...statements: string[]) => statements.reduce<Promise<unknown>>((p, s) => p.then(() => client.query(s)), Promise.resolve());

  const renameStoreId = () => warehouse('ALTER TABLE knecta_bench.orders RENAME COLUMN store_id TO shop_id');

  const settingsPatch = (ontologyDoctor: object) =>
    http().patch('/api/system-settings').set('Authorization', `Bearer ${admin}`).send({ ontologyDoctor });

  /** Every row of every table but the Doctor's runs and findings and the audit log. */
  async function snapshot(): Promise<Record<string, string>> {
    const { rows } = await client.query(
      `SELECT table_schema AS s, table_name AS t FROM information_schema.tables
       WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')
         AND table_name NOT IN ('ontology_doctor_runs', 'ontology_doctor_findings', 'audit_events')
       ORDER BY 1, 2`,
    );
    const out: Record<string, string> = {};
    for (const { s, t } of rows) {
      const r = await client.query(
        `SELECT count(*) || ':' || md5(coalesce(string_agg(x::text, ',' ORDER BY x::text), '')) AS h FROM "${s}"."${t}" x`,
      );
      out[`${s}.${t}`] = r.rows[0].h;
    }
    return out;
  }

  const doctorAudit = () =>
    prisma.auditEvent.findMany({ where: { action: { startsWith: 'ontology.doctor' } }, orderBy: { createdAt: 'asc' } });

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {});
    client = await openClient(DB);
    real = await bootRealApp();
    // The testing module drops all but error lines; the log checks need what the API writes
    const { ConsoleLogger, Logger } = require('@nestjs/common');
    Logger.overrideLogger(new ConsoleLogger());
    prisma = provider('../src/prisma/prisma.service', 'PrismaService');
    runs = provider('../src/ontologies/doctor/doctor-run.service', 'DoctorRunService');
    const auth = provider('../src/auth/auth.service', 'AuthService');

    const signIn = async (email: string, role: string) => {
      const found = await prisma.role.findUnique({ where: { name: role } });
      const user = await prisma.user.create({
        data: { email, displayName: 'Lucía Fernández', userRoles: { create: { roleId: found.id } } },
        include: { userRoles: { include: { role: true } } },
      });
      return { id: user.id as string, token: (await auth.generateTokens(user)).accessToken as string };
    };
    const lucia = await signIn('lucia@example.com', 'admin');
    adminId = lucia.id;
    admin = lucia.token;
    viewer = (await signIn('mateo@example.com', 'viewer')).token;

    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    connectionId = (
      await prisma.dataConnection.create({
        data: {
          name: 'bench',
          dbType: 'postgresql',
          host: pgSettings.host,
          port: pgSettings.port,
          databaseName: DB,
          username: pgSettings.user,
          encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()),
          createdByUserId: adminId,
        },
      })
    ).id;
    model = require('../src/benchmarks/packs/knecta-fixture/osi-model').buildOsiModel();
    // The fixture stores no column types, and types that are not compared are a gap: give the model the warehouse's
    await client.query(readFileSync(WAREHOUSE_SQL, 'utf8'));
    const { rows } = await client.query(
      `SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'knecta_bench'`,
    );
    const types = new Map(rows.map((r) => [`${r.table_name}.${r.column_name}`, r.data_type as string]));
    const { setKnectaValues } = require('../src/semantic-models/agent/osi/knecta-extensions');
    for (const dataset of model.semantic_model[0].datasets) {
      for (const field of dataset.fields ?? []) {
        const type = types.get(`${String(dataset.source).split('.').pop()}.${field.name}`);
        if (type) setKnectaValues(field, { data_type: type });
      }
    }
  });

  beforeEach(async () => {
    await client.query(readFileSync(WAREHOUSE_SQL, 'utf8'));
    await client.query(`INSERT INTO knecta_bench.regions VALUES (1, '${SECRET.value}')`);
    // Runs, findings, elements and concepts go with their ontology and model
    await prisma.ontology.deleteMany();
    await prisma.semanticModel.deleteMany();
    await prisma.dataConnection.updateMany({ data: { port: pgSettings.port } });
    ({ ontologyId, modelId, hash: modelHash } = await createOntology('retail'));
    await provider('../src/ontologies/business/business-seed.service', 'BusinessSeedService').seedAtCreation(ontologyId, adminId);
    // The stubbed graph fails the seed's projection; the fixture starts clean
    await prisma.ontologyBusinessModel.updateMany({ data: { projectionStale: false } });
    await prisma.auditEvent.deleteMany();
  });

  afterEach(async () => {
    for (const release of releases.splice(0)) await release();
    await runs.onModuleDestroy();
    for (const s of spies.splice(0)) s.mockRestore();
  });

  afterAll(async () => {
    await real?.close();
    await client?.end();
    await dropDatabase(DB);
  });

  // ─── A check-up ───────────────────────────────────────────────────────────

  describe('a quick check-up', () => {
    it('completes as healthy on an ontology that matches its warehouse', async () => {
      await addQuery('Orders per store', 'SELECT o.store_id, count(*) FROM knecta_bench.orders o GROUP BY o.store_id');

      const runId = await check();

      const run = await runData(runId);
      expect(run).toMatchObject({
        id: runId,
        tier: 'quick',
        trigger: 'manual',
        status: 'completed',
        verdict: 'healthy',
        counts: zero,
        affectedConcepts: 0,
        errorCode: null,
        progress: { kind: 'check_up_quick', status: 'completed', percent: 100, stepCount: 7, errorCode: null, canCancel: false, canRetry: false },
        startedBy: { id: adminId, name: 'Lucía Fernández' },
      });
      expect(statesOf(run)).toEqual(Array(7).fill('done'));
      expect(run.durationMs).toBeGreaterThanOrEqual(0);
      for (const at of [run.createdAt, run.startedAt, run.finishedAt]) expect(new Date(at).toISOString()).toBe(at);
      expect(run.layers.map((l: any) => [l.layer, l.status, l.openFindings])).toEqual([
        ['warehouse', 'ok', zero],
        ['semantic_model', 'ok', zero],
        ['business_ontology', 'ok', zero],
        ['verified_queries', 'ok', zero],
      ]);
      for (const layer of run.layers) expect(layer.checked).toBeGreaterThan(0);
      expect(run.layers[3].checked).toBe(1);

      const overview = await data(doctor());
      expect(overview).toMatchObject({ enabled: true, live: null, previousFailure: null, latest: { id: runId, verdict: 'healthy' } });
      const list = await data(`${doctor()}/runs`);
      expect(list).toMatchObject({ total: 1, page: 1, pageSize: 50, items: [{ id: runId }] });
      expect(await findings(runId)).toMatchObject({ items: [], total: 0, counts: zero, groups: [] });
    });

    it('records the model it checked and audits the start and the end with ids, codes and counts only', async () => {
      const runId = await check();

      expect(await prisma.ontologyDoctorRun.findUnique({ where: { id: runId } })).toMatchObject({ modelHash, claimToken: null });
      const rows = await doctorAudit();
      expect(rows.map((r: any) => [r.action, r.actorUserId, r.targetType, r.targetId])).toEqual([
        ['ontology.doctor_run_started', adminId, 'ontology', ontologyId],
        ['ontology.doctor_run_completed', adminId, 'ontology', ontologyId],
      ]);
      expect(rows[0].meta).toEqual({ runId, tier: 'quick', trigger: 'manual' });
      expect(rows[1].meta).toEqual({ runId, verdict: 'healthy', counts: zero, durationMs: expect.any(Number) });
    });

    it('accepts an empty body and reports its progress while it runs', async () => {
      const release = holdCatalog();
      const res = await post(`${doctor()}/runs`, {});
      expect(res.status).toBe(202);
      const runId = res.body.data.runId;

      const run = await waitForStage(runId, 'catalog');

      const step = (key: string, state: string) => ({ key, state, done: null, total: null, errorCode: null });
      const progress = {
        kind: 'check_up_quick',
        status: 'running',
        percent: expect.any(Number),
        stepIndex: 2,
        stepCount: 7,
        steps: [
          step('loading', 'done'),
          step('catalog', 'running'),
          ...['warehouse', 'semantic_model', 'business_ontology', 'verified_queries', 'saving'].map((key) => step(key, 'waiting')),
        ],
        startedAt: run.startedAt,
        finishedAt: null,
        updatedAt: expect.any(String),
        startedBy: { id: adminId, name: 'Lucía Fernández' },
        errorCode: null,
        canCancel: true,
        canRetry: false,
      };
      expect(run.progress).toEqual(progress);
      expect(run).toMatchObject({ verdict: null, finishedAt: null, counts: zero, layers: [] });
      expect((await data(doctor())).live).toEqual({
        runId,
        tier: 'quick',
        trigger: 'manual',
        status: 'running',
        progress,
        startedAt: run.startedAt,
      });
      await release();
      await runs.waitForIdle(runId);
      expect((await runData(runId)).status).toBe('completed');
    });

    it('serves no claim column, live or ended', async () => {
      const bodies: unknown[] = [];
      const seen = async (call: PromiseLike<{ status: number; body: any; text: string }>) => {
        const res = await call;
        expect(res.status).toBeLessThan(300);
        bodies.push(res.text);
        return res.body.data;
      };
      const read = async (runId: string) => {
        for (const path of [doctor(), `${doctor()}/runs`, `${doctor()}/runs/${runId}`]) await seen(get(path));
      };
      const release = holdCatalog();
      const { runId } = await seen(post(`${doctor()}/runs`));
      await waitForStage(runId, 'catalog');
      await read(runId);
      await seen(post(`${doctor()}/runs/${runId}/cancel`));
      await runs.waitForIdle(runId);
      await read(runId);
      await release();
      const done = await check();
      await read(done);
      await seen(get(`${doctor()}/runs/${done}/findings`));
      await seen(get(`${doctor()}/runs/${done}/export`));

      expect(bodies.join('\n')).not.toMatch(/claimToken|heartbeatAt|cancelRequested|stopRequestedAt/i);
    });

    it('needs attention, never healthy, when the model stores no type for a field', async () => {
      const untyped = structuredClone(model);
      const field = untyped.semantic_model[0].datasets
        .find((d: any) => d.name === 'orders')
        .fields.find((f: any) => f.name === 'status');
      delete field.custom_extensions;
      const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
      await prisma.semanticModel.update({ where: { id: modelId }, data: { model: untyped } });
      await prisma.ontology.update({ where: { id: ontologyId }, data: { sourceModelHash: hashSemanticModel(untyped) } });

      const run = await runData(await check());

      expect(run).toMatchObject({ status: 'completed', verdict: 'needs_attention', counts: zero });
      expect(run.layers[0]).toMatchObject({ layer: 'warehouse', status: 'inconclusive', notes: ['types_not_compared:1'] });
      expect(run.layers.slice(1).map((l: any) => l.status)).toEqual(['ok', 'ok', 'ok']);
    });

    it('needs attention when something could not be checked and no finding says so', async () => {
      await addQuery('Unreadable', 'SELECT FROM WHERE (');

      const run = await runData(await check());

      expect(run.counts).toEqual(zero);
      expect(run.layers[3]).toMatchObject({ status: 'inconclusive', notes: ['queries_sql_unread:1'] });
      expect(run.verdict).toBe('needs_attention');
    });

    it('is inconclusive, never healthy, when the warehouse cannot be reached', async () => {
      await prisma.dataConnection.updateMany({ data: { port: 1 } });

      const runId = await check();

      const run = await runData(runId);
      expect(run).toMatchObject({ status: 'completed', verdict: 'needs_attention', counts: counts({ inconclusive: 1 }) });
      expect(run.layers[0]).toMatchObject({ status: 'inconclusive', checked: 0, openFindings: counts({ inconclusive: 1 }) });
      const page = await findings(runId, '?concept=~whole');
      expect(page.items.map((f: any) => [f.code, f.subject.kind])).toEqual([['connection_unavailable', 'ontology']]);
    });

    it('writes nothing outside its own tables and the audit log', async () => {
      await addQuery('Orders per store', 'SELECT o.store_id FROM knecta_bench.orders o');
      await addFailedElement('relationship', 'orders_to_stores');
      await renameStoreId();
      await prisma.ontology.update({ where: { id: ontologyId }, data: { sourceModelHash: 'older' } });
      await prisma.ontologyBusinessModel.updateMany({ data: { projectionStale: true } });
      const neo = provider('../src/neo-graph/neo-graph.service', 'NeoGraphService');
      neo.writeTransaction.mockClear();
      const before = await snapshot();

      const first = await check();
      const second = await check();
      await findingOf(second, (await findings(second)).items[0].id);

      expect((await runData(first)).verdict).toBe('needs_treatment');
      expect(await snapshot()).toEqual(before);
      expect(neo.writeTransaction).not.toHaveBeenCalled();
      expect(await prisma.llmTrace.count()).toBe(0);
      expect((await prisma.auditEvent.findMany()).map((a: any) => a.action).sort()).toEqual([
        'ontology.doctor_run_completed',
        'ontology.doctor_run_completed',
        'ontology.doctor_run_started',
        'ontology.doctor_run_started',
      ]);
    });
  });

  // ─── Findings ─────────────────────────────────────────────────────────────

  describe('the renamed column scenario', () => {
    it('reports the removed columns with their likely new names and folds what they explain', async () => {
      const query = await addQuery('Orders per store', 'SELECT o.store_id, count(*) FROM knecta_bench.orders o GROUP BY o.store_id');
      await addFailedElement('relationship', 'orders_to_stores');
      await addFailedElement('metric', 'gross_margin', 'dry_run_failed');
      await check();
      await renameStoreId();
      await warehouse('ALTER TABLE knecta_bench.order_items RENAME COLUMN line_total TO line_amount');

      const runId = await check();

      const page = await findings(runId);
      expect(page.items.map((f: any) => [f.code, f.severity, f.subject.key])).toEqual([
        ['column_removed', 'breaking', 'orders.store_id'],
        ['column_removed', 'breaking', 'order_items.line_total'],
      ]);
      const [storeId, lineTotal] = page.items;
      expect(lineTotal.evidence.renameCandidates).toEqual(['line_amount']);
      expect(storeId.evidence.renameCandidates).toEqual(['shop_id']);
      expect(lineTotal.affects.metrics.map((r: any) => r.key)).toContain('gross_margin');
      expect(storeId.affects.relationships.map((r: any) => r.key)).toContain('orders_to_stores');
      expect(storeId.affects.verifiedQueries.map((r: any) => r.key)).toEqual([query.id]);
      const storeIdParams = { dataset: 'orders', field: 'store_id', dependents: expect.stringMatching(/^[1-9]\d*$/) };
      expect(storeId.treatment).toEqual({
        action: 'remap_field',
        params: { ...storeIdParams, toColumn: 'shop_id' },
        alternatives: [{ action: 'remove_field', params: storeIdParams }],
      });
      expect(storeId.acknowledged).toBeNull();
      expect(page.counts).toEqual(counts({ breaking: 2 }));

      const detail = await findingOf(runId, storeId.id, viewer);
      expect(detail.folded.map((f: any) => [f.code, f.subject.key, f.causedBy])).toEqual([
        ['verified_query_will_fail', query.id, storeId.fingerprint],
        ['relationship_check_failed', 'orders_to_stores', storeId.fingerprint],
      ]);
      expect(storeId.foldedCount).toBe(2);
      expect(detail.resolved.verifiedQueries).toEqual([{ id: query.id, question: 'Orders per store' }]);
      expect(detail.resolved.concepts.map((c: any) => c.name)).toContain(storeId.concepts[0]);
      expect((await findingOf(runId, lineTotal.id)).folded.map((f: any) => [f.code, f.subject.key])).toEqual([
        ['metric_check_failed', 'gross_margin'],
      ]);

      const run = await runData(runId);
      expect(run).toMatchObject({ verdict: 'needs_treatment', counts: counts({ breaking: 2 }) });
      expect(run.affectedConcepts).toBe(new Set([...lineTotal.concepts, ...storeId.concepts]).size);
      // The layer says it has issues; what a root explains is not an open finding of it
      expect(run.layers.map((l: any) => [l.status, l.openFindings])).toEqual([
        ['issues', counts({ breaking: 2 })],
        ['issues', zero],
        ['ok', zero],
        ['issues', zero],
      ]);
      // No new_column for a likely rename
      expect(await prisma.ontologyDoctorFinding.count({ where: { runId, code: 'new_column' } })).toBe(0);
    });

    it('keeps when a finding was first seen across completed runs, and dates a new one', async () => {
      await renameStoreId();
      const first = (await findings(await check())).items[0];
      // A failed run in between is not the previous completed one
      spy(provider('../src/ontologies/doctor/catalog-reader.service', 'CatalogReader'), 'read').mockRejectedValueOnce(new Error('boom'));
      expect((await runData(await check())).status).toBe('failed');
      await warehouse('DROP TABLE knecta_bench.product_promotions CASCADE');

      const later = (await findings(await check())).items;

      const same = later.find((f: any) => f.fingerprint === first.fingerprint);
      const added = later.find((f: any) => f.code === 'table_removed');
      expect(same.firstSeenAt).toBe(first.firstSeenAt);
      expect(same.id).not.toBe(first.id);
      expect(new Date(added.firstSeenAt).getTime()).toBeGreaterThan(new Date(first.firstSeenAt).getTime());
    });

    it('dates a finding anew when the previous completed run did not have it', async () => {
      await renameStoreId();
      const first = (await findings(await check())).items[0];
      await warehouse('ALTER TABLE knecta_bench.orders RENAME COLUMN shop_id TO store_id');
      expect((await findings(await check())).total).toBe(0);
      await renameStoreId();

      const again = (await findings(await check())).items[0];

      expect(again.fingerprint).toBe(first.fingerprint);
      expect(new Date(again.firstSeenAt).getTime()).toBeGreaterThan(new Date(first.firstSeenAt).getTime());
    });
  });

  describe('listing findings', () => {
    let runId: string;
    let all: any[];

    beforeEach(async () => {
      await renameStoreId();
      await warehouse(
        'DROP TABLE knecta_bench.product_promotions CASCADE',
        'CREATE TABLE knecta_bench.suppliers (supplier_id integer)',
      );
      await addFailedElement('metric', 'units_on_hand', 'dry_run_failed');
      await prisma.ontology.update({ where: { id: ontologyId }, data: { sourceModelHash: 'older' } });
      runId = await check();
      all = (await findings(runId)).items;
    });

    const view = (items: any[]) => items.map((f) => [f.severity, f.code, f.concepts[0] ?? null]);

    it('orders by severity, then concept (the whole ontology last), and counts each layer', async () => {
      expect(all.map((f) => f.code).sort()).toEqual(
        ['column_removed', 'metric_check_failed', 'new_table', 'ontology_out_of_date', 'table_removed'].sort(),
      );
      expect(all.map((f) => f.severity)).toEqual(['breaking', 'breaking', 'degraded', 'degraded', 'info']);
      for (const severity of ['breaking', 'degraded']) {
        const concepts = all.filter((f) => f.severity === severity).map((f) => f.concepts[0]);
        const named = concepts.filter(Boolean);
        expect(concepts).toEqual([...[...named].sort(), ...concepts.filter((c) => !c)]);
      }
      const run = await runData(runId);
      expect(run.counts).toEqual(counts({ breaking: 2, degraded: 2, info: 1 }));
      expect(run.layers.map((l: any) => l.openFindings)).toEqual([
        counts({ breaking: 2, info: 1 }),
        counts({ degraded: 1 }),
        counts({ degraded: 1 }),
        zero,
      ]);
    });

    it('pages', async () => {
      const pages = [];
      for (const page of [1, 2, 3, 4]) pages.push(await findings(runId, `?pageSize=2&page=${page}`));

      expect(pages.map((p) => [p.page, p.pageSize, p.total, p.items.length])).toEqual([
        [1, 2, 5, 2],
        [2, 2, 5, 2],
        [3, 2, 5, 1],
        [4, 2, 5, 0],
      ]);
      expect(view(pages.flatMap((p) => p.items))).toEqual(view(all));
    });

    it('filters by severity (repeated or comma-separated) and layer; the counts stay those of the run', async () => {
      const repeated = await findings(runId, '?severity=breaking&severity=info');
      const comma = await findings(runId, '?severity=breaking,info');
      const layer = await findings(runId, '?layer=semantic_model');

      expect(repeated.items.map((f: any) => f.severity)).toEqual(['breaking', 'breaking', 'info']);
      expect(comma.items).toEqual(repeated.items);
      expect(layer.items.map((f: any) => f.code)).toEqual(['metric_check_failed']);
      for (const page of [repeated, layer]) expect(page.counts).toEqual(counts({ breaking: 2, degraded: 2, info: 1 }));
    });

    it('groups by concept under the severity and layer filters and filters by a group', async () => {
      const page = await findings(runId);
      const whole = page.groups.find((g: any) => g.concept === null);

      expect(whole.count).toBe(all.filter((f) => f.concepts.length === 0).length);
      for (const group of page.groups.filter((g: any) => g.concept !== null)) {
        const listed = await findings(runId, `?concept=${encodeURIComponent(group.concept)}`);
        expect({ concept: group.concept, total: listed.total }).toEqual({ concept: group.concept, total: group.count });
        for (const f of listed.items) expect(f.concepts).toContain(group.concept);
        // The concept filter narrows the list, so the groups shown, but never what a group counts
        const concepts = new Set(listed.items.flatMap((f: any) => f.concepts));
        expect(listed.groups).toEqual(page.groups.filter((g: any) => concepts.has(g.concept)));
      }
      const ontology = await findings(runId, '?concept=~whole');
      expect(ontology.items.map((f: any) => f.code).sort()).toEqual(['new_table', 'ontology_out_of_date']);
      expect((await findings(runId, '?severity=info')).groups).toEqual([{ concept: null, domain: null, count: 1 }]);
      expect((await findings(runId, '?concept=NoSuchConcept')).total).toBe(0);
    });

    it('gives a page only the groups of its own findings, with the counts and the order of the whole list', async () => {
      const full = (await findings(runId)).groups;
      const seen = new Map<string | null, any>();
      for (let page = 1; page <= all.length; page++) {
        const { items, groups } = await findings(runId, `?pageSize=1&page=${page}`);
        const concepts = new Set(items.flatMap((f: any) => (f.concepts.length > 0 ? f.concepts : [null])));
        expect(groups).toHaveLength(concepts.size);
        expect(groups).toEqual(full.filter((g: any) => concepts.has(g.concept)));
        for (const g of groups) seen.set(g.concept, g);
      }
      // Something is left out of a page, and nothing is lost over all of them
      expect((await findings(runId, '?pageSize=1')).groups.length).toBeLessThan(full.length);
      expect(new Set(seen.values())).toEqual(new Set(full));
      expect((await findings(runId, `?pageSize=1&page=${all.length + 1}`)).groups).toEqual([]);
    });

    it('gives the domain of a concept', async () => {
      const concept = all.find((f) => f.code === 'column_removed').concepts[0];
      await prisma.ontologyConcept.updateMany({ where: { ontologyId, name: concept }, data: { domain: 'Sales' } });

      const page = await findings(runId);
      const detail = await findingOf(runId, all.find((f) => f.code === 'column_removed').id);

      expect(page.groups.find((g: any) => g.concept === concept).domain).toBe('Sales');
      expect(detail.domain).toBe('Sales');
    });

    it('leaves out of a finding what was deleted since the run', async () => {
      const query = await addQuery('Later', 'SELECT o.store_id FROM knecta_bench.orders o');
      const id = await check();
      const root = (await findings(id)).items.find((f: any) => f.code === 'column_removed');
      await prisma.dataAgentVerifiedQuery.delete({ where: { id: query.id } });

      expect((await findingOf(id, root.id)).resolved.verifiedQueries).toEqual([]);
    });

    it.each(['?page=0', '?pageSize=101', '?severity=bad', '?layer=bad'])('refuses %s', async (query) => {
      expect((await get(`${doctor()}/runs/${runId}/findings${query}`)).status).toBe(400);
    });

    it('answers 404 for a finding or run that is not of this ontology or run', async () => {
      const other = await createOntology('second');
      const laterRun = await check();

      expect((await get(`${doctor()}/runs/${laterRun}/findings/${all[0].id}`)).status).toBe(404);
      expect((await get(`${doctor()}/runs/${runId}/findings/${MISSING_ID}`)).status).toBe(404);
      expect((await get(`${doctor(other.ontologyId)}/runs/${runId}`)).status).toBe(404);
      expect((await get(`${doctor(other.ontologyId)}/runs/${runId}/findings`)).status).toBe(404);
      expect((await get(`${doctor(other.ontologyId)}/runs/${runId}/findings/${all[0].id}`)).status).toBe(404);
      expect((await post(`${doctor(other.ontologyId)}/runs/${runId}/cancel`)).status).toBe(404);
    });
  });

  // ─── Refusals and permissions ─────────────────────────────────────────────

  describe('refusals and permissions', () => {
    it('allows one live run per ontology, also for two starts at once', async () => {
      const release = holdCatalog();

      const both = await Promise.all([post(`${doctor()}/runs`), post(`${doctor()}/runs`)]);

      expect(both.map((r) => r.status).sort()).toEqual([202, 409]);
      expect(both.find((r) => r.status === 409)!.body.code).toBe('DOCTOR_RUNNING');
      expect(await prisma.ontologyDoctorRun.count({ where: { ontologyId } })).toBe(1);
      expect((await doctorAudit()).map((a: any) => a.action)).toEqual(['ontology.doctor_run_started']);
      // Another ontology has its own
      const other = await createOntology('second');
      const otherRun = await startOnly(other.ontologyId);
      await release();
      await runs.waitForIdle(otherRun);
      await runs.waitForIdle(both.find((r) => r.status === 202)!.body.data.runId);
    });

    it('refuses a start while the ontology is being built', async () => {
      await prisma.ontology.update({ where: { id: ontologyId }, data: { status: 'creating' } });

      const res = await post(`${doctor()}/runs`);

      expect([res.status, res.body.code]).toEqual([409, 'ONTOLOGY_BUILDING']);
      expect(await prisma.ontologyDoctorRun.count()).toBe(0);
    });

    it('refuses an unknown tier', async () => {
      expect((await post(`${doctor()}/runs`, { tier: 'deep' })).status).toBe(400);
      expect(await prisma.ontologyDoctorRun.count()).toBe(0);
    });

    it('refuses a start while switched off, and still serves stored reports', async () => {
      const runId = await check();
      expect((await settingsPatch({ enabled: false })).status).toBe(200);
      try {
        const res = await post(`${doctor()}/runs`);

        expect([res.status, res.body.code]).toEqual([403, 'DOCTOR_DISABLED']);
        expect(await data(doctor())).toMatchObject({ enabled: false, latest: { id: runId } });
        expect((await runData(runId)).status).toBe('completed');
        expect((await findings(runId)).total).toBe(0);
      } finally {
        expect((await settingsPatch({ enabled: true })).status).toBe(200);
      }
    });

    it('answers 404 for an unknown ontology or run, and 400 for an id that is no uuid', async () => {
      for (const path of [`${MISSING_ID}/doctor`, `${MISSING_ID}/doctor/runs`, `${doctor()}/runs/${MISSING_ID}`, `${doctor()}/runs/${MISSING_ID}/findings`]) {
        expect({ path, status: (await get(path)).status }).toEqual({ path, status: 404 });
      }
      expect((await post(`${MISSING_ID}/doctor/runs`)).status).toBe(404);
      expect((await post(`${doctor()}/runs/${MISSING_ID}/cancel`)).status).toBe(404);
      expect((await get(`${doctor()}/runs/not-a-uuid`)).status).toBe(400);
      expect((await get(`${doctor()}/runs?pageSize=101`)).status).toBe(400);
    });

    it('lets a Viewer read and not start or cancel; refuses a caller who is not signed in', async () => {
      await renameStoreId();
      const runId = await check();
      const finding = (await findings(runId)).items[0].id;
      const reads = [
        doctor(),
        `${doctor()}/runs`,
        `${doctor()}/runs/${runId}`,
        `${doctor()}/runs/${runId}/findings`,
        `${doctor()}/runs/${runId}/findings/${finding}`,
      ];

      for (const path of reads) {
        expect({ path, status: (await get(path, viewer)).status }).toEqual({ path, status: 200 });
        expect({ path, status: (await get(path, null)).status }).toEqual({ path, status: 401 });
      }
      expect((await post(`${doctor()}/runs`, {}, viewer)).status).toBe(403);
      expect((await post(`${doctor()}/runs/${runId}/cancel`, {}, viewer)).status).toBe(403);
      expect((await post(`${doctor()}/runs`, {}, null)).status).toBe(401);
      expect(await prisma.ontologyDoctorRun.count()).toBe(1);
    });
  });

  // ─── Ending without a result ──────────────────────────────────────────────

  describe('cancel', () => {
    const expectCancelled = async (runId: string) => {
      expect(await runData(runId)).toMatchObject({
        status: 'cancelled',
        verdict: null,
        errorCode: null,
        progress: { status: 'cancelled', errorCode: null, canCancel: false },
      });
      expect(await prisma.ontologyDoctorFinding.count({ where: { runId } })).toBe(0);
      expect((await doctorAudit()).map((a: any) => a.action)).toEqual(['ontology.doctor_run_started']);
      expect(await data(doctor())).toMatchObject({ latest: null, live: null, previousFailure: null });
    };

    it('ends a run of this process at once', async () => {
      const release = holdCatalog();
      const runId = await startOnly();
      await waitForStage(runId, 'catalog');

      const res = await post(`${doctor()}/runs/${runId}/cancel`);

      expect([res.status, res.body.data]).toEqual([202, { runId, status: 'cancelling' }]);
      await runs.waitForIdle(runId);
      await expectCancelled(runId);
      // The stage that was left behind can no longer write
      await release();
      await sleep(200);
      await expectCancelled(runId);
      const again = await post(`${doctor()}/runs/${runId}/cancel`);
      expect([again.status, again.body.code]).toEqual([409, 'DOCTOR_NOT_LIVE']);
    });

    it('is read by the process that holds the run when another one records it', async () => {
      const release = holdCatalog();
      const runId = await startOnly();
      await waitForStage(runId, 'catalog');

      await otherProcess().cancelRun(ontologyId, runId);
      expect((await runData(runId)).status).toBe('running');
      await release();
      await runs.waitForIdle(runId);

      await expectCancelled(runId);
    });

    it('rolls the findings back when it arrives while they are saved', async () => {
      await renameStoreId();
      const original = runs.firstSeenOfPreviousRun.bind(runs);
      spy(runs, 'firstSeenOfPreviousRun').mockImplementation(async (id: any) => {
        const seen = await original(id);
        const live = await prisma.ontologyDoctorRun.findFirst({ where: { ontologyId: id, status: 'running' } });
        await runs.cancelRun(id, live.id);
        return seen;
      });

      const runId = await check();

      await expectCancelled(runId);
    });

    it('answers 409 for a completed run', async () => {
      const runId = await check();

      const res = await post(`${doctor()}/runs/${runId}/cancel`);

      expect([res.status, res.body.code]).toEqual([409, 'DOCTOR_NOT_LIVE']);
      expect((await runData(runId)).status).toBe('completed');
    });
  });

  describe('a failed run', () => {
    const expectFailed = async (runId: string, errorCode: string) => {
      expect(await runData(runId)).toMatchObject({ status: 'failed', errorCode, verdict: null, progress: { status: 'failed', errorCode } });
      const run = await runData(runId);
      expect(run.progress.steps.filter((s: any) => s.state === 'failed').map((s: any) => s.errorCode)).toEqual([errorCode]);
      expect(await prisma.ontologyDoctorFinding.count({ where: { runId } })).toBe(0);
    };

    it('ends with timeout past the time limit', async () => {
      const settings = provider('../src/settings/system-settings/system-settings.service', 'SystemSettingsService');
      const read = settings.getSettings.bind(settings);
      spy(settings, 'getSettings').mockImplementation(async () => {
        const current = await read();
        return { ...current, ontologyDoctor: { ...current.ontologyDoctor, quick: { timeoutSeconds: 1 } } };
      });
      holdCatalog();

      const runId = await check();

      await expectFailed(runId, 'timeout');
    });

    it('ends with internal_error on an unexpected error, and the overview shows it until a later run completes', async () => {
      const good = await check();
      spy(provider('../src/ontologies/doctor/catalog-reader.service', 'CatalogReader'), 'read').mockRejectedValueOnce(new Error('boom'));

      const failed = await check();

      await expectFailed(failed, 'internal_error');
      expect(await data(doctor())).toMatchObject({
        latest: { id: good },
        previousFailure: { runId: failed, errorCode: 'internal_error', finishedAt: expect.any(String) },
      });
      const next = await check();
      expect(await data(doctor())).toMatchObject({ latest: { id: next }, previousFailure: null });
    });

    it('ends with model_unreadable when the stored model has no dataset list', async () => {
      await prisma.semanticModel.update({ where: { id: modelId }, data: { model: { nope: true } } });

      await expectFailed(await check(), 'model_unreadable');
    });
  });

  describe('runs no process holds', () => {
    const row = (status: string, over: object = {}) =>
      prisma.ontologyDoctorRun.create({ data: { ontologyId, tier: 'quick', trigger: 'manual', status, ...over } });
    const statusOf = async (id: string) => {
      const r = await prisma.ontologyDoctorRun.findUnique({ where: { id } });
      return [r.status, r.errorCode, r.finishedAt !== null];
    };

    it.each(['queued', 'running'])('the sweep marks a %s run without a sign of life failed and interrupted', async (status) => {
      const done = await check();
      const left = await row(status, { claimToken: randomUUID(), heartbeatAt: new Date(Date.now() - 3 * 60_000) });

      await otherProcess().sweepAbandoned();

      expect(await statusOf(left.id)).toEqual(['failed', 'interrupted', true]);
      expect(await statusOf(done)).toEqual(['completed', null, true]);
    });

    it('a run swept while it is still going never completes', async () => {
      const release = holdCatalog();
      const runId = await startOnly();
      await waitForStage(runId, 'catalog');

      await prisma.ontologyDoctorRun.update({ where: { id: runId }, data: { heartbeatAt: new Date(Date.now() - 3 * 60_000) } });
      await otherProcess().sweepAbandoned();
      const { progress } = await runData(runId);
      expect(progress).toMatchObject({ status: 'failed', errorCode: 'interrupted', canCancel: false });
      expect(progress.steps.find((s: any) => s.key === 'catalog')).toMatchObject({ state: 'failed', errorCode: 'interrupted' });
      await release();
      await runs.waitForIdle(runId);

      expect(await statusOf(runId)).toEqual(['failed', 'interrupted', true]);
      expect(await prisma.ontologyDoctorFinding.count({ where: { runId } })).toBe(0);
    });

    it('a shutdown ends the runs of the process at once, and each frees its ontology for the next', async () => {
      // What `main.ts` calls on SIGTERM
      const jobs = provider('../src/common/jobs/job-runner', 'JobRunner');
      holdCatalog();

      // The second starts after a first shutdown, as one of a last request would
      for (let i = 0; i < 2; i++) {
        const runId = await startOnly();
        await waitForStage(runId, 'catalog');

        await jobs.shutdown();

        expect(await statusOf(runId)).toEqual(['failed', 'interrupted', true]);
        expect(await prisma.ontologyDoctorRun.findUnique({ where: { id: runId } })).toMatchObject({ claimToken: null });
      }
    });

    it('the sweep leaves a run with a recent sign of life alone', async () => {
      const recent = await row('running', {
        createdAt: new Date(Date.now() - 3_600_000),
        claimToken: randomUUID(),
        heartbeatAt: new Date(Date.now() - 60_000),
      });

      await otherProcess().sweepAbandoned();

      expect(await statusOf(recent.id)).toEqual(['running', null, false]);
      const res = await post(`${doctor()}/runs`);
      expect([res.status, res.body.code]).toEqual([409, 'DOCTOR_RUNNING']);
    });

    it('the sweep ends a run that never gave a sign of life only 5 minutes past its time limit', async () => {
      // The quick check-up has 120 seconds
      const createdAt = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000);
      const old = await row('running', { createdAt: createdAt(400) });

      await otherProcess().sweepAbandoned();
      expect(await statusOf(old.id)).toEqual(['running', null, false]);

      await prisma.ontologyDoctorRun.update({ where: { id: old.id }, data: { createdAt: createdAt(440) } });
      await otherProcess().sweepAbandoned();
      expect(await statusOf(old.id)).toEqual(['failed', 'interrupted', true]);
    });

    it('a start ends a run abandoned well past its time limit', async () => {
      const old = await row('running', { createdAt: new Date(Date.now() - 3_600_000) });

      const runId = await check();

      expect(await statusOf(old.id)).toEqual(['failed', 'interrupted', true]);
      expect((await runData(runId)).status).toBe('completed');
    });

    it('a start leaves a recent run of another process alone', async () => {
      const recent = await row('running', { createdAt: new Date(Date.now() - 60_000) });

      const res = await post(`${doctor()}/runs`);

      expect([res.status, res.body.code]).toEqual([409, 'DOCTOR_RUNNING']);
      expect((await statusOf(recent.id))[0]).toBe('running');
    });
  });

  describe('retention and deletion', () => {
    it('keeps the newest completed runs and, separately, as many that ended otherwise', async () => {
      expect((await settingsPatch({ retention: { runsPerOntology: 10 } })).status).toBe(200);
      try {
        const other = await createOntology('second');
        const insert = (id: string, status: string, i: number) =>
          prisma.ontologyDoctorRun.create({
            data: { ontologyId: id, tier: 'quick', trigger: 'manual', status, createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)) },
          });
        const completed = [];
        const failed = [];
        for (let i = 0; i < 11; i++) {
          completed.push(await insert(ontologyId, 'completed', i));
          failed.push(await insert(ontologyId, i % 2 ? 'failed' : 'cancelled', i));
          await insert(other.ontologyId, 'completed', i);
        }
        await prisma.ontologyDoctorFinding.create({
          data: {
            runId: completed[0].id,
            ontologyId,
            fingerprint: 'f'.repeat(64),
            code: 'new_table',
            severity: 'info',
            layer: 'warehouse',
            subject: { kind: 'table', key: 'a.*' },
            affects: {},
            evidence: {},
            treatment: {},
            firstSeenAt: new Date(),
          },
        });

        const latest = await check();

        const left = await prisma.ontologyDoctorRun.findMany({ where: { ontologyId } });
        const ids = new Set(left.map((r: any) => r.id));
        expect(left.filter((r: any) => r.status === 'completed')).toHaveLength(10);
        expect(left.filter((r: any) => r.status !== 'completed')).toHaveLength(10);
        expect(ids.has(latest)).toBe(true);
        expect([completed[0], completed[1], failed[0]].map((r) => ids.has(r.id))).toEqual([false, false, false]);
        expect([completed[2], failed[1]].map((r) => ids.has(r.id))).toEqual([true, true]);
        expect(await prisma.ontologyDoctorFinding.count({ where: { runId: completed[0].id } })).toBe(0);
        expect(await prisma.ontologyDoctorRun.count({ where: { ontologyId: other.ontologyId } })).toBe(11);
      } finally {
        expect((await settingsPatch({ retention: { runsPerOntology: 200 } })).status).toBe(200);
      }
    });

    it('ends quietly when the ontology is deleted during a run', async () => {
      const release = holdCatalog();
      const runId = await startOnly();
      await waitForStage(runId, 'catalog');
      const from = real.output.text.length;

      await prisma.ontology.delete({ where: { id: ontologyId } });
      await release();
      await runs.waitForIdle(runId);

      expect(await prisma.ontologyDoctorRun.count()).toBe(0);
      expect(await prisma.ontologyDoctorFinding.count()).toBe(0);
      expect(real.output.text.slice(from)).not.toMatch(/could not be ended|failed \(/);
    });
  });

  // ─── No values, no text ───────────────────────────────────────────────────

  describe('what is stored and logged', () => {
    it('holds no SQL, question, expression, description or value, also for a run that fails', async () => {
      const broken = structuredClone(model);
      const [definition] = broken.semantic_model;
      definition.datasets[0].description = SECRET.description;
      const metric = (name: string, expression: string) => ({
        name,
        expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] },
        description: SECRET.description,
      });
      definition.metrics.push(
        metric('broken_metric', `SUM(orders.no_such_column) || '${SECRET.expression}'`),
        metric('unreadable_metric', `SUM((( '${SECRET.expression}'`),
      );
      await prisma.semanticModel.update({ where: { id: modelId }, data: { model: broken } });
      await addQuery(SECRET.question, `SELECT o.store_id, '${SECRET.literal}' FROM knecta_bench.orders o`);
      await addQuery(`${SECRET.question} 2`, `SELECT FROM '${SECRET.literal}' (`);
      await addFailedElement('relationship', 'orders_to_stores', `join_empty: ${SECRET.value}`);
      await renameStoreId();
      const from = real.output.text.length;

      const runId = await check();
      spy(provider('../src/ontologies/doctor/catalog-reader.service', 'CatalogReader'), 'read').mockRejectedValueOnce(
        new Error(`SELECT '${SECRET.value}' FROM knecta_bench.regions`),
      );
      const failedId = await check();

      expect((await runData(failedId)).errorCode).toBe('internal_error');
      const page = await findings(runId);
      expect(page.items.map((f: any) => f.code)).toEqual(expect.arrayContaining(['column_removed', 'metric_unresolved']));
      const stored = JSON.stringify([
        await prisma.ontologyDoctorRun.findMany(),
        await prisma.ontologyDoctorFinding.findMany(),
        await doctorAudit(),
        page,
        await runData(runId),
        await data(doctor()),
      ]);
      const logged = real.output.text.slice(from);
      expect(logged).toContain(`Doctor run ${runId} of ontology ${ontologyId} started`);
      expect(logged).toContain(`Doctor run ${runId} of ontology ${ontologyId} completed: verdict=needs_treatment`);
      expect(logged).toContain(`Doctor run ${failedId} of ontology ${ontologyId} failed (Error)`);
      for (const secret of Object.values(SECRET)) {
        expect({ secret, stored: stored.includes(secret), logged: logged.includes(secret) }).toEqual({ secret, stored: false, logged: false });
      }
      expect(stored).not.toMatch(/SELECT |GROUP BY|SUM\(/);
      expect(logged).not.toMatch(/SELECT |GROUP BY|SUM\(/);
    });
  });
});
