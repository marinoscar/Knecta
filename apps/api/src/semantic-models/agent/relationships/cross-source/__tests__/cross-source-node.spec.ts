/**
 * The step for relationships between connections (#645): the node with a
 * stubbed model, and its place in the generation graph.
 */
import { Logger } from '@nestjs/common';
import { stubDiscovery, stubLlm, stubPrisma, service } from '../../../__tests__/helpers/generation-stubs';
import { COLUMNS } from '../../../__tests__/helpers/generation-stubs';
import { DEFAULT_GENERATION_SETTINGS, buildAgentGraph, phaseStatus } from '../../../graph';
import { createCrossSourceRelationshipsNode, CrossSourceOptions } from '../../../nodes/cross-source-relationships';
import { runScope, runTableName } from '../../../../sources/run-sources';
import { keepCheckedRelationships } from '../../relationship-progress';
import { SOURCES, Table, column, datasetOf, duckWarehouse, profileOf, range } from './duck-warehouse';

const SECRET = 'zq-secret-in-an-error';
const serial = () => range(100);

// customer_code: a shared key. product_sku: a fifth is found. ticket_id: two serial numbers.
const TABLES: Table[] = [
  {
    side: 'a',
    name: 'orders',
    columns: [
      column('customer_code', 'text', range(40, (i) => `c-${i * 13}`)),
      column('product_sku', 'text', range(40, (i) => (i <= 8 ? `sku-${i}` : `old-${i}`))),
    ],
  },
  { side: 'a', name: 'visits', columns: [column('ticket_id', 'integer', serial())] },
  { side: 'b', name: 'customers', columns: [column('customer_code', 'text', range(60, (i) => `c-${i * 13}`), { isKey: true })] },
  { side: 'b', name: 'products', columns: [column('product_sku', 'text', range(60, (i) => `sku-${i}`), { isKey: true })] },
  { side: 'b', name: 'tickets', columns: [column('ticket_id', 'integer', serial(), { isKey: true })] },
];

const state = (extra: Record<string, unknown> = {}) =>
  ({
    sources: SOURCES,
    datasets: TABLES.map(datasetOf),
    tableProfiles: TABLES.map(profileOf),
    selectedTables: TABLES.map((t) => `public.${t.name}`),
    failedTables: [],
    instructions: null,
    modelName: 'Shop',
    relationships: [],
    relationshipOutcomes: [],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
    ...extra,
  }) as any;

const model = (answer: unknown) => {
  const invoke = jest.fn(async () => {
    if (answer instanceof Error) throw answer;
    return { parsed: answer, raw: { content: '', usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } };
  });
  return { withStructuredOutput: jest.fn(() => ({ invoke })), invoke };
};
const EMPTY = { context_links: [], context_exclusions: [], proposed_relationships: [] };
const ON: CrossSourceOptions = { enabled: true, sampleKeys: 5000, maxCandidates: 40 };

describe('cross_source_relationships', () => {
  let warehouse: Awaited<ReturnType<typeof duckWarehouse>>;
  let logs: unknown[][];
  let progress: any[];
  let events: any[];
  const runs = { updateRunProgress: jest.fn(async (_id: string, p: unknown) => void progress.push(p)) } as any;

  beforeEach(async () => {
    logs = [];
    progress = [];
    events = [];
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void logs.push(args));
    }
    warehouse = await duckWarehouse(TABLES);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await warehouse.close();
  });

  const run = (answer: unknown, options = ON, s = state(), signal?: AbortSignal) => {
    const llm = model(answer);
    const node = createCrossSourceRelationshipsNode(llm as any, warehouse.runner, runs, 'run-1', (e) => events.push(e), options);
    return { llm, out: node(s, { signal }) as Promise<any> };
  };

  it('adds what passes, keeps an inconclusive one for review and reports a failed one', async () => {
    const { out } = run(EMPTY);
    const result = await out;
    expect(result.relationshipOutcomes.map((o: any) => [o.fragment.from, o.fragment.to, o.checkStatus, o.reviewStatus, o.inModel]).sort()).toEqual([
      ['orders', 'customers', 'passed', expect.any(String), true],
      ['orders', 'products', 'failed', 'rejected', false],
      ['visits', 'tickets', 'inconclusive', 'needs_review', true],
    ]);
    expect(result.relationships.map((r: any) => r.to).sort()).toEqual(['customers', 'tickets']);
    expect(result.rejectedRelationshipCandidates).toBe(1);
    const detail = result.relationshipDetail.crossSource;
    expect(detail).toMatchObject({ candidates: 3, fromCode: 3, selectionFailed: false, checks: { passed: 1, inconclusive: 1, failed: 1 } });
    expect(detail.rejected).toEqual([expect.objectContaining({ toDataset: 'products', reasonCode: 'low_containment', matchRate: 0.2, sampledKeys: 40, matchedKeys: 8, engine: 'duckdb' })]);
    expect(result.tokensUsed.total).toBe(15);
    expect(phaseStatus('cross_source_relationships', state(), result)).toBe('done');
    expect(events.filter((e) => e.type === 'relationship_checked')).toHaveLength(3);
    // No value of a table in what is shown, kept or logged
    expect(JSON.stringify([result, events, progress, logs])).not.toMatch(/c-13|c-26|sku-1|old-9/);
  });

  it('reports what the context says differs, and reads nothing for it', async () => {
    const { llm, out } = run(
      { ...EMPTY, context_exclusions: [{ from: 'visits', from_columns: [], to: 'tickets', to_columns: [] }] },
      ON,
      state({ instructions: 'The ticket numbers of visits and tickets do not match.' }),
    );
    const detail = (await out).relationshipDetail.crossSource;
    expect(detail.excluded).toEqual([
      { fromDataset: 'visits', fromColumns: ['ticket_id'], toDataset: 'tickets', toColumns: ['ticket_id'], reasonCode: 'excluded_by_context' },
    ]);
    expect(llm.invoke).toHaveBeenCalledTimes(1);
    expect(warehouse.calls.filter((c) => (c.request as any)?.table?.table === 'visits')).toEqual([]);
  });

  it('proves the candidates of code when the model call fails, and says so', async () => {
    const { out } = run(new Error(SECRET));
    const result = await out;
    expect(result.relationshipDetail.crossSource).toMatchObject({ selectionFailed: true, candidates: 3, checks: { passed: 1 } });
    expect(phaseStatus('cross_source_relationships', state(), result)).toBe('partial');
    expect(JSON.stringify([result, events, logs])).not.toContain(SECRET);
  });

  it.each([
    ['switched off', { ...ON, enabled: false }, {}],
    ['with a limit of 0', { ...ON, maxCandidates: 0 }, {}],
    ['with one source', ON, { sources: [SOURCES[0]] }],
  ])('does nothing %s', async (_name, options, extra) => {
    const { llm, out } = run(EMPTY, options, state(extra));
    const result = await out;
    expect(result).toEqual({});
    expect(llm.withStructuredOutput).not.toHaveBeenCalled();
    expect(warehouse.calls).toEqual([]);
    expect(events).toEqual([]);
    expect(phaseStatus('cross_source_relationships', state(extra), result)).toBe('skipped');
  });

  it('stops reading keys when the run is cancelled', async () => {
    const controller = new AbortController();
    const read = warehouse.runner.readKeys.bind(warehouse.runner);
    let reads = 0;
    warehouse.runner.readKeys = async (...args) => {
      reads += 1;
      controller.abort();
      return read(...args);
    };
    await expect(run(EMPTY, ON, state(), controller.signal).out).rejects.toThrow(/abort/i);
    // At most the reads already under way: one per proof, and no second step of any
    expect(reads).toBeLessThanOrEqual(3);
  });
});

describe('the relationships in the progress of a run', () => {
  it('stay through later writes, and nothing is added while there are none', async () => {
    const writes: any[] = [];
    const base = { name: 'runs', updateRunProgress: async (_id: string, p: Record<string, unknown>) => void writes.push(p) };
    const kept = keepCheckedRelationships(base);
    const checked = { fromDataset: 'orders', toDataset: 'customers', outcome: 'passed' };

    await kept.service.updateRunProgress('r', { currentStep: 'describe' });
    kept.collect({ type: 'text', content: 'x' });
    kept.collect({ type: 'relationship_checked', relationship: checked });
    await kept.service.updateRunProgress('r', { currentStep: 'cross' });
    await kept.service.updateRunProgress('r', { currentStep: null, percentComplete: 100 });

    expect(writes).toEqual([
      { currentStep: 'describe' },
      { currentStep: 'cross', relationships: [checked] },
      { currentStep: null, percentComplete: 100, relationships: [checked] },
    ]);
    expect(kept.service.name).toBe('runs');
  });
});

describe('the step in a generation over two connections', () => {
  it('is skipped while switched off, and reads no key', async () => {
    const connections = [
      { id: 'conn-a', name: 'A', dbType: 'postgresql' },
      { id: 'conn-b', name: 'B', dbType: 'postgresql' },
    ];
    const scope = runScope(
      connections.flatMap((c) => Object.keys(COLUMNS).map((t) => ({ connectionId: c.id, database: 'shop', schema: 'public', table: t }))),
      connections,
    );
    const discovery = { ...stubDiscovery(), readKeys: jest.fn() };
    const prisma = stubPrisma();
    const llm = stubLlm({});
    const graph = buildAgentGraph(llm as any, discovery as any, prisma as any, service as any, 'run-1', jest.fn(), {
      ...DEFAULT_GENERATION_SETTINGS,
      crossSource: { ...DEFAULT_GENERATION_SETTINGS.crossSource, enabled: false },
    });
    await graph.invoke({ ...scope, selectedTables: scope.tables.map(runTableName), userId: 'u', runId: 'run-1', modelName: 'Both' });

    const report = prisma.semanticModelRun.update.mock.calls.map(([a]: any) => a.data.report).filter(Boolean).at(-1);
    expect(report.phases.find((p: any) => p.name === 'cross_source_relationships').status).toBe('skipped');
    expect(report.relationships).not.toHaveProperty('crossSource');
    expect(discovery.readKeys).not.toHaveBeenCalled();
    expect(llm.withStructuredOutput.mock.calls.map(([, o]: any) => o?.name)).not.toContain('cross_source_relationships');
  });
});
