import { DEFAULT_GUARD_SETTINGS } from '../../../../common/schemas/settings.schema';
import type { ContextPack, ContextPackDataset } from '../../../../ontologies/grounding/grounding.types';
import { AnswerSources } from '../../../../ontologies/sources/answer-sources';
import { QueryDatasets } from '../../../../semantic-models/sources/dataset-statement';
import { withQueryDatasets } from '../../../../semantic-models/sources/dataset-statement-discovery';
import type { QueryExecutionRecord } from '../../utils/validated-query';
import { ResearchBudget } from '../budget';
import { createInvestigationBudget } from './investigation-budget';
import { createInvestigationTools, isTooGeneric, type AcceptedSubmit, type InvestigationToolsOptions, type SubmitOptions, type ToolCallRecord } from './investigation-tools';
import { createWorkingPack } from './pack-view';

const CONN = '11111111-1111-4111-8111-111111111111';
const CONN2 = '22222222-2222-4222-8222-222222222222';

const f = (name: string, expression = name, label?: string) => ({ name, ...(label ? { label } : {}), expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } });
const table = (name: string, fields = [f('id')], db = 'shop') => ({ name, source: `${db}.public.${name}`, primary_key: ['id'], fields });
const DATASETS = [
  table('customers', [f('id'), f('region'), f('tax_ref', 'c17', 'Tax ID')]),
  table('orders', [f('id'), f('customer_id'), f('amount')]),
  table('stores'),
];
const modelOf = (datasets: unknown[]) => ({ semantic_model: [{ name: 'm', datasets }] });
const source = (key: string, connectionId: string, databaseName: string) => ({ key, connectionId, databaseName, dbType: 'postgresql' }) as never;

const packDataset = (name: string, over: Partial<ContextPackDataset> = {}): ContextPackDataset => ({
  name, source: `shop.public.${name}`, description: '', yaml: `name: ${name}\nfields:\n  - name: id\n`, role: 'candidate', matchedFields: [], score: 1, reasons: ['retrieved'], trimmed: false, ...over,
});
const EDGE = { relationshipName: 'orders_customers', fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['id'] };
const pack = (names: string[], over: Partial<ContextPack> = {}): ContextPack =>
  ({
    ontologyId: 'ont', datasets: names.map((n) => packDataset(n)), joins: { status: 'single' },
    relationships: names.includes('orders') && names.includes('customers') ? [EDGE] : [], metrics: [], valueMatches: [], warnings: [], ...over,
  }) as unknown as ContextPack;

const payloadOf = (text: string) => JSON.parse(text.split('\n')[2]);

function setup(
  over: Partial<InvestigationToolsOptions> & {
    names?: string[]; datasets?: unknown[]; found?: ContextPack; maxCalls?: number; maxProbes?: number; maxQueries?: number;
    service?: { validateQuery?: jest.Mock; executeQuery?: jest.Mock }; datasetsOnly?: boolean; sourcesList?: never[]; raw?: boolean; onTools?: (tools: Array<{ name: string }>) => void;
  } = {},
) {
  const service = {
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: undefined }),
    executeQuery: jest.fn().mockResolvedValue({ data: { columns: ['n'], rows: [[3]], rowCount: 1, truncated: false }, timings: undefined }),
    ...over.service,
  };
  const queryDatasets = new QueryDatasets(modelOf(over.datasets ?? DATASETS), over.sourcesList ?? [source('main', CONN, 'shop')]);
  const wrapped = withQueryDatasets(service, queryDatasets, { datasetsOnly: over.datasetsOnly });
  const researchBudget = new ResearchBudget({
    maxSubQuestions: 8, maxQueries: over.maxQueries ?? 20, maxLlmCalls: 40, maxConceptToolCalls: 15, maxDurationSeconds: 300, maxParallel: 3, budgetUsd: 2, intermediateRowCap: 10000,
  });
  const calls: ToolCallRecord[] = [];
  const executed: QueryExecutionRecord[] = [];
  const grounding = { buildContextPackForSubQuestion: jest.fn().mockResolvedValue(over.found ?? pack(['orders'])) };
  const joinPathResolver = { resolve: jest.fn().mockResolvedValue({ status: 'ok', tree: { datasets: [], bridgeDatasets: [], edges: [EDGE] } }) };
  const workingPack = createWorkingPack(pack(over.names ?? ['orders', 'customers']));
  const budget = createInvestigationBudget({ maxToolCallsPerSubQuestion: over.maxCalls ?? 24, maxProbesPerSubQuestion: over.maxProbes ?? 10 });
  const tools = createInvestigationTools({
    ontologyId: 'ont', grounding, joinPathResolver, workingPack, budget, researchBudget,
    discoveryService: (over.raw ? service : researchBudget.wrapDiscovery(wrapped as never)) as never,
    connection: { connectionId: CONN, databaseName: 'shop', databaseType: 'postgresql' },
    groundingSettings: { databaseType: 'postgresql' },
    probeRowCap: 100,
    denyPatterns: ['tax_?id', 'ssn'],
    onToolCall: (r) => calls.push(r),
    onExecuted: (r) => executed.push(r),
    ...over,
  } as InvestigationToolsOptions);
  over.onTools?.(tools);
  const [retrieve, probe] = tools;
  const run = async (sql: string) => {
    const text = (await probe.invoke({ sql, purpose: 'look' })) as string;
    return { text, payload: payloadOf(text) };
  };
  return { service, grounding, joinPathResolver, workingPack, budget, researchBudget, retrieve, probe, run, calls, executed };
}

describe('retrieve (#858)', () => {
  it('adds a missing dataset with its join path, and carries the working pack', async () => {
    const t = setup({ names: ['orders'], found: pack(['orders', 'customers']) });
    const text = (await t.retrieve.invoke({ query: 'customer region', need: 'dimension' })) as string;
    const p = payloadOf(text);
    expect(p.datasets.map((d: { name: string }) => d.name)).toEqual(['customers']);
    expect(p.joinPaths).toEqual([{ relationship: 'orders_customers', from: 'orders', fromColumns: ['customer_id'], to: 'customers', toColumns: ['id'], usable: true }]);
    expect(t.workingPack.pack.datasets.map((d) => d.name)).toEqual(['orders', 'customers']);
    expect(t.workingPack.pack.joins.status).toBe('ok');
    expect(t.grounding.buildContextPackForSubQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ ontologyId: 'ont', text: 'customer region', concepts: [], carryDatasets: ['orders'], settings: expect.objectContaining({ maxDatasets: 6, schemaTokenBudget: 8000 }) }),
    );
    expect(t.joinPathResolver.resolve).toHaveBeenCalledWith('ont', ['orders', 'customers']);
    expect(t.calls[0]).toMatchObject({ tool: 'retrieve', outcome: 'ok', datasetsAdded: ['customers'], metricsAdded: 0, used: 1, max: 24 });
    expect(JSON.stringify(t.calls)).not.toContain('customer region');
  });

  it.each(['all tables', 'everything', 'datasets', 'list the available data', '**'])('refuses the generic query "%s"', async (query) => {
    const t = setup();
    expect(payloadOf((await t.retrieve.invoke({ query })) as string).error.code).toBe('too_generic');
    expect(t.grounding.buildContextPackForSubQuestion).not.toHaveBeenCalled();
    expect(t.calls[0].outcome).toBe('too_generic');
  });

  it('takes a specific query, also in another script', () => {
    expect(isTooGeneric('order status')).toBe(false);
    expect(isTooGeneric('metric for churn')).toBe(false);
    expect(isTooGeneric('売上')).toBe(false);
  });

  it('says when nothing is new', async () => {
    const t = setup({ found: pack(['orders']) });
    expect(payloadOf((await t.retrieve.invoke({ query: 'order amount' })) as string).nothingNew).toBe(true);
    expect(t.calls[0].outcome).toBe('nothing_new');
  });

  it('stops at the budget and does no work over it', async () => {
    const t = setup({ maxCalls: 1 });
    await t.retrieve.invoke({ query: 'order amount' });
    expect(payloadOf((await t.retrieve.invoke({ query: 'order region' })) as string).error.code).toBe('limit_reached');
    expect(t.grounding.buildContextPackForSubQuestion).toHaveBeenCalledTimes(1);
  });

  it('two searches of one turn both stay in the pack', async () => {
    const t = setup({ names: ['orders'] });
    t.grounding.buildContextPackForSubQuestion.mockResolvedValueOnce(pack(['orders', 'customers'])).mockResolvedValueOnce(pack(['orders', 'stores']));
    await Promise.all([t.retrieve.invoke({ query: 'customer region' }), t.retrieve.invoke({ query: 'store opening' })]);
    expect(t.workingPack.pack.datasets.map((d) => d.name)).toEqual(['orders', 'customers', 'stores']);
  });

  it('a failure tells nothing of its message and keeps the pack', async () => {
    const t = setup();
    t.grounding.buildContextPackForSubQuestion.mockRejectedValue(new Error('secret text'));
    const text = (await t.retrieve.invoke({ query: 'order amount' })) as string;
    expect(text).not.toContain('secret text');
    expect(t.calls[0].outcome).toBe('error');
    expect(t.workingPack.pack.datasets).toHaveLength(2);
  });

  it('a search in flight ends when the run stops, and changes nothing', async () => {
    const stop = new AbortController();
    const t = setup({ signal: stop.signal });
    t.grounding.buildContextPackForSubQuestion.mockReturnValue(new Promise(() => undefined));
    const running = t.retrieve.invoke({ query: 'order amount' });
    setImmediate(() => stop.abort());
    expect(payloadOf((await running) as string).error.code).toBe('limit_reached');
  });
});

describe('probe_sql (#858)', () => {
  it('returns columns, rows and counts, and records no row', async () => {
    const t = setup();
    const { payload } = await t.run('SELECT count(*) AS n FROM public.orders');
    expect(payload).toEqual({ columns: [{ name: 'n', type: 'number' }], rows: [[3]], rowCount: 1, truncated: false, hiddenColumns: [] });
    expect(t.service.executeQuery).toHaveBeenCalledTimes(1);
    expect(t.service.executeQuery.mock.calls[0].slice(0, 4)).toEqual([CONN, 'SELECT count(*) AS n FROM public.orders', 100, 'shop']);
    expect(t.calls[0]).toMatchObject({ tool: 'probe_sql', outcome: 'ok', purpose: 'look', rowCount: 1, truncated: false, checks: { readOnly: 'passed', datasetsOnly: 'passed', joins: 'passed' } });
    expect(Object.keys(t.calls[0])).not.toContain('rows');
    expect(t.executed).toHaveLength(1);
    expect(t.researchBudget.queries).toBe(1);
    expect(t.budget).toMatchObject({ toolCalls: 1, probes: 1 });
    expect(t.workingPack.used.has('orders')).toBe(true);
  });

  const refused = async (t: ReturnType<typeof setup>, sql: string) => {
    const { payload } = await t.run(sql);
    expect(t.service.validateQuery).not.toHaveBeenCalled();
    expect(t.service.executeQuery).not.toHaveBeenCalled();
    expect(t.executed).toEqual([]);
    return payload.error;
  };

  it('refuses a write before any connection', async () => {
    const t = setup();
    expect((await refused(t, 'DELETE FROM public.orders')).code).toBe('not_read_only');
    expect(t.calls[0]).toMatchObject({ outcome: 'not_read_only', checks: { readOnly: 'failed', datasetsOnly: 'not_run', joins: 'not_run' } });
  });

  it('refuses a table that is no dataset, by name', async () => {
    expect(await refused(setup(), 'SELECT * FROM public.payroll')).toMatchObject({ code: 'not_a_dataset', relations: ['public.payroll'] });
  });

  it('refuses every statement when the service is not wrapped', async () => {
    expect((await refused(setup({ raw: true }), 'SELECT 1 FROM public.orders')).code).toBe('not_a_dataset');
  });

  it('refuses an undeclared join, with the two datasets', async () => {
    const e = await refused(setup(), 'SELECT count(*) FROM public.orders o JOIN public.customers c ON o.id = c.id');
    expect(e).toMatchObject({ code: 'join_not_declared', relations: ['orders', 'customers'] });
    expect(e.message).toContain('orders(customer_id) = customers(id)');
  });

  it.each([
    ['a comma join', 'SELECT count(*) FROM public.orders o, public.customers c'],
    ['a cross join', 'SELECT count(*) FROM public.orders o CROSS JOIN public.customers c'],
  ])('refuses %s', async (_n, sql) => {
    expect((await refused(setup(), sql)).code).toBe('join_not_declared');
  });

  it.each([
    ['a subquery over another dataset', 'SELECT count(*) FROM public.orders WHERE customer_id IN (SELECT id FROM public.customers)'],
    ['a union of two datasets', 'SELECT id FROM public.orders UNION ALL SELECT id FROM public.customers'],
  ])('refuses %s: its join cannot be read', async (_n, sql) => {
    expect((await refused(setup(), sql)).code).toBe('join_not_checked');
  });

  it('tells the model to search for a dataset it was not shown', async () => {
    const e = await refused(setup(), 'SELECT count(*) FROM public.orders o JOIN public.stores s ON o.id = s.id');
    expect(e.code).toBe('join_not_checked');
    expect(e.message).toContain('"public.stores" is not among the datasets shown to you');
  });

  it('runs a declared join', async () => {
    const t = setup();
    expect((await t.run('SELECT count(*) AS n FROM public.orders o JOIN public.customers c ON o.customer_id = c.id')).payload.rowCount).toBe(1);
  });

  it('refuses a statement over another connection, and one over two', async () => {
    const datasets = [...DATASETS.slice(0, 2), table('tickets', [f('id')], 'support')];
    const list = [source('shop', CONN, 'shop'), source('support', CONN2, 'support')] as never[];
    const sources = new AnswerSources({ sources: list, model: modelOf(datasets), elements: [] });
    const over = {
      datasets, sourcesList: list, groundingSettings: { sources },
      connection: { connectionId: CONN, databaseName: 'shop', databaseType: 'postgresql', sourceKey: 'shop' },
    };
    expect((await refused(setup(over), 'SELECT count(*) FROM public.tickets')).code).toBe('cross_connection');
    expect((await refused(setup(over), 'SELECT count(*) FROM public.orders o JOIN public.tickets t ON o.id = t.id')).code).toBe('cross_connection');
    expect((await refused(setup({ ...over, datasetsOnly: false }), 'SELECT count(*) FROM public.tickets')).code).toBe('cross_connection');
    // A table that is no dataset anywhere is that, whatever stands beside it
    expect((await refused(setup(over), 'SELECT 1 FROM public.tickets, public.payroll')).code).toBe('not_a_dataset');
  });

  it('keeps the row cap and the size of a result', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => [i, 'x'.repeat(500)]);
    const t = setup({ service: { executeQuery: jest.fn().mockResolvedValue({ data: { columns: ['id', 'note'], rows, rowCount: 100, truncated: true } }) } });
    const { text, payload } = await t.run('SELECT id, note FROM public.orders');
    expect(text.length).toBeLessThanOrEqual(6000);
    expect(payload.rows.length).toBeLessThan(100);
    expect(payload).toMatchObject({ rowCount: 100, truncated: true });
    expect(t.calls[0]).toMatchObject({ rowCount: 100, truncated: true });
  });

  it('gives a failed dry run as a kind, a code and a place, never the text of the database', async () => {
    const sql = 'SELECT amout FROM public.orders';
    const validateQuery = jest.fn().mockResolvedValue({ data: { ok: false, error: 'column "amout" does not exist near SECRET', code: '42703', position: 7 } });
    const t = setup({ service: { validateQuery } });
    const { text, payload } = await t.run(sql);
    expect(payload.error.code).toBe('dry_run_failed');
    expect(payload.error.message).toContain('undefined column (SQLSTATE 42703), in line 1, column 8, at `amout`');
    expect(text).not.toContain('SECRET');
    expect(t.executed).toEqual([]);
    expect(validateQuery).toHaveBeenCalledTimes(1);
  });

  it('reduces a failed execution too, also in the executed query', async () => {
    const t = setup({ service: { executeQuery: jest.fn().mockRejectedValue(Object.assign(new Error('invalid input: "Jane Doe"'), { code: '22P02' })) } });
    const { text, payload } = await t.run('SELECT id FROM public.orders');
    expect(payload.error.code).toBe('execution_failed');
    expect(text).not.toContain('Jane Doe');
    expect(t.executed).toHaveLength(1);
    expect(JSON.stringify(t.executed)).not.toContain('Jane Doe');
  });

  it('stops at the probe cap, and at the query cap of the run without a record of a query', async () => {
    const t = setup({ maxProbes: 1 });
    await t.run('SELECT id FROM public.orders');
    expect((await t.run('SELECT id FROM public.orders')).payload.error.code).toBe('limit_reached');
    expect(t.service.executeQuery).toHaveBeenCalledTimes(1);

    const none = setup({ maxQueries: 1 });
    await none.run('SELECT id FROM public.orders');
    expect((await none.run('SELECT id FROM public.orders')).payload.error.code).toBe('limit_reached');
    expect(none.executed).toHaveLength(1);
  });

  it('a statement in flight ends when the run stops', async () => {
    const stop = new AbortController();
    const executeQuery = jest.fn(() => {
      setImmediate(() => stop.abort());
      return new Promise(() => undefined);
    }) as unknown as jest.Mock;
    const t = setup({ signal: stop.signal, service: { executeQuery } });
    expect((await t.run('SELECT id FROM public.orders')).payload.error.code).toBe('limit_reached');
    expect(t.executed).toHaveLength(1);
  });

  it('gives a statement no more time than the run has left', async () => {
    const t = setup({
      researchBudget: { stopped: null, remainingMs: () => 20 },
      service: { executeQuery: jest.fn(() => new Promise(() => undefined)) as unknown as jest.Mock },
    });
    expect((await t.run('SELECT id FROM public.orders')).payload.error.code).toBe('limit_reached');
  });

  describe('columns the deny patterns hide', () => {
    const rowsOf = (columns: string[]) => ({ executeQuery: jest.fn().mockResolvedValue({ data: { columns, rows: [columns.map((c) => `v-${c}`)], rowCount: 1, truncated: false } }) });
    it.each([
      ['the column behind a field, renamed', 'SELECT id, c17 AS a FROM public.customers', ['id', 'a'], ['a']],
      ['an expression over it', 'SELECT upper(c17) AS a, region FROM public.customers', ['a', 'region'], ['a']],
      ['a star', 'SELECT * FROM public.customers', ['id', 'c17'], ['c17']],
      ['a column list of an alias', 'SELECT a FROM public.customers AS c(i, a)', ['a'], ['a']],
      ['a column list of a CTE', 'WITH x(i, a) AS (SELECT * FROM public.customers) SELECT a FROM x', ['a'], ['a']],
      ['a star in a union', "SELECT 1 AS i, 'x' AS a UNION ALL SELECT * FROM public.customers", ['i', 'a'], ['i', 'a']],
      ['a whole row of a subquery', 'SELECT x AS a FROM (SELECT * FROM public.customers) x', ['a'], ['a']],
      ['nothing of a harmless statement', 'SELECT region, count(*) AS n FROM public.customers GROUP BY region', ['region', 'n'], []],
      ['nothing in a dataset without such a field', 'WITH x(a) AS (SELECT id FROM public.orders) SELECT a FROM x', ['a'], []],
    ])('%s', async (_n, sql, columns, hidden) => {
      const t = setup({ service: rowsOf(columns) });
      const { text, payload } = await t.run(sql);
      expect(payload.hiddenColumns).toEqual(hidden);
      for (const c of hidden) expect(text).not.toContain(`v-${c}`);
      for (const c of columns.filter((x) => !hidden.includes(x))) expect(text).toContain(`v-${c}`);
    });
  });

  it('never shows the query of a query dataset, and hides what it derives from a sensitive column', async () => {
    const query = { name: 'recent', source: 'SELECT id, ssn AS a FROM public.orders WHERE amount > 4711', primary_key: ['id'], fields: [f('id'), f('a')], custom_extensions: [{ vendor_name: 'KNECTA', data: JSON.stringify({ source_keys: ['main'] }) }] };
    const datasets = [...DATASETS, query];
    const t = setup({ datasets, names: ['orders'], service: { executeQuery: jest.fn().mockResolvedValue({ data: { columns: ['id', 'a'], rows: [[1, 'v-a']], rowCount: 1, truncated: false } }) } });
    t.workingPack.pack.datasets.push(packDataset('recent', { source: '', sourceKind: 'query', sourceTables: ['public.orders'] }));
    const { text, payload } = await t.run('SELECT id, a FROM recent');
    expect(t.service.executeQuery.mock.calls[0][1]).toContain('4711');
    expect(payload.hiddenColumns).toEqual(['a']);
    expect(text).not.toMatch(/4711|v-a/);
    expect(JSON.stringify([t.calls, t.executed])).not.toContain('4711');
    expect(t.executed[0].queryDatasets).toEqual(['recent']);
  });
});

describe('submit (#859)', () => {
  const METRIC = { name: 'revenue', expression: 'SUM(orders.amount)', description: '', synonyms: [], datasets: ['orders'] };
  const ONE = { data: { columns: ['n'], rows: [[3]], rowCount: 1, truncated: false } };
  const EMPTY = { data: { columns: ['id'], rows: [], rowCount: 0, truncated: false } };

  function submitSetup(over: Parameters<typeof setup>[0] = {}, options: Partial<SubmitOptions> = {}) {
    const accepted: AcceptedSubmit[] = [];
    const answered: QueryExecutionRecord[] = [];
    let submitTool: { invoke(args: unknown): Promise<unknown> } | undefined;
    const t = setup({
      ...over,
      submit: { rowCap: 500, guards: DEFAULT_GUARD_SETTINGS, today: '2026-12-25', onAccepted: (a) => accepted.push(a), onExecuted: (r) => answered.push(r), ...options },
      onTools: (tools) => (submitTool = tools.find((x) => x.name === 'submit') as never),
    });
    const submit = async (args: Record<string, unknown>) => payloadOf((await submitTool!.invoke(args)) as string);
    return { ...t, submit, accepted, answered };
  }

  it('is built only when asked for', () => {
    const names: string[][] = [];
    setup({ onTools: (tools) => names.push(tools.map((x) => x.name)) });
    submitSetup();
    expect(names).toEqual([['retrieve', 'probe_sql']]);
  });

  it('accepts a statement, runs it once with the row cap of the answer, and hands it over with its checks', async () => {
    const t = submitSetup();
    const sql = 'SELECT COUNT(*) AS n FROM public.orders';
    expect(await t.submit({ sql, measures: [], assumptions: ['all orders'] })).toEqual({ accepted: true });
    expect(t.service.executeQuery.mock.calls.map((c) => c[2])).toEqual([500]);
    expect(t.accepted).toEqual([expect.objectContaining({ kind: 'statement', sql, datasets: ['orders'], relationships: [], assumptions: ['all orders'], result: expect.objectContaining({ rowCount: 1 }) })]);
    expect(t.calls[0]).toMatchObject({
      tool: 'submit', outcome: 'accepted', rowCount: 1,
      checks: { readOnly: 'passed', datasetsOnly: 'passed', joins: 'passed', fanOut: 'passed', metrics: 'passed', emptyResult: 'passed' },
    });
    expect(t.answered).toHaveLength(1);
    expect(t.executed).toHaveLength(0);
  });

  it.each([
    ['not_read_only', 'DELETE FROM public.orders'],
    ['not_a_dataset', 'SELECT * FROM public.staff'],
    ['join_not_declared', 'SELECT c.region, COUNT(*) AS n FROM public.orders o JOIN public.customers c ON o.amount = c.id GROUP BY c.region'],
    ['fan_out', 'SELECT SUM(c.id) AS s FROM public.customers c JOIN public.orders o ON o.customer_id = c.id'],
    ['metric_adapted', 'SELECT AVG(orders.amount) AS revenue FROM public.orders'],
  ])('returns %s and sends nothing', async (code, sql) => {
    const t = submitSetup({ names: ['orders', 'customers'] });
    t.workingPack.pack = { ...t.workingPack.pack, metrics: [METRIC] } as never;
    expect(await t.submit({ sql, measures: [], assumptions: [] })).toMatchObject({ accepted: false, code });
    expect(t.service.validateQuery).not.toHaveBeenCalled();
    expect(t.service.executeQuery).not.toHaveBeenCalled();
    expect(t.accepted).toEqual([]);
    expect(t.calls[0].outcome).toBe(code);
  });

  it('a declared metric takes its definition; the switch turns the check off', async () => {
    const sql = 'SELECT AVG(orders.amount) AS mean FROM public.orders';
    const on = submitSetup();
    on.workingPack.pack = { ...on.workingPack.pack, metrics: [METRIC] } as never;
    const answer = await on.submit({ sql, measures: ['revenue'], assumptions: [] });
    expect(answer).toMatchObject({ code: 'metric_adapted', names: ['revenue'] });
    expect(answer.message).toContain(METRIC.expression);
    const off = submitSetup({}, { guards: { ...DEFAULT_GUARD_SETTINGS, metricConformance: { ...DEFAULT_GUARD_SETTINGS.metricConformance, enabled: false } } });
    off.workingPack.pack = on.workingPack.pack;
    expect(await off.submit({ sql, measures: ['revenue'], assumptions: [] })).toEqual({ accepted: true });
    expect(off.calls[0]).toMatchObject({ checks: { metrics: 'off' } });
  });

  it('gives a failed dry run and a failed execution as codes, with no text of the database', async () => {
    for (const [code, service] of [
      ['dry_run_failed', { validateQuery: jest.fn().mockResolvedValue({ data: { ok: false, error: 'column "x9" does not exist near SECRET' }, timings: undefined }) }],
      ['execution_failed', { executeQuery: jest.fn().mockRejectedValue(new Error('division by zero SECRET')) }],
    ] as const) {
      const t = submitSetup({ service });
      const answer = await t.submit({ sql: 'SELECT COUNT(*) AS n FROM public.orders', measures: [], assumptions: [] });
      expect(answer.code).toBe(code);
      expect(JSON.stringify([answer, t.calls])).not.toContain('SECRET');
      expect(t.accepted).toEqual([]);
    }
  });

  it('returns an empty filter once; the second time the empty result is the answer', async () => {
    const executeQuery = jest.fn(async (_c: string, sql: string) => (/COUNT/i.test(sql) ? { data: { columns: ['n'], rows: [[0]], rowCount: 1, truncated: false } } : EMPTY));
    const t = submitSetup({ service: { executeQuery: executeQuery as never } });
    t.workingPack.pack = pack([], { datasets: [packDataset('customers', { yaml: 'name: customers\nfields:\n  - name: id\n  - name: region\n' })] });
    const args = { sql: "SELECT id FROM public.customers WHERE region = 'Atlantis'", measures: [], assumptions: [] };
    expect(await t.submit(args)).toMatchObject({ code: 'empty_filter' });
    expect(await t.submit(args)).toEqual({ accepted: true });
    expect(t.accepted).toHaveLength(1);
    expect(t.accepted[0]).toMatchObject({ emptyResultProbe: { outcome: 'unmatched' } });
  });

  it('a result check that fails is inconclusive, and the rows are kept', async () => {
    const t = submitSetup({}, { guards: { ...DEFAULT_GUARD_SETTINGS, get emptyResultProbe(): never { throw new Error('SECRET'); } } as never });
    expect(await t.submit({ sql: 'SELECT COUNT(*) AS n FROM public.orders', measures: [], assumptions: [] })).toEqual({ accepted: true });
    expect(t.calls[0]).toMatchObject({ checks: { emptyResult: 'inconclusive' } });
  });

  it('asks for a search before "cannot answer", once', async () => {
    const t = submitSetup();
    const args = { measures: [], assumptions: [], cannotAnswer: { reason: 'no_matching_data', missing: ['returns'] } };
    expect(await t.submit(args)).toMatchObject({ code: 'look_again_first' });
    expect(await t.submit(args)).toEqual({ accepted: true });
    expect(t.accepted).toEqual([{ kind: 'cannot_answer', reason: 'no_matching_data', missing: ['returns'], assumptions: [] }]);
    const searched = submitSetup();
    await searched.retrieve.invoke({ query: 'returned goods' });
    expect(await searched.submit(args)).toEqual({ accepted: true });
  });

  describe('a measure that does not exist (#1140)', () => {
    const giveUp = async (cannotAnswer: Record<string, unknown>) => {
      const t = submitSetup();
      await t.retrieve.invoke({ query: 'returned goods' });
      expect(await t.submit({ measures: [], assumptions: [], cannotAnswer: { missing: ['returns'], ...cannotAnswer } })).toEqual({ accepted: true });
      return t.accepted[0] as Extract<AcceptedSubmit, { kind: 'cannot_answer' }>;
    };

    it('keeps the nearest measure of no_matching_data, as one line of at most 160 characters', async () => {
      const accepted = await giveUp({ reason: 'no_matching_data', nearest: { what: `gross\n  amount ${'x'.repeat(250)}`, basis: 'per\torder' } });
      expect(accepted.nearest!.what).toBe(`gross amount ${'x'.repeat(147)}`);
      expect(accepted.nearest!.what).toHaveLength(160);
      expect(accepted.nearest!.basis).toBe('per order');
    });

    it('drops it with another reason, and leaves it out when not given', async () => {
      expect(await giveUp({ reason: 'no_join_path', nearest: { what: 'amount', basis: 'per order' } })).not.toHaveProperty('nearest');
      expect(await giveUp({ reason: 'no_matching_data' })).not.toHaveProperty('nearest');
    });

    it('records the substitution declared with a statement, and none when not declared', async () => {
      const sql = 'SELECT COUNT(*) AS n FROM public.orders';
      const t = submitSetup();
      expect(await t.submit({ sql, measures: [], assumptions: [], substitution: { asked: 'returns', used: 'order\ncount', basis: 'all orders' } })).toEqual({ accepted: true });
      expect(t.accepted[0]).toMatchObject({ kind: 'statement', substitution: { asked: 'returns', used: 'order count', basis: 'all orders' } });
      const plain = submitSetup();
      await plain.submit({ sql, measures: [], assumptions: [] });
      expect(plain.accepted[0]).not.toHaveProperty('substitution');
    });
  });

  it('takes a statement or a reason, never both or none', async () => {
    const t = submitSetup();
    for (const args of [{}, { sql: 'SELECT 1 AS n FROM public.orders', cannotAnswer: { reason: 'no_join_path', missing: [] } }]) {
      expect(await t.submit({ measures: [], assumptions: [], ...args })).toMatchObject({ code: 'invalid_arguments' });
    }
    expect(t.service.executeQuery).not.toHaveBeenCalled();
  });

  it('the source changes guard refuses before the statement is sent', async () => {
    const cannotAnswer = { reason: 'source_changed' } as never;
    const t = submitSetup({}, { sourceChanges: async () => cannotAnswer });
    expect(await t.submit({ sql: 'SELECT COUNT(*) AS n FROM public.orders', measures: [], assumptions: [] })).toMatchObject({ code: 'source_changed' });
    expect(t.accepted).toEqual([{ kind: 'refused', cannotAnswer }]);
    expect(t.service.executeQuery).not.toHaveBeenCalled();
  });

  describe('the period of a statement (#962, #855)', () => {
    const SQL = "SELECT COUNT(*) AS n FROM public.orders WHERE order_date >= DATE '2026-07-01' AND order_date < DATE '2026-10-01'";
    const timed = () =>
      pack([], {
        datasets: [
          packDataset('orders', {
            yaml: 'name: orders\nfields:\n  - name: order_date\n    expression:\n      dialects:\n        - { dialect: ANSI_SQL, expression: order_date }\n    ai_context: { data_type: date }\n',
          }),
        ],
        timeRanges: [{ dataset: 'orders', field: 'order_date', min: '2023-01-02', max: '2026-05-31', refreshedAt: '2026-12-25T01:00:00.000Z' }],
      });
    const run = async (options: Partial<SubmitOptions>) => {
      const t = submitSetup({ service: { executeQuery: jest.fn().mockResolvedValue({ data: { columns: ['n'], rows: [[0]], rowCount: 1, truncated: false } }) } }, options);
      t.workingPack.pack = timed();
      expect(await t.submit({ sql: SQL, measures: [], assumptions: [] })).toEqual({ accepted: true });
      return t.accepted[0] as Extract<AcceptedSubmit, { kind: 'statement' }>;
    };

    it('marks the coverage as assumed when the question names no period', async () => {
      const accepted = await run({ periodFromQuestion: false });
      expect(accepted.periodCoverage).toMatchObject({ overlap: 'none', filters: [{ overlap: 'none', assumed: true }] });
    });

    it('leaves it as it was for a stated period', async () => {
      const accepted = await run({});
      expect(accepted.periodCoverage).toMatchObject({ overlap: 'none', filters: [{ overlap: 'none' }] });
      expect(accepted.periodCoverage!.filters[0]).not.toHaveProperty('assumed');
    });

    it('other reasons to refuse are not affected', async () => {
      const t = submitSetup({}, { periodFromQuestion: false });
      await t.retrieve.invoke({ query: 'returned goods' });
      expect(await t.submit({ measures: [], assumptions: [], cannotAnswer: { reason: 'no_matching_data', missing: ['returns'] } })).toEqual({ accepted: true });
    });
  });

  it('counts toward the calls of the sub-question, and does nothing over them', async () => {
    const t = submitSetup({ maxCalls: 1, service: { executeQuery: jest.fn().mockResolvedValue(ONE) } });
    await t.run('SELECT COUNT(*) AS n FROM public.orders');
    expect(await t.submit({ sql: 'SELECT COUNT(*) AS n FROM public.orders', measures: [], assumptions: [] })).toMatchObject({ code: 'limit_reached' });
    expect(t.service.executeQuery).toHaveBeenCalledTimes(1);
  });
});
