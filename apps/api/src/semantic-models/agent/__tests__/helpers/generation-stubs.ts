/**
 * Shared stubs that replay the semantic model generation graph with a stubbed
 * chat model and a stubbed discovery service (no warehouse, no paid call).
 * Tables are profiled from the in-memory ROWS and described through the
 * `describe_dataset` structured output (SMQ.6). Used by
 * `ossie-generation.spec.ts` (SMQ.4) and the Ossie 0.3 conformance replay
 * (`osi/__tests__/helpers/replay-generation.ts`, SMQ.17).
 */
import { createdModelReads } from '../../../../../test/helpers/change-history-tables';
import { NO_PROGRESS } from '../../run-progress';
import { runScope } from '../../../sources/run-sources';
import { selectionOfLegacyBody } from '../../../sources/run-selection';
import { buildAgentGraph } from '../../graph';
import { inMemoryProofRunner } from './in-memory-proof-runner';
import { ColumnInfo } from '../../../../connections/drivers/driver.interface';

const col = (name: string, dataType: string, isPrimaryKey = false): ColumnInfo => ({
  name,
  dataType,
  nativeType: dataType,
  isNullable: !isPrimaryKey,
  isPrimaryKey,
});

export const COLUMNS: Record<string, ColumnInfo[]> = {
  orders: [col('id', 'integer', true), col('customer_id', 'integer'), col('status', 'character varying'), col('amount', 'numeric')],
  customers: [col('id', 'integer', true), col('name', 'character varying')],
};

/** Sampled rows per table: what the profile step reads (no warehouse). */
export const ROWS: Record<string, Record<string, unknown>[]> = {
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

/** SMQ.8: what `propose_metrics` answers; an Error makes the call fail. */
export type MetricsAnswer = unknown | Error;

/**
 * SMQ.9: what `verify_model` (reviewer) and `repair_model` answer, one entry
 * per call in order (the last entry repeats); an Error makes that call fail.
 * Default: no findings, no edits.
 */
export interface VerifyAnswers {
  verifier?: unknown[];
  repair?: unknown[];
}

function nextAnswer(list: unknown[] | undefined, calls: number, fallback: unknown): unknown {
  if (!list || list.length === 0) return fallback;
  return list[Math.min(calls, list.length - 1)];
}

/**
 * SMQ.19: what `suggest_domains` answers; an Error makes the call fail.
 * Default: no domain, every dataset unassigned (a valid answer).
 */
export type DomainsAnswer = unknown | Error;

export function stubLlm(
  relationshipAiContext: Record<string, unknown>,
  metricsAnswer: MetricsAnswer = { metrics: [] },
  verifyAnswers: VerifyAnswers = {},
  domainsAnswer: DomainsAnswer = { domains: [], unassigned: Object.keys(COLUMNS) },
) {
  const counts = { verify_model: 0, repair_model: 0 };
  /** SMQ.9: the prompts the reviewer and the repair call received */
  const prompts: Record<'verify_model' | 'repair_model', string[]> = { verify_model: [], repair_model: [] };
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
          const table = /Table: (?:\w+\.)?(\w+)/.exec(prompt)?.[1];
          if (!table || !COLUMNS[table]) throw new Error('unexpected describe prompt');
          return { parsed: describeAnswer(table), raw: { content: '', ...usage } };
        }
        // SMQ.9: reviewer and repair answers, in call order
        if (opts?.name === 'verify_model' || opts?.name === 'repair_model') {
          const name = opts.name;
          prompts[name].push(String(messages[0]?.content ?? ''));
          const list = name === 'verify_model' ? verifyAnswers.verifier : verifyAnswers.repair;
          const answer = nextAnswer(list, counts[name], name === 'verify_model' ? { findings: [] } : { edits: [] });
          counts[name] += 1;
          if (answer instanceof Error) throw answer;
          return { parsed: answer, raw: { content: '', ...usage } };
        }
        // SMQ.19: no domains suggested by default (a valid answer)
        if (opts?.name === 'suggest_domains') {
          if (domainsAnswer instanceof Error) throw domainsAnswer;
          return { parsed: domainsAnswer, raw: { content: '', ...usage } };
        }
        // SMQ.8: no metrics proposed by default (a valid answer)
        if (opts?.name === 'propose_metrics') {
          if (metricsAnswer instanceof Error) throw metricsAnswer;
          return { parsed: metricsAnswer, raw: { content: '', ...usage } };
        }
        return { parsed: relationships, raw: { content: '', ...usage } };
      }),
    })),
    counts,
    prompts,
  };
}

export function stubDiscovery() {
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
    getTopValuesOfColumns: jest.fn(async (_c: string, _d: string, _s: string, table: string, columns: string[]) => ({
      data: columns.map((column) => [...new Set((ROWS[table] ?? []).map((r) => r[column]).filter((v) => v !== null && v !== undefined).map(String))]),
    })),
    countUniqueColumns: jest.fn(async (_c: string, _d: string, _s: string, table: string, columns: string[]) => {
      const rows = ROWS[table] ?? [];
      const counts = columns.map((column) => rows.map((r) => r[column]).filter((v) => v !== null && v !== undefined));
      return { data: { rowCount: rows.length, columns: counts.map((v) => ({ distinctCount: new Set(v.map(String)).size, nonNullCount: v.length })) } };
    }),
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
    // SMQ.7: the relationship proof over the same rows
    runRelationshipProof: jest.fn(inMemoryProofRunner(ROWS as any).runRelationshipProof),
    // SMQ.8: the metric dry run (read-only validated path); answers one value
    validateQuery: jest.fn(async () => ({ data: { ok: true }, timings: { elapsedMs: 1, connectMs: 0, reused: true } })),
    executeQuery: jest.fn(async () => ({
      data: { columns: [{ name: 'metric_value', type: 'numeric' }], rows: [[12.5]], rowCount: 1, truncated: false },
      timings: { elapsedMs: 1, connectMs: 0, reused: true },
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

export function stubPrisma() {
  const create = jest.fn(async (args: any) => ({ id: 'model-1', ...args.data }));
  const history = createdModelReads(create);
  const self: any = {
    // #638: the source row takes its key from the connection name
    dataConnection: { findMany: async ({ where }: any) => where.id.in.map((id: string) => ({ id, name: 'Shop' })) },
    semanticModel: { create, ...history.reads },
    semanticModelContextPart: { findMany: jest.fn(async () => []) },
    ...history.tables,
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


/** The part of the graph state that says what a run over one connection and database reads. */
export function oneSource(selectedTables: string[], opts: { dbType?: string; database?: string } = {}) {
  const { database = 'shop', dbType = null } = opts;
  const source = { key: 'shop', connectionId: 'conn-1', databaseName: database, dbType };
  const selection = selectionOfLegacyBody({ connectionId: 'conn-1', databaseName: database, selectedTables });
  return { ...runScope(selection, [], [source]), selectedTables };
}

export async function runGeneration(
  relationshipAiContext: Record<string, unknown>,
  opts: { metrics?: MetricsAnswer; generationSettings?: Record<string, unknown>; dbType?: string; verify?: VerifyAnswers; domains?: DomainsAnswer } = {},
) {
  const prisma = stubPrisma();
  const discovery = stubDiscovery();
  const llm = stubLlm(relationshipAiContext, opts.metrics, opts.verify, opts.domains);
  const graph = buildAgentGraph(
    llm as any,
    discovery as any,
    prisma as any,
    NO_PROGRESS,
    'run-1',
    jest.fn(),
    opts.generationSettings as any,
  );
  const final = await graph.invoke({
    ...oneSource(['public.orders', 'public.customers'], { dbType: opts.dbType }),
    userId: 'user-1',
    runId: 'run-1',
    modelName: 'Shop',
  });
  return { prisma, final, discovery, llm };
}
