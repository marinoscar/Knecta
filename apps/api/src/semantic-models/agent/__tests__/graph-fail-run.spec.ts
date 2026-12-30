/**
 * The whole generation graph with a stubbed chat model, a fake discovery
 * service over in-memory tables and an in-memory Prisma. No network, no
 * warehouse, no paid call.
 *
 * SMQ.2 (#310): a run whose assembled model has a fatal structural issue ends
 * `failed` and saves no model; a run with one failing table completes with
 * warnings and lists the table with a reason code.
 * SMQ.6 (#314): tables are profiled before they are described; the report has
 * the profile summary and describe counters; a deny-pattern column's values
 * reach no prompt and no value reaches the logs.
 */
import { changeHistoryTables } from '../../../../test/helpers/change-history-tables';
import { NO_PROGRESS } from '../run-progress';
import { oneSource } from './helpers/generation-stubs';
import { ConsoleLogger, Logger, LoggerService } from '@nestjs/common';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, BaseMessage } from '@langchain/core/messages';
import { ChatResult } from '@langchain/core/outputs';
import { buildAgentGraph, routeAfterValidation } from '../graph';
import { SemanticModelRunReport } from '../report/run-report';
import { knectaValue } from '../osi/knecta-extensions';
import { validateOssieDocument } from '../osi/ossie-schema-validator';
import type { ProfileColumnSpec } from '../../../discovery/table-profile-sql';
import { inMemoryProofRunner } from './helpers/in-memory-proof-runner';

type Responder = (prompt: string) => string;

/**
 * Metrics now come only from propose_metrics and check_metrics (SMQ.8), which
 * reject a metric without dialects before it reaches the model. To reach the
 * fatal path, the `badModel` run slips such a metric into the assembled model
 * just before the real structural validator reads it.
 */
const mockBadModel = { on: false };
jest.mock('../validation/structural-validator', () => {
  const actual = jest.requireActual('../validation/structural-validator');
  return {
    ...actual,
    validateAndFixModel: (model: any) => {
      if (mockBadModel.on) {
        const def = model?.semantic_model?.[0];
        if (def) def.metrics = [...(def.metrics ?? []), { name: 'broken_metric', expression: { dialects: [] } }];
      }
      return actual.validateAndFixModel(model);
    },
  };
});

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

/** Values no log line, report or prompt may contain. */
const EMAIL_SENTINEL = 'sentinel-7f3a@example.invalid';
const SEGMENT_SENTINEL = 'SEGMENT-SENTINEL-9b2c';

const COLUMNS: Record<string, { name: string; dataType: string; isPrimaryKey: boolean }[]> = {
  customers: [
    { name: 'id', dataType: 'integer', isPrimaryKey: true },
    { name: 'name', dataType: 'integer', isPrimaryKey: false },
    { name: 'email', dataType: 'character varying', isPrimaryKey: false },
    { name: 'segment', dataType: 'character varying', isPrimaryKey: false },
    { name: 'legacy_flag', dataType: 'character varying', isPrimaryKey: false },
  ],
  orders: [
    { name: 'id', dataType: 'integer', isPrimaryKey: true },
    { name: 'customer_id', dataType: 'integer', isPrimaryKey: false },
  ],
};

const ROWS: Record<string, Record<string, unknown>[]> = {
  customers: Array.from({ length: 6 }, (_, i) => ({
    id: i + 1,
    name: 100 + i,
    email: `${i}${EMAIL_SENTINEL}`,
    segment: i % 2 === 0 ? SEGMENT_SENTINEL : 'Retail',
    legacy_flag: null,
  })),
  orders: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, customer_id: (i % 3) + 1 })),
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
    listTables: jest.fn(async () => ({
      data: Object.keys(COLUMNS).map((name) => ({ name, schema: 'public', database: 'mydb', type: 'TABLE', rowCountEstimate: ROWS[name].length })),
    })),
    listColumns: jest.fn(async (_c: string, _d: string, _s: string, table: string) => ({
      data: (COLUMNS[table] ?? []).map((c) => ({ ...c, nativeType: c.dataType, isNullable: !c.isPrimaryKey })),
    })),
    getTableComment: jest.fn(async () => ({ data: null })),
    listUniqueConstraints: jest.fn(async (_c: string, _d: string, _s: string, table: string) => ({ data: table === 'customers' ? [['email']] : [] })),
    profileColumnStats: jest.fn(async (_c: string, _d: string, _s: string, table: string, specs: ProfileColumnSpec[]) => {
      const rows = ROWS[table] ?? [];
      return {
        data: {
          sampledRows: rows.length,
          columns: specs.map((s) => {
            const vals = rows.map((r) => r[s.name]).filter((v) => v !== null && v !== undefined && String(v).trim() !== '');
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
    // SMQ.7: the relationship proof over the same rows
    runRelationshipProof: jest.fn(inMemoryProofRunner(ROWS).runRelationshipProof),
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
    dataConnection: { findMany: async ({ where }: any) => where.id.in.map((id: string) => ({ id, name: 'Shop' })) },
    semanticModel: {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `model-${models.length + 1}`, ...data };
        models.push(row);
        return row;
      }),
      // Read back for the change history
      findUnique: jest.fn(async ({ where }: any) => models.filter((m) => m.id === where.id).map((m) => ({ model: m.model, modelVersion: 1 }))[0] ?? null),
    },
    semanticModelContextPart: { findMany: jest.fn(async () => []) },
    ...changeHistoryTables(),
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

/** The column evidence section of a describe prompt (the examples below it are not columns). */
function evidenceOf(prompt: string): string {
  const start = prompt.indexOf('## Column evidence');
  const end = prompt.indexOf('## Rules');
  return start >= 0 && end > start ? prompt.slice(start, end) : prompt;
}

/** A describe answer for every column listed in the prompt's evidence. */
function describeAnswer(prompt: string, table: string): string {
  const names = [...evidenceOf(prompt).matchAll(/^\{"name":"([^"]+)"/gm)].map((m) => m[1]);
  return JSON.stringify({
    dataset: { name: table, label: table, description: `The ${table} table.`, synonyms: [], instructions: null },
    fields: names.map((n) => ({ name: n, label: n, description: `The ${n} column.`, is_time: false, synonyms: [] })),
  });
}

/**
 * SMQ.7: the model picks candidate ids or proposes pairs by exact names. The
 * declared key orders.customer_id → customers.id is kept whatever it says.
 * `badModel` proposes a pair to a dataset that does not exist (dropped and
 * counted); a metric without dialects is slipped into its assembled model
 * (a fatal issue, see `mockBadModel`).
 */
function relationshipsAnswer(badModel: boolean): string {
  return JSON.stringify({
    selected_candidate_ids: [],
    proposed_relationships: badModel
      ? [{ from: 'orders', from_columns: ['customer_id'], to: 'clients', to_columns: ['id'] }]
      : [],
    model_ai_context: { instructions: 'Orders and customers', synonyms: [] },
  });
}

function responder(opts: { badModel?: boolean; failOrders?: boolean }): Responder {
  return (prompt) => {
    // SMQ.9: the reviewer answers one finding tied to an element, without a fix (no repair)
    if (prompt.startsWith('You review a semantic model')) {
      return JSON.stringify({ findings: [{ elementKey: 'customers.name', kind: 'wrong_description', message: 'Field descriptions are thin', suggestedFix: null }] });
    }
    if (prompt.startsWith('You are finalizing an OSI semantic model')) {
      if (!prompt.includes('mydb.public.orders')) return JSON.stringify({ selected_candidate_ids: [] });
      return relationshipsAnswer(!!opts.badModel);
    }
    // SMQ.19: no domain suggested (a valid answer)
    if (prompt.startsWith('You group the datasets')) return JSON.stringify({ domains: [], unassigned: ['customers', 'orders'] });
    if (prompt.startsWith('You propose business metrics')) return JSON.stringify({ metrics: [] });
    if (prompt.startsWith('You describe one database table')) {
      if (prompt.includes('Table: public.orders')) return opts.failOrders ? 'I cannot do that' : describeAnswer(prompt, 'orders');
      if (prompt.includes('Table: public.customers')) return describeAnswer(prompt, 'customers');
    }
    throw new Error('unexpected prompt');
  };
}

async function runGraph(opts: { badModel?: boolean; failOrders?: boolean; proveRelationships?: boolean }) {
  mockBadModel.on = !!opts.badModel;
  const llm = new StubChatModel(responder(opts));
  const discovery = fakeDiscovery();
  const prisma = fakePrisma();
  const tables = ['public.customers', 'public.orders'];
  const graph = buildAgentGraph(
    llm as any, discovery as any, prisma as any, NO_PROGRESS,
    'run-1', () => undefined,
    opts.proveRelationships === undefined ? {} : { proveRelationships: opts.proveRelationships },
  );
  const final: any = await graph.invoke({
    ...oneSource(tables, { database: 'mydb' }), userId: 'user-1', runId: 'run-1', modelName: 'Shop', instructions: null, osiSpecText: '',
  } as any);
  return { final, prisma, llm, discovery, run: prisma.runs.get('run-1'), report: prisma.runs.get('run-1').report as SemanticModelRunReport & Record<string, unknown> };
}

const PHASES = [
  'read_context', 'profile_tables', 'collect_evidence', 'describe_datasets', 'discover_relationships', 'generate_relationships',
  'prove_relationships', 'suggest_domains', 'propose_metrics', 'check_metrics', 'assemble_model', 'verify_model',
];

describe('semantic model agent graph (SMQ.2, SMQ.6)', () => {
  const env = process.env.SEMANTIC_MODEL_CONCURRENCY;
  beforeAll(() => { process.env.SEMANTIC_MODEL_CONCURRENCY = '1'; });
  afterAll(() => {
    if (env === undefined) delete process.env.SEMANTIC_MODEL_CONCURRENCY;
    else process.env.SEMANTIC_MODEL_CONCURRENCY = env;
  });

  it('fails the run and saves no model when the assembled model has a fatal issue', async () => {
    const { final, prisma, run, report } = await runGraph({ badModel: true });

    expect(prisma.semanticModel.create).not.toHaveBeenCalled();
    expect(prisma.models).toHaveLength(0);
    expect(run.status).toBe('failed');
    expect(run.semanticModelId).toBeUndefined();
    expect(run.errorMessage).toMatch(/fatal issue/);
    expect(run.completedAt).toBeInstanceOf(Date);
    expect(final.semanticModelId).toBeNull();

    expect(report.version).toBe(1);
    expect(report.outcome).toBe('failed');
    expect(report.validation.fatal.some((f) => f.includes('broken_metric'))).toBe(true);
    // SMQ.7: the invented dataset name never reached the document; it is counted
    expect(report.relationships.droppedNames).toBe(1);
    expect(report.review).toEqual({ ran: false, skippedReason: 'fatal_validation_issues', findings: [] });
    // Fields a later version wrote are kept
    expect(report.futureField).toEqual({ kept: true });
    expect(report.phases.map((p) => p.name)).toEqual(PHASES);
    expect(report.phases.find((p) => p.name === 'verify_model')?.status).toBe('failed');
  });

  it('completes with warnings when one table fails after one retry, listing it with a reason code', async () => {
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
    expect(report.review.findings).toEqual([
      expect.objectContaining({ elementKey: 'customers.name', elementKind: 'field', source: 'reviewer', kind: 'wrong_description', message: 'Field descriptions are thin', status: 'open' }),
    ]);

    const profile = report.phases.find((p) => p.name === 'profile_tables')!;
    expect(profile).toMatchObject({ status: 'done', llmCalls: 0 });
    expect(profile.warehouseQueries).toBeGreaterThan(0);

    const describePhase = report.phases.find((p) => p.name === 'describe_datasets')!;
    expect(describePhase.status).toBe('partial');
    // customers once, orders twice (one retry)
    expect(describePhase.llmCalls).toBe(3);
    expect(describePhase.promptTokens).toBe(300);
    expect(describePhase.completionTokens).toBe(30);
    expect(describePhase.warehouseQueries).toBe(0);
    expect(report.describe).toMatchObject({ calls: 3, batches: 2, retries: 1, droppedNames: 0, fieldsWithoutSynonyms: 5 });
    const total = report.phases.reduce((a, p) => a + p.llmCalls, 0);
    expect(total).toBe(llm.calls.length);
  });

  it('completes cleanly and records the profile summary and fields to review', async () => {
    const { run, report, prisma } = await runGraph({});
    expect(run.status).toBe('completed');
    expect(prisma.models).toHaveLength(1);
    expect(report.outcome).toBe('completed');
    expect(report.datasets.failed).toEqual([]);
    expect(report.relationships.kept).toBe(1);
    expect(report.phases.map((p) => p.name)).toEqual(PHASES);
    // SMQ.8: no metric was proposed, so there was nothing to check. SCE.13: this graph has nowhere to put claims
    expect(report.phases.filter((p) => !['read_context', 'check_metrics', 'collect_evidence'].includes(p.name)).every((p) => p.status === 'done')).toBe(true);
    // The run has no context
    expect(report.phases.find((p) => p.name === 'read_context')?.status).toBe('skipped');
    expect(report.phases.find((p) => p.name === 'collect_evidence')?.status).toBe('skipped');
    expect(report.phases.find((p) => p.name === 'check_metrics')?.status).toBe('skipped');
    expect(report.metrics).toMatchObject({ kept: 0, rejected: 0, answer: 'empty', proposed: 0 });
    // SMQ.7: the declared key was proven
    expect(report.relationships).toMatchObject({
      proofEnabled: true,
      declared: 1,
      checks: { passed: 1, inconclusive: 0, failed: 0, notChecked: 0 },
    });
    expect(report.phases.find((p) => p.name === 'prove_relationships')!.warehouseQueries).toBeGreaterThan(0);

    // SMQ.5: one element row per dataset, field, relationship and metric
    const els = prisma.elements as any[];
    const kinds = new Set(els.map((e) => e.kind));
    expect(kinds.has('dataset')).toBe(true);
    expect(kinds.has('field')).toBe(true);
    expect(els.every((e) => e.semanticModelId === prisma.models[0].id && e.runId === 'run-1')).toBe(true);
    expect(els.filter((e) => e.kind !== 'relationship').every((e) => e.reviewStatus === 'needs_review' && e.checkStatus === 'not_checked')).toBe(true);
    // SMQ.7: a declared key that fully matches is passed and accepted, with numbers as evidence
    const rel = els.find((e) => e.kind === 'relationship');
    expect(rel).toMatchObject({ origin: 'declared', checkStatus: 'passed', reviewStatus: 'accepted', inModel: true });
    expect(rel.evidence).toMatchObject({ containment: { ratio: 1 }, orphanRows: 0, cardinality: 'many_to_one', castUsed: false });
    expect(rel.evidence.decoys).toMatchObject({ status: 'passed', count: 1 });
    expect(els.filter((e) => e.kind !== 'relationship').every((e) => e.origin === 'generated')).toBe(true);

    expect(report.profile?.sampleRows).toBe(1000);
    const customers = report.profile!.tables.find((t) => t.table === 'public.customers')!;
    expect(customers).toMatchObject({
      status: 'profiled', sampledRows: 6, columns: 5, inconclusiveColumns: 0,
      allEmptyColumns: ['legacy_flag'], uniqueKeys: [{ columns: ['email'], basis: 'declared' }],
    });
    expect(report.describe?.needsReview).toEqual([{ elementKey: 'customers.legacy_flag', reasonCode: 'all_empty' }]);

    const model = prisma.models[0].model as any;
    const ds = model.semantic_model[0].datasets.find((d: any) => d.name === 'customers');
    expect(ds.primary_key).toEqual(['id']);
    // A declared constraint fills unique_keys; six rows are too few for sample evidence
    expect(ds.unique_keys).toEqual([['email']]);
    const legacy = ds.fields.find((f: any) => f.name === 'legacy_flag');
    expect(legacy.description).toBe('No description: the column is empty in every row');
    // Low-cardinality text keeps sample data (in the Knecta extension since SMQ.4); a deny-pattern column has none
    const segment = ds.fields.find((f: any) => f.name === 'segment');
    expect(segment.ai_context).not.toHaveProperty('sample_data');
    expect(knectaValue(segment, 'sample_data')).toEqual(expect.arrayContaining(['Retail']));
    expect(knectaValue(ds.fields.find((f: any) => f.name === 'email'), 'sample_data') ?? []).toEqual([]);
    // The stored document matches the Ossie 0.1.1 schema (SMQ.4)
    expect(validateOssieDocument(model).problems).toEqual([]);
    // No per-table metrics from the describe step (SMQ.8 owns metrics)
    expect(model.semantic_model[0].metrics).toEqual([]);
  });

  it('with the proof switched off keeps relationships not_checked and runs no proof statement (SMQ.7)', async () => {
    const { report, prisma, discovery } = await runGraph({ proveRelationships: false });
    expect(discovery.runRelationshipProof).not.toHaveBeenCalled();
    expect(report.relationships).toMatchObject({ kept: 1, proofEnabled: false, checks: { notChecked: 1 } });
    expect(report.phases.find((p) => p.name === 'prove_relationships')!.status).toBe('skipped');
    const rel = (prisma.elements as any[]).find((e) => e.kind === 'relationship');
    expect(rel).toMatchObject({ checkStatus: 'not_checked', reviewStatus: 'needs_review', inModel: true });
  });

  it('sends no deny-pattern value to any prompt and logs no value', async () => {
    const lines: string[] = [];
    const capture: LoggerService = {
      log: (...a: unknown[]) => { lines.push(a.map(String).join(' ')); },
      warn: (...a: unknown[]) => { lines.push(a.map(String).join(' ')); },
      error: (...a: unknown[]) => { lines.push(a.map(String).join(' ')); },
      debug: (...a: unknown[]) => { lines.push(a.map(String).join(' ')); },
      verbose: (...a: unknown[]) => { lines.push(a.map(String).join(' ')); },
    };
    Logger.overrideLogger(capture);
    try {
      const { llm, report } = await runGraph({});
      const describePrompts = llm.calls.filter((p) => p.startsWith('You describe one database table'));
      expect(describePrompts.length).toBe(2);
      // The deny-pattern column is in the prompt with its evidence, never its values
      expect(describePrompts.some((p) => p.includes('{"name":"email"'))).toBe(true);
      expect(llm.calls.join('\n')).not.toContain(EMAIL_SENTINEL);
      // The low-cardinality column's values do reach the describe prompt...
      expect(describePrompts.some((p) => p.includes(SEGMENT_SENTINEL))).toBe(true);
      // ...but never a log line or the report
      expect(lines.length).toBeGreaterThan(0);
      const logged = lines.join('\n');
      expect(logged).not.toContain(SEGMENT_SENTINEL);
      expect(logged).not.toContain(EMAIL_SENTINEL);
      expect(JSON.stringify(report)).not.toContain(SEGMENT_SENTINEL);
      expect(JSON.stringify(report)).not.toContain(EMAIL_SENTINEL);
    } finally {
      Logger.overrideLogger(new ConsoleLogger());
    }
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
