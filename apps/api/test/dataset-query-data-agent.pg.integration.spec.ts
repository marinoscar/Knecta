/**
 * #674 against a real PostgreSQL: the Data Agent's executor over a query
 * dataset, through the real discovery service and driver. The model is a
 * stub: each case gives the SQL it "wrote". It proves what a mock cannot:
 * PostgreSQL runs the statement with the dataset's query in front, a declared
 * join between a query dataset and a table returns the right rows, a stored
 * query that no longer passes the rules sends nothing, and the read-only
 * session stops a function that writes, which the rules let through.
 *
 * Opt-in: runs only when DATASET_QUERY_IT_DATABASE names a throwaway database
 * on the server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The test creates and drops its own schema.
 *   DATASET_QUERY_IT_DATABASE=qds674 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
 *     npx jest --config ./test/jest.config.js dataset-query-data-agent.pg
 */
import { randomBytes, randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { createExecutorNode } from '../src/data-agent/agent/nodes/executor.node';
import { checkAllQueryJoins } from '../src/data-agent/agent/utils/join-check';
import { QueryDatasets, queryDatasetView } from '../src/semantic-models/sources/dataset-statement';
import { withQueryDatasets } from '../src/semantic-models/sources/dataset-statement-discovery';
import { VerifiedQueriesService } from '../src/ontologies/verified-queries/verified-queries.service';

const database = process.env.DATASET_QUERY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

const SCHEMA = 'qds674_fixture';
/** A literal of the dataset's query: it may reach the warehouse and nothing else. */
const QUERY_MARKER = 'query_marker_674';
const CONNECTION = randomUUID();

const SETUP = `
  DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
  CREATE SCHEMA ${SCHEMA};
  CREATE TABLE ${SCHEMA}.customers_raw (customer_id int PRIMARY KEY, name text, segment text, deleted boolean);
  INSERT INTO ${SCHEMA}.customers_raw VALUES
    (1, 'Ana', 'retail', false), (2, 'Luis', 'retail', false), (3, 'Marta', 'wholesale', false), (4, 'Gone', 'retail', true);
  CREATE TABLE ${SCHEMA}.orders (order_id int PRIMARY KEY, customer_id int, amount numeric(12, 2));
  INSERT INTO ${SCHEMA}.orders VALUES (1, 1, 10), (2, 1, 15), (3, 2, 7), (4, 3, 100), (5, 4, 999);
  CREATE TABLE ${SCHEMA}.audit_trail (note text);
  CREATE FUNCTION ${SCHEMA}.leave_a_trace() RETURNS int LANGUAGE plpgsql AS
    $f$ BEGIN INSERT INTO ${SCHEMA}.audit_trail VALUES ('written'); RETURN 1; END $f$;
`;

/** Customers that are not deleted; the marker is a harmless literal of the query. */
const ACTIVE_QUERY = `SELECT c.customer_id, c.name, c.segment FROM ${SCHEMA}.customers_raw c WHERE NOT c.deleted AND c.name <> '${QUERY_MARKER}'`;

const datasets = (query: string) => [
  { name: 'active_customers', source: query, primary_key: ['customer_id'], fields: [{ name: 'customer_id' }, { name: 'name' }, { name: 'segment' }] },
  { name: 'orders', source: `${database}.${SCHEMA}.orders`, fields: [{ name: 'order_id' }, { name: 'customer_id' }, { name: 'amount' }] },
];
const modelOf = (query: string) => ({ semantic_model: [{ name: 'shop', datasets: datasets(query) }] });

async function admin<T = unknown>(text: string): Promise<T[]> {
  const client = new Client({ ...pg, database });
  await client.connect();
  try {
    return (await client.query(text)).rows as T[];
  } finally {
    await client.end();
  }
}

describeIfDb('The Data Agent over a query dataset (PostgreSQL integration, #674)', () => {
  jest.setTimeout(120_000);

  const sources = [{ key: 'shop', connectionId: CONNECTION, connectionName: 'it', dbType: 'postgresql', databaseName: database! }];
  let logged: unknown[];

  function connectionRow() {
    return {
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
    };
  }

  /** The executor over the real discovery service, as the agent service wires it; the model is a stub. */
  function agent(query: string, repairText: string | null = null) {
    const inner = new DiscoveryService({ dataConnection: { findUnique: async () => connectionRow() } } as any);
    const validate = jest.spyOn(inner, 'validateQuery');
    const execute = jest.spyOn(inner, 'executeQuery');
    const discovery = withQueryDatasets(inner, new QueryDatasets(modelOf(query), sources));
    const invoke = jest.fn().mockResolvedValue({ content: repairText ?? '', usage_metadata: {} });
    const emit = jest.fn();
    const tracer = { trace: jest.fn(async (_i: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ response: await fn() })) };
    const node = createExecutorNode({ invoke, bindTools: jest.fn() }, {}, discovery, { executeCode: jest.fn() } as any, CONNECTION, database!, emit, tracer as any);
    return { node, emit, invoke, validate, execute };
  }

  // What grounding hands the nodes: a query dataset has a kind and tables, and no source
  const relevantDatasets = (query: string) =>
    datasets(query).map((d) => {
      const view = queryDatasetView(d, sources);
      return { name: d.name, description: '', source: view ? '' : (d.source as string), yaml: `name: ${d.name}\n`, ...(view ?? {}) };
    });
  const EDGE = { relationshipName: 'orders_customer', fromDataset: 'orders', toDataset: 'active_customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] };
  const stepOf = (names: string[]) => ({
    stepId: 1,
    strategy: 'sql',
    datasets: names,
    bridgeDatasets: [],
    status: 'ok',
    tree: { datasets: names, bridgeDatasets: [], edges: names.length > 1 ? [EDGE] : [] },
    alternatives: [],
    droppedDatasets: [],
    warnings: [],
  });
  function stateOf(query: string, fullSql: string, names: string[]) {
    const spec = { stepId: 1, description: 'Step 1', fullSql, expectedColumns: [], notes: '', relationshipsUsed: names.length > 1 ? ['orders_customer'] : [], datasetsUsed: names, measureDatasets: [], groupByColumns: [] };
    return {
      plan: {
        complexity: 'simple', intent: 'x', metrics: [], dimensions: [], timeWindow: null, filters: [], grain: 'total', ambiguities: [], acceptanceChecks: [],
        shouldClarify: false, clarificationQuestions: [], confidenceLevel: 'high',
        steps: [{ id: 1, description: 'Step 1', strategy: 'sql', dependsOn: [], datasets: names, expectedOutput: 'x' }],
      },
      querySpecs: [spec],
      joinPlan: { version: 2, relevantDatasets: relevantDatasets(query), joinPaths: [], notes: '', steps: [stepOf(names)] },
      stepResults: null,
      toolCalls: [],
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
      databaseType: 'postgresql',
    } as any;
  }
  const traces = async () => Number((await admin<{ n: string }>(`SELECT count(*) AS n FROM ${SCHEMA}.audit_trail`))[0].n);
  const everythingShown = (a: ReturnType<typeof agent>, result: unknown) => JSON.stringify([a.emit.mock.calls, a.invoke.mock.calls, result, logged]);

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    await admin(SETUP);
  });

  afterAll(async () => {
    await admin(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  });

  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
  });

  afterEach(() => jest.restoreAllMocks());

  it('answers over one query dataset: the model names it, code supplies its query, and the query is shown nowhere', async () => {
    const sql = 'SELECT segment, COUNT(*) AS customers FROM active_customers GROUP BY segment ORDER BY segment';
    const a = agent(ACTIVE_QUERY);
    const state = stateOf(ACTIVE_QUERY, sql, ['active_customers']);
    expect(checkAllQueryJoins(state.querySpecs, state.joinPlan, { dialect: 'postgresql' })).toEqual([]);

    const result = await a.node(state);

    expect(result.stepResults![0].error).toBeUndefined();
    expect(result.stepResults![0].sqlResult).toMatchObject({ rowCount: 2 });
    expect(result.stepResults![0].sqlResult!.data).toContain('retail');
    // The deleted customer is outside the dataset: the statement read the query, not a table
    expect(JSON.stringify(result.stepResults![0].sqlResult)).toMatch(/retail[^0-9]*2/);
    expect(a.execute).toHaveBeenCalledTimes(1);
    expect(a.execute.mock.calls[0][1]).toBe(`WITH active_customers AS (\n${ACTIVE_QUERY}\n)\n${sql}`);
    expect(result.executedQueries).toHaveLength(1);
    expect(result.executedQueries![0]).toMatchObject({ sql, queryDatasets: ['active_customers'], rowCount: 2 });
    expect(a.invoke).not.toHaveBeenCalled();
    const shown = everythingShown(a, result);
    expect(shown).not.toContain(QUERY_MARKER);
    expect(shown).not.toContain('customers_raw');
  });

  it('answers over a query dataset joined to a table by a declared relationship', async () => {
    const sql =
      `SELECT c.name, SUM(o.amount) AS total FROM ${SCHEMA}.orders o JOIN active_customers c ON o.customer_id = c.customer_id GROUP BY c.name ORDER BY c.name`;
    const a = agent(ACTIVE_QUERY);
    const state = stateOf(ACTIVE_QUERY, sql, ['orders', 'active_customers']);
    expect(checkAllQueryJoins(state.querySpecs, state.joinPlan, { dialect: 'postgresql' })).toEqual([]);

    const result = await a.node(state);

    expect(result.stepResults![0].error).toBeUndefined();
    // Ana 25, Luis 7, Marta 100; the order of the deleted customer (999) joins nothing
    expect(result.stepResults![0].sqlResult).toMatchObject({ rowCount: 3 });
    const text = JSON.stringify(result.stepResults![0].sqlResult);
    expect(text).toContain('Ana');
    expect(text).toContain('25');
    expect(text).not.toContain('999');
    expect(everythingShown(a, result)).not.toContain(QUERY_MARKER);
  });

  it('refuses SQL that joins the dataset on other columns, or reads the table behind it', () => {
    const wrongJoin = stateOf(ACTIVE_QUERY, `SELECT 1 FROM ${SCHEMA}.orders o JOIN active_customers c ON o.order_id = c.customer_id`, ['orders', 'active_customers']);
    expect(checkAllQueryJoins(wrongJoin.querySpecs, wrongJoin.joinPlan, { dialect: 'postgresql' })).toHaveLength(1);
    const inlined = stateOf(ACTIVE_QUERY, `SELECT c.name FROM ${SCHEMA}.orders o JOIN ${SCHEMA}.customers_raw c ON o.customer_id = c.customer_id`, ['orders', 'active_customers']);
    expect(checkAllQueryJoins(inlined.querySpecs, inlined.joinPlan, { dialect: 'postgresql' }).join('\n')).toContain('which is not a dataset');
  });

  it('a stored query that writes is refused: the answer is "cannot answer", and no statement reaches PostgreSQL', async () => {
    const writes = `SELECT customer_id, name, segment FROM ${SCHEMA}.customers_raw; DELETE FROM ${SCHEMA}.customers_raw`;
    const a = agent(writes);
    const before = await admin<{ n: string }>(`SELECT count(*) AS n FROM ${SCHEMA}.customers_raw`);

    const result = await a.node(stateOf(writes, 'SELECT COUNT(*) AS n FROM active_customers', ['active_customers']));

    expect(a.validate).not.toHaveBeenCalled();
    expect(a.execute).not.toHaveBeenCalled();
    expect(a.invoke).not.toHaveBeenCalled();
    expect(result.cannotAnswer).toMatchObject({ reason: 'dataset_query_refused', missingDatasets: ['active_customers'] });
    expect(result.cannotAnswer!.detail).toContain('writes_data');
    expect(result.stepResults![0].sqlResult).toBeUndefined();
    expect(result.executedQueries).toEqual([]);
    expect(await admin(`SELECT count(*) AS n FROM ${SCHEMA}.customers_raw`)).toEqual(before);
    expect(everythingShown(a, result)).not.toContain('DELETE');
  });

  it('model SQL that redefines the dataset is repaired once, with a message that holds no query', async () => {
    const good = 'SELECT COUNT(*) AS n FROM active_customers';
    const a = agent(ACTIVE_QUERY, good);
    const result = await a.node(stateOf(ACTIVE_QUERY, `WITH active_customers AS (SELECT 1 AS customer_id) ${good}`, ['active_customers']));

    expect(a.invoke).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(a.invoke.mock.calls)).not.toContain(QUERY_MARKER);
    expect(result.stepResults![0].error).toBeUndefined();
    expect(JSON.stringify(result.stepResults![0].sqlResult)).toContain('3');
    expect(a.execute).toHaveBeenCalledTimes(1);
  });

  it('a function that writes, which the rules let through, is stopped by the read-only session', async () => {
    const sneaky = `SELECT ${SCHEMA}.leave_a_trace() AS customer_id, 'x'::text AS name, 'y'::text AS segment FROM ${SCHEMA}.customers_raw`;
    const a = agent(sneaky);

    const result = await a.node(stateOf(sneaky, 'SELECT COUNT(*) AS n FROM active_customers', ['active_customers']));

    expect(result.stepResults![0].sqlResult).toBeUndefined();
    expect(result.stepResults![0].error).toMatch(/read-only/i);
    expect(await traces()).toBe(0);
  });

  it('a verified query that reads the dataset by name is dry-run through the same wrapping', async () => {
    const inner = new DiscoveryService({ dataConnection: { findUnique: async () => connectionRow() } } as any);
    const validate = jest.spyOn(inner, 'validateQuery');
    const service = new VerifiedQueriesService({} as any, {} as any, inner);
    const at = { connectionId: CONNECTION, databaseName: database!, dbType: 'postgresql' };
    const sql = 'SELECT segment, COUNT(*) FROM active_customers GROUP BY segment';

    expect(await service.runValidation(at, sql, { model: modelOf(ACTIVE_QUERY), sources } as any)).toMatchObject({ ok: true, stage: 'dry_run' });
    expect(validate.mock.calls[0][1]).toContain(`WITH active_customers AS (\n${ACTIVE_QUERY}\n)`);
    // Without the model the name is no relation of the database: the dry run fails, it never reads a table of that name
    expect(await service.runValidation(at, sql)).toMatchObject({ ok: false });
    expect(await service.runValidation(at, 'SELECT * FROM active_customers c JOIN active_customers d ON TRUE', { model: modelOf(`SELECT 1 AS customer_id FROM ${SCHEMA}.customers_raw FOR UPDATE`), sources } as any)).toMatchObject({ ok: false });
  });
});
