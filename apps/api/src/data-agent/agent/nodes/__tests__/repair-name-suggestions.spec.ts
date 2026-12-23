import { SqlErrorLog } from '../../../diagnostics/sql-error-log';
import { createExecutorNode } from '../executor.node';
import { createValidateNode } from '../validate.node';

/** DA3.5 (#172): the one repair call gets the closest real names from the context pack. */

const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };

const DATASETS = [
  {
    name: 'orders',
    source: 'shop.orders',
    description: 'Orders',
    yaml: 'name: orders\nfields:\n  - name: order_id\n  - name: customer_id\n  - name: amount\n',
  },
  {
    name: 'customers',
    source: 'shop.customers',
    description: 'Customers',
    yaml: 'name: customers\nfields:\n  - name: customer_id\n  - name: customer_name\n',
  },
];
const PACK = {
  datasets: DATASETS.map((d) => ({ ...d, role: 'candidate', matchedFields: [], score: 1, reasons: ['retrieved'], trimmed: false })),
  relationships: [],
  verifiedExamples: [],
} as any;

// ─── Executor ───

function executorState(fullSql: string) {
  return {
    plan: {
      complexity: 'simple',
      intent: 'Names',
      steps: [{ id: 1, description: 'Customer names', strategy: 'sql', dependsOn: [], datasets: ['customers'], expectedOutput: 'x' }],
    },
    querySpecs: [{ stepId: 1, description: 'Customer names', fullSql, expectedColumns: [], notes: '', datasetsUsed: ['customers'] }],
    joinPlan: { relevantDatasets: DATASETS, joinPaths: [], notes: '' },
    contextPack: PACK,
    stepResults: null,
    toolCalls: [],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
    databaseType: 'postgresql',
  } as any;
}

function executor(discovery: any, repairText = 'SELECT customer_name FROM shop.customers') {
  const invoke = jest.fn().mockResolvedValue({ content: repairText, usage_metadata: {} });
  const llm = { invoke, bindTools: jest.fn() };
  const tracer = {
    trace: jest.fn(async (_i: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ response: await fn() })),
  };
  const node = createExecutorNode(llm, {}, discovery, { executeCode: jest.fn() } as any, 'conn', 'db', jest.fn(), tracer as any);
  const repairPrompt = () => invoke.mock.calls[0][0][1].content as string;
  return { node, invoke, repairPrompt };
}

const okExecute = jest.fn().mockResolvedValue({
  data: { columns: ['customer_name'], rows: [['Ann']], rowCount: 1, truncated: false },
  timings,
});

describe('executor repair: name suggestions', () => {
  it('puts the closest names in the repair prompt and records them on the step result', async () => {
    const discovery = {
      validateQuery: jest
        .fn()
        .mockResolvedValueOnce({ data: { ok: false, error: 'column "cust_name" does not exist' }, timings })
        .mockResolvedValueOnce({ data: { ok: true }, timings }),
      executeQuery: okExecute,
    };
    const { node, invoke, repairPrompt } = executor(discovery);
    const result = await node(executorState('SELECT cust_name FROM shop.customers'));

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(repairPrompt()).toContain('Unknown name: cust_name. Closest names in the ontology: customer_name.');
    expect(result.stepResults![0]).toMatchObject({ repaired: true, repairSuggestions: ['customer_name'] });
  });

  it('says no similar name exists when none is close, and still repairs at most once', async () => {
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: false, error: 'column "zzz_qqq" does not exist' }, timings }),
      executeQuery: jest.fn(),
    };
    const { node, invoke, repairPrompt } = executor(discovery, 'SELECT zzz_qqq FROM shop.customers');
    const result = await node(executorState('SELECT zzz_qqq FROM shop.customers'));

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(discovery.validateQuery).toHaveBeenCalledTimes(2);
    expect(discovery.executeQuery).not.toHaveBeenCalled();
    expect(repairPrompt()).toContain('No similar name exists in the ontology.');
    expect(repairPrompt()).toContain('Do not substitute an unrelated column');
    expect(result.stepResults![0].repairSuggestions).toEqual([]);
  });

  it('leaves the prompt unchanged and records nothing for an unrecognised error', async () => {
    const discovery = {
      validateQuery: jest
        .fn()
        .mockResolvedValueOnce({ data: { ok: false, error: 'syntax error at or near "FORM"' }, timings })
        .mockResolvedValueOnce({ data: { ok: true }, timings }),
      executeQuery: okExecute,
    };
    const { node, repairPrompt } = executor(discovery);
    const result = await node(executorState('SELECT customer_name FORM shop.customers'));

    expect(repairPrompt()).not.toContain('Unknown name');
    expect(result.stepResults![0].repairSuggestions).toBeUndefined();
  });
});

// ─── Validate (simple tier) ───

function routerQuery(sql: string) {
  return {
    sql,
    description: 'Customer names',
    datasetsUsed: ['customers'],
    relationshipsUsed: [],
    measureDatasets: [],
    groupByColumns: [],
    expectedColumns: ['customer_name'],
    reconcileSql: null,
    chart: null,
    assumptions: [],
    timeWindow: null,
    filters: [],
  };
}

function validate(validateQuery: jest.Mock, repairs: any[], sqlErrors: SqlErrorLog | null = null) {
  const queue = [...repairs];
  const structuredInvoke = jest.fn(async () => ({ parsed: queue.shift() ?? null, raw: { usage_metadata: {} } }));
  const repairLlm = { withStructuredOutput: jest.fn(() => ({ invoke: structuredInvoke })) };
  const resolver = {
    getTopology: jest.fn().mockResolvedValue({ datasets: ['orders', 'customers'], edges: [] }),
    resolve: jest.fn().mockResolvedValue({ status: 'single', tree: { datasets: ['customers'], bridgeDatasets: [], edges: [] } }),
  };
  const tracer = {
    trace: jest.fn(async (_i: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ response: await fn() })),
  };
  const node = createValidateNode(
    repairLlm,
    resolver as any,
    { getDatasetsByNames: jest.fn().mockResolvedValue([]) } as any,
    { validateQuery } as any,
    'ont-1',
    'conn-1',
    'db',
    jest.fn(),
    tracer as any,
    false,
    sqlErrors,
  );
  const repairPrompt = () => (structuredInvoke.mock.calls[0] as any)[0].map((m: any) => m.content).join('\n') as string;
  return { node, structuredInvoke, repairPrompt };
}

function validateState(sql: string) {
  return {
    userQuestion: 'Customer names',
    databaseType: 'snowflake',
    clarificationRound: 0,
    routerQuery: routerQuery(sql),
    contextPack: PACK,
    relevantDatasetDetails: DATASETS,
    userPreferences: [],
    conversationContext: '',
    routing: { fastPath: true, route: 'simple', tier: 'simple', escalated: false, repairs: 0 },
  } as any;
}

describe('validate (simple_query_repair): name suggestions', () => {
  it('puts the closest names in the repair prompt and in routing', async () => {
    const validateQuery = jest
      .fn()
      .mockResolvedValueOnce({ data: { ok: false, error: "SQL compilation error:\ninvalid identifier 'CUST_NAME'" }, timings })
      .mockResolvedValue({ data: { ok: true }, timings });
    const { node, structuredInvoke, repairPrompt } = validate(validateQuery, [
      routerQuery('SELECT customer_name FROM shop.customers'),
    ]);
    const out = await node(validateState('SELECT cust_name FROM shop.customers'));

    expect(structuredInvoke).toHaveBeenCalledTimes(1);
    expect(repairPrompt()).toContain('Unknown name: CUST_NAME. Closest names in the ontology: customer_name.');
    expect(out.routing).toMatchObject({ tier: 'simple', repairs: 1, escalated: false, repairSuggestions: ['customer_name'] });
  });

  it('records the suggestions when it escalates, after exactly one repair', async () => {
    const validateQuery = jest
      .fn()
      .mockResolvedValue({ data: { ok: false, error: "SQL compilation error:\ninvalid identifier 'CUST_NAME'" }, timings });
    const { node, structuredInvoke } = validate(validateQuery, [routerQuery('SELECT cust_name FROM shop.customers')]);
    const out = await node(validateState('SELECT cust_name FROM shop.customers'));

    expect(structuredInvoke).toHaveBeenCalledTimes(1);
    expect(out.routing).toMatchObject({ tier: 'analytical', escalated: true, repairs: 1, repairSuggestions: ['customer_name'] });
  });

  it('adds nothing for an unrecognised warehouse error', async () => {
    const validateQuery = jest
      .fn()
      .mockResolvedValueOnce({ data: { ok: false, error: 'SQL compilation error: syntax error line 1' }, timings })
      .mockResolvedValue({ data: { ok: true }, timings });
    const { node, repairPrompt } = validate(validateQuery, [routerQuery('SELECT customer_name FROM shop.customers')]);
    const out = await node(validateState('SELECT customer_name FORM shop.customers'));

    expect(repairPrompt()).not.toContain('Unknown name');
    expect(out.routing?.repairSuggestions).toBeUndefined();
  });
});

describe('validate: recorded dry run errors (DIAG2.2, #544)', () => {
  const failed = { data: { ok: false, error: "SQL compilation error: error line 1 at position 7\ninvalid identifier 'CUSTOMER_NAME'", code: '904' }, timings };
  const entry = { kind: 'simple_query', stepId: 1, stage: 'validate', engine: 'snowflake', category: 'unknown_column', engineCode: '000904', identifiers: ['customer_name'] };
  const SQL = 'SELECT customer_name FROM shop.customers';

  it('records the error a repair replaced as the first attempt', async () => {
    const log = new SqlErrorLog();
    const validateQuery = jest.fn().mockResolvedValueOnce(failed).mockResolvedValue({ data: { ok: true }, timings });
    await validate(validateQuery, [routerQuery(SQL)], log).node(validateState(SQL));
    expect(log.list()).toEqual([expect.objectContaining({ ...entry, attempt: 'first' })]);
  });

  it('records both errors when the repair fails too, and one final error when no repair came back', async () => {
    const both = new SqlErrorLog();
    await validate(jest.fn().mockResolvedValue(failed), [routerQuery(SQL)], both).node(validateState(SQL));
    expect(both.list().map((e) => e.attempt)).toEqual(['first', 'final']);
    const none = new SqlErrorLog();
    await validate(jest.fn().mockResolvedValue(failed), [], none).node(validateState(SQL));
    expect(none.list().map((e) => e.attempt)).toEqual(['final']);
  });
});
