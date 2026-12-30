/**
 * OD.10 (#578, epic #565): the full examination end to end, through the real
 * HTTP API on a real PostgreSQL that is both the application database and the
 * source warehouse (the benchmark fixture's `knecta_bench` schema with its
 * data): what it finds, what it leaves unchanged, what a later quick check-up
 * keeps, its limits, cancel, a warehouse lost mid-run and retention. Neo4j is
 * the inert stub of the shared boot helper. No model call.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1 (see ./helpers/doctor-pg.helper).
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import type { Client } from 'pg';
import { bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { createFreshDatabase, describeDoctorPg, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';
import { asAdmin } from './helpers/people';

const DB = `od_578_doctor_full_run_${process.pid}`;
const WAREHOUSE_SQL = join(__dirname, '../src/benchmarks/packs/knecta-fixture/schema.sql');
/** Texts that must reach no finding, log, audit row or response. */
const SECRET = {
  value: 'zzvalue-Lucia-Hernandez',
  question: 'zzquestion how many orders were placed?',
  literal: 'zzliteral',
  expression: 'zzexpression',
};
const VALIDATED_AT = new Date('2026-12-01T08:00:00.000Z');
const BROKEN_METRIC = 'status_total';
const FULL_STAGES = ['proving_relationships', 'dry_running_metrics', 'dry_running_verified_queries'];
const FULL_CODES = /^(relationship_proof_|relationship_orphan_rows|metric_dry_run_|verified_query_dry_run_|examination_incomplete)/;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describeDoctorPg('The full examination end to end (OD.10, #578)', () => {
  jest.setTimeout(180_000);

  let real: RealApp;
  let client: Client;
  let prisma: any;
  let runs: any;
  let discovery: any;
  let settings: any;
  let admin: string;
  let adminId: string;
  let connectionId: string;
  let ontologyId: string;
  let modelId: string;
  let model: any;
  let queries: { good: string; column: string; literal: string };
  const spies: jest.SpyInstance[] = [];
  const releases: (() => void)[] = [];
  /** Every response body of the Doctor routes, for the leak check. */
  const responses: string[] = [];

  // ─── HTTP ─────────────────────────────────────────────────────────────────

  const http = () => request(real.app.getHttpServer());
  const data = async (path: string) => {
    const res = await http().get(`/api/ontologies/${ontologyId}/doctor${path}`).set('Authorization', `Bearer ${admin}`);
    expect({ path, status: res.status }).toEqual({ path, status: 200 });
    responses.push(JSON.stringify(res.body));
    return res.body.data;
  };
  const post = (path: string, body: object = {}) =>
    http().post(`/api/ontologies/${ontologyId}/doctor${path}`).set('Authorization', `Bearer ${admin}`).send(body);

  const start = async (tier: 'quick' | 'full'): Promise<string> => {
    const res = await post('/runs', { tier });
    expect([res.status, res.body.data?.status]).toEqual([202, 'queued']);
    return res.body.data.runId;
  };

  /** A run that has ended, as the API serves it, with its stored findings. */
  async function report(id: string) {
    const run = await data(`/runs/${id}`);
    const rows: any[] = await prisma.ontologyDoctorFinding.findMany({ where: { runId: id }, orderBy: { fingerprint: 'asc' } });
    return {
      id,
      run,
      rows,
      find: (code: string, key?: string) => rows.filter((f) => f.code === code && (!key || f.subject.key === key)),
      lines: (filter: RegExp) => rows.filter((f) => filter.test(f.code)).map((f) => `${f.code} ${f.severity} ${f.subject.key}`).sort(),
      layer: (name: string) => run.layers.find((l: any) => l.layer === name),
    };
  }

  const examine = async (tier: 'quick' | 'full') => {
    const id = await start(tier);
    await runs.waitForIdle(id);
    const result = await report(id);
    expect([result.run.status, result.run.errorCode, result.run.tier]).toEqual(['completed', null, tier]);
    return result;
  };

  // ─── Fixture ──────────────────────────────────────────────────────────────

  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name]);

  /** What the Data Agent's source changes guard reads of the latest completed run (OD.17), as `code element`. */
  const guardReads = async () => {
    const open = await provider('../src/ontologies/doctor/doctor-read.service', 'DoctorReadService').openBreakingSubjects(ontologyId);
    return { runId: open.runId, elements: open.subjects.map((s: any) => `${s.findingCode} ${s.kind} ${s.name}`).sort() };
  };

  const spy = <T extends object>(target: T, method: string) => {
    const s = jest.spyOn(target as any, method);
    spies.push(s);
    return s;
  };

  /** Changes what the runs that start from now on read from the settings. */
  function overrideDoctor(full: object, more: object = {}) {
    const read = settings.getSettings.bind(settings);
    spy(settings, 'getSettings').mockImplementation(async () => {
      const all: any = structuredClone(await read());
      Object.assign(all.ontologyDoctor.full, full);
      Object.assign(all.ontologyDoctor, more);
      return all;
    });
  }

  /** Runs `before` ahead of each relationship proof. */
  function beforeProof(before: (call: number) => Promise<unknown>) {
    const prove = discovery.runRelationshipProof.bind(discovery);
    let calls = 0;
    return spy(discovery, 'runRelationshipProof').mockImplementation(async (...args: any[]) => {
      await before(++calls);
      return prove(...args);
    });
  }

  const stepAt = (progress: any) => progress?.steps[progress.stepIndex - 1];

  /** A run held in the middle of the proofs: at least one done, the rest waiting until `release`. */
  async function heldInProofs() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    releases.push(release);
    const proofs = beforeProof((call) => (call > 6 ? gate : Promise.resolve()));
    const id = await start('full');
    for (let i = 0; i < 400; i++) {
      const run = await data(`/runs/${id}`);
      if (stepAt(run.progress)?.key === 'proving_relationships' && stepAt(run.progress).done > 0) return { id, run, proofs, release };
      await sleep(25);
    }
    throw new Error(`Run ${id} never proved a relationship`);
  }

  const warehouse = async (...statements: string[]) => {
    for (const statement of statements) await client.query(statement);
  };

  /** An empty join, orphan rows, a key that stopped being unique, and nothing the catalog shows as broken. */
  const breakJoins = () =>
    warehouse(
      'ALTER TABLE knecta_bench.orders DROP CONSTRAINT orders_customer_id_fkey, DROP CONSTRAINT orders_employee_id_fkey',
      'UPDATE knecta_bench.orders SET customer_id = customer_id + 100000',
      `UPDATE knecta_bench.orders SET employee_id = 999999 WHERE order_id IN
         (SELECT order_id FROM knecta_bench.orders WHERE employee_id IS NOT NULL ORDER BY order_id
          LIMIT (SELECT count(*) / 20 FROM knecta_bench.orders))`,
      'ALTER TABLE knecta_bench.promotions DROP CONSTRAINT promotions_pkey CASCADE',
      'ALTER TABLE knecta_bench.promotions DROP CONSTRAINT promotions_promo_code_key',
      'INSERT INTO knecta_bench.promotions SELECT * FROM knecta_bench.promotions ORDER BY promotion_id LIMIT 1',
    );

  const failedCheck = (key: string) =>
    prisma.semanticModelElement.create({
      data: { semanticModelId: modelId, kind: 'relationship', key, checkStatus: 'failed', reasonCode: 'join_empty', inModel: true, origin: 'user' },
    });

  /** Every row of every table, the warehouse's too, but the Doctor's runs and findings and the audit log. */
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

  /** What the check-ups must never touch, field by field. */
  const untouched = async () => ({
    model: await prisma.semanticModel.findUnique({ where: { id: modelId } }),
    elements: await prisma.semanticModelElement.findMany({ orderBy: { key: 'asc' } }),
    queries: await prisma.dataAgentVerifiedQuery.findMany({ orderBy: { id: 'asc' } }),
  });

  /** No value, question, SQL or expression in what was stored, served, audited or logged. */
  async function expectNoLeak() {
    const stored = JSON.stringify([
      await prisma.ontologyDoctorFinding.findMany(),
      await prisma.ontologyDoctorRun.findMany(),
      await prisma.auditEvent.findMany(),
    ]);
    // Or the log check would pass on an empty capture
    expect(real.output.text).toContain('Doctor run');
    for (const [where, text] of Object.entries({ stored, served: responses.join('\n'), logged: real.output.text })) {
      for (const secret of Object.values(SECRET)) expect({ where, secret, found: text.includes(secret) }).toEqual({ where, secret, found: false });
      expect({ where, sql: text.match(/SELECT |SUM\(|invalid input syntax|does not exist/)?.[0] }).toEqual({ where, sql: undefined });
    }
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {});
    client = await openClient(DB);
    real = await bootRealApp();
    // The testing module drops all but error lines; the leak checks need what the API writes
    const { ConsoleLogger, Logger } = require('@nestjs/common');
    Logger.overrideLogger(new ConsoleLogger());
    prisma = provider('../src/prisma/prisma.service', 'PrismaService');
    runs = provider('../src/ontologies/doctor/doctor-run.service', 'DoctorRunService');
    settings = provider('../src/settings/system-settings/system-settings.service', 'SystemSettingsService');
    // The instance the check-ups call
    discovery = provider('../src/ontologies/doctor/doctor-pipeline.service', 'DoctorPipeline').discovery;

    const role = await prisma.role.findUnique({ where: { name: 'admin' } });
    const user = await prisma.user.create({
      data: { email: 'lucia@example.com', displayName: 'Lucía Fernández', userRoles: { create: { roleId: role.id } } },
      include: { userRoles: { include: { role: true } } },
    });
    adminId = user.id;
    admin = (await provider('../src/auth/auth.service', 'AuthService').generateTokens(user)).accessToken;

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
    // A formula the warehouse refuses, over columns that exist
    model.semantic_model[0].metrics.push({
      name: BROKEN_METRIC,
      expression: { dialects: [{ dialect: 'ANSI_SQL', expression: `SUM(CASE WHEN orders.status = '${SECRET.expression}' THEN 0 ELSE orders.status END)` }] },
    });
  });

  beforeEach(async () => {
    const pack = require('../src/benchmarks/packs/knecta-fixture/data');
    await client.query(readFileSync(WAREHOUSE_SQL, 'utf8'));
    await warehouse(...pack.allInsertStatements(pack.buildFixtureData()));
    await client.query(`INSERT INTO knecta_bench.regions VALUES (999, '${SECRET.value}')`);
    await prisma.ontology.deleteMany();
    await prisma.semanticModel.deleteMany();
    await prisma.dataConnection.updateMany({ data: { port: pgSettings.port } });

    const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
    modelId = (
      await prisma.semanticModel.create({
        data: { name: 'retail', connectionId, databaseName: DB, sources: { create: { key: 'main', connectionId, databaseName: DB, position: 0 } }, status: 'ready', model, createdByUserId: adminId },
      })
    ).id;
    ontologyId = (
      await prisma.ontology.create({
        data: { name: 'retail', semanticModelId: modelId, status: 'ready', sourceModelHash: hashSemanticModel(model), createdByUserId: adminId },
      })
    ).id;
    await provider('../src/ontologies/business/business-seed.service', 'BusinessSeedService').seedAtCreation(ontologyId, adminId);
    // The stubbed graph fails the seed's projection; the fixture starts clean
    await prisma.ontologyBusinessModel.updateMany({ data: { projectionStale: false } });

    const addQuery = async (sql: string) =>
      (await prisma.dataAgentVerifiedQuery.create({ data: { ontologyId, question: SECRET.question, sql, lastValidatedAt: VALIDATED_AT } })).id as string;
    queries = {
      good: await addQuery('SELECT o.store_id, count(*) FROM knecta_bench.orders o GROUP BY o.store_id'),
      column: await addQuery('SELECT sum(o.status) FROM knecta_bench.orders o'),
      // The engine's message quotes the literal
      literal: await addQuery(`SELECT o.order_id FROM knecta_bench.orders o WHERE o.order_id = '${SECRET.literal}'::int`),
    };
    await prisma.auditEvent.deleteMany();
    responses.length = 0;
  });

  afterEach(async () => {
    for (const release of releases.splice(0)) release();
    await runs.onModuleDestroy();
    for (const s of spies.splice(0)) s.mockRestore();
  });

  afterAll(async () => {
    await real?.close();
    await client?.end();
    await dropDatabase(DB);
  });

  /**
   * The fixture cut down to what the warehouse can prove right, so that a full
   * examination can be healthy. `save` stores a model and marks the ontology
   * built from it; `keep` names a further verified query to leave in place.
   */
  async function soundOntology(keep: string[] = []) {
    // Only what the warehouse can prove right, so that the full examination can be healthy
    await prisma.dataAgentVerifiedQuery.deleteMany({ where: { id: { notIn: [queries.good, ...keep] } } });
    await prisma.dataAgentVerifiedQuery.create({ data: { ontologyId, question: SECRET.question, sql: 'SELECT count(*) FROM knecta_bench.stores' } });
    const sound = structuredClone(model);
    sound.semantic_model[0].metrics = sound.semantic_model[0].metrics.filter((m: any) => m.name !== BROKEN_METRIC);
    // Without stored column types the warehouse layer stays inconclusive, whatever else holds
    const { setKnectaValues } = require('../src/semantic-models/agent/osi/knecta-extensions');
    const { rows: columns } = await client.query(
      `SELECT table_name AS t, column_name AS c, data_type AS d FROM information_schema.columns WHERE table_schema = 'knecta_bench'`,
    );
    for (const dataset of sound.semantic_model[0].datasets) {
      for (const field of dataset.fields) {
        const column = columns.find((x) => x.t === dataset.name && x.c === field.name);
        if (column) setKnectaValues(field, { data_type: column.d });
      }
    }
    const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
    const save = async () => {
      await prisma.semanticModel.update({ where: { id: modelId }, data: { model: sound } });
      await prisma.ontology.update({ where: { id: ontologyId }, data: { sourceModelHash: hashSemanticModel(sound) } });
    };
    await save();
    const probe = await examine('full');
    const unproved = new Set(probe.find('relationship_proof_inconclusive').concat(probe.find('relationship_proof_failed')).map((f) => f.subject.key));
    sound.semantic_model[0].relationships = sound.semantic_model[0].relationships.filter((r: any) => !unproved.has(r.name));
    await save();

    return { sound, save };
  }

  // ─── What it finds ────────────────────────────────────────────────────────

  it('reports progress over the API, then the broken joins, metric and queries, and changes nothing', async () => {
    await breakJoins();
    await failedCheck('orders_to_customers');
    await failedCheck('orders_to_stores');
    const before = await snapshot();
    const rowsBefore = await untouched();
    const seen: { stage: string; done: number; total: number }[] = [];
    const reportProgress = runs.reportProgress.bind(runs);
    spy(runs, 'reportProgress').mockImplementation((job: any, signal: any, progress: any) => {
      seen.push(progress);
      return reportProgress(job, signal, progress);
    });
    // The percent of every write of the run's row, which is what a reader can ever see
    const { JobRecorder } = require('../src/common/jobs/job-recorder');
    const { DOCTOR_STEPS } = require('../src/ontologies/doctor/doctor-steps');
    const percents: number[] = [];
    const renew = JobRecorder.prototype.renew;
    spy(JobRecorder.prototype, 'renew').mockImplementation(function (this: unknown, ...args: any[]) {
      if (args[0]) percents.push(DOCTOR_STEPS.percent('running', args[0].steps));
      return renew.apply(this, args);
    });

    const held = await heldInProofs();
    expect(held.run).toMatchObject({ status: 'running', tier: 'full', verdict: null });
    expect(stepAt(held.run.progress).total).toBeGreaterThan(stepAt(held.run.progress).done);
    expect((await data('')).live).toMatchObject({ runId: held.id, tier: 'full', progress: { kind: 'check_up_full', stepIndex: 7, stepCount: 10 } });
    held.release();
    await runs.waitForIdle(held.id);
    const full = await report(held.id);

    expect(full.run).toMatchObject({ status: 'completed', tier: 'full', verdict: 'needs_treatment', progress: { status: 'completed', percent: 100 } });
    expect(full.run.progress.steps.map((s: any) => s.state)).toEqual(Array(10).fill('done'));
    const counted = ['proving_relationships', 'dry_running_metrics', 'dry_running_verified_queries'];
    expect(full.run.progress.steps.map((s: any) => s.key)).toEqual([
      'loading', 'catalog', 'warehouse', 'semantic_model', 'business_ontology', 'verified_queries', ...counted, 'saving',
    ]);
    for (const { key, done, total } of full.run.progress.steps) {
      if (!counted.includes(key)) expect({ key, done, total }).toEqual({ key, done: null, total: null });
      else expect({ key, done, counts: total > 0 }).toEqual({ key, done: total, counts: true });
    }
    expect(percents.length).toBeGreaterThan(10);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(percents[percents.length - 1]).toBeGreaterThan(percents[0]);
    for (const stage of FULL_STAGES) {
      const steps = seen.filter((p) => p.stage === stage);
      expect(steps.length).toBeGreaterThan(1);
      expect(steps[steps.length - 1].done).toBe(steps[steps.length - 1].total);
      expect(steps.map((p) => p.done)).toEqual([...steps.map((p) => p.done)].sort((a, b) => a - b));
    }

    expect(full.find('relationship_proof_failed', 'orders_to_customers')).toEqual([
      expect.objectContaining({ severity: 'breaking', evidence: expect.objectContaining({ reason: 'join_empty' }) }),
    ]);
    expect(full.find('relationship_proof_failed', 'product_promotions_to_promotions')).toEqual([
      expect.objectContaining({ severity: 'degraded', evidence: expect.objectContaining({ reason: 'target_not_unique' }) }),
    ]);
    const [orphans] = full.find('relationship_orphan_rows', 'orders_to_employees');
    expect(orphans).toMatchObject({ severity: 'degraded', evidence: { orphanRows: expect.any(Number), orphanPercent: expect.any(Number) } });
    expect(orphans.evidence.orphanPercent).toBeGreaterThanOrEqual(1);
    expect(orphans.evidence.orphanRows).toBeLessThan(orphans.evidence.fromRows);
    expect(full.lines(/^metric_dry_run/)).toEqual([`metric_dry_run_failed breaking ${BROKEN_METRIC}`]);
    expect(full.lines(/^verified_query_dry_run/)).toEqual(
      [queries.column, queries.literal].map((id) => `verified_query_dry_run_failed breaking ${id}`).sort(),
    );
    expect(full.rows.filter((f) => f.carriedFromRunId)).toEqual([]);
    // Every finding of the full tier carries its treatment from the catalogue
    const ACTIONS: Record<string, string> = {
      relationship_proof_failed: 'review_relationship',
      relationship_orphan_rows: 'review_relationship',
      relationship_proof_inconclusive: 'rerun_checkup',
      metric_dry_run_failed: 'edit_metric',
      verified_query_dry_run_failed: 'edit_verified_query',
    };
    const open = full.rows.filter((f) => FULL_CODES.test(f.code) && f.causedBy === null);
    expect(open.map((f) => [f.code, f.treatment.action])).toEqual(open.map((f) => [f.code, ACTIONS[f.code]]));
    expect(full.find('metric_dry_run_failed')[0].treatment.params).toEqual({ metric: BROKEN_METRIC });
    // The proof replaces both stored failed checks, the one that passes and the one that does not
    expect(full.find('relationship_check_failed')).toEqual([]);
    expect([full.layer('semantic_model').status, full.layer('verified_queries').status]).toEqual(['issues', 'issues']);
    const served = await data(`/runs/${full.id}/findings?layer=verified_queries`);
    expect(served.items.map((f: any) => f.code)).toEqual(['verified_query_dry_run_failed', 'verified_query_dry_run_failed']);

    expect(await snapshot()).toEqual(before);
    expect(await untouched()).toEqual(rowsBefore);
    for (const query of rowsBefore.queries) expect([query.status, query.lastValidatedAt]).toEqual(['active', VALIDATED_AT]);
    await expectNoLeak();
  });

  it('gives nothing for orphan rows below the threshold', async () => {
    await breakJoins();
    overrideDoctor({ orphanWarnPercent: 50 });

    const full = await examine('full');

    expect(full.find('relationship_orphan_rows')).toEqual([]);
    expect(full.find('relationship_proof_failed', 'orders_to_employees')).toEqual([]);
  });

  // ─── Carry forward ────────────────────────────────────────────────────────

  it('keeps the full results in later quick check-ups, until the model or the subject changes', async () => {
    await breakJoins();
    await failedCheck('orders_to_customers');
    await failedCheck('orders_to_stores');
    const first = await examine('quick');
    expect(first.find('relationship_check_failed')).toHaveLength(2);

    const full = await examine('full');
    // The empty join and the metric that does not run: no degraded proof, no verified query
    const broken = [`metric_dry_run_failed metric ${BROKEN_METRIC}`, 'relationship_proof_failed relationship orders_to_customers'];
    expect(await guardReads()).toEqual({ runId: full.id, elements: broken });
    const before = await untouched();
    await sleep(20);
    const quick = await examine('quick');
    expect(await guardReads()).toEqual({ runId: quick.id, elements: broken });

    const carried = quick.rows.filter((f) => f.carriedFromRunId);
    expect(quick.lines(FULL_CODES)).toEqual(full.lines(FULL_CODES));
    expect(carried.map((f) => f.fingerprint)).toEqual(full.rows.filter((f) => FULL_CODES.test(f.code)).map((f) => f.fingerprint));
    for (const finding of carried) {
      const origin = full.rows.find((f) => f.fingerprint === finding.fingerprint);
      expect(finding).toMatchObject({ carriedFromRunId: full.id, firstSeenAt: origin.firstSeenAt, evidence: origin.evidence });
      expect(finding.carriedFromCheckedAt.toISOString()).toBe(full.run.finishedAt);
      expect(finding.treatment).toEqual(origin.treatment);
    }
    // The stored checks stay replaced
    expect(quick.find('relationship_check_failed')).toEqual([]);
    expect([quick.run.verdict, quick.run.counts]).toEqual([full.run.verdict, full.run.counts]);
    expect(quick.layer('verified_queries').status).toBe('issues');
    expect(quick.layer('semantic_model').notes ?? []).not.toContain('full_results_stale');
    const [served] = (await data(`/runs/${quick.id}/findings?layer=verified_queries`)).items;
    expect(served).toMatchObject({ carriedFromRunId: full.id, carriedFromCheckedAt: full.run.finishedAt });
    expect(await untouched()).toEqual(before);

    // A second quick check-up still counts from the full one, not from the first copy
    const second = await examine('quick');
    expect(second.rows.filter((f) => f.carriedFromRunId === full.id)).toHaveLength(carried.length);

    // A check stored after the examination counts again where the proof passed
    await prisma.semanticModelElement.updateMany({ where: { key: 'orders_to_stores' }, data: { reasonCode: 'target_not_unique' } });
    const rechecked = await examine('quick');
    expect(rechecked.lines(/^relationship_check_failed/)).toEqual(['relationship_check_failed degraded orders_to_stores']);

    // A query saved again is not carried
    await prisma.dataAgentVerifiedQuery.update({ where: { id: queries.column }, data: { notes: 'saved again' } });
    const saved = await examine('quick');
    expect(saved.find('verified_query_dry_run_failed').map((f) => f.subject.key)).toEqual([queries.literal]);

    // An edited model carries nothing
    const edited = structuredClone(model);
    edited.semantic_model[0].description = 'Edited after the examination';
    await prisma.semanticModel.update({ where: { id: modelId }, data: { model: edited } });
    const stale = await examine('quick');
    expect(stale.rows.filter((f) => f.carriedFromRunId || FULL_CODES.test(f.code))).toEqual([]);
    expect(stale.layer('semantic_model').notes).toContainEqual(expect.stringMatching(/^full_results_stale:\d+$/));
    expect(await guardReads()).toEqual({ runId: stale.id, elements: [] });
    expect(stale.find('relationship_check_failed')).toHaveLength(2);
    await expectNoLeak();
  });

  // ─── Stored checks without a result (#627) ────────────────────────────────

  it('reports a stored check without a result until an examination tested the element, and then only what that found', async () => {
    const { sound } = await soundOntology();
    const { relationships, metrics } = sound.semantic_model[0];
    const [proved, emptied] = ['orders_to_stores', 'orders_to_customers'];
    const measured = metrics[0].name;
    expect(relationships.map((r: any) => r.name)).toEqual(expect.arrayContaining([proved, emptied]));
    const element = (kind: string, key: string, reasonCode: string) => ({
      semanticModelId: modelId, kind, key, checkStatus: 'inconclusive', reasonCode, inModel: true, origin: 'generated',
    });
    await prisma.semanticModelElement.createMany({
      data: [element('relationship', proved, 'no_rows'), element('relationship', emptied, 'timeout'), element('metric', measured, 'dry_run_error')],
    });
    // The run of `soundOntology` tested another model, or this one before the checks were stored
    await prisma.ontologyDoctorRun.deleteMany({ where: { ontologyId } });
    const STORED = /_check_inconclusive$/;
    const about = (r: Awaited<ReturnType<typeof examine>>) => r.lines(/./);

    const first = await examine('quick');
    expect(about(first)).toEqual([
      `metric_check_inconclusive inconclusive ${measured}`,
      `relationship_check_inconclusive inconclusive ${emptied}`,
      `relationship_check_inconclusive inconclusive ${proved}`,
    ]);
    expect(first.find('relationship_check_inconclusive', proved)[0].evidence).toEqual({ reason: 'no_rows' });
    expect(first.layer('semantic_model')).toMatchObject({
      status: 'inconclusive',
      notes: [`stored_checks_not_run:${relationships.length + metrics.length - 3}`],
    });
    expect(first.run.verdict).toBe('needs_attention');

    // One relationship has nothing to join now, so its proof has no result either
    await warehouse('ALTER TABLE knecta_bench.orders ALTER COLUMN customer_id DROP NOT NULL', 'UPDATE knecta_bench.orders SET customer_id = NULL');
    overrideDoctor({ maxMetrics: 0 });
    const capped = await examine('full');
    expect(capped.lines(STORED)).toEqual([`metric_check_inconclusive inconclusive ${measured}`]);
    expect((await examine('quick')).lines(STORED)).toEqual(capped.lines(STORED));

    spies.pop()!.mockRestore();
    const before = await untouched();
    const full = await examine('full');
    expect(about(full)).toEqual([`relationship_proof_inconclusive inconclusive ${emptied}`]);
    expect(full.layer('semantic_model').notes).toBeUndefined();
    const quick = await examine('quick');
    expect(about(quick)).toEqual(about(full));
    expect([quick.run.verdict, quick.layer('semantic_model').notes]).toEqual(['needs_attention', undefined]);
    expect(await untouched()).toEqual(before);

    // Checked again since: the examination passed this one, and has the last word on the other
    await prisma.semanticModelElement.updateMany({ where: { kind: 'relationship' }, data: { reasonCode: 'query_failed' } });
    expect(about(await examine('quick'))).toEqual([
      `relationship_check_inconclusive inconclusive ${proved}`,
      `relationship_proof_inconclusive inconclusive ${emptied}`,
    ]);
    await expectNoLeak();
  });

  // ─── A change after the examination (#614) ────────────────────────────────

  /** An edit that concerns no finding, with the ontology built from it again. */
  async function editUnrelated({ sound, save }: Awaited<ReturnType<typeof soundOntology>>) {
    sound.semantic_model[0].description = 'Edited after the examination';
    await save();
  }

  it('stays healthy after an edit when the examination before it was clean', async () => {
    const ontology = await soundOntology();
    expect((await examine('full')).run.verdict).toBe('healthy');

    await editUnrelated(ontology);
    const quick = await examine('quick');

    // No element of the fixture has a stored check
    expect(quick.layer('semantic_model').notes).toEqual([expect.stringMatching(/^stored_checks_not_run:\d+$/), 'full_results_stale']);
    expect(quick.run.verdict).toBe('healthy');
  });

  it('does not turn a known failure into healthy through an edit alone', async () => {
    const ontology = await soundOntology([queries.literal]);
    const full = await examine('full');
    expect(full.lines(/^verified_query_dry_run/)).toEqual([`verified_query_dry_run_failed breaking ${queries.literal}`]);
    expect(full.run.verdict).toBe('needs_treatment');

    await editUnrelated(ontology);
    const quick = await examine('quick');

    expect(quick.rows).toEqual([]);
    expect(quick.layer('semantic_model')).toMatchObject({
      status: 'inconclusive',
      notes: [expect.stringMatching(/^stored_checks_not_run:\d+$/), 'full_results_stale:1'],
    });
    expect(quick.run.verdict).toBe('needs_attention');
  });

  // ─── A remap (#614) ───────────────────────────────────────────────────────

  it('starts a check-up after an applied remap, and none after a dry run', async () => {
    await warehouse('ALTER TABLE knecta_bench.regions RENAME COLUMN region_name TO region_label');
    const elements = provider('../src/semantic-models/elements/semantic-model-elements.service', 'SemanticModelElementsService');
    await elements.ensureRows(modelId);
    const field = await prisma.semanticModelElement.findUniqueOrThrow({
      where: { semanticModelId_kind_key: { semanticModelId: modelId, kind: 'field', key: 'regions.region_name' } },
    });
    const remap = provider('../src/semantic-models/elements/field-remap.service', 'FieldRemapService');
    const user = { ...asAdmin(adminId), canReadOntologies: true };
    const triggered = () => prisma.ontologyDoctorRun.findMany({ where: { ontologyId, trigger: 'model_change' } });

    await remap.remap(modelId, field.id, { toColumn: 'region_label', dryRun: true }, undefined, user);
    await sleep(500);
    expect(await triggered()).toEqual([]);

    await remap.remap(modelId, field.id, { toColumn: 'region_label' }, 1, user);
    let started: any[] = [];
    for (let i = 0; i < 400 && started.length === 0; i++) {
      await sleep(25);
      started = await triggered();
    }
    expect(started).toEqual([expect.objectContaining({ tier: 'quick' })]);
    await runs.waitForIdle(started[0].id);
    expect((await report(started[0].id)).run.status).toBe('completed');
  });

  // ─── Limits ───────────────────────────────────────────────────────────────

  it('reports what the caps left out, and is then never healthy', async () => {
    const { sound } = await soundOntology();

    const uncapped = await examine('full');
    expect([uncapped.run.verdict, uncapped.find('examination_incomplete')]).toEqual(['healthy', []]);

    overrideDoctor({ maxRelationships: 3, maxMetrics: 1, maxVerifiedQueries: 1 });
    const capped = await examine('full');

    const { relationships, metrics } = sound.semantic_model[0];
    expect(capped.find('examination_incomplete').map((f) => [f.layer, f.severity, f.evidence]).sort()).toEqual([
      ['semantic_model', 'inconclusive', { notChecked: relationships.length - 3 + metrics.length - 1, reason: 'over_limit' }],
      ['verified_queries', 'inconclusive', { notChecked: 1, reason: 'over_limit' }],
    ]);
    expect(capped.run.verdict).toBe('needs_attention');
    expect(capped.find('examination_incomplete').map((f) => f.treatment.action)).toEqual(['rerun_checkup', 'rerun_checkup']);
    expect([capped.layer('semantic_model').status, capped.layer('verified_queries').status]).toEqual(['inconclusive', 'inconclusive']);

    // And a quick check-up keeps saying so
    const quick = await examine('quick');
    expect(quick.find('examination_incomplete')).toHaveLength(2);
    expect(quick.run.verdict).toBe('needs_attention');
  });

  it('reports what the time limit left out and completes within it', async () => {
    // Twelve seconds, ten of them kept for storing
    overrideDoctor({ timeoutSeconds: 12, concurrency: 2 });
    beforeProof(() => sleep(700));

    const full = await examine('full');

    const left = full.find('examination_incomplete');
    expect(left.map((f) => [f.layer, f.evidence.reason]).sort()).toEqual([
      ['semantic_model', 'time_limit'],
      ['verified_queries', 'time_limit'],
    ]);
    for (const finding of left) expect(finding.evidence.notChecked).toBeGreaterThan(0);
    expect(full.run.durationMs).toBeLessThan(12_000);
    expect(full.run.verdict).not.toBe('healthy');
  });

  // ─── Ended early ──────────────────────────────────────────────────────────

  it('cancels in the middle of the proofs: no further statement, no finding', async () => {
    const held = await heldInProofs();

    const res = await post(`/runs/${held.id}/cancel`);
    expect([res.status, res.body.data.status]).toEqual([202, 'cancelling']);
    await runs.waitForIdle(held.id);
    const sent = held.proofs.mock.calls.length;
    held.release();
    await sleep(500);

    expect(held.proofs.mock.calls.length).toBe(sent);
    expect(await data(`/runs/${held.id}`)).toMatchObject({ status: 'cancelled', verdict: null, errorCode: null });
    expect(await prisma.ontologyDoctorFinding.count({ where: { runId: held.id } })).toBe(0);
  });

  it('names the tier of a failed run in the overview', async () => {
    spy(provider('../src/ontologies/doctor/catalog-reader.service', 'CatalogReader'), 'read').mockRejectedValue(new Error('boom'));
    for (const tier of ['full', 'quick'] as const) {
      const id = await start(tier);
      await runs.waitForIdle(id);
      expect((await data('')).previousFailure).toEqual({ runId: id, tier, errorCode: 'internal_error', finishedAt: expect.any(String) });
    }
  });

  it('reports nothing as failed when the warehouse is lost in the middle of a run, and disables no query', async () => {
    await failedCheck('orders_to_customers');
    const rowsBefore = await untouched();
    // The catalog was read; from the first proof on the server refuses the connection
    beforeProof(async (call) => {
      if (call === 1) await prisma.dataConnection.updateMany({ data: { port: 1 } });
    });

    const full = await examine('full');

    const raised = full.rows.filter((f) => FULL_CODES.test(f.code));
    expect(raised.length).toBeGreaterThan(0);
    expect(raised.filter((f) => f.severity !== 'inconclusive')).toEqual([]);
    expect(full.find('examination_incomplete').map((f) => [f.layer, f.evidence.reason]).sort()).toEqual([
      ['semantic_model', 'connection_lost'],
      ['verified_queries', 'connection_lost'],
    ]);
    // What was not proved keeps its stored check
    expect(full.find('relationship_check_failed', 'orders_to_customers')).toHaveLength(1);
    expect(full.layer('verified_queries').status).toBe('inconclusive');
    expect(full.run.verdict).not.toBe('healthy');
    expect(await untouched()).toEqual(rowsBefore);
    await expectNoLeak();
  });

  // ─── Retention ────────────────────────────────────────────────────────────

  it('keeps the last full examination, however many quick check-ups follow', async () => {
    await breakJoins();
    overrideDoctor({}, { retention: { runsPerOntology: 2 } });
    const older = await examine('full');
    const full = await examine('full');
    let last = full;
    for (let i = 0; i < 4; i++) last = await examine('quick');

    const kept: any[] = await prisma.ontologyDoctorRun.findMany({ where: { ontologyId }, orderBy: { createdAt: 'asc' } });
    expect(kept.map((r) => r.tier)).toEqual(['full', 'quick', 'quick']);
    expect(kept[0].id).toBe(full.id);
    expect(kept.map((r) => r.id)).not.toContain(older.id);
    expect(last.rows.filter((f) => f.carriedFromRunId === full.id).length).toBeGreaterThan(0);
  });
});
