/**
 * SMQ.4 (#312): every model the generator writes matches the official Ossie
 * 0.1.1 schema. The whole graph runs with a stubbed chat model and a stubbed
 * discovery service (no warehouse, no paid call); the document handed to
 * Prisma is validated.
 */
import { buildAgentGraph, routeAfterValidation } from '../graph';
import { createValidateModelNode } from '../nodes/validate-model';
import { validateOssieDocument } from '../osi/ossie-schema-validator';
import { readKnectaExtension } from '../osi/knecta-extensions';
import { ColumnInfo } from '../../../connections/drivers/driver.interface';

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
  const self: any = {
    semanticModel: { create: jest.fn(async (args: any) => ({ id: 'model-1', ...args.data })) },
    semanticModelRun: {
      update: jest.fn(async (_args: any) => ({})),
      findUnique: jest.fn(async () => ({ report: null })),
    },
    // SMQ.5: the model, its element rows and the run are written in one transaction
    $transaction: jest.fn(async (fn: (tx: any) => unknown) => fn(self)),
    semanticModelElement: {
      findMany: jest.fn(async () => []),
      createMany: jest.fn(async ({ data }: any) => ({ count: data.length })),
    },
  };
  return self;
}

const service = { updateRunProgress: jest.fn().mockResolvedValue(undefined) };

async function runGraph(relationshipAiContext: Record<string, unknown>) {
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

describe('generation writes Ossie 0.1.1 documents (SMQ.4)', () => {
  it('the stored document validates, with Knecta values in the extension and the result recorded', async () => {
    const { prisma, final } = await runGraph({ source: 'database_constraint', confidence: 'high', overlap_ratio: 1 });

    expect(prisma.semanticModel.create).toHaveBeenCalledTimes(1);
    const data = prisma.semanticModel.create.mock.calls[0][0].data;
    const result = validateOssieDocument(data.model);
    expect(result.problems).toEqual([]);
    expect(result.valid).toBe(true);
    expect(data.model.version).toBe('0.1.1');
    expect(data).toMatchObject({ specVersion: '0.1.1', specValid: true, specProblems: [] });
    expect(data.specValidatedAt).toBeInstanceOf(Date);
    expect(final.specValidation).toMatchObject({ valid: true, specVersion: '0.1.1' });

    // The run report is stored with the same write that completes the run (SMQ.2)
    const runUpdate = prisma.semanticModelRun.update.mock.calls[0][0];
    expect(runUpdate.data).toMatchObject({ status: 'completed', semanticModelId: 'model-1' });
    expect(runUpdate.data.report).toMatchObject({ version: 1, validation: { fatal: [] } });

    const def = data.model.semantic_model[0];
    const orders = def.datasets.find((d: any) => d.name === 'orders');
    expect(orders.label).toBeUndefined();
    expect(readKnectaExtension(orders)).toEqual({ label: 'Customer Orders' });
    const id = orders.fields.find((f: any) => f.name === 'id');
    expect(id.ai_context).not.toHaveProperty('data_type');
    expect(readKnectaExtension(id)).toMatchObject({ data_type: 'integer', is_primary_key: true });
    const status = orders.fields.find((f: any) => f.name === 'status');
    expect(readKnectaExtension(status).sample_data).toEqual(['open']);

    const rel = def.relationships[0];
    expect(rel.ai_context).toEqual({});
    expect(readKnectaExtension(rel)).toMatchObject({
      source: 'database_constraint',
      confidence: 'high',
      overlap_ratio: 1,
      column_types: { from_columns: { customer_id: { data_type: 'integer' } }, to_columns: { id: { data_type: 'integer' } } },
    });
  });

  it('a document the schema refuses fails the run before anything is saved', async () => {
    const node = createValidateModelNode({ invoke: jest.fn(async () => ({ content: 'OK' })) } as any, service as any, 'run-1', jest.fn());
    const model = {
      semantic_model: [
        {
          name: 'Bad',
          datasets: [
            {
              name: 'orders',
              source: 'shop.public.orders',
              fields: [{ name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] }, colour: 'red' }],
            },
          ],
        },
      ],
    };
    const state = await node({ semanticModel: model, tokensUsed: { prompt: 0, completion: 0, total: 0 } } as any);

    // No throw: the problems become fatal entries and the graph routes to fail_run (SMQ.2)
    expect(state.validation?.fatal).toEqual([
      'Ossie schema: /semantic_model/0/datasets/0/fields/0/colour unknown property "colour" (not in the Ossie 0.1.1 schema)',
    ]);
    expect(state.specValidation).toMatchObject({ valid: false, specVersion: '0.1.1' });
    expect(state.review).toMatchObject({ ran: false, skippedReason: 'fatal_validation_issues' });
    expect(state.error).toMatch(/does not match the Ossie 0\.1\.1 schema/);
    expect(routeAfterValidation({ ...(state as any), validation: state.validation } as any)).toBe('fail_run');
  });
});
