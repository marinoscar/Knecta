/**
 * #674, adversarial: the statement wrapping over a query dataset on a real
 * PostgreSQL. Next to the fixture stand decoy tables in `public` with the names
 * of the datasets, so that a statement that reaches the warehouse without the
 * dataset's query in front does not fail: it silently reads the wrong table.
 *
 * Opt-in like `dataset-query-data-agent.pg`: DATASET_QUERY_IT_DATABASE names a
 * throwaway database (this spec creates a schema and tables in `public` there).
 *   DATASET_QUERY_IT_DATABASE=qds674 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
 *     npx jest --config ./test/jest.config.js dataset-query-data-agent.pg-adversarial
 */
import { randomBytes, randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { validateReadOnly } from '../src/connections/drivers/read-only-sql';
import { runValidatedQuery } from '../src/data-agent/agent/utils/validated-query';
import { QueryDatasets } from '../src/semantic-models/sources/dataset-statement';
import { withQueryDatasets } from '../src/semantic-models/sources/dataset-statement-discovery';

const database = process.env.DATASET_QUERY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

const S = 'qds674_adv';
const CONNECTION = randomUUID();
const DECOYS = ['active_customers', '"ACTIVE_CUSTOMERS"', 'cust', 'cust_all', '"order"', '"my set"', 'qds674_raw_public'];

const SETUP = `
  DROP SCHEMA IF EXISTS ${S} CASCADE;
  CREATE SCHEMA ${S};
  CREATE TABLE ${S}.customers_raw (customer_id int PRIMARY KEY, name text, deleted boolean);
  INSERT INTO ${S}.customers_raw VALUES (1, 'Ana', false), (2, 'Luis', false), (3, 'Gone', true);
  ${DECOYS.map((d) => `DROP TABLE IF EXISTS public.${d}; CREATE TABLE public.${d} (customer_id int, name text); INSERT INTO public.${d} VALUES (99, 'DECOY');`).join('\n  ')}
`;

const RAW = `${S}.customers_raw`;
const ACTIVE = `SELECT c.customer_id, c.name FROM ${RAW} c WHERE NOT c.deleted`;

const modelOf = (datasets: Array<[string, string]>) => ({
  semantic_model: [{ name: 'shop', datasets: datasets.map(([name, source]) => ({ name, source, fields: [{ name: 'customer_id' }, { name: 'name' }] })) }],
});

async function admin(text: string): Promise<any[]> {
  const client = new Client({ ...pg, database });
  await client.connect();
  try {
    return (await client.query(text)).rows;
  } finally {
    await client.end();
  }
}

describeIfDb('Wrapping a statement over a query dataset on PostgreSQL (adversarial, #674)', () => {
  jest.setTimeout(120_000);
  const sources = [{ key: 'shop', connectionId: CONNECTION, connectionName: 'it', dbType: 'postgresql', databaseName: database! }];

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    await admin(SETUP);
  });
  afterAll(async () => {
    await admin(`DROP SCHEMA IF EXISTS ${S} CASCADE; ${DECOYS.map((d) => `DROP TABLE IF EXISTS public.${d};`).join(' ')}`);
  });
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  function service() {
    const inner = new DiscoveryService({
      dataConnection: {
        findUnique: async () => ({
          id: CONNECTION,
          name: 'it',
          dbType: 'postgresql',
          host: pg.host,
          port: pg.port,
          databaseName: database,
          username: pg.user,
          encryptedCredential: encrypt(pg.password, getEncryptionKey()),
          useSsl: false,
          options: null,
          updatedAt: new Date(),
        }),
      },
    } as any);
    const sent: string[] = [];
    const execute = inner.executeQuery.bind(inner);
    jest.spyOn(inner, 'executeQuery').mockImplementation(async (...args: Parameters<DiscoveryService['executeQuery']>) => {
      sent.push(args[1]);
      return execute(...args);
    });
    return { inner, sent };
  }

  async function run(sql: string, datasets: Array<[string, string]> = [['active_customers', ACTIVE]]) {
    const { inner, sent } = service();
    const discovery = withQueryDatasets(inner, new QueryDatasets(modelOf(datasets), sources));
    const outcome = await runValidatedQuery({ discoveryService: discovery, connectionId: CONNECTION, databaseName: database!, sql, repair: async () => null });
    return { outcome, sent };
  }

  /** The names in the result, sorted: 'DECOY' among them means a real table of the dataset's name was read. */
  const namesOf = (outcome: Awaited<ReturnType<typeof run>>['outcome']): string[] => {
    if (!outcome.ok) throw new Error(`did not run: ${outcome.error}`);
    const at = outcome.result.columns.indexOf('name');
    return outcome.result.rows.map((r) => String((r as unknown[])[at])).sort();
  };

  describe('statements that are wrapped read the dataset, never the table of its name', () => {
    it.each([
      ['plain', 'SELECT name FROM active_customers'],
      ['upper case', 'SELECT name FROM ACTIVE_CUSTOMERS'],
      ['quoted', 'SELECT name FROM "active_customers"'],
      ['alias equal to the dataset name', 'SELECT active_customers.name FROM active_customers AS active_customers'],
      ['own WITH', 'WITH mine AS (SELECT name FROM active_customers) SELECT name FROM mine'],
      ['own WITH in lower case', 'with mine as (select name from active_customers) select name from mine'],
      ['own WITH after a comment', '-- hello\n/* there */ WITH mine AS (SELECT name FROM active_customers) SELECT name FROM mine'],
      ['comment right after WITH', 'WITH/**/mine AS (SELECT name FROM active_customers) SELECT name FROM mine'],
      [
        'WITH RECURSIVE',
        'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2) SELECT name FROM active_customers JOIN n ON n.i = customer_id',
      ],
      ['trailing line comment', 'SELECT name FROM active_customers -- the end'],
      ['trailing semicolon', 'SELECT name FROM active_customers;'],
      ['trailing semicolon then comment', 'SELECT name FROM active_customers; -- the end'],
      ['subquery', 'SELECT name FROM (SELECT name FROM active_customers) x'],
      ['lateral', 'SELECT l.name FROM (SELECT 1) one, LATERAL (SELECT name FROM active_customers) l'],
      ['bracketed set operation', '(SELECT name FROM active_customers) INTERSECT (SELECT name FROM active_customers)'],
    ])('%s', async (_case, sql) => {
      const { outcome, sent } = await run(sql);
      expect(namesOf(outcome)).toEqual(['Ana', 'Luis']);
      // One statement, accepted by the validator
      expect(sent).toHaveLength(1);
      expect(() => validateReadOnly(sent[0], { dialect: 'postgresql' })).not.toThrow();
    });

    it('a name only inside a string literal or a comment prepends nothing', async () => {
      const sql = `SELECT 'active_customers' AS name /* FROM active_customers */ -- active_customers`;
      const { outcome, sent } = await run(sql);
      expect(namesOf(outcome)).toEqual(['active_customers']);
      expect(sent).toEqual([sql]);
    });

    it('FROM (<dataset>) alone is a PostgreSQL syntax error: nothing is read', async () => {
      const { outcome } = await run('SELECT name FROM (active_customers)');
      expect(outcome.ok).toBe(false);
    });

    it('two statements are not run', async () => {
      const { outcome, sent } = await run('SELECT name FROM active_customers; DELETE FROM ' + RAW);
      expect(outcome.ok).toBe(false);
      expect(sent).toEqual([]);
      expect(await admin(`SELECT count(*)::int AS n FROM ${RAW}`)).toEqual([{ n: 3 }]);
    });

    it('datasets whose names are prefixes of each other each read their own query', async () => {
      const two: Array<[string, string]> = [
        ['cust', `SELECT customer_id, name FROM ${RAW} WHERE customer_id = 1`],
        ['cust_all', `SELECT customer_id, name FROM ${RAW}`],
      ];
      const one = await run('SELECT name FROM cust', two);
      expect(namesOf(one.outcome)).toEqual(['Ana']);
      expect(one.sent[0]).not.toContain('cust_all');
      expect(namesOf((await run('SELECT name FROM cust_all', two)).outcome)).toEqual(['Ana', 'Gone', 'Luis']);
      expect(namesOf((await run('SELECT a.name FROM cust_all a JOIN cust c ON c.customer_id = a.customer_id', two)).outcome)).toEqual(['Ana']);
    });

    it('a CTE inside the query of one dataset, named like another dataset, stays inside that query', async () => {
      const two: Array<[string, string]> = [
        ['cust', `WITH cust_all AS (SELECT customer_id, name FROM ${RAW} WHERE customer_id = 2) SELECT customer_id, name FROM cust_all`],
        ['cust_all', `SELECT customer_id, name FROM ${RAW}`],
      ];
      const sql = 'SELECT name FROM cust UNION ALL SELECT name FROM cust_all';
      expect(namesOf((await run(sql, two)).outcome)).toEqual(['Ana', 'Gone', 'Luis', 'Luis']);
    });

    it.each([
      ['a reserved word', 'order', 'SELECT name FROM "order"'],
      ['a space', 'my set', 'SELECT name FROM "my set"'],
      ['upper case, written bare', 'Active_Customers', 'SELECT name FROM Active_Customers'],
    ])('a dataset name with %s', async (_case, dataset, sql) => {
      expect(namesOf((await run(sql, [[dataset, ACTIVE]])).outcome)).toEqual(['Ana', 'Luis']);
    });
  });

  // A statement that names the dataset may run with its query, be refused or fail. It must not read the table of that name.
  describe('DEFECT: statements sent without the query of the dataset read the real table of its name', () => {
    const readsNoDecoy = async (sql: string) => {
      const { outcome, sent } = await run(sql);
      const rows = outcome.ok ? namesOf(outcome) : [];
      expect({ sent, rows }).toEqual({ sent: expect.anything(), rows: expect.not.arrayContaining(['DECOY']) });
    };

    it('DEFECT: FROM ONLY <dataset>', async () => {
      await readsNoDecoy('SELECT name FROM ONLY active_customers');
    });

    it('DEFECT: a bracketed join, FROM (<dataset> CROSS JOIN …)', async () => {
      await readsNoDecoy('SELECT name FROM (active_customers CROSS JOIN (SELECT 1 AS one) o)');
    });

    it('DEFECT: a statement no grammar reads, with an apostrophe in a comment before the name', async () => {
      await readsNoDecoy("SELECT name /* can't */ FROM active_customers * WHERE name <> 'x'");
    });

    it('DEFECT: the name quoted in another letter case than the CTE folds to', async () => {
      await readsNoDecoy('SELECT name FROM "ACTIVE_CUSTOMERS"');
    });
  });

  describe('a database error after wrapping', () => {
    /** The dataset's query after its source drifted: it names a column the table does not have. */
    const DRIFTED = `SELECT c.customer_id, c.name FROM ${RAW} c WHERE c.hidden_score_674 > 0`;
    /** A literal the engine rejects while it plans: its error message quotes it. */
    const LITERAL = `SELECT c.customer_id, c.name FROM ${RAW} c WHERE c.customer_id <> 'literal_secret_674'`;

    it.each([
      ['a column of the query that was removed', DRIFTED, 'hidden_score_674'],
      ['a literal of the query', LITERAL, 'literal_secret_674'],
    ])('DEFECT: quotes %s to the repair prompt and to the caller', async (_case, query, secret) => {
      const { inner } = service();
      const discovery = withQueryDatasets(inner, new QueryDatasets(modelOf([['active_customers', query]]), sources));
      const repair = jest.fn(async (_sql: string, _error: string) => null);
      const toolErrors: string[] = [];
      const outcome = await runValidatedQuery({
        discoveryService: discovery,
        connectionId: CONNECTION,
        databaseName: database!,
        sql: 'SELECT name FROM active_customers',
        repair,
        onValidationError: (error) => void toolErrors.push(error),
      });
      expect(outcome.ok).toBe(false);
      // What the model is given to repair, what the `tool_error` event carries and what the step stores
      expect(JSON.stringify(repair.mock.calls)).not.toContain(secret);
      expect(JSON.stringify(toolErrors)).not.toContain(secret);
      expect(outcome.ok ? '' : outcome.error).not.toContain(secret);
    });
  });
});
