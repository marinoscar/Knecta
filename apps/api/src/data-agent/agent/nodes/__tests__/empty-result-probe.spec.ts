import * as yaml from 'js-yaml';
import { Logger } from '@nestjs/common';
import { createExecutorNode, ExecutorEmptyResultProbeConfig } from '../executor.node';
import { runStepCodeChecks } from '../verifier.node';
import { buildResultCaveats } from '../../utils/result-caveats';
import { validateReadOnly } from '../../../../connections/drivers/read-only-sql';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../../common/schemas/settings.schema';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const duckdb = require('duckdb');

/**
 * DA3.2 (#169): the Executor probes the filters of an empty result on a fake
 * warehouse (in-memory DuckDB behind the discovery service interface), and
 * the Verifier and caveats report the outcome.
 */

const PROBE_ON: ExecutorEmptyResultProbeConfig = { enabled: true, maxFilters: 4, denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS };

const SCHEMA = `
CREATE SCHEMA shop;
CREATE TABLE shop.orders (order_id INTEGER, status VARCHAR, region VARCHAR, customer_email VARCHAR, amount INTEGER);
INSERT INTO shop.orders VALUES
  (1, 'shipped', 'West', 'ann@example.test', 10),
  (2, 'shipped', 'East', 'bob@example.test', 20),
  (3, 'cancelled', 'West', 'cy@example.test', 30),
  (4, 'completed', 'East', 'di@example.test', 40);
`;

class FakeWarehouse {
  readonly sent: string[] = [];
  private constructor(private readonly db: any) {}

  static async create(): Promise<FakeWarehouse> {
    const db = new duckdb.Database(':memory:');
    await new Promise<void>((resolve, reject) => db.exec(SCHEMA, (e: Error | null) => (e ? reject(e) : resolve())));
    return new FakeWarehouse(db);
  }

  private all(sql: string): Promise<{ columns: string[]; rows: unknown[][] }> {
    return new Promise((resolve, reject) =>
      this.db.all(sql, (err: Error | null, rows: Record<string, unknown>[]) => {
        if (err) return reject(err);
        const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
        resolve({ columns, rows: rows.map((r) => columns.map((c) => r[c])) });
      }),
    );
  }

  /** The discovery service's interface: read-only validator first, then a dry run or the capped query. */
  readonly service = {
    validateQuery: jest.fn(async (_c: string, sql: string) => {
      this.sent.push(sql);
      validateReadOnly(sql, { dialect: 'duckdb' });
      try {
        await this.all(`EXPLAIN ${sql}`);
        return { data: { ok: true }, timings: { connectMs: 0, elapsedMs: 1, reused: true } };
      } catch (e) {
        return { data: { ok: false, error: (e as Error).message }, timings: { connectMs: 0, elapsedMs: 1, reused: true } };
      }
    }),
    executeQuery: jest.fn(async (_c: string, sql: string, maxRows: number) => {
      validateReadOnly(sql, { dialect: 'duckdb' });
      const res = await this.all(sql);
      const rows = res.rows.map((r) => r.map((v) => (typeof v === 'bigint' ? Number(v) : v)));
      return {
        data: { columns: res.columns, rows: rows.slice(0, maxRows), rowCount: Math.min(rows.length, maxRows), truncated: rows.length > maxRows },
        timings: { connectMs: 0, elapsedMs: 2, reused: true },
      };
    }),
  };

  close() {
    this.db.close();
  }
}

const ORDERS_YAML = yaml.dump({
  name: 'orders',
  source: 'shop.orders',
  fields: ['order_id', 'status', 'region', 'customer_email', 'amount'].map((name) => ({
    name,
    expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
  })),
});

function makeState(fullSql: string, extra: Record<string, unknown> = {}) {
  return {
    plan: {
      complexity: 'simple',
      intent: 'Count orders',
      metrics: [],
      dimensions: [],
      timeWindow: null,
      filters: [],
      grain: 'total',
      ambiguities: [],
      acceptanceChecks: [],
      shouldClarify: false,
      clarificationQuestions: [],
      confidenceLevel: 'high',
      steps: [{ id: 1, description: 'Count orders', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'x' }],
    },
    querySpecs: [{ stepId: 1, description: 'Count orders', fullSql, expectedColumns: [], notes: '', datasetsUsed: ['orders'], measureDatasets: [], groupByColumns: [] }],
    joinPlan: { relevantDatasets: [{ name: 'orders', description: '', source: 'shop.orders', yaml: ORDERS_YAML }], joinPaths: [], notes: '' },
    contextPack: null,
    stepResults: null,
    toolCalls: [],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
    databaseType: 'duckdb',
    ...extra,
  } as any;
}

function setup(warehouse: FakeWarehouse, repairText: string | ((prompt: string) => string), probe: ExecutorEmptyResultProbeConfig | null = PROBE_ON) {
  const invoke = jest.fn(async (messages: any[]) => ({
    content: typeof repairText === 'function' ? repairText(String(messages[1].content)) : repairText,
    usage_metadata: {},
  }));
  const llm = { invoke, bindTools: jest.fn() };
  const emit = jest.fn();
  const tracer = {
    trace: jest.fn(async (_i: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ response: await fn() })),
  };
  const node = createExecutorNode(llm, {}, warehouse.service as any, { executeCode: jest.fn() } as any, 'conn', 'db', emit, tracer as any, null, llm, probe);
  return { node, emit, invoke, tracer };
}

/** Code checks and caveats as the Verifier and the Explainer see them. */
function report(state: any, result: any) {
  const after = { ...state, ...result };
  const checks = runStepCodeChecks(after);
  const caveats = buildResultCaveats(result.stepResults, { status: 'passed', passed: true, checks, diagnosis: '', recommendedTarget: null });
  return { checks, caveats };
}

describe('executor: empty-result probe (DA3.2)', () => {
  let warehouse: FakeWarehouse;
  beforeEach(async () => {
    warehouse = await FakeWarehouse.create();
  });
  afterEach(() => warehouse.close());

  it("repairs 'Shipped' against stored 'shipped' once, returns rows and names the change in a caveat", async () => {
    const sql = "SELECT o.order_id FROM shop.orders o WHERE o.status = 'Shipped' AND o.region = 'West'";
    const state = makeState(sql);
    const { node, invoke, tracer, emit } = setup(warehouse, (prompt) => {
      expect(prompt).toContain('"shipped"'); // evidence: the stored value equal ignoring case
      return sql.replace("'Shipped'", "'shipped'");
    });

    const result = await node(state);

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(tracer.trace.mock.calls[0][0]).toMatchObject({ phase: 'executor', purpose: 'empty_result_repair' });
    const step = result.stepResults![0];
    expect(step.sqlResult).toMatchObject({ rowCount: 1 });
    expect(result.resultData![1].rows).toEqual([[1]]);
    expect(step.emptyResultProbe).toMatchObject({
      filters: 2,
      unmatched: ['status'],
      repaired: true,
      outcome: 'repaired',
      changes: [{ column: 'status', operator: '=', from: "'Shipped'", to: "'shipped'" }],
      originalSql: sql,
    });

    // The repaired SQL is the last query_database call; tool_end carries probeMs
    const events = emit.mock.calls.map((c) => c[0]);
    const starts = events.filter((e) => e.type === 'tool_start' && e.name === 'query_database');
    expect(starts[starts.length - 1].args.sql).toBe(sql.replace("'Shipped'", "'shipped'"));
    const end = events.find((e) => e.type === 'tool_end' && e.name === 'query_database');
    expect(end.result).toBe('1 rows returned');
    expect(typeof end.warehouse.probeMs).toBe('number');

    const { checks, caveats } = report(state, result);
    const probeCheck = checks.find((c) => c.name === 'empty_result_probe')!;
    expect(probeCheck).toMatchObject({ outcome: 'finding', passed: true });
    expect(caveats).toContain("Step 1: Filter status = 'Shipped' matched no rows; used 'shipped'.");
    expect(caveats.filter((c) => c.includes('matched no rows'))).toHaveLength(1);
  });

  it('records the probes as supporting queries and the repaired statement as the answer (DA4.20)', async () => {
    const sql = "SELECT o.order_id FROM shop.orders o WHERE o.status = 'Shipped' AND o.region = 'West'";
    const fixed = sql.replace("'Shipped'", "'shipped'");
    const { node, emit } = setup(warehouse, fixed);

    const result = await node(makeState(sql));

    const queries = result.executedQueries!;
    // Run order: the empty answer, the probes, then the literal repair
    expect(queries[0]).toMatchObject({ sql, kind: 'probe', origin: 'model', rowCount: 0, stepId: 1 });
    const answers = queries.filter((q) => q.kind === 'answer');
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ sql: fixed, origin: 'repaired', rowCount: 1, engine: 'warehouse', dialect: 'duckdb' });
    expect(queries[queries.length - 1].id).toBe(answers[0].id);
    const probes = queries.slice(1, -1);
    expect(probes.length).toBeGreaterThan(0);
    for (const p of probes) expect(p).toMatchObject({ kind: 'probe', origin: 'code' });
    // Every record is a statement the warehouse executed, exactly as sent
    for (const q of queries) expect(warehouse.service.executeQuery.mock.calls.some((c: unknown[]) => c[1] === q.sql)).toBe(true);
    // The step, the evidence link and the stream point at the repaired statement
    expect(result.stepResults![0].queryId).toBe(answers[0].id);
    const end = emit.mock.calls.map((c) => c[0]).find((e) => e.type === 'tool_end' && e.name === 'query_database');
    expect(end.queryId).toBe(answers[0].id);
    expect(end.executedQuery).toMatchObject({ sql: fixed, kind: 'answer', origin: 'repaired' });
  });

  it('repairs a COUNT that returned one zero row', async () => {
    const sql = "SELECT COUNT(*) AS n FROM shop.orders WHERE status = 'SHIPPED'";
    const { node, invoke } = setup(warehouse, "SELECT COUNT(*) AS n FROM shop.orders WHERE status = 'shipped'");
    const result = await node(makeState(sql));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(result.resultData![1].rows).toEqual([[2]]);
    expect(result.stepResults![0].emptyResultProbe?.outcome).toBe('repaired');
  });

  it('reports a genuine empty result with the "combination" caveat and makes no repair call', async () => {
    const sql = "SELECT order_id FROM shop.orders WHERE status = 'cancelled' AND region = 'East'";
    const state = makeState(sql);
    const { node, invoke } = setup(warehouse, 'SELECT 1');

    const result = await node(state);

    expect(invoke).not.toHaveBeenCalled();
    expect(result.stepResults![0].sqlResult?.rowCount).toBe(0);
    expect(result.stepResults![0].emptyResultProbe).toMatchObject({ filters: 2, unmatched: [], repaired: false, outcome: 'genuine_empty' });
    const { checks, caveats } = report(state, result);
    expect(checks.find((c) => c.name === 'empty_result_probe')).toMatchObject({ outcome: 'ok' });
    expect(caveats).toContain('Step 1: No rows: every filter matches rows on its own, the combination does not.');
    expect(caveats).toContain('Step 1: The query returned no rows.');
  });

  it('discards a repaired query that differs in more than literals and keeps the original result', async () => {
    const sql = "SELECT order_id FROM shop.orders WHERE status = 'Shipped'";
    const { node, invoke } = setup(warehouse, "SELECT order_id FROM shop.orders WHERE status = 'shipped' OR 1 = 1");

    const result = await node(makeState(sql));

    expect(invoke).toHaveBeenCalledTimes(1);
    const step = result.stepResults![0];
    expect(step.sqlResult?.rowCount).toBe(0);
    expect(step.emptyResultProbe).toMatchObject({ outcome: 'unmatched', repaired: false, unmatched: ['status'] });
    expect(step.emptyResultProbe?.reason).toMatch(/repair discarded/);
    // The discarded query never ran
    expect(warehouse.service.executeQuery.mock.calls.map((c) => c[1])).not.toContain("SELECT order_id FROM shop.orders WHERE status = 'shipped' OR 1 = 1");
  });

  it('keeps the original query when the repaired query is also empty', async () => {
    const sql = "SELECT order_id FROM shop.orders WHERE status = 'Shipped'";
    const { node } = setup(warehouse, "SELECT order_id FROM shop.orders WHERE status = 'shippd'");
    const result = await node(makeState(sql));
    expect(result.stepResults![0].emptyResultProbe).toMatchObject({ outcome: 'unmatched', reason: 'the repaired query also returned no rows' });
    expect(result.stepResults![0].sqlResult?.rowCount).toBe(0);
  });

  it('sends every probe through the read-only validator with a row limit', async () => {
    const sql = "SELECT order_id FROM shop.orders WHERE status = 'Shipped' AND amount > 5";
    const { node } = setup(warehouse, "SELECT order_id FROM shop.orders WHERE status = 'shipped' AND amount > 5");
    await node(makeState(sql));

    const probes = warehouse.sent.filter((s) => s !== sql && !s.includes("status = 'shipped' AND"));
    expect(probes).toEqual([
      "SELECT 1 FROM shop.orders WHERE status = 'Shipped' LIMIT 1",
      'SELECT 1 FROM shop.orders WHERE amount > 5 LIMIT 1',
      "SELECT DISTINCT status FROM shop.orders WHERE LOWER(CAST(status AS VARCHAR)) = LOWER('Shipped') LIMIT 5",
    ]);
    for (const p of probes) expect(() => validateReadOnly(p, { dialect: 'duckdb' })).not.toThrow();
    // Each probe also ran with the matching row cap
    const executed = warehouse.service.executeQuery.mock.calls.map((c) => [c[1], c[2]]);
    expect(executed).toContainEqual(["SELECT 1 FROM shop.orders WHERE status = 'Shipped' LIMIT 1", 1]);
    expect(executed).toContainEqual(["SELECT DISTINCT status FROM shop.orders WHERE LOWER(CAST(status AS VARCHAR)) = LOWER('Shipped') LIMIT 5", 5]);
  });

  it('offers no stored values for a field that matches a value-index deny pattern', async () => {
    const sql = "SELECT order_id FROM shop.orders WHERE customer_email = 'ANN@EXAMPLE.TEST'";
    const { node, invoke } = setup(warehouse, 'SELECT 1');

    const result = await node(makeState(sql));

    expect(invoke).not.toHaveBeenCalled();
    expect(warehouse.sent.some((s) => /DISTINCT|MIN\(/.test(s))).toBe(false);
    expect(result.stepResults![0].emptyResultProbe).toMatchObject({
      outcome: 'unmatched',
      unmatched: ['customer_email'],
      reason: 'the field is not open to value lookups',
    });
  });

  it('uses the value index values of the context pack before the warehouse', async () => {
    const sql = "SELECT order_id FROM shop.orders WHERE region = 'west'";
    const contextPack = { fieldValues: [{ dataset: 'orders', field: 'region', values: ['East', 'West'], distinctCount: 2 }], valueMatches: [] };
    const { node, invoke } = setup(warehouse, (prompt) => {
      expect(prompt).toContain('"West"');
      return "SELECT order_id FROM shop.orders WHERE region = 'West'";
    });
    // DuckDB compares case-sensitively, so 'west' matches nothing
    const result = await node(makeState(sql, { contextPack }));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(warehouse.sent.some((s) => s.includes('DISTINCT'))).toBe(false);
    expect(result.stepResults![0].emptyResultProbe?.outcome).toBe('repaired');
  });

  it('writes no literal or stored value to the logger, audit or probe events', async () => {
    const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) =>
      jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined),
    );
    const consoleSpies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((m) => jest.spyOn(console, m).mockImplementation(() => undefined));
    try {
      const sql = "SELECT order_id FROM shop.orders WHERE status = 'Shipped'";
      const { node, emit } = setup(warehouse, "SELECT order_id FROM shop.orders WHERE status = 'shipped'");
      await node(makeState(sql));

      const logged = JSON.stringify([...spies, ...consoleSpies].flatMap((s) => s.mock.calls));
      expect(logged).not.toMatch(/shipped/i);
      // Probe events carry counts and column names only
      const probeEvents = emit.mock.calls.map((c) => c[0]).filter((e) => e.name === 'empty_result_probe');
      expect(probeEvents.length).toBeGreaterThan(0);
      expect(JSON.stringify(probeEvents)).not.toMatch(/shipped/i);
    } finally {
      [...spies, ...consoleSpies].forEach((s) => s.mockRestore());
    }
  });

  it('marks the probe inconclusive when a condition cannot be read', async () => {
    const sql = "SELECT order_id FROM shop.orders WHERE status = 'cancelled' AND (region = 'East' OR amount > 100)";
    const state = makeState(sql);
    const { node, invoke } = setup(warehouse, 'SELECT 1');
    const result = await node(state);
    expect(invoke).not.toHaveBeenCalled();
    expect(result.stepResults![0].emptyResultProbe).toMatchObject({ outcome: 'inconclusive', unparsed: 1, filters: 1 });
    const { checks, caveats } = report(state, result);
    expect(checks.find((c) => c.name === 'empty_result_probe')).toMatchObject({ outcome: 'not_applicable' });
    expect(caveats.some((c) => c.startsWith('Step 1: No rows; the filters could not all be checked'))).toBe(true);
  });

  it('changes nothing with the setting off', async () => {
    const sql = "SELECT order_id FROM shop.orders WHERE status = 'Shipped'";
    const { node, invoke, emit } = setup(warehouse, 'SELECT 1', { ...PROBE_ON, enabled: false });
    const result = await node(makeState(sql));
    expect(invoke).not.toHaveBeenCalled();
    expect(warehouse.service.executeQuery).toHaveBeenCalledTimes(1);
    expect(result.stepResults![0].emptyResultProbe).toBeUndefined();
    expect(emit.mock.calls.some((c) => c[0].name === 'empty_result_probe')).toBe(false);
    const end = emit.mock.calls.map((c) => c[0]).find((e) => e.type === 'tool_end' && e.name === 'query_database');
    expect(end.warehouse.probeMs).toBeUndefined();
  });

  it('does not probe a query without filters, nor a result with rows', async () => {
    const { node } = setup(warehouse, 'SELECT 1');
    await node(makeState("SELECT order_id FROM shop.orders WHERE status = 'shipped'"));
    await node(makeState('SELECT order_id FROM shop.orders LIMIT 0'));
    expect(warehouse.service.executeQuery).toHaveBeenCalledTimes(2);
  });
});
