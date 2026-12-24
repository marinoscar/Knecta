/**
 * #675 adversarial review, on a real PostgreSQL: each way the warehouse under a
 * query dataset can break, what a check-up says of it, and what it never does
 * (write, or repeat the query or a value). Harness as in
 * ontology-doctor-query-datasets.pg.integration.spec.ts. Every test states
 * the behaviour as built: the defects the review found are fixed.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1 (see ./helpers/doctor-pg.helper).
 */
import request from 'supertest';
import type { Client } from 'pg';
import { bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { createFreshDatabase, describeDoctorPg, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';

const DB = `od_675_doctor_query_adv_${process.pid}`;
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

describeDoctorPg('The Ontology Doctor and query datasets, adversarial (#675)', () => {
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
  let users = 0;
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

  function modelOf(query: string) {
    const { setDatasetQuery } = require('../src/semantic-models/sources/dataset-source');
    const totals: any = { name: 'customer_totals', source: 'placeholder', primary_key: ['id'], fields: [field('id', 'integer'), field('name', 'text'), field('total', 'numeric')] };
    setDatasetQuery(totals, query, ['main']);
    return {
      version: '0.1.1',
      semantic_model: [
        {
          name: 'shop',
          datasets: [{ name: 'customers', source: `${DB}.shop675.customers`, primary_key: ['id'], fields: [field('id', 'integer'), field('name', 'text')] }, totals],
          relationships: [{ name: 'totals_to_customers', from: 'customer_totals', to: 'customers', from_columns: ['id'], to_columns: ['id'] }],
          metrics: [{ name: 'Total sum', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(customer_totals.total)' }] } }],
        },
      ],
    };
  }

  /** Stores a model as an edit would: a new version, and the ontology built from it. */
  async function save(query: string) {
    const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
    const model = modelOf(query);
    version += 1;
    await prisma.semanticModel.update({ where: { id: modelId }, data: { model, modelVersion: version } });
    await prisma.ontology.update({ where: { id: ontologyId }, data: { sourceModelHash: hashSemanticModel(model) } });
  }

  /** Nothing of the query or of a row in what was stored, served, audited or logged. */
  async function expectNoLeak() {
    const stored = JSON.stringify([await prisma.ontologyDoctorFinding.findMany(), await prisma.ontologyDoctorRun.findMany(), await prisma.auditEvent.findMany()]);
    expect(real.output.text).toContain('Doctor run');
    for (const [where, text] of Object.entries({ stored, served: responses.join('\n'), logged: real.output.text })) {
      for (const secret of [MARKER, VALUE]) expect({ where, secret, found: text.includes(secret) }).toEqual({ where, secret, found: false });
      expect({ where, sql: text.match(/SELECT c\.id|SUM\(amount\)|touch_audit|does not exist|read-only transaction/)?.[0] }).toEqual({ where, sql: undefined });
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
    // The export is limited per user and minute: each test signs in its own administrator
    const role = await prisma.role.findUnique({ where: { name: 'admin' } });
    const user = await prisma.user.create({
      data: { email: `admin-${++users}@example.com`, displayName: 'Admin', userRoles: { create: { roleId: role.id } } },
      include: { userRoles: { include: { role: true } } },
    });
    admin = (await provider('../src/auth/auth.service', 'AuthService').generateTokens(user)).accessToken;
  });

  afterEach(async () => {
    await runs.onModuleDestroy();
  });

  afterAll(async () => {
    await real?.close();
    await client?.end();
    await dropDatabase(DB);
  });

  const verdictAndLines = (run: Awaited<ReturnType<typeof examine>>) => ({ verdict: run.run.verdict, lines: run.queryLines() });
  const auditRows = async () => (await client.query('SELECT count(*)::int AS n FROM shop675.audit_log')).rows[0].n as number;
  const tables = async () =>
    (await client.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'shop675' ORDER BY 1`)).rows.map((r) => r.table_name);
  /** What a check-up must never change. */
  const snapshot = async () =>
    JSON.stringify([
      await prisma.semanticModel.findMany(),
      await prisma.semanticModelElement.findMany({ orderBy: { id: 'asc' } }),
      await prisma.ontology.findMany(),
      await prisma.dataAgentVerifiedQuery.findMany(),
      await prisma.dataConnection.findMany(),
    ]);

  describe('tables and columns under the query', () => {
    it.each([
      ['dropped', ['DROP TABLE shop675.order_lines']],
      ['moved to another schema', ['CREATE SCHEMA IF NOT EXISTS shop675_moved', 'DROP TABLE IF EXISTS shop675_moved.order_lines', 'ALTER TABLE shop675.order_lines SET SCHEMA shop675_moved']],
    ])('the table only the query reads is %s: breaking, naming it', async (_what, statements) => {
      await warehouse(...statements);
      const run = await examine('quick');
      expect(verdictAndLines(run)).toEqual({
        verdict: 'needs_treatment',
        lines: ['query_dry_run_failed breaking customer_totals (folded)', 'query_table_removed breaking customer_totals'],
      });
      expect(run.find('query_table_removed')[0].evidence.tables).toEqual(['shop675.order_lines']);
      await warehouse('DROP SCHEMA IF EXISTS shop675_moved CASCADE');
      await expectNoLeak();
    });

    it.each(['quick', 'full'] as const)('the table of a dataset that the query also reads is dropped: one root, the rest folded (%s)', async (tier) => {
      await warehouse('DROP TABLE shop675.customers');
      const run = await examine(tier);
      expect(run.run.verdict).toBe('needs_treatment');
      expect(run.lines().filter((l) => / breaking /.test(l) && !l.endsWith('(folded)'))).toEqual([`table_removed breaking ${DB}.shop675.customers`]);
      expect(run.find('table_removed')[0].evidence.queryDatasets).toEqual(['customer_totals']);
      expect(run.find('query_dry_run_failed')[0].causedBy).toBe(run.find('table_removed')[0].fingerprint);
      await expectNoLeak();
    });

    it('a selected column changes to a compatible type: nothing breaking', async () => {
      await warehouse('ALTER TABLE shop675.order_lines ALTER COLUMN amount TYPE double precision');
      const run = await examine('full');
      expect(run.rows.filter((f) => f.severity === 'breaking')).toEqual([]);
    });

    it('a selected column changes to an incompatible type that the query still accepts: query_column_type_changed', async () => {
      await warehouse('ALTER TABLE shop675.customers ALTER COLUMN name DROP NOT NULL', `ALTER TABLE shop675.customers ALTER COLUMN name TYPE boolean USING (id > 1)`);
      await save(`SELECT c.id, c.name, 1::numeric AS total FROM shop675.customers c -- ${MARKER}`);
      const run = await examine('quick');
      expect(run.queryLines()).toEqual(['query_column_type_changed breaking customer_totals.name']);
      expect(run.run.verdict).toBe('needs_treatment');
      await expectNoLeak();
    });

    it('a type change the query cannot take (SUM of text): query_dry_run_failed', async () => {
      await warehouse('ALTER TABLE shop675.order_lines ALTER COLUMN amount TYPE text');
      const run = await examine('quick');
      expect(run.queryLines()).toEqual(['query_dry_run_failed breaking customer_totals']);
      expect(run.find('query_dry_run_failed')[0].evidence).toMatchObject({ reason: 'query_fails', engineCode: '42883' });
      expect(run.run.verdict).toBe('needs_treatment');
    });

    it('a column added under SELECT c.* is information only', async () => {
      await save(`SELECT c.*, 1::numeric AS total FROM shop675.customers c WHERE c.name <> '${MARKER}'`);
      await warehouse('ALTER TABLE shop675.customers ADD COLUMN segment text');
      const run = await examine('quick');
      expect(run.queryLines()).toEqual(['query_new_column info customer_totals']);
      expect(run.find('query_new_column')[0].evidence.columns).toEqual(['segment']);
      expect(run.rows.filter((f) => f.severity === 'breaking' || f.severity === 'degraded')).toEqual([]);
      await expectNoLeak();
    });

    it('a function the query calls is dropped: query_dry_run_failed with the engine code only', async () => {
      await warehouse(`CREATE FUNCTION shop675.net(numeric) RETURNS numeric LANGUAGE sql IMMUTABLE AS 'SELECT $1'`);
      await save(`SELECT c.id, c.name, shop675.net(1) AS total FROM shop675.customers c WHERE c.name <> '${MARKER}'`);
      expect((await examine('quick')).queryLines()).toEqual([]);
      await warehouse('DROP FUNCTION shop675.net(numeric)');
      const run = await examine('quick');
      expect(run.queryLines()).toEqual(['query_dry_run_failed breaking customer_totals']);
      expect(run.find('query_dry_run_failed')[0].evidence).toMatchObject({ reason: 'query_fails', engineCode: '42883' });
      expect(run.run.verdict).toBe('needs_treatment');
      await expectNoLeak();
    });
  });

  describe('failures that only rows show', () => {
    it.each([
      ['a division by zero', `SELECT c.id, c.name, 1::numeric / (c.id - 1) AS total FROM shop675.customers c`],
      ['a value that no longer casts', `SELECT c.id, c.name, c.name::numeric AS total FROM shop675.customers c`],
    ])('%s: the quick check-up does not see it (a limit), the full one is not healthy', async (_what, sql) => {
      await save(`${sql} WHERE c.name <> '${MARKER}'`);
      const quick = await examine('quick');
      expect(quick.queryLines()).toEqual([]);
      expect(quick.run.verdict).toBe('healthy');
      const full = await examine('full');
      process.stdout.write(`runtime-only, full: ${JSON.stringify({ verdict: full.run.verdict, lines: full.lines() })}\n`);
      expect(full.run.verdict).not.toBe('healthy');
      await expectNoLeak();
    });

    it.each([
      ['a division by zero', `SELECT c.id, c.name, 1::numeric / (c.id - 1) AS total FROM shop675.customers c`, '22012'],
      ['a value that no longer casts', `SELECT c.id, c.name, c.name::numeric AS total FROM shop675.customers c`, '22P02'],
    ])('%s: the full examination reads a sample, says the query fails on rows, and the next quick check-up keeps it', async (_what, sql, engineCode) => {
      await save(`${sql} WHERE c.name <> '${MARKER}'`);
      const before = await snapshot();
      const full = await examine('full');
      expect(full.queryLines()).toEqual(['query_dry_run_failed breaking customer_totals']);
      expect(full.find('query_dry_run_failed')[0].evidence).toEqual({ reason: 'fails_on_rows', engineCode, sampleRows: 1000 });
      expect(full.run.verdict).toBe('needs_treatment');
      // What stands on the dataset is explained by it, not tested and reported a second time
      expect(full.rows.filter((f) => f.severity === 'breaking' && !f.causedBy).map((f) => f.code)).toEqual(['query_dry_run_failed']);
      const quick = await examine('quick');
      expect(quick.find('query_dry_run_failed')[0]).toMatchObject({ fingerprint: full.find('query_dry_run_failed')[0].fingerprint, carriedFromRunId: full.id });
      expect(quick.run.verdict).toBe('needs_treatment');
      expect(await snapshot()).toBe(before);
      await expectNoLeak();
    });

    it('a sound query has its rows read by the full examination, and none of them is kept', async () => {
      const full = await examine('full');
      expect(full.queryLines()).toEqual([]);
      expect(full.rows.filter((f) => f.severity === 'breaking' || f.severity === 'degraded')).toEqual([]);
      await expectNoLeak();
    });

    it('a null in the primary key is found by the full examination', async () => {
      await warehouse('INSERT INTO shop675.order_lines VALUES (9002, 999, 1, 5)');
      await save(`SELECT c.id, c.name, SUM(l.amount) AS total FROM shop675.order_lines l LEFT JOIN shop675.customers c ON c.id = l.customer_id WHERE coalesce(c.name, '') <> '${MARKER}' GROUP BY c.id, c.name`);
      const full = await examine('full');
      expect(full.find('query_key_not_unique')[0]).toMatchObject({ severity: 'degraded', evidence: { reason: 'key_has_nulls' } });
      expect(full.run.verdict).not.toBe('healthy');
      await expectNoLeak();
    });

    it('a relationship over the query dataset that stops joining is reported', async () => {
      await save(`SELECT c.id + 100000 AS id, c.name, 1::numeric AS total FROM shop675.customers c WHERE c.name <> '${MARKER}'`);
      const full = await examine('full');
      expect(full.find('relationship_proof_failed').map((f) => f.subject.key)).toEqual(['totals_to_customers']);
      expect(full.run.verdict).not.toBe('healthy');
    });
  });

  describe('access and connection', () => {
    const READER = `od675_reader_${process.pid}`;
    async function asReader() {
      const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
      await warehouse(
        `DROP ROLE IF EXISTS ${READER}`,
        `CREATE ROLE ${READER} LOGIN PASSWORD 'reader-pw'`,
        `GRANT USAGE ON SCHEMA shop675 TO ${READER}`,
        `GRANT SELECT ON ALL TABLES IN SCHEMA shop675 TO ${READER}`,
      );
      await prisma.dataConnection.update({ where: { id: connectionId }, data: { username: READER, encryptedCredential: encrypt('reader-pw', getEncryptionKey()) } });
    }
    afterEach(async () => {
      const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
      await prisma.dataConnection.update({ where: { id: connectionId }, data: { username: pgSettings.user, port: pgSettings.port, encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()) } });
      await warehouse('DROP SCHEMA IF EXISTS shop675 CASCADE', `DROP ROLE IF EXISTS ${READER}`);
    });

    it.each([
      ['SELECT on the table', `REVOKE SELECT ON shop675.order_lines FROM ${`od675_reader_${process.pid}`}`],
      ['USAGE on the schema', `REVOKE USAGE ON SCHEMA shop675 FROM ${`od675_reader_${process.pid}`}`],
    ])('the login loses %s: never "removed", never healthy', async (_what, revoke) => {
      await asReader();
      expect((await examine('quick')).run.verdict).toBe('healthy');
      await warehouse(revoke);
      const run = await examine('quick');
      expect(run.find('query_table_removed')).toEqual([]);
      expect(run.find('table_removed')).toEqual([]);
      expect(run.queryLines()).toEqual(['query_dry_run_inconclusive inconclusive customer_totals']);
      expect(run.find('query_dry_run_inconclusive')[0].evidence.reason).toBe('permission_denied');
      expect(run.run.verdict).toBe('needs_attention');
      await expectNoLeak();
    });

    it.each([
      ['the server is not there', { port: 1 }],
      ['the login no longer exists', { username: 'od675_nobody' }],
    ])('%s: inconclusive, nothing called removed or failing', async (_what, change) => {
      await prisma.dataConnection.update({ where: { id: connectionId }, data: change });
      for (const tier of ['quick', 'full'] as const) {
        const run = await examine(tier);
        expect(run.rows.filter((f) => f.severity === 'breaking')).toEqual([]);
        expect(run.find('query_dry_run_inconclusive')).toHaveLength(1);
        expect(run.run.verdict).toBe('needs_attention');
      }
      await expectNoLeak();
    });
  });

  describe('a query that writes, and what a check-up may change', () => {
    it.each([
      `SELECT c.id, c.name, 1 AS total FROM shop675.customers c) x; DROP TABLE shop675.customers CASCADE; --`,
      `WITH d AS (DELETE FROM shop675.customers RETURNING *) SELECT id, name, 1 AS total FROM d`,
      `SELECT c.id, c.name, shop675.touch_audit()::numeric AS total, set_config('transaction_read_only', 'off', true) AS s FROM shop675.customers c`,
      `SELECT c.id, c.name, nextval('shop675.audit_log_id_seq')::numeric AS total FROM shop675.customers c`,
      `SELECT c.id, c.name, 1 AS total FROM shop675.customers c FOR UPDATE`,
    ])('%s: nothing is written by a quick or a full check-up', async (sql) => {
      await save(`${sql} -- ${MARKER}`);
      const before = { tables: await tables(), customers: (await client.query('SELECT count(*)::int AS n FROM shop675.customers')).rows[0].n };
      const sequence = async () => (await client.query('SELECT last_value, is_called FROM shop675.audit_log_id_seq')).rows[0];
      const seq = await sequence();
      await examine('quick');
      const full = await examine('full');
      expect(full.run.verdict).not.toBe('healthy');
      expect({ tables: await tables(), customers: (await client.query('SELECT count(*)::int AS n FROM shop675.customers')).rows[0].n }).toEqual(before);
      expect(await auditRows()).toBe(0);
      expect(await sequence()).toEqual(seq);
      await expectNoLeak();
    });

    it('a check-up of a broken model changes no model, element, ontology or verified query', async () => {
      await prisma.dataAgentVerifiedQuery.create({
        data: { ontologyId, question: 'how much', sql: 'SELECT sum(nope) FROM customer_totals', status: 'active', createdByUserId: adminId },
      });
      await warehouse('DROP TABLE shop675.order_lines');
      const before = await snapshot();
      const quick = await examine('quick');
      const full = await examine('full');
      expect(await snapshot()).toBe(before);
      expect(quick.run.verdict).toBe('needs_treatment');
      // The verified query over the broken dataset is named under the finding, not run and not passed
      const [removed] = full.find('query_table_removed');
      expect(removed.affects.verifiedQueries).toHaveLength(1);
      expect(full.find('verified_query_dry_run_failed')).toEqual([]);
    });

    it('a broken verified query over a sound query dataset is found by the full examination, never read as healthy', async () => {
      // Dry-run with the query of the dataset in front (#674): the warehouse refuses the column the verified query names
      const { id } = await prisma.dataAgentVerifiedQuery.create({
        data: { ontologyId, question: 'how much', sql: 'SELECT sum(nope) FROM customer_totals', status: 'active', createdByUserId: adminId },
      });
      expect((await examine('quick')).run.verdict).not.toBe('healthy');
      const full = await examine('full');
      expect(full.run.verdict).toBe('needs_treatment');
      expect(full.find('verified_query_dry_run_inconclusive')).toEqual([]);
      const [failed] = full.find('verified_query_dry_run_failed');
      expect(failed).toMatchObject({ severity: 'breaking', causedBy: null, subject: { kind: 'verified_query', key: id } });
      // The author's own mistake, not the dataset's: the engine's code and nothing of its message
      expect(failed.evidence).toEqual({ reason: 'query_failed', engineCode: '42703' });
    });
  });

  describe('an acknowledged finding', () => {
    it('acknowledging a removed table does not hide a second table of the query that goes later', async () => {
      await warehouse('CREATE TABLE shop675.rates (id integer PRIMARY KEY)', 'INSERT INTO shop675.rates SELECT generate_series(1, 60)');
      await save(`SELECT c.id, c.name, 1::numeric AS total FROM shop675.customers c JOIN shop675.order_lines l ON l.id = c.id JOIN shop675.rates r ON r.id = c.id WHERE c.name <> '${MARKER}'`);
      expect((await examine('quick')).run.verdict).toBe('healthy');

      await warehouse('DROP TABLE shop675.rates');
      const first = await examine('quick');
      expect(first.run.verdict).toBe('needs_treatment');
      for (const f of first.rows.filter((row) => row.severity === 'breaking')) {
        await http().put(`/api/ontologies/${ontologyId}/doctor/acknowledgements/${f.fingerprint}`).set('Authorization', `Bearer ${admin}`).send({ days: 30 }).expect(200);
      }
      expect((await data(`/runs/${first.id}`)).verdict).toBe('healthy');

      await warehouse('DROP TABLE shop675.order_lines');
      const later = await examine('quick');
      expect(later.find('query_table_removed')[0].evidence.tables).toEqual(['shop675.order_lines', 'shop675.rates']);
      expect(later.run.verdict).toBe('needs_treatment');
    });
  });

  describe('a query that hangs', () => {
    let locker: Client;
    beforeEach(async () => {
      locker = await openClient(DB);
      await locker.query('BEGIN');
      await locker.query('LOCK TABLE shop675.order_lines IN ACCESS EXCLUSIVE MODE');
    });
    afterEach(async () => {
      await locker.query('ROLLBACK').catch(() => undefined);
      await locker.end();
    });

    it('is inconclusive after its own limit, and the check-up completes', async () => {
      const run = await examine('quick');
      expect(run.queryLines()).toEqual(['query_dry_run_inconclusive inconclusive customer_totals']);
      expect(run.find('query_dry_run_inconclusive')[0].evidence.reason).toBe('timeout');
      expect(run.run.verdict).toBe('needs_attention');
    });

    it('with the shortest allowed run limit (30 s), one hanging query does not fail the whole check-up', async () => {
      const settings = (timeoutSeconds: number) =>
        http().patch('/api/system-settings').set('Authorization', `Bearer ${admin}`).send({ ontologyDoctor: { quick: { timeoutSeconds } } }).expect(200);
      await settings(30);
      try {
        const res = await http().post(`/api/ontologies/${ontologyId}/doctor/runs`).set('Authorization', `Bearer ${admin}`).send({ tier: 'quick' });
        const id: string = res.body.data.runId;
        await runs.waitForIdle(id);
        const run = await data(`/runs/${id}`);
        expect([run.status, run.errorCode]).toEqual(['completed', null]);
      } finally {
        await settings(120);
      }
    });
  });
});
