/**
 * #644: regeneration on the sources of a model. The real regeneration service,
 * agent service, generation graph and merge run over the in-memory Prisma of
 * the element tests, with a stubbed model and stubbed discovery.
 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { createRegenerationRunSchema } from '../../dto/create-regeneration-run.dto';
import { SemanticModelsService } from '../../semantic-models.service';
import { AgentService } from '../../agent/agent.service';
import { runGeneration, stubDiscovery, stubLlm } from '../../agent/__tests__/helpers/generation-stubs';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { statedSourceKey } from '../../sources/dataset-source';
import { selectionOfRun } from '../../sources/run-selection';
import { loadRegenerationContext } from '../load-context';
import { NO_PROGRESS } from '../../agent/run-progress';
import { storedRuns } from '../../runs/__tests__/helpers/stored-runs';
import { SemanticModelRegenerationService } from '../regeneration.service';
import { SemanticModelRegenerationController } from '../regeneration.controller';
import { openAccess } from '../../../../test/helpers/open-access';
import { asAdmin } from '../../../../test/helpers/people';

const SHOP = '11111111-1111-4111-8111-111111111111';
const OPS = '22222222-2222-4222-8222-222222222222';
const UNTESTED = '33333333-3333-4333-8333-333333333333';
const MODEL = 'model-1';

const table = (connectionId: string, name: string) => ({ connectionId, database: 'shop', schema: 'public', table: name });

/** A model of one connection, made by a real generation run, in the fake store. */
async function storedModel() {
  const generated = await runGeneration({});
  const { sources: _sources, ...data } = generated.prisma.semanticModel.create.mock.calls[0][0].data;
  const prisma = createFakePrisma();
  const connections = [
    { id: SHOP, name: 'Shop', dbType: 'postgresql', lastTestResult: true },
    { id: OPS, name: 'Ops', dbType: 'snowflake', lastTestResult: true },
    { id: UNTESTED, name: 'Untested', dbType: 'postgresql', lastTestResult: null },
  ];
  prisma.dataConnection = {
    findUnique: async ({ where }: any) => connections.find((c) => c.id === where.id) ?? null,
    findMany: async ({ where }: any) => connections.filter((c) => (where.AND ? where.AND[0] : where).id.in.includes(c.id)),
  };
  prisma.dataImport = { findFirst: async () => null };
  prisma.ontology = { findMany: async () => [] };
  prisma.llmTrace = { create: async () => ({ id: 'trace' }) };
  prisma.models.push({ ...data, id: MODEL, modelVersion: 1, connectionId: SHOP, databaseName: 'shop', sources: [] });
  prisma.sources.push(sourceRow('shop', SHOP, 0));
  for (const [i, row] of generated.prisma.semanticModelElement.createMany.mock.calls.flatMap(([a]: any) => a.data).entries()) {
    prisma.elements.push({ editedByUser: false, decidedByUserId: null, decidedAt: null, proposal: null, ...row, id: `el-${i}`, semanticModelId: MODEL });
  }
  // The relation a findUnique of the model includes
  const findUnique = prisma.semanticModel.findUnique;
  prisma.semanticModel.findUnique = async (args: any) => {
    const row = await findUnique({ ...args, select: args.select && { ...args.select, sources: false } });
    return row && args.select?.sources ? { ...row, sources: [...prisma.sources].sort((a: any, b: any) => a.position - b.position) } : row;
  };
  return prisma;
}

const sourceRow = (key: string, connectionId: string, position: number) => ({
  id: `source-${key}`,
  semanticModelId: MODEL,
  key,
  connectionId,
  databaseName: 'shop',
  position,
  connection: { name: key, dbType: 'postgresql' },
});

function servicesFor(prisma: any) {
  const semanticModels = Object.assign(Object.create(SemanticModelsService.prototype), {
    prisma,
    access: openAccess(prisma),
    getRun: async (id: string) => prisma.runs.find((r: any) => r.id === id),
  });
  const context = { saveFromRun: jest.fn() };
  const regeneration = new SemanticModelRegenerationService(prisma, {} as any, semanticModels, context as any, storedRuns(prisma));
  return { regeneration, semanticModels };
}

const body = (input: Record<string, unknown>) => createRegenerationRunSchema.parse(input);

/** What the job of a run does. `meanwhile` happens while the run works. */
async function execute(prisma: any, run: any, meanwhile?: () => void, { llm = stubLlm({}), discovery = stubDiscovery() } = {}) {
  const agent = new AgentService(
    discovery as any,
    prisma,
    { getDefaultProvider: async () => 'openai', modelFacts: async () => [], getSemanticModelPhaseModels: async () => ({ models: llm, info: {} }) } as any,
    { getSettings: async () => ({}) } as any,
    { getSpecText: async () => '' } as any,
  );
  const context = await loadRegenerationContext(prisma, run);
  const { graph, initialState } = await agent.createAgentGraph(
    selectionOfRun(run),
    'user-1',
    run.id,
    NO_PROGRESS,
    () => undefined,
    undefined,
    run.name,
    undefined,
    context,
  );
  meanwhile?.();
  const final = await graph.invoke(initialState as any);
  return { final, stored: prisma.models[0], run: prisma.runs.find((r: any) => r.id === run.id) };
}

const datasetsOf = (model: any) => model.model.semantic_model[0].datasets;
const keysOf = (model: any) => datasetsOf(model).map((d: any) => [d.name, statedSourceKey(d)]);

const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => {
      throw new Error('expected a refusal');
    },
    (e) => e,
  );
  return { error, body: error.getResponse?.() };
};

describe('the tables of a regeneration request', () => {
  const uuid = SHOP;
  const parse = (t: unknown) => createRegenerationRunSchema.safeParse({ scope: 'new_tables', tables: [t] }).success;

  it('takes the three forms', () => {
    expect(parse('public.items')).toBe(true);
    expect(parse({ sourceKey: 'ops', schema: 'public', table: 'items' })).toBe(true);
    expect(parse({ connectionId: uuid, database: 'shop', schema: 'public', table: 'items' })).toBe(true);
  });

  it.each([
    ['an unknown field with a source key', { sourceKey: 'ops', schema: 'public', table: 'items', extra: 1 }],
    ['an unknown field with a connection', { connectionId: uuid, database: 'shop', schema: 'public', table: 'items', extra: 1 }],
    ['a source key and a connection together', { sourceKey: 'ops', connectionId: uuid, database: 'shop', schema: 'public', table: 'items' }],
    ['a connection without its database', { connectionId: uuid, schema: 'public', table: 'items' }],
    ['a connection id that is no UUID', { connectionId: 'ops', database: 'shop', schema: 'public', table: 'items' }],
    ['a plain name without its schema', 'items'],
  ])('refuses %s', (_name, value) => {
    expect(parse(value)).toBe(false);
  });
});

describe('POST /:id/runs and connections:read', () => {
  const service = { createRun: jest.fn(async () => ({ id: 'run' })) };
  const controller = new SemanticModelRegenerationController(service as any);
  const call = (tables: unknown[], permissions: string[]) =>
    controller.createRun(MODEL, { scope: 'new_tables', tables } as any, { id: 'u', permissions } as any);
  const named = { connectionId: OPS, database: 'shop', schema: 'public', table: 'orders' };

  beforeEach(() => service.createRun.mockClear());

  it('refuses a request that names a connection without it', async () => {
    await expect(call(['public.items', named], ['semantic_models:generate'])).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.createRun).not.toHaveBeenCalled();
  });

  it('takes it with the permission', async () => {
    await call([named], ['semantic_models:generate', 'connections:read']);
    expect(service.createRun).toHaveBeenCalled();
  });

  it('does not ask for it when a table names a source of the model or none', async () => {
    await call(['public.items', { sourceKey: 'shop', schema: 'public', table: 'items' }], ['semantic_models:generate']);
    expect(service.createRun).toHaveBeenCalled();
  });
});

describe('refusals', () => {
  let prisma: any;
  let regeneration: SemanticModelRegenerationService;
  beforeAll(async () => {
    prisma = await storedModel();
    regeneration = servicesFor(prisma).regeneration;
  });
  const create = (tables: unknown[]) => regeneration.createRun(MODEL, body({ scope: 'new_tables', tables }), asAdmin('user-1'));

  afterEach(() => {
    expect(prisma.runs).toEqual([]);
    expect(prisma.sources).toHaveLength(1);
  });

  it('404 for a connection that does not exist', async () => {
    await expect(create([table('44444444-4444-4444-8444-444444444444', 'items')])).rejects.toBeInstanceOf(NotFoundException);
  });

  it('422 SOURCE_NOT_DISCOVERABLE for a new connection that was never tested', async () => {
    const { error, body: response } = await failure(create([table(UNTESTED, 'items')]));
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(response.code).toBe('SOURCE_NOT_DISCOVERABLE');
  });

  it('422 SELECTION_TOO_LARGE over twenty connections', async () => {
    const many = Array.from({ length: 21 }, (_, i) => table(`55555555-0000-4000-8000-${String(i).padStart(12, '0')}`, 'items'));
    const { findMany } = prisma.dataConnection;
    prisma.dataConnection.findMany = async () => many.map(({ connectionId }) => ({ id: connectionId, dbType: 'postgresql', lastTestResult: true }));
    const { body: response } = await failure(create(many));
    prisma.dataConnection.findMany = findMany;
    expect(response).toMatchObject({ code: 'SELECTION_TOO_LARGE', details: { limit: 'connections', max: 20 } });
  });

  it('400 UNKNOWN_SOURCE for a key the model does not have', async () => {
    const { error, body: response } = await failure(create([{ sourceKey: 'nope', schema: 'public', table: 'items' }]));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(response).toMatchObject({ code: 'UNKNOWN_SOURCE', details: { keys: ['nope'] } });
  });

  it.each([
    ['a plain name', 'public.orders'],
    ['a source key', { sourceKey: 'shop', schema: 'public', table: 'orders' }],
    ['the connection of the source', table(SHOP, 'orders')],
  ])('409 TABLES_IN_MODEL for %s', async (_name, value) => {
    const { error, body: response } = await failure(create([value]));
    expect(error).toBeInstanceOf(ConflictException);
    expect(response).toMatchObject({ code: 'TABLES_IN_MODEL', details: { keys: ['public.orders'] } });
  });
});

describe('a regeneration that cannot describe or read a table (#1370)', () => {
  const start = async (prisma: any) =>
    servicesFor(prisma).regeneration.createRun(MODEL, body({ scope: 'datasets', datasets: ['orders'] }), asAdmin('user-1'));
  const refusing = () => {
    const llm = stubLlm({});
    llm.withStructuredOutput = jest.fn(() => ({
      invoke: jest.fn(async () => Promise.reject(Object.assign(new Error('Unauthorized'), { status: 401 }))),
    })) as never;
    return { llm };
  };
  const unreadable = () => {
    const discovery = stubDiscovery();
    discovery.listColumns.mockRejectedValue(new Error('permission denied'));
    return { discovery };
  };

  it.each([
    ['the provider refuses the key', refusing, 'No table could be described: the AI provider refused the key'],
    ['the table cannot be read', unreadable, 'No table could be read from the data source'],
  ])('ends failed and leaves the model and its version as they were when %s', async (_name, fault, sentence) => {
    const prisma = await storedModel();
    const before = JSON.stringify([prisma.models[0].model, prisma.elements]);
    const run = await start(prisma);

    const result = await execute(prisma, run, undefined, fault());

    expect(result.run).toMatchObject({ status: 'failed', errorMessage: sentence });
    expect(result.stored.modelVersion).toBe(1);
    expect(JSON.stringify([result.stored.model, prisma.elements])).toBe(before);
  });
});

describe('a regeneration that would save its context, without a provider (#1370)', () => {
  it('is refused before the context is saved or a run stored', async () => {
    const prisma = await storedModel();
    const semanticModels = Object.assign(Object.create(SemanticModelsService.prototype), { prisma });
    const context = { saveFromRun: jest.fn() };
    const jobs = { ...storedRuns(prisma), assertLlmConfigured: async () => Promise.reject(new ConflictException({ code: 'LLM_NOT_CONFIGURED' })) };
    const regeneration = new SemanticModelRegenerationService(prisma, {} as any, semanticModels, context as any, jobs as any);
    const input = body({ scope: 'datasets', datasets: ['orders'], contextMode: 'override', context: 'Ventas netas', saveContext: true });

    const { body: response } = await failure(regeneration.createRun(MODEL, input, asAdmin('user-1')));

    expect(response.code).toBe('LLM_NOT_CONFIGURED');
    expect(context.saveFromRun).not.toHaveBeenCalled();
    expect(prisma.runs).toEqual([]);
  });
});

describe('adding a second source', () => {
  it('takes a table of the same name in another connection and names the source of every dataset', async () => {
    const prisma = await storedModel();
    const rejected = prisma.elements.find((e: any) => e.kind === 'dataset' && e.key === 'customers');
    const fragment = datasetsOf(prisma.models[0]).find((d: any) => d.name === 'customers');
    Object.assign(rejected, { inModel: false, reviewStatus: 'rejected', proposal: { fragment: JSON.parse(JSON.stringify(fragment)) } });
    const def = prisma.models[0].model.semantic_model[0];
    def.datasets = def.datasets.filter((d: any) => d.name !== 'customers');
    def.relationships = [];
    expect(keysOf(prisma.models[0])).toEqual([['orders', null]]);

    const run = await servicesFor(prisma).regeneration.createRun(MODEL, body({ scope: 'new_tables', tables: [table(OPS, 'orders')] }), asAdmin('user-1'));
    expect(prisma.sources).toHaveLength(1);
    const result = await execute(prisma, run);

    expect(result.run.status).toBe('completed');
    expect(prisma.sources.map((s: any) => [s.key, s.connectionId, s.position])).toEqual([
      ['shop', SHOP, 0],
      ['ops', OPS, 1],
    ]);
    expect(keysOf(result.stored)).toEqual([
      ['orders', 'shop'],
      ['public_orders', 'ops'],
    ]);
    expect(statedSourceKey(prisma.elements.find((e: any) => e.id === rejected.id).proposal.fragment)).toBe('shop');
    const merged = prisma.audits.find((a: any) => a.action === 'semantic_models:run:merge');
    expect(merged.meta.sourcesAdded).toEqual([{ connectionId: OPS, databaseName: 'shop' }]);
  });

  it('leaves no source row when the merge is rolled back', async () => {
    const prisma = await storedModel();
    const before = JSON.stringify(prisma.models[0].model);
    const run = await servicesFor(prisma).regeneration.createRun(MODEL, body({ scope: 'new_tables', tables: [table(OPS, 'orders')] }), asAdmin('user-1'));
    prisma.semanticModel.updateMany = async () => {
      throw new Error('write failed');
    };

    await expect(execute(prisma, run)).rejects.toThrow('write failed');

    expect(prisma.sources.map((s: any) => s.key)).toEqual(['shop']);
    expect(JSON.stringify(prisma.models[0].model)).toBe(before);
  });

  it.each([
    ['another connection took the key of the new source', 'new_tables', () => sourceRow('ops', UNTESTED, 1)],
    ['a one-source run finds the model reading two', 'datasets', () => sourceRow('other', OPS, 1)],
  ])('refuses the merge when %s', async (_name, scope, row) => {
    const prisma = await storedModel();
    const before = JSON.stringify(prisma.models[0].model);
    const input = scope === 'datasets' ? { scope, datasets: ['orders'] } : { scope, tables: [table(OPS, 'orders')] };
    const run = await servicesFor(prisma).regeneration.createRun(MODEL, body(input), asAdmin('user-1'));

    const result = await execute(prisma, run, () => prisma.sources.push(row()));

    expect(result.run.status).toBe('failed');
    expect(result.run.report.validation.fatal.join(' ')).toContain('connections of the model changed');
    expect(JSON.stringify(result.stored.model)).toBe(before);
    expect(prisma.sources).toHaveLength(2);
    expect(prisma.models[0].modelVersion).toBe(1);
  });
});

describe('failed_tables with one name in two sources', () => {
  const failed = (sourceKey: string) => ({ table: 'public.items', sourceKey, reasonCode: 'discovery_failed', message: 'x' });
  let prisma: any;
  beforeAll(async () => {
    prisma = await storedModel();
    prisma.sources.push(sourceRow('ops', OPS, 1));
    prisma.runs.push({
      id: 'old',
      semanticModelId: MODEL,
      status: 'completed',
      createdAt: new Date(),
      report: { datasets: { failed: [failed('shop'), failed('ops')] } },
    });
  });
  const connectionsFor = async (tables?: unknown[]) => {
    const run: any = await servicesFor(prisma).regeneration.createRun(MODEL, body({ scope: 'failed_tables', ...(tables ? { tables } : {}) }), asAdmin('user-1'));
    prisma.runs.splice(prisma.runs.findIndex((r: any) => r.id === run.id), 1);
    return selectionOfRun(run).map((t) => t.connectionId);
  };

  it('retries both, each in its own source, when no table is named', async () => {
    await expect(connectionsFor()).resolves.toEqual([SHOP, OPS]);
  });

  it('retries the one of the source that is named', async () => {
    await expect(connectionsFor([{ sourceKey: 'ops', schema: 'public', table: 'items' }])).resolves.toEqual([OPS]);
    await expect(connectionsFor([table(SHOP, 'items')])).resolves.toEqual([SHOP]);
  });

  it('takes a plain name in the first source', async () => {
    await expect(connectionsFor(['public.items'])).resolves.toEqual([SHOP]);
  });

  it('refuses a table that did not fail there', async () => {
    const { body: response } = await failure(connectionsFor([{ sourceKey: 'ops', schema: 'public', table: 'orders' }]));
    expect(response.code).toBe('NOT_FAILED_TABLES');
  });
});
