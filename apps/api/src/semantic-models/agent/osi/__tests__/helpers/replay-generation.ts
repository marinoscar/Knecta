/**
 * Replays the semantic model generation graph with a stubbed chat model and a
 * stubbed discovery service (no warehouse, no paid call) and returns the
 * document handed to Prisma: the "replayed generated model" of the Ossie 0.3
 * conformance check (SMQ.17, #325). The stubs follow
 * `agent/__tests__/ossie-generation.spec.ts` (SMQ.4).
 */
import { buildAgentGraph } from '../../../graph';
import { ColumnInfo } from '../../../../../connections/drivers/driver.interface';

const col = (name: string, dataType: string, isPrimaryKey = false): ColumnInfo => ({
  name,
  dataType,
  nativeType: dataType,
  isNullable: !isPrimaryKey,
  isPrimaryKey,
});

const COLUMNS: Record<string, ColumnInfo[]> = {
  orders: [col('id', 'integer', true), col('customer_id', 'integer'), col('status', 'character varying'), col('amount', 'numeric')],
  customers: [col('id', 'integer', true), col('name', 'character varying')],
};

const field = (name: string, label: string) => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
  label,
  description: `${label} column`,
  ai_context: { synonyms: [label.toLowerCase()] },
});

/** What a well-behaved model answers per table (the generation prompt's shape). */
function datasetAnswer(table: string) {
  const fields = COLUMNS[table].map((c) => field(c.name, c.name.replace(/_/g, ' ')));
  return {
    dataset: {
      name: table,
      source: `shop.public.${table}`,
      label: table === 'orders' ? 'Customer Orders' : 'Customers',
      primary_key: ['id'],
      description: `The ${table} table`,
      ai_context: { synonyms: [table] },
      fields,
    },
    metrics:
      table === 'orders'
        ? [
            {
              name: 'total_amount',
              expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(public.orders.amount)' }] },
              description: 'Total order amount',
              ai_context: { synonyms: ['revenue'] },
            },
          ]
        : [],
  };
}

function stubLlm(relationshipAiContext: Record<string, unknown>) {
  const usage = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
  return {
    invoke: jest.fn(async (messages: Array<{ content: unknown }>) => {
      const prompt = String(messages[0]?.content ?? '');
      const table = /## Table: (?:public\.)?(\w+)/.exec(prompt)?.[1];
      if (prompt.includes('Generate a JSON object for this table') && table && COLUMNS[table]) {
        return { content: JSON.stringify(datasetAnswer(table)), ...usage };
      }
      return { content: 'OK', ...usage };
    }),
    withStructuredOutput: jest.fn(() => ({
      invoke: jest.fn(async () => ({
        parsed: {
          relationships: [
            {
              name: 'orders_to_customers',
              from: 'orders',
              to: 'customers',
              from_columns: ['customer_id'],
              to_columns: ['id'],
              ai_context: relationshipAiContext,
            },
          ],
          model_metrics: [],
          model_ai_context: { instructions: 'Shop model', synonyms: ['shop'] },
        },
        raw: { content: '', ...usage },
      })),
    })),
  };
}

function stubDiscovery() {
  return {
    listColumns: jest.fn(async (_c: string, _d: string, _s: string, table: string) => ({ data: COLUMNS[table] })),
    getForeignKeys: jest.fn(async () => ({
      data: [
        {
          constraintName: 'orders_customer_fk',
          fromSchema: 'public',
          fromTable: 'orders',
          fromColumns: ['customer_id'],
          toSchema: 'public',
          toTable: 'customers',
          toColumns: ['id'],
        },
      ],
    })),
    getSampleData: jest.fn(async (_c: string, _d: string, _s: string, table: string) => ({
      data: { columns: COLUMNS[table].map((c) => c.name), rows: [] },
    })),
    getColumnStats: jest.fn(async () => ({ data: { sampleValues: ['open'], distinctCount: 2, nullCount: 0 } })),
    getDistinctColumnValues: jest.fn(async () => ['open', 'closed']),
    getColumnValueOverlap: jest.fn(async () => ({
      data: {
        childDistinctCount: 10,
        childNullCount: 0,
        childSampleSize: 10,
        parentDistinctCount: 10,
        overlapCount: 10,
        overlapRatio: 1,
        nullRatio: 0,
      },
    })),
  };
}

function stubPrisma() {
  return {
    semanticModel: { create: jest.fn(async (args: any) => ({ id: 'model-1', ...args.data })) },
    semanticModelRun: {
      update: jest.fn(async (_args: any) => ({})),
      // SMQ.2: the persist and fail-run nodes read the stored report before writing it
      findUnique: jest.fn(async () => ({ report: null })),
    },
  };
}

const service = { updateRunProgress: jest.fn().mockResolvedValue(undefined) };

export async function replayGeneration(relationshipAiContext: Record<string, unknown>) {
  const prisma = stubPrisma();
  const graph = buildAgentGraph(
    stubLlm(relationshipAiContext) as any,
    stubDiscovery() as any,
    prisma as any,
    service as any,
    'conn-1',
    'user-1',
    'shop',
    ['public'],
    ['public.orders', 'public.customers'],
    'run-1',
    jest.fn(),
  );
  const final = await graph.invoke({
    connectionId: 'conn-1',
    userId: 'user-1',
    databaseName: 'shop',
    selectedSchemas: ['public'],
    selectedTables: ['public.orders', 'public.customers'],
    runId: 'run-1',
    modelName: 'Shop',
  });
  return { prisma, final };
}

/** The model document the replayed generation would store. */
export async function replayGeneratedModel(): Promise<Record<string, unknown>> {
  const { prisma } = await replayGeneration({ source: 'database_constraint', confidence: 'high', overlap_ratio: 1 });
  if (prisma.semanticModel.create.mock.calls.length !== 1) {
    // SMQ.2: a fatal issue (structural or Ossie schema) ends the run as failed with no model stored
    const runUpdate = (prisma.semanticModelRun.update.mock.calls[0] as any[] | undefined)?.[0]?.data;
    throw new Error(
      `The replayed generation did not store a model (run status ${String(runUpdate?.status)}, ` +
        `fatal: ${JSON.stringify(runUpdate?.report?.validation?.fatal ?? [])})`,
    );
  }
  return (prisma.semanticModel.create.mock.calls[0] as any[])[0].data.model;
}
