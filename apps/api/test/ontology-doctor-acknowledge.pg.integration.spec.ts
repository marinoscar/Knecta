/**
 * OD.11 (#579, epic #565): acknowledging a finding, telling new ones and the
 * history of check-ups, through the real HTTP API on a real PostgreSQL that is
 * both the application database and the source warehouse (the benchmark
 * fixture's `knecta_bench` schema). The clock of the acknowledgements is
 * replaced, so expiry needs no waiting. Neo4j is the inert stub of the shared
 * boot helper. No model call.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1 (see ./helpers/doctor-pg.helper).
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import type { Client } from 'pg';
import { bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { createFreshDatabase, describeDoctorPg, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';

const DB = `od_579_doctor_ack_${process.pid}`;
const WAREHOUSE_SQL = join(__dirname, '../src/benchmarks/packs/knecta-fixture/schema.sql');
/** A login that may not read every table. */
const READER = `od_579_reader_${process.pid}`;
const MISSING_ID = '00000000-0000-4000-8000-000000000000';
const UNKNOWN_FINGERPRINT = 'a'.repeat(64);
const DAY_MS = 24 * 60 * 60 * 1000;
const T0 = new Date('2027-03-10T08:00:00.000Z');
/** Texts that must reach no audit row or log line. */
const SECRET = { question: 'zzquestion orders per store?', description: 'zzdescription' };

type Severity = 'breaking' | 'degraded' | 'inconclusive' | 'info';
const zero = { breaking: 0, degraded: 0, inconclusive: 0, info: 0 };
const counts = (over: Partial<Record<Severity, number>> = {}) => ({ ...zero, ...over });
const later = (ms: number) => new Date(T0.getTime() + ms);

describeDoctorPg('Ontology Doctor acknowledgements on PostgreSQL (OD.11, #579)', () => {
  jest.setTimeout(180_000);

  let real: RealApp;
  let client: Client;
  let prisma: any;
  let runs: any;
  let admin: string;
  let contributor: string;
  let viewer: string;
  let adminId: string;
  let contributorId: string;
  let connectionId: string;
  let model: any;
  let ontologyId: string;
  /** What the replaced clock of the acknowledgements answers. */
  let clock = T0;
  const spies: jest.SpyInstance[] = [];

  // ─── HTTP ─────────────────────────────────────────────────────────────────

  type Method = 'get' | 'post' | 'put' | 'delete';

  const send = (method: Method, path: string, token: string | null = admin, body?: object) => {
    const call = request(real.app.getHttpServer())[method](`/api/ontologies/${path}`);
    if (token) call.set('Authorization', `Bearer ${token}`);
    return body === undefined ? call : call.send(body);
  };
  const data = async (path: string, token = admin) => {
    const res = await send('get', path, token);
    expect({ path, status: res.status }).toEqual({ path, status: 200 });
    return res.body.data;
  };
  const doctor = (id = ontologyId) => `${id}/doctor`;
  const overview = () => data(doctor());
  const history = () => data(`${doctor()}/runs`);
  const runData = (runId: string) => data(`${doctor()}/runs/${runId}`);
  const findings = (runId: string, query = '', token = admin) => data(`${doctor()}/runs/${runId}/findings${query}`, token);
  const findingOf = (runId: string, findingId: string, token = admin) => data(`${doctor()}/runs/${runId}/findings/${findingId}`, token);
  const ackPath = (fingerprint: string, id = ontologyId) => `${doctor(id)}/acknowledgements/${fingerprint}`;
  const ack = async (fingerprint: string, days = 7, token = admin) => {
    const res = await send('put', ackPath(fingerprint), token, { days });
    expect({ status: res.status, body: res.body.data ?? res.body }).toMatchObject({ status: 200 });
    return res.body.data as { fingerprint: string; until: string };
  };
  const unack = async (fingerprint: string, token = admin) => {
    const res = await send('delete', ackPath(fingerprint), token);
    expect([res.status, res.text]).toEqual([204, '']);
  };

  /** Verdict, counts and affected concepts of a run, as every route that returns it says. */
  async function everywhere(runId: string) {
    const view = (run: any) => ({
      verdict: run.verdict,
      counts: run.counts,
      affectedConcepts: run.affectedConcepts,
      openFindings: run.layers.map((l: any) => l.openFindings),
    });
    const [over, list, one, page] = await Promise.all([overview(), history(), runData(runId), findings(runId)]);
    const fromRun = view(one);
    expect(view(over.latest)).toEqual(fromRun);
    expect(view(list.items.find((r: any) => r.id === runId))).toEqual(fromRun);
    expect(page.counts).toEqual(fromRun.counts);
    return fromRun;
  }

  // ─── Fixture ──────────────────────────────────────────────────────────────

  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name]);

  const check = async (token = admin): Promise<string> => {
    const res = await send('post', `${doctor()}/runs`, token);
    expect([res.status, res.body.data?.status]).toEqual([202, 'queued']);
    await runs.waitForIdle(res.body.data.runId);
    return res.body.data.runId;
  };

  const warehouse = (statement: string) => client.query(statement);
  const renameStoreId = () => warehouse('ALTER TABLE knecta_bench.orders RENAME COLUMN store_id TO shop_id');

  const addFailedElement = (kind: 'relationship' | 'metric', key: string, reasonCode: string) =>
    prisma.ontology.findUnique({ where: { id: ontologyId } }).then((o: any) =>
      prisma.semanticModelElement.create({
        data: { semanticModelId: o.semanticModelId, kind, key, checkStatus: 'failed', reasonCode, inModel: true, origin: 'user' },
      }),
    );

  /**
   * A breaking root (a renamed column, with a verified query and a relationship
   * folded under it) and a degraded root (a metric that failed its dry run).
   */
  async function twoProblems(): Promise<{ runId: string; breaking: any; degraded: any }> {
    await prisma.dataAgentVerifiedQuery.create({
      data: { ontologyId, question: SECRET.question, sql: 'SELECT o.store_id FROM knecta_bench.orders o' },
    });
    await addFailedElement('relationship', 'orders_to_stores', 'join_empty');
    await addFailedElement('metric', 'gross_margin', 'dry_run_failed');
    await renameStoreId();
    const runId = await check();
    const { items } = await findings(runId);
    expect(items.map((f: any) => [f.code, f.severity, f.subject.key])).toEqual([
      ['column_removed', 'breaking', 'orders.store_id'],
      ['metric_check_failed', 'degraded', 'gross_margin'],
    ]);
    return { runId, breaking: items[0], degraded: items[1] };
  }

  const acknowledgements = () => prisma.ontologyDoctorAcknowledgement.findMany({ orderBy: { fingerprint: 'asc' } });
  const ackAudit = () => prisma.auditEvent.findMany({ where: { action: 'ontology.doctor_finding_acknowledged' } });
  const storedRows = async (runId: string) => ({
    run: await prisma.ontologyDoctorRun.findUnique({ where: { id: runId } }),
    findings: await prisma.ontologyDoctorFinding.findMany({ where: { runId }, orderBy: { id: 'asc' } }),
  });

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {});
    client = await openClient(DB);
    const { DOCTOR_CLOCK } = require('../src/ontologies/doctor/doctor-clock');
    real = await bootRealApp({ providers: [{ provide: DOCTOR_CLOCK, useValue: () => clock }] });
    // The testing module drops all but error lines; the log checks need what the API writes
    const { ConsoleLogger, Logger } = require('@nestjs/common');
    Logger.overrideLogger(new ConsoleLogger());
    prisma = provider('../src/prisma/prisma.service', 'PrismaService');
    runs = provider('../src/ontologies/doctor/doctor-run.service', 'DoctorRunService');
    const auth = provider('../src/auth/auth.service', 'AuthService');

    const signIn = async (email: string, displayName: string | null, role: string) => {
      const found = await prisma.role.findUnique({ where: { name: role } });
      const user = await prisma.user.create({
        data: { email, displayName, userRoles: { create: { roleId: found.id } } },
        include: { userRoles: { include: { role: true } } },
      });
      return { id: user.id as string, token: (await auth.generateTokens(user)).accessToken as string };
    };
    ({ id: adminId, token: admin } = await signIn('lucia@example.com', 'Lucía Fernández', 'admin'));
    ({ id: contributorId, token: contributor } = await signIn('diego@example.com', 'Diego Ramírez', 'contributor'));
    viewer = (await signIn('mateo@example.com', 'Mateo García', 'viewer')).token;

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
    model.semantic_model[0].description = SECRET.description;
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
    clock = T0;
    await client.query(readFileSync(WAREHOUSE_SQL, 'utf8'));
    // Runs, findings, acknowledgements, elements and concepts go with their ontology and model
    await prisma.ontology.deleteMany();
    await prisma.semanticModel.deleteMany();
    const semantic = await prisma.semanticModel.create({
      data: { name: 'retail', connectionId, databaseName: DB, sources: { create: { key: 'main', connectionId, databaseName: DB, position: 0 } }, status: 'ready', model, createdByUserId: adminId },
    });
    const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
    ontologyId = (
      await prisma.ontology.create({
        // Not only for its administrator
        data: { name: 'retail', semanticModelId: semantic.id, status: 'ready', sourceModelHash: hashSemanticModel(model), createdByUserId: adminId, grants: { create: { subject: 'everyone', level: 'edit' } } },
      })
    ).id;
    await provider('../src/ontologies/business/business-seed.service', 'BusinessSeedService').seedAtCreation(ontologyId, adminId);
    // The stubbed graph fails the seed's projection; the fixture starts clean
    await prisma.ontologyBusinessModel.updateMany({ data: { projectionStale: false } });
    await prisma.auditEvent.deleteMany();
  });

  afterEach(async () => {
    await runs.onModuleDestroy();
    for (const s of spies.splice(0)) s.mockRestore();
  });

  afterAll(async () => {
    await real?.close();
    await client?.end();
    await dropDatabase(DB);
  });

  // ─── Acknowledge ──────────────────────────────────────────────────────────

  describe('acknowledging a finding', () => {
    it('answers with the end time and is read back on the finding, also by a viewer', async () => {
      const { runId, breaking, degraded } = await twoProblems();
      expect(breaking.acknowledged).toBeNull();

      const answer = await ack(breaking.fingerprint);

      const until = later(7 * DAY_MS).toISOString();
      expect(answer).toEqual({ fingerprint: breaking.fingerprint, until });
      const page = await findings(runId, '', viewer);
      expect(page.items.map((f: any) => f.acknowledged)).toEqual([{ until, byUserId: adminId }, null]);
      expect((await findingOf(runId, breaking.id, viewer)).acknowledged).toEqual({ until, byUserId: adminId });
      expect((await findingOf(runId, degraded.id)).acknowledged).toBeNull();
    });

    it('takes it out of the verdict, counts, affected concepts and open findings of every route', async () => {
      const { runId, breaking, degraded } = await twoProblems();
      const conceptsOf = (...list: any[]) => new Set(list.flatMap((f) => f.concepts)).size;
      const before = await everywhere(runId);
      expect(before).toEqual({
        verdict: 'needs_treatment',
        counts: counts({ breaking: 1, degraded: 1 }),
        affectedConcepts: conceptsOf(breaking, degraded),
        openFindings: [counts({ breaking: 1 }), counts({ degraded: 1 }), zero, zero],
      });

      await ack(breaking.fingerprint);

      expect(await everywhere(runId)).toEqual({
        verdict: 'needs_attention',
        counts: counts({ degraded: 1 }),
        affectedConcepts: conceptsOf(degraded),
        openFindings: [zero, counts({ degraded: 1 }), zero, zero],
      });

      await ack(degraded.fingerprint);

      // What the acknowledged root explains stays folded, so nothing is left
      expect(await everywhere(runId)).toEqual({ verdict: 'healthy', counts: zero, affectedConcepts: 0, openFindings: [zero, zero, zero, zero] });
      expect((await findings(runId)).total).toBe(2);
    });

    it('never turns a layer that was not fully examined into healthy', async () => {
      await prisma.dataAgentVerifiedQuery.create({ data: { ontologyId, question: 'Unreadable', sql: 'SELECT FROM WHERE (' } });
      const { runId, breaking, degraded } = await twoProblems();

      await ack(breaking.fingerprint);
      await ack(degraded.fingerprint);

      expect(await everywhere(runId)).toMatchObject({ verdict: 'needs_attention', counts: zero });
      expect((await runData(runId)).layers[3]).toMatchObject({ status: expect.any(String), notes: ['queries_sql_unread:1'] });
    });

    it('still needs attention when the connection that cannot be opened is acknowledged', async () => {
      await prisma.dataConnection.update({ where: { id: connectionId }, data: { port: 1 } });
      try {
        const runId = await check();
        const { items } = await findings(runId);
        expect(items.map((f: any) => [f.code, f.severity])).toEqual([['connection_unavailable', 'inconclusive']]);
        expect(await everywhere(runId)).toMatchObject({ verdict: 'needs_attention', counts: counts({ inconclusive: 1 }) });

        await ack(items[0].fingerprint);

        expect(await everywhere(runId)).toMatchObject({ verdict: 'needs_attention', counts: zero, openFindings: [zero, zero, zero, zero] });
        expect((await findings(runId)).items[0].acknowledged).not.toBeNull();
      } finally {
        await prisma.dataConnection.update({ where: { id: connectionId }, data: { port: pgSettings.port } });
      }
    });

    it('still needs attention when a table that cannot be read is acknowledged', async () => {
      const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
      const signInAs = (username: string, password: string) =>
        prisma.dataConnection.update({
          where: { id: connectionId },
          data: { username, encryptedCredential: encrypt(password, getEncryptionKey()) },
        });
      await warehouse(`DROP ROLE IF EXISTS ${READER}`);
      await warehouse(`CREATE ROLE ${READER} LOGIN PASSWORD '${READER}'`);
      try {
        await warehouse(`GRANT USAGE ON SCHEMA knecta_bench TO ${READER}`);
        await warehouse(`GRANT SELECT ON ALL TABLES IN SCHEMA knecta_bench TO ${READER}`);
        await warehouse(`REVOKE SELECT ON knecta_bench.product_promotions FROM ${READER}`);
        await signInAs(READER, READER);
        const runId = await check();
        const { items } = await findings(runId);
        expect(items.map((f: any) => [f.code, f.severity])).toEqual([['table_unreadable', 'inconclusive']]);
        // No note of a gap: the finding alone says what was not checked. The fixture stores no checks, which is no gap
        expect((await runData(runId)).layers.flatMap((l: any) => l.notes ?? [])).toEqual([expect.stringMatching(/^stored_checks_not_run:\d+$/)]);

        await ack(items[0].fingerprint);

        expect(await everywhere(runId)).toMatchObject({ verdict: 'needs_attention', counts: zero, openFindings: [zero, zero, zero, zero] });
      } finally {
        await signInAs(pgSettings.user, pgSettings.password);
        await warehouse(`DROP OWNED BY ${READER}`);
        await warehouse(`DROP ROLE ${READER}`);
      }
    });

    it('changes no stored run or finding', async () => {
      const { runId, breaking } = await twoProblems();
      const before = await storedRows(runId);

      await ack(breaking.fingerprint);
      await everywhere(runId);
      await findingOf(runId, breaking.id);

      expect(await storedRows(runId)).toEqual(before);
      expect(before.run).toMatchObject({ verdict: 'needs_treatment', counts: expect.objectContaining({ breaking: 1, degraded: 1 }) });
    });

    it('accepts 1 and 30 days', async () => {
      const { breaking } = await twoProblems();

      expect((await ack(breaking.fingerprint, 1)).until).toBe(later(DAY_MS).toISOString());
      expect((await ack(breaking.fingerprint, 30)).until).toBe(later(30 * DAY_MS).toISOString());
    });

    it('is in force until its end time and not at it', async () => {
      const { runId, breaking } = await twoProblems();
      await ack(breaking.fingerprint, 7);

      clock = later(7 * DAY_MS - 1);
      expect((await everywhere(runId)).verdict).toBe('needs_attention');
      expect((await findings(runId, '?acknowledged=true')).total).toBe(1);

      clock = later(7 * DAY_MS);
      expect(await everywhere(runId)).toMatchObject({ verdict: 'needs_treatment', counts: counts({ breaking: 1, degraded: 1 }) });
      expect((await findings(runId, '?acknowledged=true')).total).toBe(0);
      expect((await findings(runId)).items[0].acknowledged).toBeNull();
    });

    it('replaces the end time and the user when acknowledged again', async () => {
      const { runId, breaking } = await twoProblems();
      await ack(breaking.fingerprint, 14);
      clock = later(DAY_MS);

      const answer = await ack(breaking.fingerprint, 1, contributor);

      const until = later(2 * DAY_MS).toISOString();
      expect(answer.until).toBe(until);
      expect(await acknowledgements()).toEqual([
        expect.objectContaining({
          ontologyId,
          fingerprint: breaking.fingerprint,
          acknowledgedByUserId: contributorId,
          snoozedUntil: later(2 * DAY_MS),
          createdAt: later(DAY_MS),
        }),
      ]);
      expect((await findings(runId)).items[0].acknowledged).toEqual({ until, byUserId: contributorId });
    });

    it('can be removed, and removing nothing is also 204', async () => {
      const { runId, breaking, degraded } = await twoProblems();
      await ack(breaking.fingerprint);
      await ack(degraded.fingerprint);

      await unack(breaking.fingerprint, contributor);

      expect((await acknowledgements()).map((a: any) => a.fingerprint)).toEqual([degraded.fingerprint]);
      expect(await everywhere(runId)).toMatchObject({ verdict: 'needs_treatment', counts: counts({ breaking: 1 }) });
      await unack(breaking.fingerprint);
      await unack(UNKNOWN_FINGERPRINT);
      await unack('not-a-fingerprint');
      expect(await acknowledgements()).toHaveLength(1);
      expect((await send('delete', ackPath(breaking.fingerprint, MISSING_ID))).status).toBe(404);
    });

    it('has no user once that user was deleted', async () => {
      const other = await prisma.user.create({ data: { email: 'sofia@example.com', displayName: 'Sofía López' } });
      const { runId, breaking } = await twoProblems();
      await ack(breaking.fingerprint);
      await prisma.ontologyDoctorAcknowledgement.updateMany({ data: { acknowledgedByUserId: other.id } });

      await prisma.user.delete({ where: { id: other.id } });

      expect((await findings(runId)).items[0].acknowledged).toEqual({ until: later(7 * DAY_MS).toISOString(), byUserId: null });
    });
  });

  // ─── Refusals ─────────────────────────────────────────────────────────────

  describe('refusals', () => {
    const refused = async (path: string, status: number, body: object = { days: 7 }, token: string | null = admin) => {
      const res = await send('put', path, token, body);
      expect({ path, body, status: res.status }).toEqual({ path, body, status });
      expect(await acknowledgements()).toEqual([]);
      expect(await ackAudit()).toEqual([]);
    };

    it('answers 404 without a completed run', async () => {
      await refused(ackPath(UNKNOWN_FINGERPRINT), 404);
    });

    it('answers 404 for an unknown or malformed fingerprint and an unknown ontology', async () => {
      const { breaking } = await twoProblems();

      await refused(ackPath(UNKNOWN_FINGERPRINT), 404);
      await refused(ackPath(breaking.fingerprint.toUpperCase()), 404);
      await refused(ackPath('abc'), 404);
      await refused(ackPath(breaking.fingerprint, MISSING_ID), 404);
    });

    it('answers 404 for a finding that only an earlier run has', async () => {
      const { breaking, degraded } = await twoProblems();
      await warehouse('ALTER TABLE knecta_bench.orders RENAME COLUMN shop_id TO store_id');
      await check();

      await refused(ackPath(breaking.fingerprint), 404);
      // The metric still fails, so its finding is in the latest run
      await ack(degraded.fingerprint);
    });

    it('takes the latest completed run, not a failed one after it', async () => {
      const { runId, breaking } = await twoProblems();
      const reader = provider('../src/ontologies/doctor/catalog-reader.service', 'CatalogReader');
      spies.push(jest.spyOn(reader, 'read').mockRejectedValueOnce(new Error('boom')));
      const failedId = await check();
      expect((await runData(failedId)).status).toBe('failed');

      await ack(breaking.fingerprint);

      expect((await overview()).latest).toMatchObject({ id: runId, verdict: 'needs_attention' });
      expect((await runData(runId)).counts).toEqual(counts({ degraded: 1 }));
      expect((await runData(failedId)).counts).toEqual(zero);
    });

    it('answers 404 for a finding of another ontology', async () => {
      const { breaking } = await twoProblems();
      const source = await prisma.ontology.findUnique({ where: { id: ontologyId } });
      const other = await prisma.ontology.create({
        data: { name: 'other', semanticModelId: source.semanticModelId, status: 'ready', createdByUserId: adminId },
      });

      await refused(ackPath(breaking.fingerprint, other.id), 404);
    });

    it.each([
      ['no days', {}],
      ['0', { days: 0 }],
      ['31', { days: 31 }],
      ['-1', { days: -1 }],
      ['a fraction', { days: 1.5 }],
      ['text', { days: '7' }],
      ['null', { days: null }],
    ])('answers 400 for %s', async (_name, body) => {
      const { breaking } = await twoProblems();

      await refused(ackPath(breaking.fingerprint), 400, body);
    });

    it('answers 400 for an ontology id that is no UUID', async () => {
      await refused(ackPath(UNKNOWN_FINGERPRINT, 'nope'), 400);
      expect((await send('delete', ackPath(UNKNOWN_FINGERPRINT, 'nope'))).status).toBe(400);
    });

    it('needs ontologies:write to acknowledge and to remove', async () => {
      const { breaking } = await twoProblems();

      await refused(ackPath(breaking.fingerprint), 403, { days: 7 }, viewer);
      await refused(ackPath(breaking.fingerprint), 401, { days: 7 }, null);
      await ack(breaking.fingerprint, 7, contributor);
      expect((await send('delete', ackPath(breaking.fingerprint), viewer)).status).toBe(403);
      expect((await send('delete', ackPath(breaking.fingerprint), null)).status).toBe(401);
      expect(await acknowledgements()).toHaveLength(1);
    });
  });

  // ─── Filter and groups ────────────────────────────────────────────────────

  describe('the acknowledged filter', () => {
    const keys = (page: any) => page.items.map((f: any) => f.subject.key);
    const groupsOf = (...list: any[]) => {
      const out = new Map<string | null, number>();
      for (const f of list) for (const c of f.concepts.length ? f.concepts : [null]) out.set(c, (out.get(c) ?? 0) + 1);
      return Object.fromEntries(out);
    };
    const asObject = (page: any) => Object.fromEntries(page.groups.map((g: any) => [g.concept, g.count]));

    it('keeps the acknowledged findings for true, the others for false and all without it', async () => {
      const { runId, breaking, degraded } = await twoProblems();
      expect(keys(await findings(runId, '?acknowledged=false'))).toEqual(['orders.store_id', 'gross_margin']);
      expect((await findings(runId, '?acknowledged=true')).total).toBe(0);
      await ack(breaking.fingerprint);

      const all = await findings(runId);
      const yes = await findings(runId, '?acknowledged=true');
      const no = await findings(runId, '?acknowledged=false');

      expect([keys(all), all.total]).toEqual([['orders.store_id', 'gross_margin'], 2]);
      expect([keys(yes), yes.total]).toEqual([['orders.store_id'], 1]);
      expect([keys(no), no.total]).toEqual([['gross_margin'], 1]);
      expect(no.items[0].acknowledged).toBeNull();
      // The counts are of the run, whatever the filter
      for (const page of [all, yes, no]) expect(page.counts).toEqual(counts({ degraded: 1 }));
      expect(asObject(all)).toEqual(groupsOf(breaking, degraded));
      expect(asObject(yes)).toEqual(groupsOf(breaking));
      expect(asObject(no)).toEqual(groupsOf(degraded));
    });

    it('combines with the severity filter and pages', async () => {
      const { runId, breaking } = await twoProblems();
      await ack(breaking.fingerprint);

      expect((await findings(runId, '?acknowledged=true&severity=degraded')).total).toBe(0);
      expect(keys(await findings(runId, '?acknowledged=false&severity=degraded'))).toEqual(['gross_margin']);
      expect(await findings(runId, '?acknowledged=false&pageSize=1&page=2')).toMatchObject({ items: [], total: 1 });
    });

    it.each(['yes', '1', 'TRUE', ''])('answers 400 for acknowledged=%s', async (value) => {
      const { runId } = await twoProblems();

      expect((await send('get', `${doctor()}/runs/${runId}/findings?acknowledged=${value}`)).status).toBe(400);
    });
  });

  // ─── Across runs ──────────────────────────────────────────────────────────

  describe('across runs', () => {
    it('marks only the fingerprints the previous completed run does not have as new', async () => {
      await renameStoreId();
      const first = await check();
      expect((await findings(first)).items.map((f: any) => f.isNew)).toEqual([false]);
      // A failed run is not the previous completed one
      const reader = provider('../src/ontologies/doctor/catalog-reader.service', 'CatalogReader');
      spies.push(jest.spyOn(reader, 'read').mockRejectedValueOnce(new Error('boom')));
      await check();
      await warehouse('DROP TABLE knecta_bench.product_promotions CASCADE');

      const second = await check();

      const page = await findings(second);
      expect(Object.fromEntries(page.items.map((f: any) => [f.code, f.isNew]))).toEqual({ column_removed: false, table_removed: true });
      const added = page.items.find((f: any) => f.code === 'table_removed');
      expect((await findingOf(second, added.id)).isNew).toBe(true);

      const third = await check();
      expect((await findings(third)).items.map((f: any) => f.isNew)).toEqual([false, false]);
      // An older run is still compared with the run before it
      expect((await findingOf(second, added.id)).isNew).toBe(true);
    });

    it('carries an acknowledgement to a later run and leaves older runs as recorded', async () => {
      const { runId: older, breaking } = await twoProblems();
      const olderView = await runData(older);
      await ack(breaking.fingerprint);

      const latest = await check(contributor);

      expect(await everywhere(latest)).toMatchObject({ verdict: 'needs_attention', counts: counts({ degraded: 1 }) });
      expect((await findings(latest)).items[0].acknowledged).toMatchObject({ byUserId: adminId });
      expect(await runData(older)).toEqual(olderView);
      expect(olderView.verdict).toBe('needs_treatment');
      const page = await findings(older);
      expect(page.items.map((f: any) => f.acknowledged)).toEqual([null, null]);
      expect(page.counts).toEqual(counts({ breaking: 1, degraded: 1 }));
      expect((await findings(older, '?acknowledged=true')).total).toBe(0);
      expect((await findings(older, '?acknowledged=false')).total).toBe(2);

      const list = await history();
      expect(list.items.map((r: any) => [r.id, r.verdict, r.counts.breaking, r.startedBy])).toEqual([
        [latest, 'needs_attention', 0, { id: contributorId, name: 'Diego Ramírez' }],
        [older, 'needs_treatment', 1, { id: adminId, name: 'Lucía Fernández' }],
      ]);
      expect(JSON.stringify(list)).not.toContain('@example.com');
      for (const run of list.items) {
        expect(run).toMatchObject({ tier: 'quick', trigger: 'manual', status: 'completed', durationMs: expect.any(Number) });
      }
    });

    it('lists a scheduled run with a carried finding, which is never new and can be acknowledged', async () => {
      const { runId: first, breaking, degraded } = await twoProblems();
      const stored = await storedRows(first);
      const source = stored.findings.find((f: any) => f.fingerprint === breaking.fingerprint);
      const at = new Date(Date.now() + 1000);
      const scheduled = await prisma.ontologyDoctorRun.create({
        data: {
          ontologyId,
          tier: 'quick',
          trigger: 'schedule',
          status: 'completed',
          verdict: 'needs_treatment',
          counts: { ...counts({ breaking: 2 }), affectedConcepts: 0 },
          layers: stored.run.layers,
          createdAt: at,
          startedAt: at,
          finishedAt: at,
          durationMs: 5,
        },
      });
      // Carried from a full run, and one whose full run was pruned; neither is in the previous run
      const carried = (fingerprint: string, carriedFromRunId: string | null) => ({
        ...source,
        id: undefined,
        runId: scheduled.id,
        fingerprint,
        subject: { kind: 'column', key: `orders.${fingerprint.slice(0, 1)}` },
        carriedFromRunId,
        carriedFromCheckedAt: T0,
      });
      await prisma.ontologyDoctorFinding.createMany({
        data: [carried('b'.repeat(64), first), carried('c'.repeat(64), null)],
      });

      const list = await history();
      expect(list.items[0]).toMatchObject({
        id: scheduled.id,
        trigger: 'schedule',
        startedBy: { id: null, name: 'Schedule' },
        counts: counts({ breaking: 2 }),
        verdict: 'needs_treatment',
      });
      const page = await findings(scheduled.id);
      expect(page.items.map((f: any) => [f.carriedFromRunId, f.carriedFromCheckedAt, f.isNew])).toEqual([
        [first, T0.toISOString(), false],
        [null, T0.toISOString(), false],
      ]);

      await ack('b'.repeat(64));
      await ack('c'.repeat(64));

      // The findings of the earlier run are no longer in the latest one
      expect((await send('put', ackPath(degraded.fingerprint), admin, { days: 7 })).status).toBe(404);
      expect((await runData(scheduled.id)).counts).toEqual(zero);
      expect((await findings(scheduled.id, '?acknowledged=true')).total).toBe(2);
    });

    it('names a starter without a display name by the email, and none once deleted', async () => {
      const other = await prisma.user.create({ data: { email: 'camila@example.com', displayName: null } });
      const runId = await check();
      await prisma.ontologyDoctorRun.update({ where: { id: runId }, data: { startedByUserId: other.id } });
      expect((await runData(runId)).startedBy).toEqual({ id: other.id, name: 'camila@example.com' });

      await prisma.user.delete({ where: { id: other.id } });

      expect((await runData(runId)).startedBy).toBeNull();
    });
  });

  // ─── Audit and logs ───────────────────────────────────────────────────────

  describe('audit and logs', () => {
    it('records each acknowledgement with the fingerprint, code and days only, and no removal', async () => {
      const { breaking, degraded } = await twoProblems();
      await prisma.auditEvent.deleteMany();
      const from = real.output.text.length;

      await ack(breaking.fingerprint, 14);
      await ack(degraded.fingerprint, 1, contributor);
      await unack(breaking.fingerprint);

      const rows = await prisma.auditEvent.findMany();
      expect(
        rows
          .map((r: any) => ({ action: r.action, actor: r.actorUserId, targetType: r.targetType, targetId: r.targetId, meta: r.meta }))
          .sort((a: any, b: any) => b.meta.days - a.meta.days),
      ).toEqual([
        {
          action: 'ontology.doctor_finding_acknowledged',
          actor: adminId,
          targetType: 'ontology',
          targetId: ontologyId,
          meta: { fingerprint: breaking.fingerprint, code: 'column_removed', days: 14 },
        },
        {
          action: 'ontology.doctor_finding_acknowledged',
          actor: contributorId,
          targetType: 'ontology',
          targetId: ontologyId,
          meta: { fingerprint: degraded.fingerprint, code: 'metric_check_failed', days: 1 },
        },
      ]);
      const logged = real.output.text.slice(from);
      expect(logged).toContain(`Doctor finding ${breaking.fingerprint} (column_removed) of ontology ${ontologyId} acknowledged for 14 days`);
      expect(logged).toContain(`Acknowledgement of doctor finding ${breaking.fingerprint} of ontology ${ontologyId} removed`);
      for (const secret of Object.values(SECRET)) expect({ secret, logged: logged.includes(secret) }).toEqual({ secret, logged: false });
    });
  });
});
