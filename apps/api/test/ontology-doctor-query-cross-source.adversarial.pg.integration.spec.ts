/**
 * #676 adversarial: the Ontology Doctor over a dataset whose query reads two
 * connections, when a source misbehaves. Same setup as
 * `ontology-doctor-query-cross-source.pg.integration.spec.ts`.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1 (see ./helpers/doctor-pg.helper).
 */
import request from 'supertest';
import type { Client } from 'pg';
import { bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { createFreshDatabase, describeDoctorPg, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';

const DB = `od_676_adv_${process.pid}`;
const CRM = `${DB}_crm`;
const S = 's676';
/** In the stored queries and in a row of each warehouse: neither may reach a finding, log, audit row or response. */
const MARKER = 'zzmarker_676_query';
const VALUE = 'zzvalue_676_Lucia';

const QUERY = `SELECT o.order_id, o.customer_id, o.total, c.segment
  FROM shop.${S}.orders o
  JOIN crm.${S}.customers c ON c.customer_id = o.customer_id
  WHERE c.segment <> '${MARKER}'`;
const NOTES_QUERY = `SELECT a.id, b.body FROM shop.${S}.notes a JOIN crm.${S}.notes b ON b.id = a.id WHERE b.body <> '${MARKER}'`;

const SHOP = [
  `DROP SCHEMA IF EXISTS ${S} CASCADE`,
  `CREATE SCHEMA ${S}`,
  `CREATE TABLE ${S}.orders (order_id integer PRIMARY KEY, customer_id integer NOT NULL, total numeric NOT NULL, status text NOT NULL)`,
  `INSERT INTO ${S}.orders SELECT g, 1003 + 7 * (g % 40), g * 1.5, CASE WHEN g % 2 = 0 THEN 'open' ELSE 'closed' END FROM generate_series(1, 80) g`,
  `CREATE TABLE ${S}.notes (id integer PRIMARY KEY, body text NOT NULL)`,
  `INSERT INTO ${S}.notes SELECT g, 'note ' || g FROM generate_series(1, 20) g`,
];
const CRM_TABLES = [
  `DROP SCHEMA IF EXISTS ${S} CASCADE`,
  `CREATE SCHEMA ${S}`,
  `CREATE TABLE ${S}.customers (customer_id integer PRIMARY KEY, name text NOT NULL, segment text NOT NULL)`,
  `INSERT INTO ${S}.customers SELECT 996 + 7 * g, CASE WHEN g = 1 THEN '${VALUE}' ELSE 'customer ' || g END, CASE WHEN g % 2 = 0 THEN 'retail' ELSE 'wholesale' END FROM generate_series(1, 40) g`,
  `CREATE TABLE ${S}.notes (id integer PRIMARY KEY, body text NOT NULL)`,
  `INSERT INTO ${S}.notes SELECT g, 'body ' || g FROM generate_series(1, 20) g`,
];

describeDoctorPg('#676 adversarial: the Ontology Doctor over two connections', () => {
  jest.setTimeout(240_000);

  let real: RealApp;
  let shop: Client;
  let crm: Client;
  let prisma: any;
  let runs: any;
  let admin: string;
  let adminId: string;
  let shopConnection: string;
  let crmConnection: string;
  let ontologyId: string;
  let modelId: string;
  const responses: string[] = [];

  const http = () => request(real.app.getHttpServer());
  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${admin}`);
  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name]);
  const seen = (res: request.Response) => {
    responses.push(res.text ?? JSON.stringify(res.body));
    return res;
  };
  const get = async (path: string) => seen(await auth(http().get(`/api${path}`)));
  const send = async (method: 'post' | 'put' | 'patch', path: string, body: unknown, ifMatch?: number) => {
    const r = auth(http()[method](`/api${path}`)).send(body as object);
    return seen(await (ifMatch === undefined ? r : r.set('If-Match', String(ifMatch))));
  };
  const model = async () => prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } });
  const version = async (): Promise<number> => (await model()).modelVersion;
  const datasetOf = async (name: string) => (await model()).model.semantic_model[0].datasets.find((d: any) => d.name === name);
  const sm = (path = '') => `/semantic-models/${modelId}${path}`;

  const field = (name: string, dataType: string) => {
    const { setKnectaValues } = require('../src/semantic-models/agent/osi/knecta-extensions');
    const f: any = { name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } };
    setKnectaValues(f, { data_type: dataType });
    return f;
  };

  /** The model with its table datasets only; the two query datasets are added through the route, once. */
  function tablesOnly() {
    const { setSourceKey } = require('../src/semantic-models/sources/dataset-source');
    const orders: any = { name: 'orders', source: `${DB}.${S}.orders`, primary_key: ['order_id'], fields: [field('order_id', 'integer'), field('customer_id', 'integer'), field('total', 'numeric'), field('status', 'text')] };
    setSourceKey(orders, 'shop');
    const customers: any = { name: 'customers', source: `${CRM}.${S}.customers`, primary_key: ['customer_id'], fields: [field('customer_id', 'integer'), field('name', 'text'), field('segment', 'text')] };
    setSourceKey(customers, 'crm');
    return { version: '0.1.1', semantic_model: [{ name: 'shop', datasets: [orders, customers], relationships: [] as any[], metrics: [] as any[] }] };
  }
  /** As stored by `POST elements/from-query` for both datasets, with a relationship and a metric over one of them. */
  let stored: any;
  const document = () => JSON.parse(JSON.stringify(stored));

  async function createModel(doc: unknown) {
    const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
    await prisma.ontology.deleteMany();
    await prisma.semanticModel.deleteMany();
    modelId = (
      await prisma.semanticModel.create({
        data: {
          name: 'shop',
          connectionId: shopConnection,
          databaseName: DB,
          sources: {
            create: [
              { key: 'shop', connectionId: shopConnection, databaseName: DB, position: 0 },
              { key: 'crm', connectionId: crmConnection, databaseName: CRM, position: 1 },
            ],
          },
          status: 'ready',
          model: doc as object,
          createdByUserId: adminId,
        },
      })
    ).id;
    ontologyId = (
      await prisma.ontology.create({ data: { name: 'shop', semanticModelId: modelId, status: 'ready', sourceModelHash: hashSemanticModel(doc), createdByUserId: adminId } })
    ).id;
  }

  async function examine(tier: 'quick' | 'full') {
    const res = await send('post', `/ontologies/${ontologyId}/doctor/runs`, { tier });
    expect([res.status, res.body.data?.status]).toEqual([202, 'queued']);
    const id: string = res.body.data.runId;
    await runs.waitForIdle(id);
    const run = (await get(`/ontologies/${ontologyId}/doctor/runs/${id}`)).body.data;
    expect([run.status, run.errorCode, run.tier]).toEqual(['completed', null, tier]);
    const rows: any[] = await prisma.ontologyDoctorFinding.findMany({ where: { runId: id }, orderBy: { fingerprint: 'asc' } });
    const exported = await get(`/ontologies/${ontologyId}/doctor/runs/${id}/export?format=json`);
    expect(exported.status).toBe(200);
    const markdown = await get(`/ontologies/${ontologyId}/doctor/runs/${id}/export?format=md`);
    expect(markdown.status).toBe(200);
    return {
      id,
      run,
      rows,
      exported: JSON.parse(exported.text),
      markdown: markdown.text as string,
      find: (code: string) => rows.filter((f) => f.code === code),
      lines: () => rows.map((f) => `${f.code} ${f.severity} ${f.subject.key}${f.causedBy ? ' (folded)' : ''}`).sort(),
    };
  }

  /** Nothing of a query or of a row in what was stored, served, audited or logged. */
  async function expectNoLeak() {
    const stored = JSON.stringify([await prisma.ontologyDoctorFinding.findMany(), await prisma.ontologyDoctorRun.findMany(), await prisma.auditEvent.findMany()]);
    for (const [where, text] of Object.entries({ stored, logged: real.output.text })) {
      for (const secret of [MARKER, VALUE]) expect({ where, secret, found: text.includes(secret) }).toEqual({ where, secret, found: false });
      expect({ where, sql: text.match(/SELECT o\.order_id|JOIN crm\.|does not exist|zzquestion_676/)?.[0] }).toEqual({ where, sql: undefined });
    }
  }

  beforeAll(async () => {
    await createFreshDatabase(DB);
    await createFreshDatabase(CRM);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {});
    shop = await openClient(DB);
    crm = await openClient(CRM);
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
    const connection = async (name: string, databaseName: string): Promise<string> =>
      (
        await prisma.dataConnection.create({
          data: {
            name,
            dbType: 'postgresql',
            host: pgSettings.host,
            port: pgSettings.port,
            databaseName,
            username: pgSettings.user,
            encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()),
            createdByUserId: adminId,
          },
        })
      ).id;
    shopConnection = await connection('shop', DB);
    crmConnection = await connection('crm', CRM);

    // The two query datasets, as a person adds them: tested, then stored with the columns of the result
    for (const statement of SHOP) await shop.query(statement);
    for (const statement of CRM_TABLES) await crm.query(statement);
    await createModel(tablesOnly());
    const joined = await send('post', sm('/elements/from-query'), { sql: QUERY, name: 'order_customers', sourceKeys: ['shop', 'crm'], primaryKey: ['order_id'] }, await version());
    expect([joined.status, joined.body.data?.check?.status]).toEqual([201, 'passed']);
    const notes = await send('post', sm('/elements/from-query'), { sql: NOTES_QUERY, name: 'notes_both', sourceKeys: ['shop', 'crm'], primaryKey: ['id'] }, await version());
    expect([notes.status, notes.body.data?.check?.status]).toEqual([201, 'passed']);
    stored = (await model()).model;
    stored.semantic_model[0].relationships = [{ name: 'joined_to_customers', from: 'order_customers', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] }];
    stored.semantic_model[0].metrics = [{ name: 'Joined total', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(order_customers.total) / COUNT(DISTINCT order_customers.customer_id)' }] } }];
  });

  beforeEach(async () => {
    for (const statement of SHOP) await shop.query(statement);
    for (const statement of CRM_TABLES) await crm.query(statement);
    await createModel(document());
    await prisma.auditEvent.deleteMany();
    responses.length = 0;
    await provider('../src/ontologies/doctor/doctor.controller', 'DoctorController').exportLimiter.reset();
  });

  afterEach(async () => {
    await runs.onModuleDestroy();
    // Nothing served holds a query or a row either, but for the routes that return the model itself
    for (const secret of [VALUE]) expect(responses.join('\n').includes(secret)).toBe(false);
  });

  afterAll(async () => {
    await real?.close();
    await shop?.end();
    await crm?.end();
    await dropDatabase(CRM);
    await dropDatabase(DB);
  });

  const open = (rows: any[]) => rows.filter((f) => f.code !== 'new_table' && !f.causedBy);
  const about = (rows: any[], name = 'order_customers') => rows.filter((f) => f.subject.key === name).map((f) => [f.code, f.severity, f.evidence?.reason, f.evidence?.sourceKey]);

  it('a column the query needs is removed from one connection: breaking, on the dataset', async () => {
    await crm.query(`ALTER TABLE ${S}.customers RENAME COLUMN segment TO tier`);
    const run = await examine('quick');
    // The finding names the connection whose table lost the column (it was `undefined` before the fix of #676)
    expect(about(run.rows)).toContainEqual(['query_dry_run_failed', 'breaking', 'query_column_missing', 'crm']);
    await expectNoLeak();
  });

  it('a type changes on one connection: reported on the column', async () => {
    await shop.query(`ALTER TABLE ${S}.orders ALTER COLUMN total TYPE text USING total::text`);
    const run = await examine('quick');
    expect(run.find('query_column_type_changed').map((f) => [f.subject.key, f.evidence.liveType])).toEqual([[expect.stringContaining('total'), expect.any(String)]]);
    expect(run.run.verdict).toBe('needs_treatment');
  });

  it('a lost grant on one connection is a permission problem (inconclusive), not a breaking query', async () => {
    const role = `od676_ro_${process.pid}`;
    const password = 'reader-pw';
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    const before = await prisma.dataConnection.findUniqueOrThrow({ where: { id: crmConnection } });
    await crm.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
    try {
      await crm.query(`GRANT USAGE ON SCHEMA ${S} TO ${role}`);
      await crm.query(`GRANT SELECT ON ${S}.notes TO ${role}`);
      // The role's own password: a server that asks for one refuses the owner's, and the connection would not open
      await prisma.dataConnection.update({ where: { id: crmConnection }, data: { username: role, encryptedCredential: encrypt(password, getEncryptionKey()) } });
      const run = await examine('quick');
      expect(run.find('query_table_removed')).toEqual([]);
      expect(run.run.verdict).not.toBe('healthy');
      expect(open(run.rows).filter((f) => f.subject.key === 'order_customers' && f.severity === 'breaking')).toEqual([]);
      expect(run.rows.filter((f) => f.subject.key === 'order_customers').map((f) => f.evidence.reason)).toContain('permission_denied');
    } finally {
      await prisma.dataConnection.update({ where: { id: crmConnection }, data: { username: before.username, encryptedCredential: before.encryptedCredential } });
      await crm.query(`DROP OWNED BY ${role}`);
      await crm.query(`DROP ROLE ${role}`);
    }
  });

  it('a table that is locked on one connection: the check-up still completes, inconclusive, and leaves no session behind', async () => {
    const holder = await openClient(CRM);
    try {
      await holder.query('BEGIN');
      await holder.query(`LOCK TABLE ${S}.customers IN ACCESS EXCLUSIVE MODE`);
      const run = await examine('quick');
      expect(run.run.verdict).toBe('needs_attention');
      expect(about(run.rows)).toEqual([['query_dry_run_inconclusive', 'inconclusive', 'timeout', 'crm']]);
      const busy = await shop.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND state <> 'idle' AND pid <> pg_backend_pid() AND query LIKE '%customers%' AND query NOT LIKE '%LOCK TABLE%' AND query NOT LIKE '%pg_stat_activity%'", [CRM]);
      expect(busy.rows[0].n).toBe(0);
      await expectNoLeak();
    } finally {
      await holder.query('ROLLBACK');
      await holder.end();
    }
  });

  it('a table over the row cap: every proof says input_too_large and none passes or fails', async () => {
    await shop.query(`INSERT INTO ${S}.orders SELECT g, 1003, 1, 'open' FROM generate_series(1000, 11000) g`);
    const verified = await prisma.dataAgentVerifiedQuery.create({
      data: { ontologyId, question: 'zzquestion_676', sql: 'SELECT segment, SUM(total) AS total FROM order_customers GROUP BY segment', status: 'active', createdByUserId: adminId },
    });
    const run = await examine('full');
    const lines = run.rows.filter((f) => f.code !== 'new_table').map((f) => [f.code, f.severity, f.subject.key, f.evidence?.reason]);
    expect(lines.filter((l) => l[1] === 'breaking' || l[1] === 'degraded')).toEqual([]);
    // The verified query's dry run reads no row, so the cap says nothing about it
    expect(lines.filter((l) => l[2] === verified.id)).toEqual([]);
    for (const name of ['order_customers', 'joined_to_customers', 'Joined total']) {
      expect(lines).toContainEqual([expect.any(String), 'inconclusive', name, 'input_too_large']);
    }
    expect(run.run.verdict).toBe('needs_attention');
    await expectNoLeak();
  });

  it('one breakage acknowledged, then the other connection breaks: that one is new and not covered', async () => {
    await shop.query(`ALTER TABLE ${S}.notes RENAME TO notes_old`);
    const first = await examine('quick');
    const onShop = first.find('query_table_removed').find((f) => f.subject.key === 'notes_both');
    const ack = await send('put', `/ontologies/${ontologyId}/doctor/acknowledgements/${onShop.fingerprint}`, { days: 7 });
    expect(ack.status).toBeLessThan(300);
    await crm.query(`ALTER TABLE ${S}.notes RENAME TO notes_old`);
    const second = await examine('quick');
    const both = second.find('query_table_removed').find((f) => f.subject.key === 'notes_both');
    expect(both.fingerprint).not.toBe(onShop.fingerprint);
    const listed = (await get(`/ontologies/${ontologyId}/doctor/runs/${second.id}/findings?pageSize=100`)).body.data;
    expect((listed.items ?? listed.findings).find((f: any) => f.fingerprint === both.fingerprint)).toMatchObject({ isNew: true, acknowledged: null });
    expect(second.run.verdict).toBe('needs_treatment');
  });
});
