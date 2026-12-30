/**
 * OD.12 (#580, epic #565): the export of a diagnosis through the real HTTP API
 * on a real PostgreSQL that is both the application database and the source
 * warehouse (the benchmark fixture's `knecta_bench` schema): a run the engine
 * produced, a full examination with the quick check-up after it, and a stored
 * run, both formats, the refusals and the audit row.
 * Neo4j is the inert stub of the shared boot helper. No model call.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1 (see ./helpers/doctor-pg.helper).
 */
import Ajv2020 from 'ajv/dist/2020';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import type { Client } from 'pg';
import { bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { createFreshDatabase, describeDoctorPg, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';

const DB = `od_580_doctor_export_${process.pid}`;
const WAREHOUSE_SQL = join(__dirname, '../src/benchmarks/packs/knecta-fixture/schema.sql');
const SCHEMA_FILE = join(__dirname, '../../../docs/specs/schemas/doctor-report-v1.schema.json');
const MISSING_ID = '00000000-0000-4000-8000-000000000000';
/** Planted in the warehouse, the model, the concepts and the verified queries. */
const SECRET = 'zzsecret';
const NAME = 'Operaciones Comerciales de José';

describeDoctorPg('Ontology Doctor export on PostgreSQL (OD.12, #580)', () => {
  jest.setTimeout(180_000);

  let real: RealApp;
  let client: Client;
  let prisma: any;
  let runs: any;
  let admin: string;
  let viewer: string;
  let nobody: string;
  let adminId: string;
  let viewerId: string;
  let connectionId: string;
  let ontologyId: string;

  const validate = new Ajv2020({ strict: false, allErrors: true }).compile(JSON.parse(readFileSync(SCHEMA_FILE, 'utf8')));

  const http = () => request(real.app.getHttpServer());
  const get = (path: string, token: string | null = admin) => {
    const call = http().get(`/api/ontologies/${path}`);
    return token ? call.set('Authorization', `Bearer ${token}`) : call;
  };
  const exportPath = (runId: string, query = '', id = ontologyId) => `${id}/doctor/runs/${runId}/export${query}`;

  const check = async (tier: 'quick' | 'full' = 'quick'): Promise<string> => {
    const res = await http().post(`/api/ontologies/${ontologyId}/doctor/runs`).set('Authorization', `Bearer ${admin}`).send({ tier });
    expect(res.status).toBe(202);
    await runs.waitForIdle(res.body.data.runId);
    return res.body.data.runId;
  };

  const download = async (runId: string, format: 'json' | 'md', token = admin) => {
    const res = await get(exportPath(runId, `?format=${format}`), token);
    expect({ status: res.status, body: res.status === 200 ? '' : res.text }).toEqual({ status: 200, body: '' });
    return res;
  };

  /** Nothing the engine raised is lost by the allow-list. */
  function expectNothingLost(stored: any[], report: any) {
    expect(report.findings.map((f: any) => f.id).sort()).toEqual(stored.map((f) => f.id).sort());
    for (const { id, code, evidence, treatment, carriedFromRunId, carriedFromCheckedAt } of stored) {
      const out = report.findings.find((f: any) => f.id === id);
      expect({ code, evidence: out.evidence, treatment: out.treatment }).toEqual({ code, evidence, treatment });
      expect([out.carriedFromRunId, out.carriedFromCheckedAt]).toEqual([carriedFromRunId, carriedFromCheckedAt?.toISOString() ?? null]);
    }
  }

  const exportAudit = () => prisma.auditEvent.findMany({ where: { action: 'ontology.doctor_exported' }, orderBy: { createdAt: 'asc' } });

  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name]);

  const limiter = () => provider('../src/ontologies/doctor/doctor.controller', 'DoctorController').exportLimiter;

  const storedRun = (over: Record<string, unknown> = {}) =>
    prisma.ontologyDoctorRun.create({
      data: {
        ontologyId,
        tier: 'quick',
        trigger: 'manual',
        status: 'completed',
        verdict: 'needs_treatment',
        counts: { breaking: 1, degraded: 0, inconclusive: 0, info: 0, affectedConcepts: 1 },
        layers: [],
        startedByUserId: adminId,
        finishedAt: new Date('2026-12-20T08:30:00.000Z'),
        durationMs: 1500,
        ...over,
      },
    });

  const storedFinding = (runId: string, over: Record<string, unknown> = {}) => {
    const none = { fields: [], relationships: [], metrics: [], concepts: [], verifiedQueries: [], valueIndexFields: [] };
    return prisma.ontologyDoctorFinding.create({
      data: {
        runId,
        ontologyId,
        fingerprint: randomUUID().replace(/-/g, ''),
        code: 'table_unreadable',
        severity: 'inconclusive',
        layer: 'warehouse',
        subject: { kind: 'table', key: 'knecta_bench.orders', source: 'knecta_bench.orders' },
        concepts: [],
        affects: none,
        evidence: {},
        treatment: { action: 'none', params: {}, alternatives: [] },
        firstSeenAt: new Date('2026-12-01T00:00:00.000Z'),
        ...over,
      },
    });
  };

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {});
    client = await openClient(DB);
    real = await bootRealApp();
    prisma = provider('../src/prisma/prisma.service', 'PrismaService');
    runs = provider('../src/ontologies/doctor/doctor-run.service', 'DoctorRunService');
    const auth = provider('../src/auth/auth.service', 'AuthService');

    const signIn = async (email: string, role: string | null) => {
      const found = role ? await prisma.role.findUnique({ where: { name: role } }) : null;
      const user = await prisma.user.create({
        data: { email, displayName: 'Lucía Fernández', ...(found ? { userRoles: { create: { roleId: found.id } } } : {}) },
        include: { userRoles: { include: { role: true } } },
      });
      return { id: user.id as string, token: (await auth.generateTokens(user)).accessToken as string };
    };
    ({ id: adminId, token: admin } = await signIn('lucia@example.com', 'admin'));
    ({ id: viewerId, token: viewer } = await signIn('mateo@example.com', 'viewer'));
    nobody = (await signIn('sofia@example.com', null)).token;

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
  });

  beforeEach(async () => {
    await client.query(readFileSync(WAREHOUSE_SQL, 'utf8'));
    await client.query(`INSERT INTO knecta_bench.regions VALUES (1, '${SECRET}-value')`);
    await prisma.ontology.deleteMany();
    await prisma.semanticModel.deleteMany();

    const model = require('../src/benchmarks/packs/knecta-fixture/osi-model').buildOsiModel();
    const { setKnectaValues } = require('../src/semantic-models/agent/osi/knecta-extensions');
    const orders = model.semantic_model[0].datasets.find((d: any) => d.name === 'orders');
    setKnectaValues(orders.fields.find((f: any) => f.name === 'store_id'), { data_type: 'integer' });
    for (const dataset of model.semantic_model[0].datasets) {
      dataset.description = `${SECRET}-dataset-description`;
      for (const field of dataset.fields ?? []) field.description = `${SECRET}-field-description`;
    }
    for (const metric of model.semantic_model[0].metrics ?? []) metric.description = `${SECRET}-metric-description`;

    const semantic = await prisma.semanticModel.create({
      data: { name: 'retail', connectionId, databaseName: DB, sources: { create: { key: 'main', connectionId, databaseName: DB, position: 0 } }, status: 'ready', model, createdByUserId: adminId },
    });
    const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
    ontologyId = (
      await prisma.ontology.create({
        // Not only for its administrator
        data: { name: NAME, semanticModelId: semantic.id, status: 'ready', sourceModelHash: hashSemanticModel(model), createdByUserId: adminId, grants: { create: { subject: 'everyone', level: 'use' } } },
      })
    ).id;
    await provider('../src/ontologies/business/business-seed.service', 'BusinessSeedService').seedAtCreation(ontologyId, adminId);
    await prisma.ontologyBusinessModel.updateMany({ data: { projectionStale: false } });
    await prisma.ontologyConcept.updateMany({ data: { description: `${SECRET}-concept-description`, synonyms: [] } });
    await prisma.auditEvent.deleteMany();
    limiter().reset();
  });

  afterAll(async () => {
    await real?.close();
    await client?.end();
    await dropDatabase(DB);
  });

  describe('a run the engine produced', () => {
    let runId: string;
    let queryId: string;

    beforeEach(async () => {
      queryId = (
        await prisma.dataAgentVerifiedQuery.create({
          data: {
            ontologyId,
            question: `${SECRET}-question how many orders per store?`,
            sql: `SELECT o.store_id, '${SECRET}-literal' FROM knecta_bench.orders o`,
            notes: `${SECRET}-notes`,
          },
        })
      ).id;
      await client.query('ALTER TABLE knecta_bench.orders RENAME COLUMN store_id TO shop_id');
      runId = await check();
      await prisma.auditEvent.deleteMany();
    });

    it('sends the JSON document as an attachment, valid against the schema, with every finding', async () => {
      const res = await download(runId, 'json');

      expect(res.headers['content-type']).toBe('application/json; charset=utf-8');
      expect(res.headers['cache-control']).toBe('no-store');
      const run = await prisma.ontologyDoctorRun.findUnique({ where: { id: runId }, include: { findings: true } });
      const date = run.finishedAt.toISOString().slice(0, 10);
      expect(res.headers['content-disposition']).toBe(`attachment; filename="ontology-doctor-operaciones-comerciales-de-jose-${date}.json"`);
      // The document itself, not the { data } envelope
      expect(res.body).not.toHaveProperty('data');
      expect(validate(res.body) ? [] : validate.errors).toEqual([]);
      expect(res.body).toMatchObject({
        schema: 'knecta.doctor.report/v1',
        ontology: { id: ontologyId, name: NAME },
        run: { id: runId, tier: 'quick', trigger: 'manual', checkedAt: run.finishedAt.toISOString(), durationMs: run.durationMs },
        verdict: 'needs_treatment',
      });
      expect(res.body).not.toHaveProperty('omittedFindings');
      const removed = res.body.findings.find((f: any) => f.code === 'column_removed');
      expect(removed.evidence.renameCandidates).toEqual(['shop_id']);
      expect(removed.affects.verifiedQueries).toEqual([{ key: queryId }]);
      const folded = res.body.findings.find((f: any) => f.code === 'verified_query_will_fail');
      expect(folded).toMatchObject({ causedBy: removed.fingerprint, subject: { kind: 'verified_query', key: queryId } });
      expectNothingLost(run.findings, res.body);
      expect(res.text).not.toContain(SECRET);
      expect(res.text).not.toContain('Lucía');
    });

    it('takes JSON when no format is asked for', async () => {
      const res = await get(exportPath(runId));
      expect([res.status, res.headers['content-type']]).toEqual([200, 'application/json; charset=utf-8']);
      expect(res.body.schema).toBe('knecta.doctor.report/v1');
    });

    it('sends the Markdown as an attachment with no planted text', async () => {
      const res = await download(runId, 'md');

      expect(res.headers['content-type']).toBe('text/markdown; charset=utf-8');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['content-disposition']).toMatch(/^attachment; filename="ontology-doctor-operaciones-comerciales-de-jose-\d{4}-\d{2}-\d{2}\.md"$/);
      expect(res.text).toContain(`# Diagnosis of ${NAME}`);
      expect(res.text).toContain('Column orders.store_id no longer exists');
      expect(res.text).toContain(queryId);
      expect(res.text).not.toContain(SECRET);
      expect(res.text).not.toContain('Lucía');
    });

    it('audits who downloaded what, with the run, the format and the finding count only', async () => {
      const count = await prisma.ontologyDoctorFinding.count({ where: { runId } });

      await download(runId, 'json', viewer);
      await download(runId, 'md');

      expect((await exportAudit()).map((r: any) => [r.actorUserId, r.targetType, r.targetId, r.meta])).toEqual([
        [viewerId, 'ontology', ontologyId, { runId, format: 'json', findingCount: count }],
        [adminId, 'ontology', ontologyId, { runId, format: 'md', findingCount: count }],
      ]);
    });

    it('writes nothing but the audit row', async () => {
      const state = async () =>
        JSON.stringify([
          await prisma.ontologyDoctorRun.findMany(),
          await prisma.ontologyDoctorFinding.findMany({ orderBy: { id: 'asc' } }),
          await prisma.dataAgentVerifiedQuery.findMany(),
        ]);
      const before = await state();
      await download(runId, 'json');
      expect(await state()).toBe(before);
    });

    it('still sends the file when the audit row cannot be written', async () => {
      const spy = jest.spyOn(prisma.auditEvent, 'create').mockRejectedValueOnce(new Error('down'));
      await download(runId, 'json');
      spy.mockRestore();
      expect(await exportAudit()).toEqual([]);
    });
  });

  describe('acknowledged findings (OD.11)', () => {
    const acknowledge = async (fingerprint: string) => {
      const path = `/api/ontologies/${ontologyId}/doctor/acknowledgements/${fingerprint}`;
      const res = await http().put(path).set('Authorization', `Bearer ${admin}`).send({ days: 7 });
      expect(res.status).toBe(200);
      return res.body.data.until as string;
    };
    /** The export says what the page says of the run. */
    const sameAsPage = async (runId: string) => {
      const { body } = await download(runId, 'json');
      expect(validate(body) ? [] : validate.errors).toEqual([]);
      const page = (await get(`${ontologyId}/doctor/runs/${runId}`)).body.data;
      expect({ verdict: body.verdict, counts: body.counts, open: body.layers.map((l: any) => l.openFindings) }).toEqual({
        verdict: page.verdict,
        counts: page.counts,
        open: page.layers.map((l: any) => l.openFindings),
      });
      return body;
    };

    it('agrees with the page for the latest run and exports an older one as recorded', async () => {
      await client.query('ALTER TABLE knecta_bench.orders RENAME COLUMN store_id TO shop_id');
      const older = await check();
      const latest = await check();
      const before = await sameAsPage(latest);
      expect(before).toMatchObject({ verdict: 'needs_treatment', counts: { breaking: 1 } });
      const { fingerprint } = before.findings.find((f: any) => f.code === 'column_removed');

      const until = await acknowledge(fingerprint);

      const after = await sameAsPage(latest);
      // The fixture has fields without a stored type: a gap, so never healthy
      expect(after).toMatchObject({ verdict: 'needs_attention', counts: { breaking: 0 } });
      expect(after.findings).toHaveLength(before.findings.length);
      expect(after.findings.find((f: any) => f.fingerprint === fingerprint).acknowledged).toEqual({ until });
      expect(JSON.stringify(after)).not.toContain(adminId);
      const md = (await download(latest, 'md')).text;
      expect(md).toContain('No open problem was found in what was examined; the acknowledged ones are still there.');
      expect(md).toContain(`- Acknowledged until ${until.slice(0, 10)}`);
      expect(md).not.toContain(adminId);

      const recorded = await sameAsPage(older);
      expect(recorded).toMatchObject({ verdict: 'needs_treatment', counts: { breaking: 1 } });
      expect(recorded.findings.every((f: any) => f.acknowledged === null)).toBe(true);
      expect((await download(older, 'md')).text).not.toContain('Acknowledged');
    });

    it('says that no problem is open when all are acknowledged and everything was examined', async () => {
      const run = await storedRun({
        layers: [{ layer: 'warehouse', status: 'issues', checked: 2, openFindings: { breaking: 1, degraded: 0, inconclusive: 0, info: 0 } }],
      });
      const fingerprint = 'd'.repeat(64);
      await storedFinding(run.id, { fingerprint, code: 'table_removed', severity: 'breaking' });
      await acknowledge(fingerprint);

      expect(await sameAsPage(run.id)).toMatchObject({ verdict: 'healthy', counts: { breaking: 0 } });
      const md = (await download(run.id, 'md')).text;
      expect(md).toContain('No open problems');
      expect(md).not.toContain('No problems found');
    });
  });

  describe('a full examination, and the quick check-up after it', () => {
    const FULL_CODES = ['metric_dry_run_failed', 'relationship_orphan_rows', 'relationship_proof_failed', 'verified_query_dry_run_failed'];
    const METRIC = 'status_total';
    let queryId: string;

    const storedFindings = (runId: string) => prisma.ontologyDoctorFinding.findMany({ where: { runId } });
    const fullOnly = (findings: any[]) =>
      findings.filter((f) => /^(relationship_(proof|orphan)_|(metric|verified_query)_dry_run_|examination_)/.test(f.code));

    beforeEach(async () => {
      const pack = require('../src/benchmarks/packs/knecta-fixture/data');
      await client.query('DELETE FROM knecta_bench.regions');
      for (const statement of pack.allInsertStatements(pack.buildFixtureData())) await client.query(statement);
      // An empty join, and rows without a match
      for (const statement of [
        `INSERT INTO knecta_bench.regions VALUES (999, '${SECRET}-value')`,
        'ALTER TABLE knecta_bench.orders DROP CONSTRAINT orders_customer_id_fkey, DROP CONSTRAINT orders_employee_id_fkey',
        'UPDATE knecta_bench.orders SET customer_id = customer_id + 100000',
        'UPDATE knecta_bench.orders SET employee_id = 999999 WHERE employee_id IS NOT NULL AND order_id % 10 = 0',
      ]) {
        await client.query(statement);
      }
      // Both are refused by the warehouse, whose message quotes the literal
      const { semanticModelId } = await prisma.ontology.findUnique({ where: { id: ontologyId } });
      const { model } = await prisma.semanticModel.findUnique({ where: { id: semanticModelId } });
      const expression = `SUM(CASE WHEN orders.status = '${SECRET}-expression' THEN 0 ELSE orders.status END)`;
      model.semantic_model[0].metrics.push({ name: METRIC, expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } });
      await prisma.semanticModel.update({ where: { id: semanticModelId }, data: { model } });
      const sql = `SELECT o.order_id FROM knecta_bench.orders o WHERE o.order_id = '${SECRET}-literal'::int`;
      queryId = (await prisma.dataAgentVerifiedQuery.create({ data: { ontologyId, question: `${SECRET}-question`, sql } })).id;
    });

    it('exports what the warehouse checks found, then what the quick check-up carried from them', async () => {
      const fullId = await check('full');
      const quickId = await check('quick');
      const fullRun = await prisma.ontologyDoctorRun.findUnique({ where: { id: fullId } });

      const full = await download(fullId, 'json');
      const quick = await download(quickId, 'json');
      const fullText = (await download(fullId, 'md')).text;
      const quickText = (await download(quickId, 'md')).text;

      for (const [id, tier, res] of [[fullId, 'full', full], [quickId, 'quick', quick]] as const) {
        expect(validate(res.body) ? [] : validate.errors).toEqual([]);
        expect(res.body.run).toMatchObject({ id, tier });
        expect(res.body).not.toHaveProperty('omittedFindings');
        expectNothingLost(await storedFindings(id), res.body);
      }

      const found = fullOnly(full.body.findings);
      expect(found.map((f) => f.code)).toEqual(expect.arrayContaining(FULL_CODES));
      const of = (code: string, key: string) => found.find((f) => f.code === code && f.subject.key === key);
      expect(of('relationship_proof_failed', 'orders_to_customers').evidence).toMatchObject({ reason: 'join_empty', orphanRows: expect.any(Number) });
      expect(of('relationship_orphan_rows', 'orders_to_employees').evidence.orphanPercent).toBeGreaterThan(1);
      expect(of('metric_dry_run_failed', METRIC)).toMatchObject({
        evidence: { reason: 'dry_run_failed', engineCode: expect.any(String) },
        treatment: { action: 'edit_metric', params: { metric: METRIC } },
      });
      expect(of('verified_query_dry_run_failed', queryId)).toMatchObject({
        evidence: { reason: 'query_failed', engineCode: '22P02' },
        treatment: { action: 'edit_verified_query', params: { queryId } },
      });
      expect(found.filter((f) => f.carriedFromRunId)).toEqual([]);
      expect(fullText).toContain('Metric status_total does not run');
      expect(fullText).toContain('It stays active: the Doctor disables nothing.');
      expect(fullText).not.toContain('Found by the full examination on');

      const carried = fullOnly(quick.body.findings);
      expect(carried.map((f) => f.fingerprint).sort()).toEqual(found.map((f) => f.fingerprint).sort());
      const checkedAt = fullRun.finishedAt.toISOString();
      for (const f of carried) expect(f).toMatchObject({ carriedFromRunId: fullId, carriedFromCheckedAt: checkedAt });
      expect(quickText.split(`Found by the full examination on ${checkedAt.slice(0, 10)}.`)).toHaveLength(carried.length + 1);

      for (const text of [full.text, quick.text, fullText, quickText]) {
        expect(text).not.toContain(SECRET);
        expect(text).not.toMatch(/SELECT |SUM\(|invalid input syntax|does not exist/);
      }
    });

    it('says that the full results are older than a model that changed since', async () => {
      await check('full');
      const { semanticModelId } = await prisma.ontology.findUnique({ where: { id: ontologyId } });
      const { model } = await prisma.semanticModel.findUnique({ where: { id: semanticModelId } });
      model.semantic_model[0].metrics.pop();
      await prisma.semanticModel.update({ where: { id: semanticModelId }, data: { model } });

      const quickId = await check('quick');
      const json = await download(quickId, 'json');

      expect(fullOnly(json.body.findings)).toEqual([]);
      expect(json.body.layers.find((l: any) => l.layer === 'semantic_model').notes).toContainEqual(expect.stringMatching(/^full_results_stale:\d+$/));
      expect((await download(quickId, 'md')).text).toContain('The results of the full examination are older than the model.');
    });
  });

  describe('a stored run', () => {
    it('exports what the allow-list lets through and nothing else', async () => {
      const run = await storedRun({
        layers: [
          {
            layer: 'warehouse',
            status: 'inconclusive',
            checked: 2,
            notes: ['types_not_compared:1', `${SECRET} could not be read`],
            openFindings: { breaking: 0, degraded: 0, inconclusive: 1, info: 0 },
          },
        ],
      });
      await storedFinding(run.id, {
        evidence: { reason: `permission_denied: ${SECRET}`, issues: [SECRET], sql: SECRET },
        treatment: {
          action: 'grant_read_access',
          params: { source: 'knecta_bench.orders', statement: 'GRANT SELECT ON "knecta_bench"."orders" TO <role>;', grantee: SECRET },
          alternatives: [{ action: 'grant_read_access', params: { statement: `GRANT SELECT ON "knecta_bench"."orders" TO "${SECRET}";` } }],
        },
      });
      await storedFinding(run.id, { code: 'a_later_code', evidence: { text: SECRET } });

      const json = await download(run.id, 'json');
      const md = await download(run.id, 'md');

      expect(validate(json.body) ? [] : validate.errors).toEqual([]);
      expect(json.body.omittedFindings).toBe(1);
      expect(json.body.findings).toHaveLength(1);
      expect(json.body.findings[0].evidence).toEqual({ reason: 'permission_denied' });
      expect(json.body.findings[0].treatment).toEqual({
        action: 'grant_read_access',
        params: { source: 'knecta_bench.orders', statement: 'GRANT SELECT ON "knecta_bench"."orders" TO <role>;' },
        alternatives: [{ action: 'grant_read_access', params: {} }],
      });
      expect(json.body.layers[0].notes).toEqual(['types_not_compared:1']);
      expect(md.text).toContain('TO <role>;');
      expect(md.text).toContain('1 finding left out');
      for (const res of [json, md]) expect(res.text).not.toContain(SECRET);
      expect((await exportAudit())[0].meta).toEqual({ runId: run.id, format: 'json', findingCount: 2 });
    });

    it('exports a healthy run without findings', async () => {
      const run = await storedRun({ verdict: 'healthy', counts: {}, durationMs: null });
      const json = await download(run.id, 'json');
      expect(validate(json.body) ? [] : validate.errors).toEqual([]);
      expect(json.body).toMatchObject({ findings: [], counts: { breaking: 0, degraded: 0, inconclusive: 0, info: 0 } });
      expect((await download(run.id, 'md')).text).toContain('No findings.');
    });
  });

  describe('refusals', () => {
    it.each(['queued', 'running', 'failed', 'cancelled'])('answers 409 for a %s run, and audits nothing', async (status) => {
      const run = await storedRun({ status, verdict: null, finishedAt: ['failed', 'cancelled'].includes(status) ? new Date() : null });

      for (const format of ['json', 'md']) {
        const res = await get(exportPath(run.id, `?format=${format}`));
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('DOCTOR_NOT_COMPLETED');
        expect(res.headers['content-disposition']).toBeUndefined();
      }
      expect(await exportAudit()).toEqual([]);
    });

    it('answers 404 for a run that does not exist or belongs to another ontology', async () => {
      const run = await storedRun();
      const ontology = await prisma.ontology.findUnique({ where: { id: ontologyId } });
      const other = await prisma.ontology.create({ data: { name: 'other', semanticModelId: ontology.semanticModelId, status: 'ready' } });

      for (const path of [exportPath(MISSING_ID), exportPath(run.id, '', other.id), exportPath(run.id, '', MISSING_ID)]) {
        expect({ path, status: (await get(path)).status }).toEqual({ path, status: 404 });
      }
      expect(await exportAudit()).toEqual([]);
    });

    it('answers 400 for an unknown format or a malformed id', async () => {
      const run = await storedRun();
      for (const path of [exportPath(run.id, '?format=xml'), exportPath(run.id, '?format='), exportPath('not-a-uuid'), exportPath(run.id, '', 'nope')]) {
        expect({ path, status: (await get(path)).status }).toEqual({ path, status: 400 });
      }
      expect(await exportAudit()).toEqual([]);
    });

    it('answers 401 without a token and 403 without ontologies:read', async () => {
      const run = await storedRun();
      expect((await get(exportPath(run.id), null)).status).toBe(401);
      expect((await get(exportPath(run.id), nobody)).status).toBe(403);
      expect(await exportAudit()).toEqual([]);
    });

    it('answers 429 with Retry-After after 20 exports of one user in a minute, not for another', async () => {
      const run = await storedRun();
      for (let i = 0; i < 20; i += 1) await download(run.id, i % 2 ? 'md' : 'json');

      const res = await get(exportPath(run.id));

      expect(res.status).toBe(429);
      expect(res.body.code).toBe('TOO_MANY_REQUESTS');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(60);
      expect(res.headers['content-disposition']).toBeUndefined();
      await download(run.id, 'json', viewer);
      expect(await exportAudit()).toHaveLength(21);
    });
  });
});
