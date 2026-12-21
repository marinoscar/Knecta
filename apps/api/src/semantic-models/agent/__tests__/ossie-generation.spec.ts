/**
 * SMQ.4 (#312): every model the generator writes matches the official Ossie
 * 0.1.1 schema. The whole graph runs with a stubbed chat model and a stubbed
 * discovery service (no warehouse, no paid call): tables are profiled and
 * described (SMQ.6), and the document handed to Prisma is validated.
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

/** Sampled rows per table: what the profile step reads (no warehouse). */
const ROWS: Record<string, Record<string, unknown>[]> = {
  orders: Array.from({ length: 10 }, (_, i) => ({ id: i + 1, customer_id: (i % 3) + 1, status: 'open', amount: 10 * (i + 1) })),
  customers: Array.from({ length: 3 }, (_, i) => ({ id: i + 1, name: `Customer ${i + 1}` })),
};

/** What a well-behaved model answers for one table (the describe_datasets output shape). */
function describeAnswer(table: string) {
  return {
    dataset: {
      name: table,
      label: table === 'orders' ? 'Customer Orders' : 'Customers',
      description: `The ${table} table`,
      synonyms: [table],
      instructions: null,
    },
    fields: COLUMNS[table].map((c) => ({
      name: c.name,
      label: c.name.replace(/_/g, ' '),
      description: `${c.name} column`,
      is_time: false,
      synonyms: [c.name.replace(/_/g, ' ')],
    })),
  };
}

function stubLlm(relationshipAiContext: Record<string, unknown>) {
  const usage = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
  const relationships = {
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
  };
  return {
    invoke: jest.fn(async () => ({ content: 'OK', ...usage })),
    withStructuredOutput: jest.fn((_schema: unknown, opts?: { name?: string }) => ({
      invoke: jest.fn(async (messages: Array<{ content: unknown }>) => {
        if (opts?.name === 'describe_dataset') {
          const prompt = String(messages[0]?.content ?? '');
          const table = /Table: (?:public\.)?(\w+)/.exec(prompt)?.[1];
          if (!table || !COLUMNS[table]) throw new Error('unexpected describe prompt');
          return { parsed: describeAnswer(table), raw: { content: '', ...usage } };
        }
        return { parsed: relationships, raw: { content: '', ...usage } };
      }),
    })),
  };
}

function stubDiscovery() {
  return {
    listTables: jest.fn(async () => ({
      data: Object.keys(COLUMNS).map((name) => ({ name, schema: 'public', database: 'shop', type: 'TABLE', rowCountEstimate: ROWS[name].length })),
    })),
    listColumns: jest.fn(async (_c: string, _d: string, _s: string, table: string) => ({ data: COLUMNS[table] })),
    getTableComment: jest.fn(async () => ({ data: null })),
    listUniqueConstraints: jest.fn(async () => ({ data: [] })),
    profileColumnStats: jest.fn(async (_c: string, _d: string, _s: string, table: string, specs: Array<{ name: string }>) => {
      const rows = ROWS[table] ?? [];
      return {
        data: {
          sampledRows: rows.length,
          columns: specs.map((s) => {
            const vals = rows.map((r) => r[s.name]).filter((v) => v !== null && v !== undefined);
            return { distinctCount: new Set(vals.map(String)).size, emptyCount: rows.length - vals.length, min: null, max: null };
          }),
        },
      };
    }),
    getTopColumnValues: jest.fn(async (_c: string, _d: string, _s: string, table: string, column: string) => ({
      data: [...new Set((ROWS[table] ?? []).map((r) => r[column]).filter((v) => v !== null && v !== undefined).map(String))],
    })),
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
      findUnique: jest.fn(async () => ({ report: null })),
    },
  };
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
