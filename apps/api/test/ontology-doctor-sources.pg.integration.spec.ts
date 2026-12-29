/**
 * #648 (epic #635): an ontology over a semantic model with two connections,
 * through the real application over HTTP on a real PostgreSQL. Two warehouse
 * databases, each read by a login of its own.
 *
 * - A verified query runs on the connection its tables are in: the 422 codes,
 *   what `sourceKey` is stored, validate, and what a rebuild does.
 * - A check-up names the connection of a finding, keeps checking the other one
 *   when one is down, and its export carries the source keys.
 * - No host, SQL or data value reaches a log, an audit row or a finding.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1. The connection comes from the
 * AUTH_E2E_PG_* variables; the user needs CREATEDB and CREATEROLE. Neo4j is
 * not needed (the graph writer is a spy). SMC_SOURCES_DB names the database of
 * the application; the second warehouse is `<name>_ops`.
 */
import { ConsoleLogger, Logger } from '@nestjs/common';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import request from 'supertest';
import {
  bootRealApp,
  createFreshDatabase,
  dropDatabase,
  migrateDatabase,
  openClient,
  pgSettings,
  seedDatabase,
  useEnvironment,
  type RealApp,
} from './helpers/auth-pg.helper';
import { fakeGraphFence } from './helpers/graph-fence';

const describeDoctorPg = process.env.ONTOLOGY_DOCTOR_IT === '1' ? describe : describe.skip;

const DB = process.env.SMC_SOURCES_DB || `od_648_sources_${process.pid}`;
const OPS_DB = `${DB}_ops`;
const SHOP_ROLE = `od648_shop_${process.pid}`;
const OPS_ROLE = `od648_ops_${process.pid}`;
const PASSWORD = randomBytes(16).toString('hex');
/** A value of the warehouse, a word of a statement and a host: none may be written down. */
const VALUE = 'Lucía Hernández';
const SQL_MARK = 'od648_sqlmark';
const HOST = 'od648-unreachable-host.invalid';

const expression = (text: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: text }] });
const vendor = (knecta: object) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta }) }];
const field = (name: string, dataType: string) => ({ name, expression: expression(name), custom_extensions: vendor({ data_type: dataType }) });
const dataset = (name: string, source: string, sourceKey: string, fields: object[], primaryKey: string) => ({
  name,
  source,
  primary_key: [primaryKey],
  fields,
  custom_extensions: vendor({ source_key: sourceKey }),
});

const MODEL = {
  semantic_model: [
    {
      name: 'commercial',
      datasets: [
        dataset('orders', `${DB}.sales.orders`, 'shop', [field('order_id', 'integer'), field('account_code', 'text'), field('amount', 'numeric')], 'order_id'),
        dataset('shop_notes', `${DB}.common.notes`, 'shop', [field('note_id', 'integer')], 'note_id'),
        dataset('accounts', `${OPS_DB}.crm.accounts`, 'ops', [field('account_code', 'text'), field('owner_name', 'text')], 'account_code'),
        dataset('ops_notes', `${OPS_DB}.common.notes`, 'ops', [field('note_id', 'integer')], 'note_id'),
      ],
      relationships: [{ name: 'orders_to_accounts', from: 'orders', from_columns: ['account_code'], to: 'accounts', to_columns: ['account_code'] }],
      metrics: [
        { name: 'order_total', expression: expression('SUM(orders.amount)') },
        { name: 'amount_per_account', expression: expression('SUM(orders.amount) / COUNT(accounts.account_code)') },
      ],
    },
  ],
};

const ON_SHOP = `SELECT count(*) AS ${SQL_MARK} FROM sales.orders`;
const ON_EITHER = `SELECT count(*) AS ${SQL_MARK} FROM common.notes`;
const ACROSS = `SELECT count(*) AS ${SQL_MARK} FROM sales.orders o JOIN crm.accounts a ON a.account_code = o.account_code`;

describeDoctorPg('An ontology over two connections on PostgreSQL (#648)', () => {
  jest.setTimeout(400_000);

  let a: RealApp;
  let prisma: any;
  let runs: any;
  let admin: string;
  let adminId: string;
  /** Has `ontologies:read` and `ontologies:write`, not `connections:read`. */
  let noConnections: string;
  let ontologyId: string;
  let opsConnectionId: string;
  const graph = {
    fence: fakeGraphFence(),
    deleteGraph: jest.fn().mockResolvedValue(undefined),
    loadGraph: jest.fn().mockResolvedValue({ nodeCount: 4, relationshipCount: 1 }),
    embedGraph: jest.fn().mockResolvedValue({ total: 0, stored: 0, failed: 0, noProvider: false, errorCode: null }),
    getGraph: jest.fn(),
  };

  async function sql(database: string, ...statements: string[]): Promise<void> {
    const client = await openClient(database);
    try {
      for (const statement of statements) await client.query(statement);
    } finally {
      await client.end();
    }
  }

  const dropRoles = () => sql('postgres', `DROP ROLE IF EXISTS ${SHOP_ROLE}`, `DROP ROLE IF EXISTS ${OPS_ROLE}`);

  async function resetWarehouses(): Promise<void> {
    const notes = (role: string) => [
      'DROP SCHEMA IF EXISTS common CASCADE',
      'CREATE SCHEMA common',
      'CREATE TABLE common.notes (note_id integer)',
      `GRANT USAGE ON SCHEMA common TO ${role}`,
      `GRANT SELECT ON common.notes TO ${role}`,
    ];
    await sql(
      DB,
      'DROP SCHEMA IF EXISTS sales CASCADE',
      'CREATE SCHEMA sales',
      'CREATE TABLE sales.orders (order_id integer, account_code text, amount numeric)',
      `INSERT INTO sales.orders SELECT n, 'S-' || n, n FROM generate_series(1, 60) n`,
      `GRANT USAGE ON SCHEMA sales TO ${SHOP_ROLE}`,
      `GRANT SELECT ON sales.orders TO ${SHOP_ROLE}`,
      ...notes(SHOP_ROLE),
    );
    await sql(
      OPS_DB,
      'DROP SCHEMA IF EXISTS crm CASCADE',
      'CREATE SCHEMA crm',
      'CREATE TABLE crm.accounts (account_code text, owner_name text)',
      // No key of `orders` is here: the join between the two connections is empty
      `INSERT INTO crm.accounts SELECT 'O-' || n, '${VALUE}' FROM generate_series(1, 60) n`,
      `GRANT USAGE ON SCHEMA crm TO ${OPS_ROLE}`,
      `GRANT SELECT ON crm.accounts TO ${OPS_ROLE}`,
      ...notes(OPS_ROLE),
    );
  }

  const http = () => request(a.app.getHttpServer());
  const auth = (r: request.Test, token = admin) => r.set('Authorization', `Bearer ${token}`);

  // ─── Verified queries ───────────────────────────────────────────────────────

  const queries = () => `/api/ontologies/${ontologyId}/verified-queries`;
  const create = (body: object) => auth(http().post(queries())).send({ question: 'How many?', ...body });
  const patch = (id: string, body: object) => auth(http().patch(`${queries()}/${id}`)).send(body);
  const validate = (id: string, body?: object) => auth(http().post(`${queries()}/${id}/validate`)).send(body);
  const row = (id: string) => prisma.dataAgentVerifiedQuery.findUniqueOrThrow({ where: { id } });
  const stored = (data: { sql: string; sourceKey?: string; status?: string }) =>
    prisma.dataAgentVerifiedQuery.create({
      data: { ontologyId, question: 'How many?', embedding: [1, 0, 0], createdByUserId: adminId, status: 'active', ...data },
    });

  function refused(res: request.Response, code: string, sourceKeys: string[]) {
    expect({ status: res.status, code: res.body.code, details: res.body.details }).toEqual({ status: 422, code, details: { sourceKeys } });
  }

  // ─── Check-ups ──────────────────────────────────────────────────────────────

  async function get(path: string, token = admin) {
    const res = await auth(http().get(`/api/ontologies/${ontologyId}/doctor/${path}`), token);
    expect(res.status).toBe(200);
    return res.body.data;
  }

  async function checkUp(tier: 'quick' | 'full' = 'quick') {
    // A rebuild starts a check-up of its own: one runs at a time
    for (const { id } of await prisma.ontologyDoctorRun.findMany({ where: { ontologyId, status: { in: ['queued', 'running'] } } })) {
      await runs.waitForIdle(id);
    }
    const res = await auth(http().post(`/api/ontologies/${ontologyId}/doctor/runs`)).send({ tier });
    expect(res.status).toBe(202);
    const { runId } = res.body.data;
    await runs.waitForIdle(runId);
    const run = await get(`runs/${runId}`);
    expect(run).toMatchObject({ status: 'completed', errorCode: null });
    return { runId: runId as string, run };
  }

  const findingsOf = async (runId: string, token = admin): Promise<any[]> => (await get(`runs/${runId}/findings?pageSize=100`, token)).items;

  async function exported(runId: string, format: 'json' | 'md') {
    const res = await auth(http().get(`/api/ontologies/${ontologyId}/doctor/runs/${runId}/export?format=${format}`));
    expect(res.status).toBe(200);
    return res.text;
  }

  beforeAll(async () => {
    await createFreshDatabase(DB);
    await createFreshDatabase(OPS_DB);
    await dropRoles();
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {});
    for (const role of [SHOP_ROLE, OPS_ROLE]) await sql('postgres', `CREATE ROLE ${role} LOGIN PASSWORD '${PASSWORD}'`);
    await resetWarehouses();

    const { NeoOntologyService } = require('../src/ontologies/neo-ontology.service');
    const { EmbeddingService } = require('../src/embedding/embedding.service');
    a = await bootRealApp({
      providers: [
        { provide: NeoOntologyService, useValue: graph },
        { provide: EmbeddingService, useValue: { getProvider: () => ({ generateEmbedding: async () => [1, 0, 0] }) } },
      ],
    });
    Logger.overrideLogger(new ConsoleLogger());

    const { PrismaService } = require('../src/prisma/prisma.service');
    const { DoctorRunService } = require('../src/ontologies/doctor/doctor-run.service');
    const { AuthService } = require('../src/auth/auth.service');
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
    prisma = a.module.get(PrismaService);
    runs = a.module.get(DoctorRunService);
    const authService = a.module.get(AuthService);

    await prisma.role.create({
      data: {
        name: 'od648_no_connections',
        rolePermissions: {
          create: (await prisma.permission.findMany({ where: { name: { in: ['ontologies:read', 'ontologies:write'] } } })).map(
            (p: { id: string }) => ({ permissionId: p.id }),
          ),
        },
      },
    });
    const userWith = async (email: string, role: string) => {
      const { id } = await prisma.role.findUnique({ where: { name: role } });
      const user = await prisma.user.create({
        data: { email, userRoles: { create: { roleId: id } } },
        include: { userRoles: { include: { role: true } } },
      });
      return { id: user.id as string, token: (await authService.generateTokens(user)).accessToken as string };
    };
    const owner = await userWith('owner@example.com', 'admin');
    admin = owner.token;
    adminId = owner.id;
    noConnections = (await userWith('other@example.com', 'od648_no_connections')).token;

    const connection = (name: string, databaseName: string, username: string) =>
      prisma.dataConnection.create({
        data: {
          name,
          dbType: 'postgresql',
          host: pgSettings.host,
          port: pgSettings.port,
          databaseName,
          username,
          encryptedCredential: encrypt(PASSWORD, getEncryptionKey()),
          createdByUserId: adminId,
        },
      });
    const shop = await connection('Shop', DB, SHOP_ROLE);
    const ops = await connection('Operations', OPS_DB, OPS_ROLE);
    opsConnectionId = ops.id;
    const model = await prisma.semanticModel.create({
      data: {
        name: 'm',
        connectionId: shop.id,
        databaseName: DB,
        sources: {
          create: [
            { key: 'shop', connectionId: shop.id, databaseName: DB, position: 0 },
            { key: 'ops', connectionId: ops.id, databaseName: OPS_DB, position: 1 },
          ],
        },
        status: 'ready',
        model: MODEL,
        createdByUserId: adminId,
      },
    });
    ontologyId = (
      await prisma.ontology.create({
        data: { name: 'o', semanticModelId: model.id, status: 'ready', sourceModelHash: hashSemanticModel(MODEL), createdByUserId: adminId, grants: { create: { subject: 'everyone', level: 'use' } } },
      })
    ).id;
  });

  beforeEach(async () => {
    await resetWarehouses();
    await prisma.dataAgentVerifiedQuery.deleteMany();
    await prisma.dataConnection.update({ where: { id: opsConnectionId }, data: { host: pgSettings.host } });
  });

  afterAll(async () => {
    await a?.close();
    await dropDatabase(OPS_DB);
    await dropDatabase(DB);
    await dropRoles();
  });

  describe('verified queries', () => {
    it.each(['active', 'disabled'])('refuses to create a %s query across connections', async (status) => {
      refused(await create({ sql: ACROSS, status }), 'VERIFIED_QUERY_CROSS_SOURCE', ['shop', 'ops']);
      refused(await create({ sql: ACROSS, status, sourceKey: 'shop' }), 'VERIFIED_QUERY_CROSS_SOURCE', ['shop', 'ops']);
      expect(await prisma.dataAgentVerifiedQuery.count()).toBe(0);
    });

    it('refuses on create what it cannot place, and a key that does not fit or is not in the model', async () => {
      refused(await create({ sql: ON_EITHER }), 'VERIFIED_QUERY_SOURCE_AMBIGUOUS', ['shop', 'ops']);
      refused(await create({ sql: ON_EITHER, sourceKey: 'gone' }), 'VERIFIED_QUERY_SOURCE_INVALID', ['shop', 'ops']);
      refused(await create({ sql: ON_SHOP, sourceKey: 'ops' }), 'VERIFIED_QUERY_SOURCE_INVALID', ['shop']);
      expect(await prisma.dataAgentVerifiedQuery.count()).toBe(0);
    });

    it('stores a sourceKey only when the SQL does not tell, and runs on that connection', async () => {
      const told = await create({ sql: ON_SHOP, sourceKey: 'shop' });
      expect(told.status).toBe(201);
      expect(told.body.data.sourceKey).toBeNull();

      const untold = await create({ sql: ON_EITHER, sourceKey: 'ops' });
      expect(untold.status).toBe(201);
      expect(untold.body.data.sourceKey).toBe('ops');

      // The ops login alone reads crm.accounts, so passing shows where it ran
      const onOps = await create({ sql: `SELECT count(*) AS ${SQL_MARK} FROM crm.accounts` });
      expect(onOps.status).toBe(201);
      expect(onOps.body.data.sourceKey).toBeNull();
    });

    it('refuses on update, and leaves the query as it was', async () => {
      const { id } = (await create({ sql: ON_EITHER, sourceKey: 'ops' })).body.data;
      const before = await row(id);

      refused(await patch(id, { sql: ACROSS }), 'VERIFIED_QUERY_CROSS_SOURCE', ['shop', 'ops']);
      // The stored key was given for the stored SQL: it does not speak for another one
      refused(await patch(id, { sql: `${ON_EITHER} WHERE note_id > 0` }), 'VERIFIED_QUERY_SOURCE_AMBIGUOUS', ['shop', 'ops']);
      refused(await patch(id, { sourceKey: 'gone' }), 'VERIFIED_QUERY_SOURCE_INVALID', ['shop', 'ops']);
      refused(await patch(id, { sourceKey: null }), 'VERIFIED_QUERY_SOURCE_AMBIGUOUS', ['shop', 'ops']);
      expect(await row(id)).toEqual(before);
    });

    it('clears a stored sourceKey with null, and drops it when the new SQL tells', async () => {
      const first = await stored({ sql: ON_SHOP, sourceKey: 'shop' });
      const cleared = await patch(first.id, { sourceKey: null });
      expect(cleared.status).toBe(200);
      expect(cleared.body.data.sourceKey).toBeNull();

      const second = await stored({ sql: ON_EITHER, sourceKey: 'ops' });
      const changed = await patch(second.id, { sql: ON_SHOP });
      expect(changed.status).toBe(200);
      expect(changed.body.data.sourceKey).toBeNull();
    });

    it.each([
      ['whose stored key left the model', { sql: ON_SHOP, sourceKey: 'gone' }, 'VERIFIED_QUERY_SOURCE_INVALID', ['shop', 'ops']],
      ['across connections', { sql: ACROSS }, 'VERIFIED_QUERY_CROSS_SOURCE', ['shop', 'ops']],
    ])('on validate disables a query %s, and audits the code', async (_name, data, code, keys) => {
      const { id } = await stored(data);
      refused(await validate(id), code, keys);

      expect(await row(id)).toMatchObject({ status: 'disabled' });
      const audits = await prisma.auditEvent.findMany({ where: { targetId: id } });
      expect(audits.map((e: any) => e.meta.reason)).toEqual([code]);
      expect(JSON.stringify(audits)).not.toContain(SQL_MARK);
    });

    it('on validate stores nothing when the connection cannot be told or the request names a wrong one', async () => {
      const { id } = await stored({ sql: ON_EITHER });
      const before = await row(id);

      refused(await validate(id), 'VERIFIED_QUERY_SOURCE_AMBIGUOUS', ['shop', 'ops']);
      refused(await validate(id, { sourceKey: 'gone' }), 'VERIFIED_QUERY_SOURCE_INVALID', ['shop', 'ops']);
      expect(await row(id)).toEqual(before);

      const res = await validate(id, { sourceKey: 'ops' });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ validation: { ok: true }, item: { status: 'active', sourceKey: 'ops' } });
    });

    it('a rebuild leaves active and lists what it cannot place, and gives the graph both sources', async () => {
      const good = await stored({ sql: ON_SHOP });
      const keyed = await stored({ sql: ON_EITHER, sourceKey: 'ops' });
      const untold = await stored({ sql: ON_EITHER });
      const gone = await stored({ sql: ON_SHOP, sourceKey: 'gone' });
      const across = await stored({ sql: ACROSS });

      // The rebuild runs in the background (#696); its audit row is written last
      const res = await auth(http().post(`/api/ontologies/${ontologyId}/rebuild`));
      expect(res.status).toBe(202);
      const rebuilt = () =>
        prisma.auditEvent.findFirst({ where: { action: 'ontology.rebuilt', targetId: ontologyId }, orderBy: { createdAt: 'desc' } });
      for (let i = 0; i < 600 && !(await rebuilt()); i++) await new Promise((done) => setTimeout(done, 100));

      const built = await auth(http().get(`/api/ontologies/${ontologyId}`));
      expect(built.body.data.status).toBe('ready');
      const report = built.body.data.build.report.verifiedQueries;
      expect(report.notChecked).toEqual([untold.id]);
      expect(report.checked).toBe(4);
      expect([...report.disabled].sort()).toEqual([gone.id, across.id].sort());
      for (const q of [good, keyed, untold]) expect((await row(q.id)).status).toBe('active');
      expect((await row(untold.id)).lastValidatedAt).toBeNull();

      const [, , { sources }] = graph.loadGraph.mock.calls.at(-1)!;
      expect(sources.map((s: any) => s.key)).toEqual(['shop', 'ops']);
      const audit = await rebuilt();
      expect(audit.meta.verifiedQueriesNotChecked).toEqual([untold.id]);
      expect(JSON.stringify(audit)).not.toContain(SQL_MARK);
    });
  });

  describe('check-ups', () => {
    it('names the role of the connection each grant statement is for', async () => {
      await sql(DB, `REVOKE SELECT ON sales.orders FROM ${SHOP_ROLE}`);
      await sql(OPS_DB, `REVOKE SELECT ON crm.accounts FROM ${OPS_ROLE}`);
      const { runId } = await checkUp();

      const grants = async (token: string) =>
        Object.fromEntries(
          (await findingsOf(runId, token))
            .filter((f) => f.treatment.action === 'grant_read_access')
            .map((f) => [f.evidence.sourceKey, f.treatment.params.statement as string]),
        );
      const mine = await grants(admin);
      expect(Object.keys(mine).sort()).toEqual(['ops', 'shop']);
      expect(mine.shop).toContain(SHOP_ROLE);
      expect(mine.shop).not.toContain(OPS_ROLE);
      expect(mine.ops).toContain(OPS_ROLE);
      expect(mine.ops).not.toContain(SHOP_ROLE);

      const restricted = await grants(noConnections);
      expect(restricted.shop).toContain('<role>');
      expect(restricted.ops).toContain('<role>');
      expect(JSON.stringify(restricted)).not.toMatch(/od648_(shop|ops)_/);

      for (const format of ['json', 'md'] as const) expect(await exported(runId, format)).not.toMatch(/od648_(shop|ops)_/);
      expect(JSON.stringify(await prisma.ontologyDoctorFinding.findMany({ where: { runId } }))).not.toMatch(/od648_(shop|ops)_/);
    });

    it('keeps checking one connection while the other is down, and is not healthy', async () => {
      await sql(DB, 'ALTER TABLE sales.orders DROP COLUMN amount');
      await prisma.dataConnection.update({ where: { id: opsConnectionId }, data: { host: HOST } });
      const { runId, run } = await checkUp();

      const findings = await findingsOf(runId);
      expect(findings).toContainEqual(
        expect.objectContaining({ code: 'connection_unavailable', severity: 'inconclusive', evidence: expect.objectContaining({ sourceKey: 'ops' }) }),
      );
      expect(findings).toContainEqual(
        expect.objectContaining({ code: 'column_removed', severity: 'breaking', evidence: expect.objectContaining({ sourceKey: 'shop' }) }),
      );
      expect(run.verdict).toBe('needs_treatment');
      expect(findings.filter((f) => f.code === 'table_removed')).toEqual([]);

      const rows = await prisma.ontologyDoctorFinding.findMany({ where: { runId } });
      expect(JSON.stringify([rows, findings]) + (await exported(runId, 'json')) + (await exported(runId, 'md'))).not.toContain(HOST);
    });

    it('with one connection down and nothing else wrong needs attention', async () => {
      await prisma.dataConnection.update({ where: { id: opsConnectionId }, data: { host: HOST } });
      const { run } = await checkUp();
      expect(run.verdict).toBe('needs_attention');
    });

    it('exports sourceKey and sourceKeys of a full examination as the schema has them', async () => {
      await stored({ sql: ACROSS });
      const { runId } = await checkUp('full');
      const report = JSON.parse(await exported(runId, 'json'));

      const schema = JSON.parse(readFileSync(resolve(__dirname, '../../../docs/specs/schemas/doctor-report-v1.schema.json'), 'utf8'));
      const ajv = new Ajv2020({ allErrors: true, strict: false });
      addFormats(ajv);
      const check = ajv.compile(schema);
      expect({ valid: check(report), errors: check.errors }).toEqual({ valid: true, errors: null });

      const byCode = (code: string) => report.findings.filter((f: any) => f.code === code).map((f: any) => f.evidence);
      expect(byCode('relationship_proof_failed')).toContainEqual(expect.objectContaining({ reason: 'join_empty', sourceKeys: ['shop', 'ops'] }));
      expect(byCode('metric_dry_run_inconclusive')).toContainEqual({ reason: 'cross_source_metric', sourceKeys: ['shop', 'ops'] });
      expect(byCode('verified_query_dry_run_inconclusive')).toContainEqual({
        reason: 'verified_query_cross_source',
        sourceKeys: ['shop', 'ops'],
      });
      // The metric on one connection ran there
      expect(report.findings.filter((f: any) => f.subject.key === 'order_total')).toEqual([]);

      const rows = await prisma.ontologyDoctorFinding.findMany({ where: { runId } });
      const written = JSON.stringify([rows, report]) + (await exported(runId, 'md'));
      expect(written).not.toContain(SQL_MARK);
      expect(written).not.toContain(VALUE);
    });
  });

  it('keeps every host, statement and value out of the audit rows and the log', async () => {
    const audits = await prisma.auditEvent.findMany();
    expect(audits.length).toBeGreaterThan(0);
    const written = JSON.stringify(audits) + a.output.text;
    expect(a.output.text).toContain('completed: verdict=');
    expect(written).not.toContain(SQL_MARK);
    expect(written).not.toContain(VALUE);
    expect(written).not.toContain(HOST);
  });
});
