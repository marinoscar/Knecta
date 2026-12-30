/**
 * #644: a whole generation run over two connections, with a stubbed model and
 * stubbed discovery. Both connections have the same tables, `public.orders` and
 * `public.customers`. No warehouse, no paid call.
 */
import { NO_PROGRESS } from '../run-progress';
import { Logger } from '@nestjs/common';
import { statedSourceKey } from '../../sources/dataset-source';
import { runScope, runTableName } from '../../sources/run-sources';
import { MetricRecheckService } from '../../elements/metric-recheck.service';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { validateOssieDocument } from '../osi/ossie-schema-validator';
import { readKnectaExtension } from '../osi/knecta-extensions';
import { buildAgentGraph, DEFAULT_GENERATION_SETTINGS } from '../graph';
import { COLUMNS, stubDiscovery, stubLlm, stubPrisma } from './helpers/generation-stubs';
import { asAdmin } from '../../../../test/helpers/people';

const CONNECTIONS = [
  { id: 'conn-a', name: 'Ventas', dbType: 'postgresql' },
  { id: 'conn-b', name: 'Ops', dbType: 'snowflake' },
];
const SECRET = 'connect ECONNREFUSED ops-db.internal.example:5432 password=hunter2 sample=alice@example.com';

const ratio = (name: string, expression: string, datasets: string[]) => ({
  name,
  expression,
  description: `${name} metric`,
  question: `What is ${name}?`,
  datasets,
  synonyms: [],
});
const METRICS = {
  metrics: [
    ratio('ventas_ratio', 'SUM(orders.amount) / NULLIF(COUNT(DISTINCT orders.customer_id), 0)', ['orders']),
    ratio('ops_ratio', 'SUM(public_orders.amount) / NULLIF(COUNT(DISTINCT public_orders.customer_id), 0)', ['public_orders']),
    ratio('cross_ratio', 'SUM(orders.amount) / NULLIF(COUNT(public_orders.id), 0)', ['orders', 'public_orders']),
  ],
};

interface Options {
  unreachable?: string[];
  refuseOpsOnce?: boolean;
  /** A file of the context, with a window of 30,000 tokens for every phase (SCE.5). */
  file?: string;
}

/** The stubbed discovery, with the connection of every call recorded; `unreachable` connections throw. */
function discoveryFor(opts: Options) {
  const base = stubDiscovery() as Record<string, any>;
  const calls: { method: string; connectionId: string; args: unknown[] }[] = [];
  let refused = false;
  const wrapped: Record<string, any> = {};
  for (const [method, fn] of Object.entries(base)) {
    wrapped[method] = jest.fn(async (connectionId: string, ...args: unknown[]) => {
      calls.push({ method, connectionId, args });
      if (opts.unreachable?.includes(connectionId)) throw new Error(SECRET);
      if (opts.refuseOpsOnce && method === 'validateQuery' && connectionId === 'conn-b' && !refused) {
        refused = true;
        return { data: { ok: false, error: 'invalid identifier' }, timings: { elapsedMs: 1, connectMs: 0, reused: true } };
      }
      return fn(connectionId, ...args);
    });
  }
  return { discovery: wrapped, calls };
}

/** `stubLlm` plus a metric repair answer; every prompt is kept by the name of its structured call. */
function llmFor() {
  const llm = stubLlm({}, METRICS);
  const prompts: Record<string, string[]> = {};
  const structured = llm.withStructuredOutput.getMockImplementation()!;
  (llm.withStructuredOutput as jest.Mock).mockImplementation((schema: unknown, options?: { name?: string }) => {
    const inner = structured(schema, options);
    return {
      invoke: jest.fn(async (messages: Array<{ content: unknown }>) => {
        const name = options?.name ?? 'other';
        (prompts[name] ??= []).push(String(messages[0]?.content ?? ''));
        if (name === 'repair_metrics') {
          return {
            parsed: { metrics: [{ name: 'ops_ratio', expression: 'SUM(public_orders.amount) * 1.0 / NULLIF(COUNT(DISTINCT public_orders.customer_id), 0)' }] },
            raw: { content: '' },
          };
        }
        return inner.invoke(messages);
      }),
    };
  });
  return { llm, prompts };
}

async function run(opts: Options = {}) {
  const selection = CONNECTIONS.flatMap((c) =>
    Object.keys(COLUMNS).map((table) => ({ connectionId: c.id, database: 'shop', schema: 'public', table })),
  );
  const scope = runScope(selection, CONNECTIONS);
  const prisma = stubPrisma();
  const { discovery, calls } = discoveryFor(opts);
  const { llm, prompts } = llmFor();
  const events: any[] = [];
  const windows = Object.fromEntries(
    ['describe', 'relationships', 'domains', 'metrics', 'verifier', 'repair'].map((phase) => [phase, { phase, model: 'm', windowTokens: 30_000 }]),
  );
  const parts = { sourcesOfRun: async () => [{ id: 'f1', kind: 'file', title: 'dictionary.md', text: opts.file! }] as any };
  // Other tables of the schema, so that a name both connections have is not "most of the tables"
  const filler = Array.from({ length: 10 }, (_, i) => ({ sourceKey: null, database: 'shop', schema: 'public', table: `filler_${i}`, columns: [], notInRun: true }));
  const graph = buildAgentGraph(
    llm as any,
    discovery as any,
    prisma as any,
    NO_PROGRESS,
    'run-1',
    (e: object) => events.push(e),
    opts.file ? { ...DEFAULT_GENERATION_SETTINGS, windows } : undefined,
    undefined,
    undefined,
    opts.file ? { parts, schemaTables: { othersThan: async () => ({ tables: filler, code: null }) } } : undefined,
  );
  const final = await graph.invoke({
    ...scope,
    selectedTables: scope.tables.map(runTableName),
    userId: 'user-1',
    runId: 'run-1',
    modelName: 'Both shops',
  });
  const stored = prisma.semanticModel.create.mock.calls[0]?.[0]?.data;
  const rows = prisma.semanticModelElement.createMany.mock.calls.flatMap(([a]: any) => a.data);
  const report = prisma.semanticModelRun.update.mock.calls.map(([a]: any) => a.data.report).filter(Boolean).at(-1);
  return { scope, final, calls, prompts, events, stored, rows, report, keys: scope.sources.map((s) => s.key) };
}

const sql = (c: { args: unknown[] }) => String(c.args[0]);

describe('generation over two connections', () => {
  let result: Awaited<ReturnType<typeof run>>;
  beforeAll(async () => {
    result = await run();
  });

  it('stores one Ossie 0.1.1 valid model with a source row per connection', () => {
    const { stored, keys } = result;
    expect(stored.sources.create.map((s: any) => [s.key, s.connection.connect.id, s.databaseName, s.position])).toEqual([
      [keys[0], 'conn-a', 'shop', 0],
      [keys[1], 'conn-b', 'shop', 1],
    ]);
    expect(validateOssieDocument(stored.model)).toMatchObject({ valid: true });
    expect(stored.specValid).toBe(true);
  });

  it('gives same-named tables distinct datasets, each with its source key', () => {
    const datasets = result.stored.model.semantic_model[0].datasets;
    expect(datasets.map((d: any) => [d.name, d.source, statedSourceKey(d)])).toEqual([
      ['orders', 'shop.public.orders', result.keys[0]],
      ['customers', 'shop.public.customers', result.keys[0]],
      ['public_orders', 'shop.public.orders', result.keys[1]],
      ['public_customers', 'shop.public.customers', result.keys[1]],
    ]);
  });

  it('names the source of each finding on a dataset of the run', () => {
    // The stub describes both `orders` alike, so the reviewer's consistency checks have something to say
    const findings = result.report.review.findings.filter((f: any) => f.elementKind === 'dataset');
    expect(findings.length).toBeGreaterThan(0);
    for (const f of findings) expect(f.sourceKey).toBe(result.keys[f.elementKey.startsWith('public_') ? 1 : 0]);
  });

  it('proves each relationship in the source of its datasets', () => {
    const proofs = result.calls.filter((c) => c.method === 'runRelationshipProof');
    expect(new Set(proofs.map((c) => c.connectionId))).toEqual(new Set(['conn-a', 'conn-b']));
    // Those between the two connections are proven on sampled keys, not here
    const relationships = result.stored.model.semantic_model[0].relationships.filter((r: any) => readKnectaExtension(r).cross_source !== true);
    expect(relationships.map((r: any) => [r.from, r.to]).sort()).toEqual([
      ['orders', 'customers'],
      ['public_orders', 'public_customers'],
    ]);
  });

  it('keeps a cross-source metric unchecked and needing review', () => {
    const names = result.stored.model.semantic_model[0].metrics.map((m: any) => m.name);
    expect(names).toEqual(['ventas_ratio', 'ops_ratio', 'cross_ratio']);
    const row = result.rows.find((r: any) => r.kind === 'metric' && r.key === 'cross_ratio');
    expect(row).toMatchObject({ reviewStatus: 'needs_review', checkStatus: 'not_checked', reasonCode: 'cross_source_metric', inModel: true });
  });

  it('dry-runs each metric on its own connection and never the cross-source one', () => {
    const runs = result.calls.filter((c) => c.method === 'validateQuery' || c.method === 'executeQuery');
    const connectionsOf = (test: (s: string) => boolean) => [...new Set(runs.filter((c) => test(sql(c))).map((c) => c.connectionId))];
    expect(runs.length).toBeGreaterThan(0);
    // The statement names tables, not datasets: both sources call theirs `orders`
    expect(connectionsOf(() => true).sort()).toEqual(['conn-a', 'conn-b']);
    expect(runs.filter((c) => /COUNT\s*\(\s*\w*\.?"?id"?\s*\)/i.test(sql(c)))).toEqual([]);
    expect(runs.filter((c) => c.method === 'validateQuery')).toHaveLength(2);
  });

  it('names the connection and its engine in the prompts', () => {
    const [ventas, ops] = result.keys;
    const describe = result.prompts.describe_dataset;
    expect(describe.filter((p) => p.includes(`Connection: ${ventas} (PostgreSQL)`))).toHaveLength(2);
    expect(describe.filter((p) => p.includes(`Connection: ${ops} (Snowflake)`))).toHaveLength(2);
    expect(result.prompts.propose_metrics[0]).toContain(`${ops} (Snowflake)`);
  });

  it('reports the tables and time of each source', () => {
    expect(result.report.sources).toEqual(
      result.keys.map((sourceKey) => ({ sourceKey, tables: 2, failedTables: 0, durationMs: expect.any(Number) })),
    );
  });

  it('repairs a refused metric for the engine of its own source', async () => {
    const repaired = await run({ refuseOpsOnce: true });
    expect(repaired.prompts.repair_metrics).toHaveLength(1);
    expect(repaired.prompts.repair_metrics[0]).toContain('Snowflake');
    expect(repaired.prompts.repair_metrics[0]).not.toContain('PostgreSQL');
    const again = repaired.calls.filter((c) => c.method === 'validateQuery' && sql(c).includes('1.0'));
    expect(again.map((c) => c.connectionId)).toEqual(['conn-b']);
  });

  it('does not send a cross-source metric to a warehouse on "Check again" either', async () => {
    const prisma = createFakePrisma();
    const row = result.rows.find((r: any) => r.kind === 'metric' && r.key === 'cross_ratio');
    const sources = CONNECTIONS.map((c) => ({
      key: c.name.toLowerCase(),
      connectionId: c.id,
      databaseName: 'shop',
      connection: { name: c.name, dbType: c.dbType },
    }));
    await prisma.semanticModel.create({ data: { id: 'm1', model: result.stored.model, modelVersion: 1, sources } });
    // The keys of the run are those of the rows
    expect(result.stored.model.semantic_model[0].datasets.map(statedSourceKey)).toEqual(['ventas', 'ventas', 'ops', 'ops']);
    prisma.elements.push({ ...row, id: 'e1', semanticModelId: 'm1', editedByUser: false, decidedByUserId: null, decidedAt: null } as never);
    const discovery = { validateQuery: jest.fn(), executeQuery: jest.fn() };
    const settings = { getSettings: async () => ({}) };

    const checked = await new MetricRecheckService(prisma as any, discovery as any, settings as any).recheck('m1', 'e1', 1, asAdmin('user-1'));

    expect(discovery.validateQuery).not.toHaveBeenCalled();
    expect(discovery.executeQuery).not.toHaveBeenCalled();
    expect(checked.element).toMatchObject({ checkStatus: 'not_checked', reasonCode: 'cross_source_metric' });
  });
});

describe('a large context over two connections (SCE.5)', () => {
  it('gives the call across connections the sections about the datasets of both, and each other call those of its own', async () => {
    const section = (name: string, mark: string) => `## ${name}\n\nThe table ${name}: ${mark}. ${'z'.repeat(7_000)}\n\n`;
    const file = ['# How we work\n\nGENERAL_MARK\n\n', section('shop.public.orders', 'MARK_orders'), section('shop.public.customers', 'MARK_customers')].join('') +
      `## Other\n\n${'Nothing about a table. '.repeat(100)}\n`;
    const { prompts, final } = await run({ file: file + section('shop.public.orders', 'MARK_more').repeat(5) });
    expect(final.context!.report().mode).toBe('selected');
    expect(prompts.cross_source_relationships).toHaveLength(1);
    const [cross] = prompts.cross_source_relationships;
    expect(cross).toContain('MARK_orders');
    expect(cross).toContain('MARK_customers');
    const describeCustomers = prompts.describe_dataset.filter((p) => p.includes('Table: public.customers'));
    expect(describeCustomers).toHaveLength(2);
    for (const prompt of describeCustomers) {
      expect(prompt).toContain('MARK_customers');
      expect(prompt).not.toMatch(/MARK_orders|MARK_more/);
    }
  });
});

describe('generation with a connection that cannot be read', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void logs.push(JSON.stringify(args)));
    }
  });
  afterEach(() => jest.restoreAllMocks());

  const leaks = /hunter2|ops-db\.internal|alice@example|ECONNREFUSED/;

  it('fails only the tables of that source and names it', async () => {
    const result = await run({ unreachable: ['conn-b'] });
    const ops = result.keys[1];

    expect(result.final.failedTableDetails).toEqual(
      ['public.orders', 'public.customers'].map((table) => expect.objectContaining({ table, sourceKey: ops, reasonCode: 'discovery_failed' })),
    );
    expect(result.report.datasets.failed.map((f: any) => [f.table, f.sourceKey, f.reasonCode])).toEqual([
      ['public.orders', ops, 'discovery_failed'],
      ['public.customers', ops, 'discovery_failed'],
    ]);
    expect(result.report.sources.map((s: any) => [s.sourceKey, s.tables, s.failedTables])).toEqual([
      [result.keys[0], 2, 0],
      [ops, 2, 2],
    ]);
    expect(result.stored.model.semantic_model[0].datasets.map((d: any) => d.name)).toEqual(['orders', 'customers']);
    expect(JSON.stringify([result.report, result.events, result.stored, logs])).not.toMatch(leaks);
  });

  it('does not try the columns of its other tables once the first cannot be listed', async () => {
    const result = await run({ unreachable: ['conn-b'] });
    expect(result.calls.filter((c) => c.method === 'listColumns' && c.connectionId === 'conn-b')).toHaveLength(1);
  });

  it('fails the run when no source can be read, without saying anything about the hosts', async () => {
    const result = await run({ unreachable: ['conn-a', 'conn-b'] });

    expect(result.stored).toBeUndefined();
    expect(result.report.outcome).toBe('failed');
    expect(result.report.datasets.failed).toHaveLength(4);
    expect(JSON.stringify([result.report, result.events, logs])).not.toMatch(leaks);
  });
});
