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
import { buildDataAgentGraph } from '../src/data-agent/agent/graph';
import type { GroundedStep, JoinPlanArtifact, QuerySpec, RouterOutput, RouterQuery } from '../src/data-agent/agent/types';
import { DataAgentTracer } from '../src/data-agent/agent/utils/data-agent-tracer';
import { checkAllQueryJoins } from '../src/data-agent/agent/utils/join-check';
import { findInlinedQueryTables } from '../src/data-agent/agent/utils/simple-query-check';
import { runValidatedQuery } from '../src/data-agent/agent/utils/validated-query';
import { VerifiedQueriesService } from '../src/ontologies/verified-queries/verified-queries.service';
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
const DECOYS = ['active_customers', 'big_customers', '"ACTIVE_CUSTOMERS"', 'cust', 'cust_all', '"order"', '"my set"', 'qds674_raw_public'];

const SETUP = `
  DROP SCHEMA IF EXISTS ${S} CASCADE;
  CREATE SCHEMA ${S};
  CREATE TABLE ${S}.customers_raw (customer_id int PRIMARY KEY, name text, deleted boolean);
  INSERT INTO ${S}.customers_raw VALUES (1, 'Ana', false), (2, 'Luis', false), (3, 'Gone', true);
  CREATE TABLE ${S}.orders (order_id int PRIMARY KEY, customer_id int, amount int);
  INSERT INTO ${S}.orders VALUES (10, 1, 100), (11, 2, 80), (12, 99, 7);
  ${DECOYS.map((d) => `DROP TABLE IF EXISTS public.${d}; CREATE TABLE public.${d} (customer_id int, name text); INSERT INTO public.${d} VALUES (99, 'DECOY');`).join('\n  ')}
  ALTER TABLE public.big_customers RENAME COLUMN name TO state;
`;

const RAW = `${S}.customers_raw`;
const ACTIVE = `SELECT c.customer_id, c.name FROM ${RAW} c WHERE NOT c.deleted`;

/**
 * The two tables of the schema, as table datasets of every model here: a statement of a model with a query dataset
 * reads datasets only (`TABLE_NOT_A_DATASET`), and several statements below read these tables beside the dataset.
 */
const TABLES = (): Array<[string, string]> => [
  ['orders_rows', `${database}.${S}.orders`],
  ['customers_raw_rows', `${database}.${S}.customers_raw`],
];
const modelOf = (datasets: Array<[string, string]>) => ({
  semantic_model: [{ name: 'shop', datasets: [...datasets, ...TABLES()].map(([name, source]) => ({ name, source, fields: [{ name: 'customer_id' }, { name: 'name' }] })) }],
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
  describe('statements never read the real table of a dataset name', () => {
    const readsNoDecoy = async (sql: string) => {
      const { outcome, sent } = await run(sql);
      const rows = outcome.ok ? namesOf(outcome) : [];
      expect({ sent, rows }).toEqual({ sent: expect.anything(), rows: expect.not.arrayContaining(['DECOY']) });
    };

    it("DEFECT: an E'..' string with an escaped quote before the read", async () => {
      await readsNoDecoy("SELECT E'\\'' AS s, name FROM active_customers -- '");
    });

    it("DEFECT: two E'..' strings that hold an apostrophe around a subquery over the dataset", async () => {
      // Both ids of the dataset are in customers_raw; the table of its name holds only 99, so reading it gives no row
      const { outcome, sent } = await run(
        `SELECT name FROM ${RAW} WHERE name <> E'O\\'B' AND customer_id IN (SELECT customer_id FROM active_customers) AND name <> E'D\\'A'`,
      );
      expect({ sent, rows: outcome.ok ? namesOf(outcome) : ['Ana', 'Luis'] }).toEqual({ sent: expect.anything(), rows: ['Ana', 'Luis'] });
    });

    it('FROM ONLY <dataset>', async () => {
      await readsNoDecoy('SELECT name FROM ONLY active_customers');
    });

    it('a bracketed join, FROM (<dataset> CROSS JOIN …)', async () => {
      await readsNoDecoy('SELECT name FROM (active_customers CROSS JOIN (SELECT 1 AS one) o)');
    });

    it('a statement no grammar reads, with an apostrophe in a comment before the name', async () => {
      await readsNoDecoy("SELECT name /* can't */ FROM active_customers * WHERE name <> 'x'");
    });

    it('the name quoted in another letter case than the CTE folds to', async () => {
      await readsNoDecoy('SELECT name FROM "ACTIVE_CUSTOMERS"');
    });
  });

  describe('a database error of a statement over a model with a query dataset', () => {
    const ORDERS = `${S}.orders`;
    const repairOf = async (datasets: Array<[string, string]>, sql: string, fixed: string) => {
      const { inner, sent } = service();
      const discovery = withQueryDatasets(inner, new QueryDatasets(modelOf(datasets), sources));
      const repair = jest.fn(async (_sql: string, _error: string) => fixed);
      const outcome = await runValidatedQuery({ discoveryService: discovery, connectionId: CONNECTION, databaseName: database!, sql, repair });
      return { outcome, sent, given: repair.mock.calls.map((c) => c[1]), inner };
    };

    it.each([
      ['a statement that names no query dataset', `SELECT amout FROM ${ORDERS}`, `SELECT amount FROM ${ORDERS}`, 'line 1, column 8, at `amout`'],
      ['a statement over the dataset, on its third line', 'SELECT name\nFROM active_customers\nWHERE nmae = 1', 'SELECT name FROM active_customers', 'line 3, column 7, at `nmae`'],
    ])('%s: the repair gets the kind, the code, the place and the word, and the repaired SQL runs', async (_case, sql, fixed, place) => {
      const { outcome, given, sent } = await repairOf([['active_customers', ACTIVE]], sql, fixed);
      expect(given).toHaveLength(1);
      expect(given[0]).toContain('undefined column (SQLSTATE 42703)');
      expect(given[0]).toContain(place);
      expect(outcome.ok).toBe(true);
      expect(sent).toHaveLength(1);
    });

    it('a model without a query dataset gives the repair exactly the text of the database', async () => {
      const sql = `SELECT o.amout FROM ${ORDERS} o`;
      const { given, inner } = await repairOf([['orders', `${database}.${S}.orders`]], sql, `SELECT o.amount FROM ${ORDERS} o`);
      const raw = (await inner.validateQuery(CONNECTION, sql, database!)).data as { error: string };
      expect(raw.error).toContain('amout');
      expect(given).toEqual([raw.error]);
    });

    // The position of `o.amout` is that of `o`, and a quoted name starts with its quote: the repair is not told which column
    it.each([
      ['qualified by an alias', `SELECT o.order_id, o.amout FROM ${ORDERS} o`],
      ['quoted', `SELECT "amout" FROM ${ORDERS}`],
    ])('DEFECT: an undefined column %s is named to the repair', async (_case, sql) => {
      const { given } = await repairOf([['active_customers', ACTIVE]], sql, `SELECT amount FROM ${ORDERS}`);
      expect(given[0]).toContain('amout');
    });
  });

  /**
   * The Data Agent over a query dataset `big_customers`, with a real table
   * `public.big_customers` beside it and SQL from a stub model that writes the
   * schema in front of the name. Both tiers of the standard graph.
   */
  describe('the name of a query dataset with a schema in front', () => {
    const BIG = `SELECT c.customer_id, c.name AS state FROM ${RAW} c WHERE NOT c.deleted`;
    const DATASETS = () => [
      { name: 'orders', source: `${database}.${S}.orders`, description: 'Orders', yaml: 'name: orders\nfields:\n  - name: order_id\n  - name: customer_id\n  - name: amount\n' },
      {
        name: 'big_customers',
        source: '',
        sourceKind: 'query' as const,
        sourceTables: [`${database}.${S}.customers_raw`],
        description: 'Customers',
        yaml: 'name: big_customers\nfields:\n  - name: customer_id\n  - name: state\n',
      },
    ];
    const model = () => modelOf([['orders', `${database}.${S}.orders`], ['big_customers', BIG]]);
    const EDGE = { relationshipName: 'orders_customer', fromDataset: 'orders', toDataset: 'big_customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] };
    const ALONE = 'SELECT b.state FROM public.big_customers b';
    const JOINED = `SELECT b.state, SUM(o.amount) AS revenue FROM ${S}.orders o JOIN public.big_customers b ON o.customer_id = b.customer_id GROUP BY b.state`;

    const shape = (sql: string) => {
      const joined = sql.includes('JOIN');
      return {
        datasetsUsed: joined ? ['orders', 'big_customers'] : ['big_customers'],
        relationshipsUsed: joined ? ['orders_customer'] : [],
        measureDatasets: joined ? ['orders'] : [],
        groupByColumns: joined ? ['state'] : [],
      };
    };

    async function answer(route: 'simple' | 'analytical', sql: string) {
      const { inner, sent } = service();
      const used = shape(sql);
      const columns = sql.includes('revenue') ? ['state', 'revenue'] : ['state'];
      const routed: RouterOutput = {
        route,
        intent: 'states',
        ambiguities: [],
        confidenceLevel: 'high',
        clarificationQuestions: [],
        followUpOf: null,
        query: route === 'simple' ? ({ sql, description: 'd', ...used, expectedColumns: columns, reconcileSql: null, chart: null, assumptions: [], timeWindow: null, filters: [] } as RouterQuery) : null,
      };
      const plan = {
        complexity: 'simple',
        intent: 'states',
        metrics: [],
        dimensions: ['state'],
        timeWindow: null,
        filters: [],
        grain: 'per state',
        ambiguities: [],
        acceptanceChecks: [],
        shouldClarify: false,
        clarificationQuestions: [],
        confidenceLevel: 'high',
        followUpOf: null,
        steps: [{ id: 1, description: 'states', strategy: 'sql', dependsOn: [], datasets: used.datasetsUsed, expectedOutput: 'state', chartType: null, measureDatasets: used.measureDatasets, groupByDatasets: ['big_customers'] }],
      };
      const queries = { queries: [{ stepId: 1, description: 'states', fullSql: sql, expectedColumns: columns, notes: '', chart: null, reconcileSql: null, ...used }] };
      const raw = { usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
      const llm = {
        withStructuredOutput: jest.fn((_s: unknown, o: { name: string }) => ({
          invoke: jest.fn(async () => ({ parsed: { route_question: routed, repair_query: null, create_plan: plan, generate_queries: queries }[o.name] ?? null, raw })),
        })),
        invoke: jest.fn(async () => ({ content: 'Answer.', ...raw })),
        bindTools: jest.fn(),
      };
      const datasets = DATASETS().filter((d) => used.datasetsUsed.includes(d.name));
      const relationships = used.relationshipsUsed.length ? [EDGE] : [];
      const events: any[] = [];
      const emit = (e: any) => void events.push(e);
      const graph = buildDataAgentGraph({
        llm,
        structuredLlm: llm,
        neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
        joinPathResolver: {
          getTopology: jest.fn().mockResolvedValue({ datasets: ['orders', 'big_customers'], edges: [EDGE] }),
          resolve: jest.fn().mockResolvedValue({ status: 'ok', tree: { datasets: used.datasetsUsed, bridgeDatasets: [], edges: relationships } }),
        },
        discoveryService: withQueryDatasets(inner, new QueryDatasets(model(), sources)),
        sandboxService: { executeCode: jest.fn() },
        ontologyId: 'ont-1',
        connectionId: CONNECTION,
        databaseName: database!,
        databaseType: 'postgresql',
        emit,
        tracer: new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, emit),
        webSearchTool: null,
        fastPath: true,
      } as any);
      const state: any = await graph.invoke({
        userQuestion: 'States?',
        chatId: 'chat-1',
        messageId: 'msg-1',
        userId: 'user-1',
        ontologyId: 'ont-1',
        connectionId: CONNECTION,
        databaseName: database!,
        databaseType: 'postgresql',
        conversationContext: '',
        relevantDatasets: used.datasetsUsed,
        relevantDatasetDetails: datasets,
        contextPack: { datasets: datasets.map((d) => ({ ...d, role: 'candidate', matchedFields: [], score: 1, reasons: ['retrieved'], trimmed: false })), relationships, verifiedExamples: [] },
        ontologyDatasetNames: ['orders', 'big_customers'],
        userPreferences: [],
        clarificationRound: 0,
      });
      return { state, events, sent };
    }

    // Until the second fix round this pinned `{ ok: true, sql: ALONE, datasets: [] }`: sent byte for byte, to the table
    it('expand refuses it: the name of a query dataset with a schema in front is a table, never the dataset', () => {
      expect(new QueryDatasets(model(), sources).expand(ALONE, { connectionId: CONNECTION, databaseName: database })).toMatchObject({
        ok: false,
        code: 'DATASET_REFERENCE_NOT_SUPPORTED',
        repairable: true,
        datasets: ['big_customers'],
      });
    });

    it('control: the bare name reads the dataset in the simple tier', async () => {
      const { state, sent } = await answer('simple', 'SELECT b.state FROM big_customers b');
      expect(sent).toHaveLength(1);
      expect(sent[0].startsWith('WITH big_customers AS (')).toBe(true);
      expect(JSON.stringify(state.stepResults)).toContain('Luis');
      expect(JSON.stringify(state.stepResults)).not.toContain('DECOY');
    });

    it.each([
      ['simple', 'alone', ALONE],
      ['analytical', 'alone', ALONE],
      ['simple', 'joined', JOINED],
      ['analytical', 'joined', JOINED],
    ] as const)('DEFECT: %s tier, %s: no row of the table public.big_customers reaches the answer', async (route, _how, sql) => {
      const { state, events, sent } = await answer(route, sql);
      expect({ sent, decoy: JSON.stringify({ state, events }).includes('DECOY') }).toEqual({ sent: expect.anything(), decoy: false });
    });

    it('DEFECT: a verified query with the schema in front does not pass validation', async () => {
      const { inner } = service();
      const verified: any = Object.create(VerifiedQueriesService.prototype);
      verified.discoveryService = inner;
      const validation = await verified.checkSql({ model: model(), sources }, ALONE);
      expect(validation.ok).toBe(false);
    });

    it('DEFECT: the join check and the simple tier check name it as no dataset', () => {
      const step = { stepId: 1, strategy: 'sql', datasets: ['orders', 'big_customers'], bridgeDatasets: [], status: 'ok', tree: { datasets: ['orders', 'big_customers'], bridgeDatasets: [], edges: [EDGE] }, alternatives: [], droppedDatasets: [], warnings: [] } as unknown as GroundedStep;
      const joinPlan = { version: 2, relevantDatasets: DATASETS(), joinPaths: [], notes: '', steps: [step] } as unknown as JoinPlanArtifact;
      const joins = checkAllQueryJoins([{ stepId: 1, description: 's', fullSql: JOINED, expectedColumns: [], notes: '', ...shape(JOINED) } as unknown as QuerySpec], joinPlan, { dialect: 'postgresql' });
      expect({ joinCheck: joins.length > 0, simpleTier: findInlinedQueryTables(ALONE, DATASETS() as any).length > 0 }).toEqual({ joinCheck: true, simpleTier: true });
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
    ])('quotes nothing of %s to the repair prompt or to the caller', async (_case, query, secret) => {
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
