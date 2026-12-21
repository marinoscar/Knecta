/**
 * SMQ.2 (#310): a run whose assembled model has a fatal structural issue ends
 * `failed` and saves no model; a run with one failing table completes with
 * warnings and lists the table with a reason code. The whole agent graph runs
 * with a stubbed chat model, a fake discovery service and an in-memory Prisma.
 */
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, BaseMessage } from '@langchain/core/messages';
import { ChatResult } from '@langchain/core/outputs';
import { buildAgentGraph, routeAfterValidation } from '../graph';
import { SemanticModelRunReport } from '../report/run-report';

type Responder = (prompt: string) => string;

/** A chat model that answers from a function of the prompt. No network. */
class StubChatModel extends BaseChatModel {
  calls: string[] = [];
  constructor(private readonly responder: Responder) {
    super({});
  }
  _llmType(): string {
    return 'stub';
  }
  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    const prompt = messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
    this.calls.push(prompt);
    const text = this.responder(prompt);
    const message = new AIMessage({
      content: text,
      usage_metadata: { input_tokens: 100, output_tokens: 10, total_tokens: 110 },
    });
    return { generations: [{ text, message }], llmOutput: {} };
  }
}

const COLUMNS: Record<string, { name: string; dataType: string; isPrimaryKey: boolean }[]> = {
  customers: [
    { name: 'id', dataType: 'integer', isPrimaryKey: true },
    { name: 'name', dataType: 'integer', isPrimaryKey: false },
  ],
  orders: [
    { name: 'id', dataType: 'integer', isPrimaryKey: true },
    { name: 'customer_id', dataType: 'integer', isPrimaryKey: false },
  ],
};

function fakeDiscovery() {
  return {
    getForeignKeys: jest.fn(async () => ({
      data: [{
        constraintName: 'fk_orders_customer',
        fromSchema: 'public', fromTable: 'orders', fromColumns: ['customer_id'],
        toSchema: 'public', toTable: 'customers', toColumns: ['id'],
      }],
    })),
    listColumns: jest.fn(async (_c: string, _d: string, _s: string, table: string) => ({
      data: (COLUMNS[table] ?? []).map((c) => ({ ...c, nativeType: c.dataType, isNullable: !c.isPrimaryKey })),
    })),
    getSampleData: jest.fn(async () => ({ data: { columns: [], rows: [] } })),
    getColumnStats: jest.fn(async () => ({ data: { distinctCount: 3, nullCount: 0, totalCount: 3, sampleValues: [] } })),
    getDistinctColumnValues: jest.fn(async () => []),
    getColumnValueOverlap: jest.fn(async () => ({
      data: { childDistinctCount: 3, childNullCount: 0, childSampleSize: 3, parentDistinctCount: 3, overlapCount: 3, overlapRatio: 1, nullRatio: 0 },
    })),
  };
}

function fakePrisma() {
  const runs = new Map<string, any>([['run-1', { id: 'run-1', status: 'executing', report: { futureField: { kept: true } } }]]);
  const models: any[] = [];
  const elements: any[] = [];
  const self: any = {
    runs,
    models,
    elements,
    $transaction: jest.fn(async (fn: (tx: any) => unknown) => fn(self)),
    semanticModelElement: {
      findMany: jest.fn(async () => []),
      update: jest.fn(),
      createMany: jest.fn(async ({ data }: any) => {
        elements.push(...data);
        return { count: data.length };
      }),
    },
    semanticModel: {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `model-${models.length + 1}`, ...data };
        models.push(row);
        return row;
      }),
    },
    semanticModelRun: {
      findUnique: jest.fn(async ({ where }: any) => runs.get(where.id) ?? null),
      update: jest.fn(async ({ where, data }: any) => {
        const row = { ...(runs.get(where.id) ?? { id: where.id }), ...data };
        runs.set(where.id, row);
        return row;
      }),
    },
  };
  return self;
}

const field = (name: string) => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
  label: name,
  ai_context: { synonyms: [] },
});

function datasetAnswer(table: string, primaryKey: string[]): string {
  return JSON.stringify({
    dataset: {
      name: table,
      label: table,
      source: `mydb.public.${table}`,
      primary_key: primaryKey,
      fields: COLUMNS[table].map((c) => field(c.name)),
      ai_context: { synonyms: [] },
    },
    metrics: [],
  });
}

const RELATIONSHIPS_ANSWER = JSON.stringify({
  relationships: [{
    name: 'orders_to_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'],
  }],
  model_metrics: [],
  model_ai_context: { instructions: 'Orders and customers', synonyms: [] },
});

function responder(opts: { customersPk?: string[]; failOrders?: boolean }): Responder {
  return (prompt) => {
    if (prompt.startsWith('Review this OSI semantic model')) return 'QUALITY_ISSUES:\n1. Field descriptions are thin';
    if (prompt.startsWith('You are finalizing an OSI semantic model')) {
      // Only offer the join when both datasets were generated
      return prompt.includes('mydb.public.orders') ? RELATIONSHIPS_ANSWER : JSON.stringify({ relationships: [], model_metrics: [] });
    }
    if (prompt.includes('## Table: public.orders')) {
      return opts.failOrders ? 'I cannot do that' : datasetAnswer('orders', ['id']);
    }
    if (prompt.includes('## Table: public.customers')) return datasetAnswer('customers', opts.customersPk ?? ['id']);
    throw new Error('unexpected prompt');
  };
}

async function runGraph(opts: { customersPk?: string[]; failOrders?: boolean }) {
  const llm = new StubChatModel(responder(opts));
  const discovery = fakeDiscovery();
  const prisma = fakePrisma();
  const semanticModelsService = { updateRunProgress: jest.fn().mockResolvedValue(undefined) };
  const tables = ['public.customers', 'public.orders'];
  const graph = buildAgentGraph(
    llm as any, discovery as any, prisma as any, semanticModelsService as any,
    'conn-1', 'user-1', 'mydb', ['public'], tables, 'run-1', () => undefined,
  );
  const final: any = await graph.invoke({
    connectionId: 'conn-1', userId: 'user-1', databaseName: 'mydb', selectedSchemas: ['public'],
    selectedTables: tables, runId: 'run-1', modelName: 'Shop', instructions: null, osiSpecText: '',
  } as any);
  return { final, prisma, llm, discovery, run: prisma.runs.get('run-1'), report: prisma.runs.get('run-1').report as SemanticModelRunReport & Record<string, unknown> };
}

describe('semantic model agent graph (SMQ.2)', () => {
  const env = process.env.SEMANTIC_MODEL_CONCURRENCY;
  beforeAll(() => { process.env.SEMANTIC_MODEL_CONCURRENCY = '1'; });
  afterAll(() => {
    if (env === undefined) delete process.env.SEMANTIC_MODEL_CONCURRENCY;
    else process.env.SEMANTIC_MODEL_CONCURRENCY = env;
  });

  it('fails the run and saves no model when the assembled model has a fatal issue', async () => {
    const { final, prisma, run, report } = await runGraph({ customersPk: ['customer_key'] });

    expect(prisma.semanticModel.create).not.toHaveBeenCalled();
    expect(prisma.models).toHaveLength(0);
    expect(run.status).toBe('failed');
    expect(run.semanticModelId).toBeUndefined();
    expect(run.errorMessage).toMatch(/fatal issue/);
    expect(run.completedAt).toBeInstanceOf(Date);
    expect(final.semanticModelId).toBeNull();

    expect(report.version).toBe(1);
    expect(report.outcome).toBe('failed');
    expect(report.validation.fatal.some((f) => f.includes('customer_key'))).toBe(true);
    expect(report.review).toEqual({ ran: false, skippedReason: 'fatal_validation_issues', findings: [] });
    // Fields a later version wrote are kept
    expect(report.futureField).toEqual({ kept: true });
    expect(report.phases.map((p) => p.name)).toEqual([
      'discover_and_generate', 'discover_relationships', 'generate_relationships', 'assemble_model', 'validate_model',
    ]);
    expect(report.phases.find((p) => p.name === 'validate_model')?.status).toBe('failed');
  });

  it('completes with warnings when one table fails, listing it with a reason code', async () => {
    const { prisma, run, report, llm } = await runGraph({ failOrders: true });

    expect(run.status).toBe('completed');
    expect(prisma.models).toHaveLength(1);
    expect(prisma.models[0].status).toBe('ready');
    expect(run.semanticModelId).toBe(prisma.models[0].id);

    expect(report.outcome).toBe('completed_with_warnings');
    expect(report.datasets).toEqual({
      selected: 2,
      generated: 1,
      failed: [{ table: 'public.orders', reasonCode: 'invalid_response', message: expect.any(String) }],
    });
    expect(report.validation.fatal).toEqual([]);
    expect(report.review.ran).toBe(true);
    expect(report.review.findings).toEqual([{ message: 'Field descriptions are thin' }]);

    const discover = report.phases.find((p) => p.name === 'discover_and_generate')!;
    expect(discover.status).toBe('partial');
    expect(discover.llmCalls).toBe(2);
    expect(discover.promptTokens).toBe(200);
    expect(discover.completionTokens).toBe(20);
    expect(discover.warehouseQueries).toBeGreaterThan(0);
    const total = report.phases.reduce((a, p) => a + p.llmCalls, 0);
    expect(total).toBe(llm.calls.length);
  });

  it('completes cleanly when every table is generated and the review ran', async () => {
    const { run, report, prisma } = await runGraph({});
    expect(run.status).toBe('completed');
    expect(prisma.models).toHaveLength(1);
    expect(report.outcome).toBe('completed');
    expect(report.datasets.failed).toEqual([]);
    expect(report.relationships.kept).toBe(1);
    expect(report.phases.every((p) => p.status === 'done')).toBe(true);

    // SMQ.5: one element row per dataset, field, relationship and metric
    const els = prisma.elements as any[];
    const kinds = new Set(els.map((e) => e.kind));
    expect(kinds.has('dataset')).toBe(true);
    expect(kinds.has('field')).toBe(true);
    expect(els.every((e) => e.semanticModelId === prisma.models[0].id && e.runId === 'run-1')).toBe(true);
    expect(els.every((e) => e.reviewStatus === 'needs_review' && e.checkStatus === 'not_checked')).toBe(true);
    const rel = els.find((e) => e.kind === 'relationship');
    expect(rel).toBeDefined();
    expect(['declared', 'inferred', 'model_suggested']).toContain(rel.origin);
    expect(els.filter((e) => e.kind !== 'relationship').every((e) => e.origin === 'generated')).toBe(true);
  });
});

describe('routeAfterValidation', () => {
  const base = { semanticModel: { semantic_model: [] }, validation: { fatal: [], warnings: [], autoFixes: [] } } as any;
  it('persists a model without fatal issues', () => {
    expect(routeAfterValidation(base)).toBe('persist_model');
  });
  it('fails on a fatal issue, a missing model or missing validation', () => {
    expect(routeAfterValidation({ ...base, validation: { fatal: ['x'], warnings: [], autoFixes: [] } })).toBe('fail_run');
    expect(routeAfterValidation({ ...base, semanticModel: null })).toBe('fail_run');
    expect(routeAfterValidation({ ...base, validation: null })).toBe('fail_run');
  });
});
