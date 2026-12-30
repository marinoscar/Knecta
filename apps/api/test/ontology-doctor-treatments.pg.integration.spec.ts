/**
 * OD.7 (#575, epic #565): the treatments of a check-up, through the real
 * application over HTTP on a real PostgreSQL, read by a login that only reads.
 *
 * - A renamed column is answered with `remap_field`.
 * - A revoked table or column grant is answered with a statement that restores
 *   the access when a person runs it, also for names that need quoting.
 * - The connection's user name appears in a statement only for a caller with
 *   `connections:read`, and in no stored row, audit row or log.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1. The connection comes from the
 * AUTH_E2E_PG_* variables; the user needs CREATEDB and CREATEROLE. Neo4j is
 * not needed.
 */
import { ConsoleLogger, Logger } from '@nestjs/common';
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

const describeDoctorPg = process.env.ONTOLOGY_DOCTOR_IT === '1' ? describe : describe.skip;

const DB = `od_575_treatments_${process.pid}`;
/** The part of the login's name that survives any escaping: it must be found nowhere. */
const MARK = `od575_lector_${process.pid}`;
const ROLE = `${MARK} "Q"`;
const QUOTED_ROLE = `"${MARK} ""Q"""`;
const PASSWORD = 'od-575-reader';
const VALUE = 'Lucía Hernández';

const ORDERS = '"Sales Ops"."Order Lines"';
const ORDERS_SOURCE = `${DB}.Sales Ops.Order Lines`;

const expression = (text: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: text }] });
const field = (name: string, dataType: string, column = name) => ({
  name,
  expression: expression(column),
  custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { data_type: dataType } }) }],
});

const MODEL = {
  semantic_model: [
    {
      name: 'commercial',
      datasets: [
        {
          name: 'customers',
          source: `${DB}.crm.customers`,
          primary_key: ['customer_id'],
          fields: [field('customer_id', 'integer'), field('region_code', 'text')],
        },
        {
          name: 'order_lines',
          source: ORDERS_SOURCE,
          primary_key: ['order_id'],
          // `Total` needs quoting for its capital, `user` because it is a reserved word
          fields: [
            field('order_id', 'integer'),
            field('customer_id', 'integer'),
            field('total', 'numeric', '"Total"'),
            field('user', 'text', '"user"'),
          ],
        },
      ],
      relationships: [
        { name: 'lines_to_customers', from: 'order_lines', from_columns: ['customer_id'], to: 'customers', to_columns: ['customer_id'] },
        { name: 'lines_to_regions', from: 'order_lines', from_columns: ['user'], to: 'customers', to_columns: ['region_code'] },
      ],
      metrics: [{ name: 'region_count', expression: expression('COUNT(DISTINCT customers.region_code)') }],
    },
  ],
};

interface Finding {
  id: string;
  code: string;
  subject: { kind: string; key: string };
  foldedCount: number;
  treatment: { action: string; params: Record<string, string | string[]>; alternatives: { action: string; params: Record<string, unknown> }[] };
}

describeDoctorPg("The Doctor's treatments over HTTP on PostgreSQL (OD.7, #575)", () => {
  jest.setTimeout(400_000);

  let a: RealApp;
  let prisma: any;
  let runs: any;
  let admin: string;
  /** Has `ontologies:read` and `ontologies:write`, not `connections:read`. */
  let noConnections: string;
  let ontologyId: string;
  /** Every response body given to the caller without `connections:read`. */
  const restrictedBodies: string[] = [];

  async function sql(database: string, ...statements: string[]): Promise<void> {
    const client = await openClient(database);
    try {
      for (const statement of statements) await client.query(statement);
    } finally {
      await client.end();
    }
  }

  /** As the login the connection uses. */
  async function readAsLogin(query: string): Promise<number> {
    const { Client } = require('pg');
    const client = new Client({ host: pgSettings.host, port: pgSettings.port, database: DB, user: ROLE, password: PASSWORD });
    await client.connect();
    try {
      return (await client.query(query)).rowCount;
    } finally {
      await client.end();
    }
  }

  const dropRole = () => sql('postgres', `DROP ROLE IF EXISTS ${QUOTED_ROLE}`);

  async function resetWarehouse(): Promise<void> {
    await sql(
      DB,
      'DROP SCHEMA IF EXISTS crm CASCADE',
      'DROP SCHEMA IF EXISTS "Sales Ops" CASCADE',
      'CREATE SCHEMA crm',
      'CREATE SCHEMA "Sales Ops"',
      'CREATE TABLE crm.customers (customer_id integer, region_code text)',
      `CREATE TABLE ${ORDERS} (order_id integer, customer_id integer, "Total" numeric, "user" text)`,
      `INSERT INTO ${ORDERS} VALUES (1, 1, 10, '${VALUE}')`,
      `GRANT USAGE ON SCHEMA crm, "Sales Ops" TO ${QUOTED_ROLE}`,
      `GRANT SELECT ON crm.customers, ${ORDERS} TO ${QUOTED_ROLE}`,
    );
  }

  const http = () => request(a.app.getHttpServer());

  async function get(path: string, token: string) {
    const res = await http().get(`/api/ontologies/${ontologyId}/doctor/${path}`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    if (token === noConnections) restrictedBodies.push(res.text);
    return res.body.data;
  }

  /** Runs a quick check-up to its end and returns its id. */
  async function checkUp(): Promise<string> {
    const res = await http().post(`/api/ontologies/${ontologyId}/doctor/runs`).set('Authorization', `Bearer ${noConnections}`).send({});
    expect(res.status).toBe(202);
    restrictedBodies.push(res.text);
    const { runId } = res.body.data;
    await runs.waitForIdle(runId);
    expect(await get(`runs/${runId}`, noConnections)).toMatchObject({ status: 'completed', errorCode: null });
    return runId;
  }

  const findingsOf = async (runId: string, token = admin): Promise<Finding[]> => (await get(`runs/${runId}/findings?pageSize=100`, token)).items;
  const warehouseFindings = async (runId: string) =>
    (await get(`runs/${runId}/findings?layer=warehouse&pageSize=100`, admin)).items as Finding[];
  const storedFindings = (runId: string): Promise<any[]> => prisma.ontologyDoctorFinding.findMany({ where: { runId } });

  beforeAll(async () => {
    await createFreshDatabase(DB);
    await dropRole();
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {});
    await sql('postgres', `CREATE ROLE ${QUOTED_ROLE} LOGIN PASSWORD '${PASSWORD}'`);
    await resetWarehouse();

    a = await bootRealApp();
    // The testing module drops `log` and `warn`; with them on, the output shows what the API writes
    Logger.overrideLogger(new ConsoleLogger());

    const { PrismaService } = require('../src/prisma/prisma.service');
    const { DoctorRunService } = require('../src/ontologies/doctor/doctor-run.service');
    const { AuthService } = require('../src/auth/auth.service');
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
    prisma = a.module.get(PrismaService);
    runs = a.module.get(DoctorRunService);
    const auth = a.module.get(AuthService);

    await prisma.role.create({
      data: {
        name: 'od575_no_connections',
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
        data: { email, displayName: 'Marta Jiménez', userRoles: { create: { roleId: id } } },
        include: { userRoles: { include: { role: true } } },
      });
      return { id: user.id as string, token: (await auth.generateTokens(user)).accessToken as string };
    };
    const owner = await userWith('marta@example.com', 'admin');
    admin = owner.token;
    noConnections = (await userWith('carlos@example.com', 'od575_no_connections')).token;

    const connection = await prisma.dataConnection.create({
      data: {
        name: 'c',
        dbType: 'postgresql',
        host: pgSettings.host,
        port: pgSettings.port,
        databaseName: DB,
        username: ROLE,
        encryptedCredential: encrypt(PASSWORD, getEncryptionKey()),
        createdByUserId: owner.id,
      },
    });
    const model = await prisma.semanticModel.create({
      data: { name: 'm', connectionId: connection.id, databaseName: DB, sources: { create: { key: 'main', connectionId: connection.id, databaseName: DB, position: 0 } }, status: 'ready', model: MODEL, createdByUserId: owner.id },
    });
    ontologyId = (
      await prisma.ontology.create({
        data: { name: 'o', semanticModelId: model.id, status: 'ready', sourceModelHash: hashSemanticModel(MODEL), createdByUserId: owner.id, grants: { create: { subject: 'everyone', level: 'edit' } } },
      })
    ).id;
    // A stored check that a removed column explains: its finding is folded
    await prisma.semanticModelElement.create({
      data: {
        semanticModelId: model.id,
        kind: 'relationship',
        key: 'lines_to_regions',
        checkStatus: 'failed',
        reasonCode: 'join_empty',
        inModel: true,
        origin: 'user',
      },
    });
  });

  beforeEach(resetWarehouse);

  afterAll(async () => {
    await a?.close();
    // The role can go once the database that holds its grants is gone
    await dropDatabase(DB);
    await dropRole();
  });

  it('finds nothing in an unchanged warehouse', async () => {
    const runId = await checkUp();
    expect(await warehouseFindings(runId)).toEqual([]);
  });

  it('answers a renamed column with remap_field and gives the folded finding none', async () => {
    await sql(DB, 'ALTER TABLE crm.customers RENAME COLUMN region_code TO sales_region');
    const runId = await checkUp();

    const [root, ...others] = await warehouseFindings(runId);
    expect(others).toEqual([]);
    expect(root).toMatchObject({ code: 'column_removed', subject: { key: 'customers.region_code' } });
    const params = { dataset: 'customers', field: 'region_code', dependents: expect.stringMatching(/^[1-9]\d*$/) };
    expect(root.treatment).toEqual({
      action: 'remap_field',
      params: { ...params, toColumn: 'sales_region' },
      alternatives: [{ action: 'remove_field', params }],
    });
    expect(root.foldedCount).toBeGreaterThan(0);

    const detail = await get(`runs/${runId}/findings/${root.id}`, noConnections);
    expect(detail.treatment).toEqual(root.treatment);
    expect(detail.folded.map((f: Finding) => f.code)).toContain('relationship_check_failed');
    for (const folded of detail.folded as Finding[]) {
      expect(folded.treatment).toEqual({ action: 'none', params: {}, alternatives: [] });
    }
    const rows = await storedFindings(runId);
    expect(rows.filter((r) => r.causedBy).map((r) => r.treatment.action)).toEqual(detail.folded.map(() => 'none'));
  });

  it('answers a revoked table with a statement that restores the access', async () => {
    await sql(DB, `REVOKE SELECT ON ${ORDERS} FROM ${QUOTED_ROLE}`, `REVOKE USAGE ON SCHEMA "Sales Ops" FROM ${QUOTED_ROLE}`);
    await expect(readAsLogin(`SELECT * FROM ${ORDERS}`)).rejects.toThrow(/permission denied/);
    const runId = await checkUp();

    const statementFor = (to: string) => `GRANT USAGE ON SCHEMA "Sales Ops" TO ${to};\nGRANT SELECT ON ${ORDERS} TO ${to};`;
    const treatmentFor = (to: string) => ({
      action: 'grant_read_access',
      params: { source: ORDERS_SOURCE, statement: statementFor(to) },
      alternatives: [],
    });

    for (const [token, to] of [
      [noConnections, '<role>'],
      [admin, QUOTED_ROLE],
    ]) {
      const listed = (await findingsOf(runId, token)).filter((f) => f.code === 'table_unreadable');
      expect(listed.map((f) => f.treatment)).toEqual([treatmentFor(to)]);
      expect((await get(`runs/${runId}/findings/${listed[0].id}`, token)).treatment).toEqual(treatmentFor(to));
    }
    const [row] = (await storedFindings(runId)).filter((r) => r.code === 'table_unreadable');
    expect(row.treatment).toEqual(treatmentFor('<role>'));

    // With the placeholder the statement does not run; with the role it restores the access
    await expect(sql(DB, statementFor('<role>'))).rejects.toThrow(/syntax error/);
    await sql(DB, statementFor(QUOTED_ROLE));
    expect(await readAsLogin(`SELECT * FROM ${ORDERS}`)).toBe(1);
    expect(await warehouseFindings(await checkUp())).toEqual([]);
  });

  it('answers hidden columns with a column grant that restores the access', async () => {
    await sql(
      DB,
      `REVOKE SELECT ON ${ORDERS} FROM ${QUOTED_ROLE}`,
      `GRANT SELECT (order_id, customer_id) ON ${ORDERS} TO ${QUOTED_ROLE}`,
    );
    await expect(readAsLogin(`SELECT "Total", "user" FROM ${ORDERS}`)).rejects.toThrow(/permission denied/);
    const runId = await checkUp();

    const [hidden, ...others] = await warehouseFindings(runId);
    expect(others).toEqual([]);
    expect(hidden.code).toBe('table_unreadable');
    expect(hidden.treatment.params.hiddenColumns).toEqual(['Total', 'user']);
    expect(hidden.treatment.params.statement).toBe(`GRANT SELECT ("Total", "user") ON ${ORDERS} TO ${QUOTED_ROLE};`);
    const [restricted] = (await findingsOf(runId, noConnections)).filter((f) => f.code === 'table_unreadable');
    expect(restricted.treatment.params.statement).toBe(`GRANT SELECT ("Total", "user") ON ${ORDERS} TO <role>;`);

    await sql(DB, hidden.treatment.params.statement as string);
    expect(await readAsLogin(`SELECT "Total", "user" FROM ${ORDERS}`)).toBe(1);
    expect(await warehouseFindings(await checkUp())).toEqual([]);
  });

  it('keeps the user name out of every stored row, audit row, log and restricted response', async () => {
    // What the tests above stored, read back table by table
    const client = await openClient(DB);
    const holding: string[] = [];
    try {
      const { rows: tables } = await client.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
      for (const { tablename } of tables) {
        const { rows } = await client.query(`SELECT count(*)::int AS n FROM "${tablename}" t WHERE strpos(t::text, $1) > 0`, [MARK]);
        if (rows[0].n > 0) holding.push(tablename);
      }
    } finally {
      await client.end();
    }
    // The connection itself is where the name is kept
    expect(holding).toEqual(['data_connections']);

    const findings = await prisma.ontologyDoctorFinding.findMany();
    const audits = await prisma.auditEvent.findMany({ where: { action: { startsWith: 'ontology.doctor' } } });
    expect(findings.some((f: any) => f.treatment.action === 'grant_read_access')).toBe(true);
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify([findings, audits])).not.toContain(VALUE);

    expect(a.output.text).toContain('completed: verdict=');
    expect(a.output.text).not.toContain(MARK);
    expect(a.output.text).not.toContain(VALUE);
    expect(restrictedBodies.length).toBeGreaterThan(0);
    expect(restrictedBodies.join('')).not.toContain(MARK);
  });
});
