/**
 * The view definitions a run learns from (#1347), read from a real PostgreSQL:
 * views and materialized views with every name qualified, a view the login may
 * not read, the limit, and only the schemas asked for.
 *
 * Opt-in like the other component checks (SEMANTIC_CHECKS_IT_DATABASE; the
 * user needs CREATEROLE). It makes its own schema and login and drops them.
 */
import { randomBytes } from 'crypto';
import { Client } from 'pg';
import { PostgreSQLDriver } from '../../src/connections/drivers/postgresql.driver';
import { database, describeIfDb } from './hard-schema.harness';

const SCHEMA = 'sce1347_views';
const ROLE = 'sce1347_view_reader';
const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

describeIfDb('PostgreSQLDriver.listViewDefinitions (#1347)', () => {
  const password = randomBytes(24).toString('hex');
  const params = { host: pg.host, port: pg.port, username: ROLE, password, databaseName: database, useSsl: false };
  const driver = new PostgreSQLDriver();
  let client: Client;

  const drop = async () => {
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA}, ${SCHEMA}_other CASCADE`);
    await client.query(`DROP ROLE IF EXISTS ${ROLE}`);
  };

  beforeAll(async () => {
    client = new Client({ ...pg, database });
    await client.connect();
    await drop();
    await client.query(`CREATE ROLE ${ROLE} LOGIN PASSWORD '${password}'`);
    await client.query(`
      CREATE SCHEMA ${SCHEMA};
      CREATE SCHEMA ${SCHEMA}_other;
      CREATE TABLE ${SCHEMA}.orders (id int, amount numeric);
      CREATE VIEW ${SCHEMA}.a_view AS SELECT id FROM ${SCHEMA}.orders WHERE amount > 1;
      CREATE MATERIALIZED VIEW ${SCHEMA}.b_totals AS SELECT sum(amount) AS total FROM ${SCHEMA}.orders;
      CREATE VIEW ${SCHEMA}."Z Odd" AS SELECT amount FROM ${SCHEMA}.orders;
      CREATE VIEW ${SCHEMA}.closed AS SELECT id FROM ${SCHEMA}.orders;
      CREATE VIEW ${SCHEMA}_other.elsewhere AS SELECT 1 AS one;
      GRANT USAGE ON SCHEMA ${SCHEMA}, ${SCHEMA}_other TO ${ROLE};
      GRANT SELECT ON ALL TABLES IN SCHEMA ${SCHEMA}, ${SCHEMA}_other TO ${ROLE};
      REVOKE SELECT ON ${SCHEMA}.closed FROM ${ROLE};
      ALTER ROLE ${ROLE} SET search_path = ${SCHEMA};
    `);
  });

  afterAll(async () => {
    await drop();
    await client.end();
  });

  it('gives each readable view with its schema named, and counts the closed one', async () => {
    const found = await driver.listViewDefinitions(params, database!, [SCHEMA], 2000);

    expect(found).toMatchObject({ unreadable: 1, leftOut: 0 });
    expect(found.views!.map((v) => [v.schema, v.name])).toEqual([[SCHEMA, 'Z Odd'], [SCHEMA, 'a_view'], [SCHEMA, 'b_totals']]);
    // Qualified also though the login's search path holds the schema
    for (const v of found.views!) expect(v.definition).toContain(`${SCHEMA}.orders`);
  });

  it('reads at most the limit and says how many were left out', async () => {
    const found = await driver.listViewDefinitions(params, database!, [SCHEMA], 2);

    expect(found.views!.map((v) => v.name)).toEqual(['Z Odd', 'a_view']);
    expect(found).toMatchObject({ unreadable: 1, leftOut: 1 });
  });

  it('has nothing for a login without the schema', async () => {
    await client.query(`REVOKE USAGE ON SCHEMA ${SCHEMA} FROM ${ROLE}`);
    try {
      await expect(driver.listViewDefinitions(params, database!, [SCHEMA], 2000)).resolves.toEqual({ views: [], unreadable: 4, leftOut: 0 });
    } finally {
      await client.query(`GRANT USAGE ON SCHEMA ${SCHEMA} TO ${ROLE}`);
    }
  });
});
