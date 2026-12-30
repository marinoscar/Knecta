/**
 * #673: regenerating a dataset whose source is a query. The real regeneration
 * service, agent service, generation graph and merge run over the in-memory
 * Prisma of the element tests; the warehouse is a read-only session spy.
 *
 * The fields are described from a profile of the query result, read in a
 * read-only session; the query is never rewritten (`source` stays byte for
 * byte), and no prompt holds its text.
 */
import { BadRequestException } from '@nestjs/common';
import { validateReadOnly } from '../../../connections/drivers/read-only-sql';
import { createRegenerationRunSchema } from '../../dto/create-regeneration-run.dto';
import { SemanticModelsService } from '../../semantic-models.service';
import { AgentService } from '../../agent/agent.service';
import { runGeneration, stubDiscovery, stubLlm } from '../../agent/__tests__/helpers/generation-stubs';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { isQueryDataset, setDatasetQuery, statedSourceKeys } from '../../sources/dataset-source';
import { queryTableName } from '../../sources/run-sources';
import { selectionOfRun } from '../../sources/run-selection';
import { outstandingFailedTables } from '../regeneration-types';
import { loadRegenerationContext } from '../load-context';
import { NO_PROGRESS } from '../../agent/run-progress';
import { storedRuns } from '../../runs/__tests__/helpers/stored-runs';
import { SemanticModelRegenerationService } from '../regeneration.service';
import { openAccess } from '../../../../test/helpers/open-access';
import { asAdmin } from '../../../../test/helpers/people';

const SHOP = '11111111-1111-4111-8111-111111111111';
const MODEL = 'model-1';
const QUERY_MARKER = 'query_marker_673r';
const ROW_MARKER = 'row_marker_673r';
/** Odd spacing on purpose: the stored text must come back byte for byte. */
const SQL = `SELECT o.customer_id,   o.status AS segment, SUM(o.amount) AS total\nFROM public.orders o\n  WHERE o.status <> '${QUERY_MARKER}'\nGROUP BY o.customer_id, o.status`;

const expression = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });

function queryDataset() {
  const dataset: any = {
    name: 'order_totals',
    source: 'placeholder',
    description: 'Written by a person',
    primary_key: ['customer_id'],
    fields: [
      { name: 'customer_id', expression: expression('customer_id') },
      { name: 'segment', expression: expression('segment') },
    ],
  };
  setDatasetQuery(dataset, SQL, ['shop']);
  return dataset;
}

async function storedModel() {
  const generated = await runGeneration({});
  const { sources: _sources, ...data } = generated.prisma.semanticModel.create.mock.calls[0][0].data;
  const prisma = createFakePrisma();
  const connections = [{ id: SHOP, name: 'Shop', dbType: 'postgresql', lastTestResult: true }];
  prisma.dataConnection = {
    findUnique: async ({ where }: any) => connections.find((c) => c.id === where.id) ?? null,
    findMany: async ({ where }: any) => connections.filter((c) => (where.AND ? where.AND[0] : where).id.in.includes(c.id)),
  };
  prisma.dataImport = { findFirst: async () => null };
  prisma.ontology = { findMany: async () => [] };
  prisma.llmTrace = { create: async () => ({ id: 'trace' }) };
  const model = JSON.parse(JSON.stringify(data.model));
  model.semantic_model[0].datasets.push(queryDataset());
  prisma.models.push({ ...data, model, id: MODEL, modelVersion: 1, connectionId: SHOP, databaseName: 'shop', sources: [] });
  prisma.sources.push({ id: 'source-shop', semanticModelId: MODEL, key: 'shop', connectionId: SHOP, databaseName: 'shop', position: 0, connection: { name: 'shop', dbType: 'postgresql' } });
  const findUnique = prisma.semanticModel.findUnique;
  prisma.semanticModel.findUnique = async (args: any) => {
    const row = await findUnique({ ...args, select: args.select && { ...args.select, sources: false } });
    return row && args.select?.sources ? { ...row, sources: [...prisma.sources] } : row;
  };
  return prisma;
}

function servicesFor(prisma: any) {
  const semanticModels = Object.assign(Object.create(SemanticModelsService.prototype), {
    prisma,
    access: openAccess(prisma),
    getRun: async (id: string) => prisma.runs.find((r: any) => r.id === id),
  });
  return new SemanticModelRegenerationService(prisma, {} as any, semanticModels, { saveFromRun: jest.fn() } as any, storedRuns(prisma));
}

/** A read-only session over the result of the query: three columns, ten rows. */
function sessionSpy(fault?: string) {
  const statements: string[] = [];
  const close = jest.fn(async () => undefined);
  const open = jest.fn(async () => ({
    readOnlySession: true,
    describe: async (sql: string) => {
      statements.push(sql);
      if (fault) throw Object.assign(new Error(fault), { code: '42703' });
      return [
        { name: 'customer_id', dataType: 'integer' },
        { name: 'segment', dataType: 'text' },
        { name: 'total', dataType: 'numeric' },
      ];
    },
    query: async (sql: string) => {
      statements.push(sql);
      if (/^SELECT "c", "v" FROM/.test(sql)) return { columns: ['c', 'v'], rows: [[0, 'retail'], [0, ROW_MARKER]], rowCount: 2, truncated: false };
      return { columns: [], rows: [[10, 3, 0, '1', '3', 2, 0, 'a', 'b', 10, 0, '1', '9']], rowCount: 1, truncated: false };
    },
    close,
  }));
  return { open, close, statements };
}

/** The stub model, which also answers for the query dataset and keeps every prompt. */
function llmFor(prompts: string[]) {
  const llm: any = stubLlm({});
  const inner = llm.withStructuredOutput;
  llm.withStructuredOutput = jest.fn((schema: unknown, opts?: { name?: string }) => {
    const base = inner(schema, opts);
    return {
      invoke: async (messages: Array<{ content: unknown }>) => {
        const prompt = messages.map((m) => String(m.content ?? '')).join('\n');
        prompts.push(prompt);
        if (opts?.name === 'describe_dataset' && /Dataset: order_totals/.test(prompt)) {
          return {
            parsed: {
              // A model that tries to rename the dataset and to hand back a source of its own
              dataset: {
                name: 'order_totals', label: 'Order totals', description: 'Totals per customer (regenerated)', synonyms: ['totals'], instructions: null,
                source: 'DELETE FROM public.orders', primary_key: ['segment'], source_keys: ['other'],
              },
              fields: ['customer_id', 'segment', 'total'].map((name) => ({ name, label: name, description: `${name} (regenerated)`, is_time: false, synonyms: [] })),
            },
            raw: { content: '', usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
          };
        }
        return base.invoke(messages);
      },
    };
  });
  return llm;
}

async function execute(prisma: any, run: any, session: ReturnType<typeof sessionSpy>, settings: unknown = {}) {
  const prompts: string[] = [];
  const llm = llmFor(prompts);
  const discovery = { ...stubDiscovery(), openReadOnlySession: session.open };
  const agent = new AgentService(
    discovery as any,
    prisma,
    { getDefaultProvider: async () => 'openai', modelFacts: async () => [], getSemanticModelPhaseModels: async () => ({ models: llm, info: {} }) } as any,
    { getSettings: async () => settings } as any,
    { getSpecText: async () => '' } as any,
  );
  const context = await loadRegenerationContext(prisma, run);
  const { graph, initialState } = await agent.createAgentGraph(selectionOfRun(run), 'user-1', run.id, NO_PROGRESS, () => undefined, undefined, run.name, undefined, context);
  await graph.invoke(initialState as any);
  return { prompts, discovery, stored: prisma.models[0], run: prisma.runs.find((r: any) => r.id === run.id) };
}

const body = (input: Record<string, unknown>) => createRegenerationRunSchema.parse(input);
const datasetOf = (model: any, name: string) => model.model.semantic_model[0].datasets.find((d: any) => d.name === name);

describe('regenerating a query dataset (#673)', () => {
  it('scope datasets takes it: the run names it, and its stored selection holds no table', async () => {
    const prisma = await storedModel();
    const run: any = await servicesFor(prisma).createRun(MODEL, body({ scope: 'datasets', datasets: ['order_totals'] }), asAdmin('user-1'));
    expect(run.plan).toMatchObject({ scope: 'datasets', datasets: ['order_totals'], queryDatasets: ['order_totals'], tables: [queryTableName('order_totals')] });
    expect(selectionOfRun(run)).toEqual([]);
    // Neither the plan nor the run holds the query
    expect(JSON.stringify(run)).not.toContain(QUERY_MARKER);
  });

  it('describes the fields from the profile of the relation and leaves the source byte for byte', async () => {
    const prisma = await storedModel();
    const before = JSON.stringify(datasetOf(prisma.models[0], 'order_totals').custom_extensions);
    const run = await servicesFor(prisma).createRun(MODEL, body({ scope: 'datasets', datasets: ['order_totals'] }), asAdmin('user-1'));
    const session = sessionSpy();
    const { prompts, discovery, stored, run: ended } = await execute(prisma, run, session);

    expect(ended.status).toBe('completed');
    const dataset = datasetOf(stored, 'order_totals');
    expect(dataset.source).toBe(SQL);
    expect(isQueryDataset(dataset)).toBe(true);
    expect(statedSourceKeys(dataset)).toEqual(['shop']);
    expect(before).toContain('source_kind');
    expect(JSON.stringify(dataset.custom_extensions)).toContain('source_kind');
    expect(dataset.primary_key).toEqual(['customer_id']);
    // The new result column became a field
    expect(dataset.fields.map((f: any) => f.name).sort()).toEqual(['customer_id', 'segment', 'total']);

    // Read in a read-only session, every statement a read over the relation, and the session closed
    expect(session.open).toHaveBeenCalledWith(SHOP, 'shop', expect.objectContaining({ statementTimeoutMs: 30_000 }));
    expect(session.statements.length).toBeGreaterThan(1);
    for (const sql of session.statements) {
      expect(sql).toContain(SQL);
      expect(() => validateReadOnly(sql, { dialect: 'postgresql' })).not.toThrow();
    }
    expect(session.close).toHaveBeenCalledTimes(session.open.mock.calls.length);
    // No catalog read and no table profile for it
    expect(discovery.listColumns).not.toHaveBeenCalled();
    expect(discovery.profileColumnStats).not.toHaveBeenCalled();

    // The prompt names the dataset and the tables it reads, never the query
    const describe = prompts.find((p) => /Dataset: order_totals/.test(p))!;
    expect(describe).toContain('Dataset: order_totals (a query over public.orders)');
    for (const prompt of prompts) expect(prompt).not.toContain(QUERY_MARKER);
    // The other datasets were not touched
    expect(datasetOf(stored, 'orders').description).toBe('The orders table');
  });

  it('the time limit of its statements is semanticModel.queryDatasets.testTimeoutSeconds', async () => {
    const prisma = await storedModel();
    const run = await servicesFor(prisma).createRun(MODEL, body({ scope: 'datasets', datasets: ['order_totals'] }), asAdmin('user-1'));
    const session = sessionSpy();
    await execute(prisma, run, session, { semanticModel: { queryDatasets: { testTimeoutSeconds: 7 } } });
    expect(session.open).toHaveBeenCalledWith(SHOP, 'shop', expect.objectContaining({ statementTimeoutMs: 7_000 }));
  });

  it('a query that fails is a failed entry with a reason, and failed_tables takes it again', async () => {
    const prisma = await storedModel();
    const service = servicesFor(prisma);
    const run = await service.createRun(MODEL, body({ scope: 'datasets', datasets: ['order_totals'] }), asAdmin('user-1'));
    const { stored, run: ended } = await execute(prisma, run, sessionSpy('column "status" does not exist'));

    const failed = ended.report.datasets.failed;
    expect(failed).toEqual([expect.objectContaining({ table: queryTableName('order_totals'), sourceKind: 'query', dataset: 'order_totals', reasonCode: 'query_column_missing' })]);
    expect(JSON.stringify(ended.report)).not.toContain(QUERY_MARKER);
    // Nothing of the dataset changed
    expect(datasetOf(stored, 'order_totals')).toMatchObject({ source: SQL, description: 'Written by a person' });

    const outstanding = outstandingFailedTables(stored.model, [{ id: ended.id, report: ended.report, plan: ended.plan }]);
    expect(outstanding).toEqual([expect.objectContaining({ sourceKind: 'query', dataset: 'order_totals', reasonCode: 'query_column_missing' })]);
    const retry: any = await service.createRun(MODEL, body({ scope: 'failed_tables' }), asAdmin('user-1'));
    expect(retry.plan).toMatchObject({ scope: 'failed_tables', queryDatasets: ['order_totals'] });
  });

  it('a stored query that no longer passes the rules is failed with nothing sent', async () => {
    const prisma = await storedModel();
    setDatasetQuery(datasetOf(prisma.models[0], 'order_totals'), `DELETE FROM public.orders WHERE status = '${QUERY_MARKER}'`, ['shop']);
    const run = await servicesFor(prisma).createRun(MODEL, body({ scope: 'datasets', datasets: ['order_totals'] }), asAdmin('user-1'));
    const session = sessionSpy();
    const { run: ended } = await execute(prisma, run, session);
    expect(session.open).not.toHaveBeenCalled();
    expect(ended.report.datasets.failed).toEqual([expect.objectContaining({ dataset: 'order_totals', reasonCode: 'query_not_read_only' })]);
  });

  it('new_tables: a table that only a query reads is not in the model, and a query dataset is no table', async () => {
    const prisma = await storedModel();
    const model = prisma.models[0].model.semantic_model[0];
    // `orders` is now read by the query only
    model.datasets = model.datasets.filter((d: any) => d.name !== 'orders');
    model.relationships = [];
    prisma.elements = [];
    const service = servicesFor(prisma);
    const run: any = await service.createRun(MODEL, body({ scope: 'new_tables', tables: ['public.orders'] }), asAdmin('user-1'));
    expect(run.plan).toMatchObject({ scope: 'new_tables', tables: ['public.orders'] });
    expect(run.plan.queryDatasets).toBeUndefined();
  });

  it('an unknown dataset is still refused', async () => {
    const prisma = await storedModel();
    await expect(servicesFor(prisma).createRun(MODEL, body({ scope: 'datasets', datasets: ['nope'] }), asAdmin('user-1'))).rejects.toBeInstanceOf(BadRequestException);
  });
});
