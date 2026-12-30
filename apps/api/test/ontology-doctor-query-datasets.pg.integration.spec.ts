/**
 * QDS.9 (#675, epic #666): the Ontology Doctor checks the datasets whose
 * source is a query, end to end through the real HTTP API on a real
 * PostgreSQL that is both the application database and the source warehouse.
 *
 * `customer_totals` reads `shop675.customers` (a dataset's table) and
 * `shop675.order_lines` (a table only the query reads). The check-ups find a
 * dropped table, a dropped column, a key that repeats and a function that
 * writes (stopped by the read-only session, nothing written), and report none
 * of them once the cause is gone. A verified query over the query dataset is
 * dry-run with the checked query in front (#674): it passes, is named under the
 * dataset's finding when the query breaks, and is breaking by its own reason
 * when it can no longer be validated as written. No model call.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1 (see ./helpers/doctor-pg.helper).
 */
import request from 'supertest';
import type { Client } from 'pg';
import { bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { createFreshDatabase, describeDoctorPg, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';

const DB = `od_675_doctor_query_datasets_${process.pid}`;
/** In the stored query and in a row of the warehouse: neither may reach a finding, log, audit row or response. */
const MARKER = 'zzmarker_675_query';
const VALUE = 'zzvalue_675_Lucia';

const QUERY = `SELECT c.id, c.name, l.total
  FROM shop675.customers c
  JOIN (SELECT customer_id, batch, SUM(amount) AS total FROM shop675.order_lines GROUP BY customer_id, batch) l ON l.customer_id = c.id
  WHERE c.name <> '${MARKER}'`;
/** The same rows, through a function that writes. The rules cannot see inside it; the read-only session can. */
const WRITING_QUERY = `SELECT c.id, c.name, 1::numeric AS total FROM shop675.customers c WHERE c.name <> '${MARKER}' AND shop675.touch_audit() > 0`;

const WAREHOUSE = [
  'DROP SCHEMA IF EXISTS shop675 CASCADE',
  'CREATE SCHEMA shop675',
  'CREATE TABLE shop675.customers (id integer PRIMARY KEY, name text NOT NULL)',
  'CREATE TABLE shop675.order_lines (id integer PRIMARY KEY, customer_id integer NOT NULL, batch integer NOT NULL, amount numeric NOT NULL)',
  'CREATE TABLE shop675.audit_log (id serial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())',
  `CREATE FUNCTION shop675.touch_audit() RETURNS integer LANGUAGE plpgsql VOLATILE AS $$ BEGIN INSERT INTO shop675.audit_log DEFAULT VALUES; RETURN 1; END $$`,
  `INSERT INTO shop675.customers SELECT g, CASE WHEN g = 1 THEN '${VALUE}' ELSE 'customer ' || g END FROM generate_series(1, 60) g`,
  'INSERT INTO shop675.order_lines SELECT g, 1 + (g % 60), 1, g * 1.5 FROM generate_series(1, 600) g',
];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describeDoctorPg('The Ontology Doctor checks query datasets (QDS.9, #675)', () => {
  jest.setTimeout(180_000);

  let real: RealApp;
  let client: Client;
  let prisma: any;
  let runs: any;
  let admin: string;
  let adminId: string;
  let connectionId: string;
  let ontologyId: string;
  let modelId: string;
  let version = 1;
  const responses: string[] = [];

  const http = () => request(real.app.getHttpServer());
  const data = async (path: string) => {
    const res = await http().get(`/api/ontologies/${ontologyId}/doctor${path}`).set('Authorization', `Bearer ${admin}`);
    expect({ path, status: res.status }).toEqual({ path, status: 200 });
    responses.push(JSON.stringify(res.body));
    return res.body.data;
  };
  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name]);
  const warehouse = async (...statements: string[]) => {
    for (const statement of statements) await client.query(statement);
  };

  async function examine(tier: 'quick' | 'full') {
    const res = await http().post(`/api/ontologies/${ontologyId}/doctor/runs`).set('Authorization', `Bearer ${admin}`).send({ tier });
    expect([res.status, res.body.data?.status]).toEqual([202, 'queued']);
    const id: string = res.body.data.runId;
    await runs.waitForIdle(id);
    const run = await data(`/runs/${id}`);
    expect([run.status, run.errorCode, run.tier]).toEqual(['completed', null, tier]);
    const rows: any[] = await prisma.ontologyDoctorFinding.findMany({ where: { runId: id }, orderBy: { fingerprint: 'asc' } });
    const listed = await data(`/runs/${id}/findings?pageSize=100`);
    const exported = await http().get(`/api/ontologies/${ontologyId}/doctor/runs/${id}/export?format=json`).set('Authorization', `Bearer ${admin}`);
    expect(exported.status).toBe(200);
    responses.push(exported.text);
    return {
      id,
      run,
      rows,
      /** The findings no other explains, as the page lists them. */
      open: (listed.items ?? listed.findings ?? listed) as any[],
      find: (code: string) => rows.filter((f) => f.code === code),
      lines: () => rows.map((f) => `${f.code} ${f.severity} ${f.subject.key}${f.causedBy ? ' (folded)' : ''}`).sort(),
      queryLines: () => rows.filter((f) => /^query_/.test(f.code)).map((f) => `${f.code} ${f.severity} ${f.subject.key}${f.causedBy ? ' (folded)' : ''}`).sort(),
    };
  }

  const field = (name: string, dataType: string) => {
    const { setKnectaValues } = require('../src/semantic-models/agent/osi/knecta-extensions');
    const f: any = { name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } };
    setKnectaValues(f, { data_type: dataType });
    return f;
  };

  function modelOf(query: string, more: any[] = []) {
    const { setDatasetQuery } = require('../src/semantic-models/sources/dataset-source');
    const totals: any = { name: 'customer_totals', source: 'placeholder', primary_key: ['id'], fields: [field('id', 'integer'), field('name', 'text'), field('total', 'numeric')] };
    setDatasetQuery(totals, query, ['main']);
    for (const d of more) setDatasetQuery(d, d.source, ['main']);
    return {
      version: '0.1.1',
      semantic_model: [
        {
          name: 'shop',
          datasets: [{ name: 'customers', source: `${DB}.shop675.customers`, primary_key: ['id'], fields: [field('id', 'integer'), field('name', 'text')] }, totals, ...more],
          relationships: [{ name: 'totals_to_customers', from: 'customer_totals', to: 'customers', from_columns: ['id'], to_columns: ['id'] }],
          metrics: [{ name: 'Total sum', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(customer_totals.total)' }] } }],
        },
      ],
    };
  }

  /** Stores a model as an edit would: a new version, and the ontology built from it. */
  async function save(query: string, more: any[] = []) {
    const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
    const model = modelOf(query, more);
    version += 1;
    await prisma.semanticModel.update({ where: { id: modelId }, data: { model, modelVersion: version } });
    await prisma.ontology.update({ where: { id: ontologyId }, data: { sourceModelHash: hashSemanticModel(model) } });
  }

  /** An active verified query, stored as the routes store one; its id. */
  const verifiedQuery = async (sql: string): Promise<string> =>
    (await prisma.dataAgentVerifiedQuery.create({ data: { ontologyId, question: `zzquestion_675 ${MARKER}`, sql, status: 'active', createdByUserId: adminId } })).id;
  const ofQuery = (run: { rows: any[] }, id: string) => run.rows.filter((f) => f.subject.key === id);

  /** Nothing of the query or of a row in what was stored, served, audited or logged. */
  async function expectNoLeak() {
    const stored = JSON.stringify([await prisma.ontologyDoctorFinding.findMany(), await prisma.ontologyDoctorRun.findMany(), await prisma.auditEvent.findMany()]);
    expect(real.output.text).toContain('Doctor run');
    for (const [where, text] of Object.entries({ stored, served: responses.join('\n'), logged: real.output.text })) {
      for (const secret of [MARKER, VALUE]) expect({ where, secret, found: text.includes(secret) }).toEqual({ where, secret, found: false });
      expect({ where, sql: text.match(/SELECT c\.id|SUM\(amount\)|touch_audit|does not exist|read-only transaction|zzquestion_675|ORDER BY total/)?.[0] }).toEqual({ where, sql: undefined });
    }
  }

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {});
    client = await openClient(DB);
    real = await bootRealApp();
    const { ConsoleLogger, Logger } = require('@nestjs/common');
    Logger.overrideLogger(new ConsoleLogger());
    prisma = provider('../src/prisma/prisma.service', 'PrismaService');
    runs = provider('../src/ontologies/doctor/doctor-run.service', 'DoctorRunService');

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
          name: 'shop',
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
    await warehouse(...WAREHOUSE);
    await prisma.ontology.deleteMany();
    await prisma.semanticModel.deleteMany();
    const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
    const model = modelOf(QUERY);
    version = 1;
    modelId = (
      await prisma.semanticModel.create({
        data: { name: 'shop', connectionId, databaseName: DB, sources: { create: { key: 'main', connectionId, databaseName: DB, position: 0 } }, status: 'ready', model, createdByUserId: adminId },
      })
    ).id;
    ontologyId = (
      await prisma.ontology.create({ data: { name: 'shop', semanticModelId: modelId, status: 'ready', sourceModelHash: hashSemanticModel(model), createdByUserId: adminId } })
    ).id;
    await prisma.auditEvent.deleteMany();
    responses.length = 0;
    await provider('../src/ontologies/doctor/doctor.controller', 'DoctorController').exportLimiter.reset();
  });

  afterEach(async () => {
    await runs.onModuleDestroy();
  });

  afterAll(async () => {
    await real?.close();
    await client?.end();
    await dropDatabase(DB);
  });

  it('a healthy model passes, and the full examination proves the key, the relationship and the metric of the query dataset', async () => {
    const quick = await examine('quick');
    // The table only the query reads is not offered as a new table; the one nothing reads is
    expect(quick.lines()).toEqual(['new_table info shop675.*']);
    expect(quick.find('new_table')[0].evidence).toMatchObject({ count: 1, tables: ['shop675.audit_log'] });
    expect(quick.run.verdict).toBe('healthy');

    const full = await examine('full');
    expect(full.queryLines()).toEqual([]);
    expect(full.rows.filter((f) => f.severity === 'breaking')).toEqual([]);
    // Read through its query, not left out
    expect(full.rows.map((f) => f.evidence?.reason)).not.toContain('query_dataset_not_supported_yet');
    expect(full.rows.filter((f) => f.subject.key === 'Total sum')).toEqual([]);
    expect((await client.query('SELECT count(*)::int AS n FROM shop675.audit_log')).rows[0].n).toBe(0);
    await expectNoLeak();
  });

  it('a table the query reads is dropped: breaking, naming dataset and table, with what depends on it; gone once the table is back', async () => {
    await warehouse('ALTER TABLE shop675.order_lines RENAME TO order_lines_old');
    const broken = await examine('quick');

    const [removed] = broken.find('query_table_removed');
    expect(removed).toMatchObject({
      severity: 'breaking',
      layer: 'warehouse',
      causedBy: null,
      subject: { kind: 'dataset', key: 'customer_totals' },
      evidence: { tables: ['shop675.order_lines'], count: 1 },
    });
    expect(removed.treatment).toMatchObject({ action: 'edit_query', params: { dataset: 'customer_totals' } });
    expect(removed.affects.relationships.map((r: any) => r.key)).toEqual(['totals_to_customers']);
    expect(removed.affects.metrics.map((r: any) => r.key)).toEqual(['Total sum']);
    // That the query no longer runs is explained by the table, and counted once
    expect(broken.queryLines()).toEqual(['query_dry_run_failed breaking customer_totals (folded)', 'query_table_removed breaking customer_totals']);
    expect(broken.find('query_dry_run_failed')[0]).toMatchObject({ causedBy: removed.fingerprint, evidence: { reason: 'query_table_missing', engineCode: '42P01' } });
    expect(broken.run.verdict).toBe('needs_treatment');
    expect(broken.run.counts.breaking).toBe(1);

    // The guard of the Data Agent is told the dataset and what stands on it
    const open = await provider('../src/ontologies/doctor/doctor-read.service', 'DoctorReadService').openBreakingSubjects(ontologyId);
    expect(open.subjects.map((s: any) => `${s.kind} ${s.name}`)).toEqual(expect.arrayContaining(['dataset customer_totals', 'relationship totals_to_customers', 'metric Total sum']));

    // The full examination proves nothing that stands on it, and repeats no failure
    const full = await examine('full');
    expect(full.rows.filter((f) => /^(relationship_proof|metric_dry_run)/.test(f.code))).toEqual([]);
    expect(full.find('query_table_removed')).toHaveLength(1);

    await warehouse('ALTER TABLE shop675.order_lines_old RENAME TO order_lines');
    const fixed = await examine('quick');
    expect(fixed.queryLines()).toEqual([]);
    expect(fixed.rows.filter((f) => f.severity === 'breaking')).toEqual([]);
    await expectNoLeak();
  });

  it('a column the query reads is dropped: breaking with the code of the failure; gone once it is back', async () => {
    await warehouse('ALTER TABLE shop675.order_lines RENAME COLUMN amount TO amount_old');
    const broken = await examine('quick');

    expect(broken.queryLines()).toEqual(['query_dry_run_failed breaking customer_totals']);
    const [failed] = broken.find('query_dry_run_failed');
    expect(failed).toMatchObject({ layer: 'warehouse', causedBy: null, evidence: { reason: 'query_column_missing', engineCode: '42703' } });
    expect(failed.treatment).toMatchObject({ action: 'edit_query', params: { dataset: 'customer_totals' } });
    expect(failed.affects.metrics.map((r: any) => r.key)).toEqual(['Total sum']);
    expect(broken.run.verdict).toBe('needs_treatment');

    await warehouse('ALTER TABLE shop675.order_lines RENAME COLUMN amount_old TO amount');
    expect((await examine('quick')).queryLines()).toEqual([]);
    await expectNoLeak();
  });

  it('a primary key that repeats is found by the full examination, kept by the quick one, and gone once the rows are', async () => {
    // A second batch for one customer: the query now returns that customer twice
    await warehouse('INSERT INTO shop675.order_lines VALUES (9001, 7, 2, 10)');
    expect((await examine('quick')).queryLines()).toEqual([]);

    const full = await examine('full');
    const [key] = full.find('query_key_not_unique');
    expect(key).toMatchObject({ severity: 'degraded', layer: 'semantic_model', subject: { kind: 'dataset', key: 'customer_totals' }, evidence: { columns: ['id'], reason: 'key_not_unique' } });
    expect(key.treatment).toMatchObject({ action: 'choose_key', params: { dataset: 'customer_totals' } });
    expect(JSON.stringify(key)).not.toContain('"7"');

    const quick = await examine('quick');
    expect(quick.find('query_key_not_unique')[0]).toMatchObject({ carriedFromRunId: full.id });

    await warehouse('DELETE FROM shop675.order_lines WHERE id = 9001');
    expect((await examine('full')).queryLines()).toEqual([]);
    await expectNoLeak();
  });

  it('a function that writes is stopped with nothing written: breaking, kept by the quick check-up, gone once the query is corrected', async () => {
    await save(WRITING_QUERY);
    // The rules read the statement, and a run of zero rows calls nothing
    const before = await examine('quick');
    expect(before.find('query_not_read_only')).toEqual([]);

    const full = await examine('full');
    const [refused] = full.find('query_not_read_only');
    expect(refused).toMatchObject({ severity: 'breaking', layer: 'semantic_model', subject: { kind: 'dataset', key: 'customer_totals' }, evidence: { reason: 'write_refused' } });
    expect(refused.treatment).toMatchObject({ action: 'edit_query', params: { dataset: 'customer_totals' } });
    expect(full.run.verdict).toBe('needs_treatment');
    expect((await client.query('SELECT count(*)::int AS n FROM shop675.audit_log')).rows[0].n).toBe(0);

    const quick = await examine('quick');
    expect(quick.find('query_not_read_only')[0]).toMatchObject({ carriedFromRunId: full.id, evidence: { reason: 'write_refused' } });
    expect(quick.run.verdict).toBe('needs_treatment');

    await save(QUERY);
    const fixed = await examine('full');
    expect(fixed.find('query_not_read_only')).toEqual([]);
    expect(fixed.rows.filter((f) => f.severity === 'breaking')).toEqual([]);
    expect((await client.query('SELECT count(*)::int AS n FROM shop675.audit_log')).rows[0].n).toBe(0);
    await expectNoLeak();
  });

  it('a stored query that writes is breaking, and no statement of it reaches the warehouse', async () => {
    await save(`DELETE FROM shop675.customers WHERE name <> '${MARKER}' RETURNING id, name, 1::numeric AS total`);
    await sleep(10);
    const customers = (await client.query('SELECT count(*)::int AS n FROM shop675.customers')).rows[0].n;

    for (const tier of ['quick', 'full'] as const) {
      const run = await examine(tier);
      expect(run.find('query_not_read_only')[0]).toMatchObject({ severity: 'breaking', subject: { key: 'customer_totals' } });
      expect(run.find('query_not_read_only')[0].evidence.reason).not.toBe('write_refused');
      expect(run.run.verdict).toBe('needs_treatment');
    }
    expect((await client.query('SELECT count(*)::int AS n FROM shop675.customers')).rows[0].n).toBe(customers);
    await expectNoLeak();
  });

  describe('a verified query over the query dataset (#674 wrapping)', () => {
    const OVER_DATASET = 'SELECT name, total FROM customer_totals ORDER BY total DESC';

    it('passes: dry-run with the checked query in front, no finding, nothing written', async () => {
      const id = await verifiedQuery(OVER_DATASET);
      // The catalog has no table of that name: the quick check-up cannot compare the query, and says so
      const quick = await examine('quick');
      expect(ofQuery(quick, id)).toEqual([]);
      expect(quick.run.layers.find((l: any) => l.layer === 'verified_queries')).toMatchObject({ status: 'inconclusive', notes: ['queries_not_compared:1'] });
      expect(quick.run.verdict).toBe('needs_attention');

      const full = await examine('full');
      expect(ofQuery(full, id)).toEqual([]);
      expect(full.rows.filter((f) => f.layer === 'verified_queries')).toEqual([]);
      expect(full.rows.map((f) => f.evidence?.reason)).not.toContain('query_dataset_not_supported_yet');
      // Its dry run on the warehouse judged it: the gap of the comparison is closed
      const layer = full.run.layers.find((l: any) => l.layer === 'verified_queries');
      expect([layer.status, layer.notes ?? []]).toEqual(['ok', []]);
      expect(full.rows.filter((f) => f.severity === 'breaking' || f.severity === 'degraded')).toEqual([]);
      expect((await client.query('SELECT count(*)::int AS n FROM shop675.audit_log')).rows[0].n).toBe(0);
      await expectNoLeak();
    });

    it('a table the query of the dataset reads is dropped: the verified query is named under the finding of the dataset, not reported on its own', async () => {
      const id = await verifiedQuery(OVER_DATASET);
      await warehouse('ALTER TABLE shop675.order_lines RENAME TO order_lines_old');

      const full = await examine('full');
      const [removed] = full.find('query_table_removed');
      expect(removed).toMatchObject({ severity: 'breaking', causedBy: null, subject: { key: 'customer_totals' } });
      expect(removed.affects.verifiedQueries.map((r: any) => r.key)).toEqual([id]);
      // A known cause: no finding of its own beside the dataset's, open or folded, and it is not "not checked"
      expect(ofQuery(full, id)).toEqual([]);
      expect(full.open.filter((f: any) => f.layer === 'verified_queries')).toEqual([]);
      expect(full.find('examination_incomplete')).toEqual([]);
      expect(full.run.counts.breaking).toBe(1);
      expect(full.run.verdict).toBe('needs_treatment');

      // The guard of the Data Agent still names the dataset and what stands on it, and no verified query
      const open = await provider('../src/ontologies/doctor/doctor-read.service', 'DoctorReadService').openBreakingSubjects(ontologyId);
      expect(open.subjects.map((s: any) => `${s.kind} ${s.name}`)).toEqual(expect.arrayContaining(['dataset customer_totals', 'relationship totals_to_customers', 'metric Total sum']));
      expect(open.subjects.filter((s: any) => s.kind === 'verified_query')).toEqual([]);

      await warehouse('ALTER TABLE shop675.order_lines_old RENAME TO order_lines');
      const fixed = await examine('full');
      expect(ofQuery(fixed, id)).toEqual([]);
      expect(fixed.rows.filter((f) => f.severity === 'breaking')).toEqual([]);
      await expectNoLeak();
    });

    it('the query of a dataset the quick check-up did not run fails: breaking, naming the dataset, and folded once that dataset has a finding', async () => {
      // A second query dataset, over the limit of the quick check-up, so that nothing is known of it when its verified query is run
      const names = { name: 'customer_names', source: `SELECT r.id, r.label FROM shop675.regions_675 r WHERE r.label <> '${MARKER}'`, primary_key: ['id'], fields: [field('id', 'integer'), field('label', 'text')] };
      await warehouse('CREATE TABLE shop675.regions_675 (id integer PRIMARY KEY, label text NOT NULL)', "INSERT INTO shop675.regions_675 SELECT g, 'region ' || g FROM generate_series(1, 30) g");
      await save(QUERY, [names]);
      const settings = (maxQueryDatasets: number) =>
        http().patch('/api/system-settings').set('Authorization', `Bearer ${admin}`).send({ ontologyDoctor: { quick: { maxQueryDatasets } } }).expect(200);
      const id = await verifiedQuery('SELECT label FROM customer_names ORDER BY label');
      try {
        await settings(1);
        expect(ofQuery(await examine('full'), id)).toEqual([]);

        await warehouse('ALTER TABLE shop675.regions_675 RENAME TO regions_675_old');
        const broken = await examine('full');
        const [failed] = ofQuery(broken, id);
        expect(failed).toMatchObject({
          code: 'verified_query_dry_run_failed',
          severity: 'breaking',
          layer: 'verified_queries',
          causedBy: null,
          evidence: { reason: 'query_dataset_fails', datasets: ['customer_names'], engineCode: '42P01' },
        });
        expect(failed.treatment).toMatchObject({ action: 'edit_query', params: { dataset: 'customer_names' } });
        expect(ofQuery(broken, id)).toHaveLength(1);

        // With every query dataset read, the dataset has its own finding and the verified query is under it
        await settings(50);
        const known = await examine('full');
        const [removed] = known.find('query_table_removed').filter((f) => f.subject.key === 'customer_names');
        expect(removed).toMatchObject({ severity: 'breaking', causedBy: null });
        expect(removed.affects.verifiedQueries.map((r: any) => r.key)).toEqual([id]);
        expect(ofQuery(known, id).filter((f) => !f.causedBy)).toEqual([]);
      } finally {
        await settings(50);
      }
      await expectNoLeak();
    });

    it('a verified query that reads a table that is no dataset can no longer be validated as written: breaking, by its reason, and nothing is sent for it', async () => {
      await warehouse('CREATE TABLE shop675.ledger_675 (id integer PRIMARY KEY)');
      const id = await verifiedQuery('SELECT l.id FROM shop675.ledger_675 l JOIN customer_totals t ON t.id = l.id');

      const full = await examine('full');
      const [refused] = ofQuery(full, id);
      expect(ofQuery(full, id)).toHaveLength(1);
      expect(refused).toMatchObject({ code: 'verified_query_dry_run_failed', severity: 'breaking', layer: 'verified_queries', causedBy: null });
      expect(refused.evidence).toEqual({ reason: 'table_not_a_dataset' });
      // The table is named by the check-up as a new table of the schema, never by this finding
      expect(JSON.stringify(refused)).not.toContain('ledger_675');
      expect(refused.treatment).toMatchObject({ action: 'edit_verified_query', params: { queryId: id } });
      expect(full.run.verdict).toBe('needs_treatment');
      // The Doctor disables nothing
      expect((await prisma.dataAgentVerifiedQuery.findUnique({ where: { id } })).status).toBe('active');
      await expectNoLeak();

      // As the validate route judges it: the same statement fails its validation there
      const validated = await http().post(`/api/ontologies/${ontologyId}/verified-queries/${id}/validate`).set('Authorization', `Bearer ${admin}`).send({});
      expect(validated.body.data?.validation?.ok ?? false).toBe(false);
    });
  });
});
