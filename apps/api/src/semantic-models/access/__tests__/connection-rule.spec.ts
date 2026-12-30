/**
 * ACC.5 (#1379; docs/specs/ACCESS-CONTROL.md, "The connection rule"): a person
 * with `edit` on a semantic model and no access to a connection it reads may
 * change texts by every path that writes a model. What is read from that
 * connection stays as it is, and nothing is sent to it.
 */
import { ForbiddenException, HttpException, Logger } from '@nestjs/common';
import { OpenAccessService } from '../../../../test/helpers/open-access';
import { AuthoringTablesService } from '../../authoring-tables/authoring-tables.service';
import { DatasetQueryCheckService } from '../../dataset-queries/dataset-query-check.service';
import { DatasetQueryTestService } from '../../dataset-queries/dataset-query-test.service';
import { DraftsService } from '../../drafts/drafts.service';
import { checkElementSchema, createElementSchema, replaceElementSchema } from '../../dto/elements.dto';
import { DatasetColumnsService } from '../../elements/dataset-columns.service';
import { ElementAuthoringService } from '../../elements/element-authoring.service';
import { ElementCheckService } from '../../elements/element-check.service';
import { FieldRemapService } from '../../elements/field-remap.service';
import { MetricRecheckService } from '../../elements/metric-recheck.service';
import { RelationshipRecheckService } from '../../elements/relationship-recheck.service';
import { SemanticModelElementsService } from '../../elements/semantic-model-elements.service';
import { authoringDocument, returnsDataset, returnsToOrders, typed } from '../../elements/__tests__/authoring-fixtures';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { SemanticModelInterchangeService } from '../../interchange/semantic-model-interchange.service';
import { SemanticModelRegenerationService } from '../../regeneration/regeneration.service';
import { SemanticModelsService } from '../../semantic-models.service';
import { SemanticModelSourcesService } from '../../sources/semantic-model-sources.service';
import { SourceChoiceService } from '../../sources/source-choice';
import { ModelConnections } from '../model-connections';

const MARIA = { id: 'maria', roles: ['contributor'] };
const SHOP = 'conn-shop';
const OWN = 'conn-own';
const REFUSED = { status: 403, code: 'CONNECTION_ACCESS_REQUIRED', details: { sourceKeys: ['shop'] } };
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** The shop model, whose one connection María may not use, and every service that writes or reads it. */
async function setup() {
  const prisma: any = createFakePrisma();
  prisma.dataConnection = { findMany: async () => [], findUnique: async () => null };
  const model = await prisma.semanticModel.create({
    data: { name: 'shop', status: 'ready', model: authoringDocument(), modelVersion: 1, connectionId: SHOP, databaseName: 'db' },
  });
  const id = model.id as string;
  const access = new OpenAccessService(prisma);
  const without = new Set([SHOP]);
  access.levelFor = (type, item) => (type === 'connection' && without.has(item) ? null : 'edit');
  const connections = new ModelConnections(prisma, access);
  // Any call of the warehouse is recorded, whatever it is
  const sent: string[] = [];
  const discovery: any = new Proxy({}, {
    get: (_target, name) => (name === 'then' ? undefined : async () => {
      sent.push(String(name));
      throw new Error('the warehouse was asked');
    }),
  });
  const settings: any = { getSettings: async () => ({ semanticModel: {}, dataAgent: {} }) };
  const none = undefined;
  const sources = new SemanticModelSourcesService(prisma);
  const elements = new SemanticModelElementsService(prisma, none, connections);
  await elements.ensureRows(id);
  const models = new SemanticModelsService(prisma, none, settings, discovery, none, none, none, none, none, access, none, connections);
  const choice = new SourceChoiceService(prisma, models);
  const tester = new DatasetQueryTestService(prisma, discovery, sources, settings, choice, connections);
  const queryChecks = new DatasetQueryCheckService(tester);
  const authoring = new ElementAuthoringService(prisma, elements, sources, choice, none, queryChecks, connections);
  const columns = new DatasetColumnsService(prisma, discovery, queryChecks, connections);
  const checks = new ElementCheckService(prisma, discovery, settings, choice, queryChecks, columns, connections);
  const remaps = new FieldRemapService(prisma, discovery, elements, none, queryChecks, columns, connections);
  const proofs = new RelationshipRecheckService(prisma, discovery, settings, none, connections);
  const metrics = new MetricRecheckService(prisma, discovery, settings, none, connections);
  const interchange = new SemanticModelInterchangeService(prisma, discovery, none, settings, connections);
  const tables = new AuthoringTablesService(prisma, discovery, choice, connections);
  const runs: any = { start: jest.fn(), assertLlmConfigured: jest.fn() };
  const regeneration = new SemanticModelRegenerationService(prisma, discovery, models, {} as never, runs, settings, none, none, connections);
  const agent: any = { resolveAgentConfig: jest.fn(async () => Promise.reject(new Error('no provider'))) };
  const drafts = new DraftsService(prisma, {} as never, agent, settings, sources, none, connections);

  const now = () => prisma.models[0];
  const row = (kind: string, key: string) => prisma.elements.find((e: any) => e.kind === kind && e.key === key);
  const dataset = (name: string) => clone(now().model.semantic_model[0].datasets.find((d: any) => d.name === name));
  const edited = (change: (definition: any) => void) => {
    const document = clone(now().model);
    change(document.semantic_model[0]);
    return document;
  };
  const snapshot = () => JSON.stringify([prisma.models, prisma.elements, prisma.sources, prisma.audits.filter((a: any) => !/checked|tested/.test(a.action))]);
  return { prisma, id, without, connections, sent, runs, agent, elements, models, authoring, columns, checks, remaps, proofs, metrics, interchange, tables, tester, regeneration, drafts, now, row, dataset, edited, snapshot };
}

type World = Awaited<ReturnType<typeof setup>>;

async function refusal(work: Promise<unknown>): Promise<unknown> {
  const error = await work.then(() => null, (e) => e);
  if (!(error instanceof HttpException)) throw error ?? new Error('expected a refusal');
  const { code, details } = error.getResponse() as any;
  return { status: error.getStatus(), code, details };
}

beforeEach(() => {
  for (const level of ['log', 'warn', 'error', 'debug'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

/** The same table with a field over a column that the model does not read. */
const addColumn = (definition: any) => void definition.datasets.find((d: any) => d.name === 'customers').fields.push(typed('email', 'text'));
const describeCustomers = (definition: any) => {
  const customers = definition.datasets.find((d: any) => d.name === 'customers');
  customers.description = 'People who bought something';
  customers.fields[1].label = 'Full name';
  customers.fields[1].ai_context = { ...customers.fields[1].ai_context, synonyms: ['client name'] };
};
const describedCustomers = (t: World) => t.dataset('customers').description;

/** A regenerated version of the dataset `customers` that waits for a person. */
function withProposal(t: World, change: (dataset: any) => void) {
  const fragment = t.dataset('customers');
  change(fragment);
  Object.assign(t.row('dataset', 'customers'), {
    reviewStatus: 'accepted',
    proposal: { kind: 'dataset', key: 'customers', index: 0, fragment, source: 'regeneration', runId: 'run-9' },
    evidence: { regeneration: { status: 'proposal', runId: 'run-9' } },
  });
}
const workbook = (t: World, document: any, renames: { elementId: string; to: string }[] = [], added: any[] = []) =>
  ({ document, previous: clone(t.now().model), renames, proposalRenames: [], added, removed: [], stale: [], mode: 'merge' as const, dryRun: false });

describe('structure needs the connection, by every path', () => {
  const field = typed('email', 'text');
  it.each<[string, (t: World) => Promise<unknown>]>([
    ['PATCH', (t) => t.models.update(t.id, { model: t.edited(addColumn) } as any, MARIA, 1)],
    ['a new field', (t) => t.authoring.create(t.id, createElementSchema.parse({ kind: 'field', dataset: 'customers', fragment: field }), 1, MARIA)],
    ['a new dataset', (t) => t.authoring.create(t.id, createElementSchema.parse({ kind: 'dataset', fragment: returnsDataset(), relationships: [returnsToOrders()] }), 1, MARIA)],
    ['a new metric', (t) => t.authoring.create(t.id, createElementSchema.parse({ kind: 'metric', fragment: { name: 'names', expression: field.expression } }), 1, MARIA)],
    [
      'another expression of a field',
      (t) => t.authoring.replace(t.id, t.row('field', 'customers.name').id, replaceElementSchema.parse({ fragment: { ...t.dataset('customers').fields[1], expression: field.expression } }), 1, MARIA),
    ],
    [
      'another source of a dataset',
      (t) => t.authoring.replace(t.id, t.row('dataset', 'customers').id, replaceElementSchema.parse({ fragment: { ...t.dataset('customers'), source: 'db.public.staff' } }), 1, MARIA),
    ],
    ['a file import', (t) => t.interchange.importDocument(t.id, { document: JSON.stringify(t.edited(addColumn)), mode: 'merge' } as any, 1, MARIA)],
    ['the dry run of a file import', (t) => t.interchange.importDocument(t.id, { document: JSON.stringify(t.edited(addColumn)), mode: 'merge', dryRun: true } as any, undefined, MARIA)],
    [
      'a regenerated version',
      async (t) => {
        withProposal(t, (d) => void (d.primary_key = ['name']));
        return t.elements.resolveProposal(t.id, t.row('dataset', 'customers').id, 'apply', 1, MARIA);
      },
    ],
  ])('%s: 403, nothing sent and nothing written', async (_path, write) => {
    const t = await setup();
    const { model, modelVersion } = clone(t.now());
    expect(await refusal(write(t))).toEqual(REFUSED);
    expect(t.sent).toEqual([]);
    expect([t.now().model, t.now().modelVersion]).toEqual([model, modelVersion]);
    expect(t.prisma.audits).toEqual([]);
  });

  it('a workbook: the check names the element, and nothing is sent or written', async () => {
    const t = await setup();
    const before = t.snapshot();
    const file = workbook(t, t.edited(addColumn), [], [{ kind: 'field', key: 'customers.email' }]);
    const result = await t.interchange.importWorkbookDocument(t.id, { ...file, dryRun: true }, 1, MARIA);
    expect(result).toMatchObject({ valid: false, errors: [expect.objectContaining({ code: 'CONNECTION_ACCESS_REQUIRED' })] });
    expect(await refusal(t.interchange.importWorkbookDocument(t.id, file, 1, MARIA))).toMatchObject({
      status: 422,
      code: 'IMPORT_INVALID',
      details: { problems: [expect.objectContaining({ code: 'CONNECTION_ACCESS_REQUIRED', element: { kind: 'field', key: 'customers.email' } })] },
    });
    expect(t.sent).toEqual([]);
    expect(t.snapshot()).toBe(before);
  });

  it('is judged in the transaction of the write: a grant taken away meanwhile refuses it', async () => {
    const t = await setup();
    t.without.clear();
    const { $transaction } = t.prisma;
    t.prisma.$transaction = (work: any) => {
      t.without.add(SHOP);
      return $transaction(work);
    };
    const before = t.snapshot();
    expect(await refusal(t.models.update(t.id, { model: t.edited(addColumn) } as any, MARIA, 1))).toEqual(REFUSED);
    expect(t.snapshot()).toBe(before);
  });

  it('works for a person with the connection, and for an administrator', async () => {
    const own = await setup();
    own.without.clear();
    await own.models.update(own.id, { model: own.edited(addColumn) } as any, MARIA, 1);
    expect(own.now().modelVersion).toBe(2);

    const t = await setup();
    await t.models.update(t.id, { model: t.edited(addColumn) } as any, { id: 'admin', roles: ['admin'] }, 1);
    expect(t.now().modelVersion).toBe(2);
  });
});

describe('texts need no connection, by the same paths', () => {
  it.each<[string, (t: World) => Promise<unknown>]>([
    ['PATCH', (t) => t.models.update(t.id, { model: t.edited(describeCustomers) } as any, MARIA, 1)],
    [
      'replacing a dataset',
      (t) => {
        const definition = { datasets: [t.dataset('customers')] };
        describeCustomers(definition);
        return t.authoring.replace(t.id, t.row('dataset', 'customers').id, replaceElementSchema.parse({ fragment: definition.datasets[0] }), 1, MARIA);
      },
    ],
    ['a file import', (t) => t.interchange.importDocument(t.id, { document: JSON.stringify(t.edited(describeCustomers)), mode: 'merge' } as any, 1, MARIA)],
    ['a workbook', (t) => t.interchange.importWorkbookDocument(t.id, workbook(t, t.edited(describeCustomers)), 1, MARIA)],
    [
      'a regenerated version',
      (t) => {
        withProposal(t, (d) => void (d.description = 'People who bought something'));
        return t.elements.resolveProposal(t.id, t.row('dataset', 'customers').id, 'apply', 1, MARIA);
      },
    ],
  ])('%s: written as one version, with nothing sent', async (_path, write) => {
    const t = await setup();
    await write(t);
    expect(describedCustomers(t)).toBe('People who bought something');
    expect(t.now().modelVersion).toBe(2);
    expect(t.sent).toEqual([]);
  });

  it('a rename follows the references, and is a text', async () => {
    const t = await setup();
    await t.authoring.replace(t.id, t.row('dataset', 'customers').id, replaceElementSchema.parse({ fragment: { ...t.dataset('customers'), name: 'clients' } }), 1, MARIA);
    expect(t.now().model.semantic_model[0].relationships[0].to).toBe('clients');
    expect(t.sent).toEqual([]);
  });

  it('accepts and rejects elements', async () => {
    const t = await setup();
    await t.elements.review(t.id, t.row('metric', 'order_count').id, 'rejected', 1, MARIA.id);
    await t.elements.review(t.id, t.row('metric', 'order_count').id, 'accepted', 2, MARIA.id);
    expect(t.row('metric', 'order_count').reviewStatus).toBe('accepted');
    expect(t.sent).toEqual([]);
  });
});

describe('what reads the connection is refused before anything is sent', () => {
  it.each<[string, (t: World) => Promise<unknown>]>([
    ['the tables that can be added', (t) => t.tables.listAvailable(t.id, { page: 1, pageSize: 50 } as any, MARIA)],
    ['a dataset from a table', (t) => t.tables.datasetFromTable(t.id, { table: 'public.returns' } as any, MARIA)],
    ['the test of a query', (t) => t.tester.test(t.id, { sql: 'SELECT 1 AS n FROM public.customers' } as any, MARIA)],
    ['a dataset from a query', (t) => t.authoring.createFromQuery(t.id, { sql: 'SELECT c.name FROM public.customers c', name: 'names', primaryKey: ['name'] } as any, 1, MARIA)],
    ['the check of an element', (t) => t.checks.check(t.id, checkElementSchema.parse({ kind: 'dataset', fragment: returnsDataset() }), undefined, MARIA)],
    ['the columns of a dataset', (t) => t.columns.ofElement(t.id, t.row('dataset', 'customers').id, MARIA)],
    ['the proof of a relationship', (t) => t.proofs.recheck(t.id, t.row('relationship', 'orders_to_customers').id, 1, MARIA)],
    ['the dry run of a metric', (t) => t.metrics.recheck(t.id, t.row('metric', 'avg_order').id, 1, MARIA)],
    ['the remap of a field', (t) => t.remaps.remap(t.id, t.row('field', 'customers.name').id, { toColumn: 'email', dryRun: true } as any, 1, { ...MARIA, canReadOntologies: false })],
    ['drift', (t) => t.regeneration.drift(t.id, MARIA)],
    ['a regeneration', (t) => t.regeneration.createRun(t.id, { scope: 'datasets', datasets: ['customers'] } as any, MARIA, 1)],
    ['the AI draft of a relationship', (t) => t.drafts.draft(t.id, { kind: 'relationship', from: 'orders', to: 'customers', mode: 'grounded' } as any, MARIA)],
    ['the AI draft of a metric', (t) => t.drafts.draft(t.id, { kind: 'metric', request: 'Revenue per customer', mode: 'grounded' } as any, MARIA)],
  ])('%s', async (_name, read) => {
    const t = await setup();
    const before = t.snapshot();
    expect(await refusal(read(t))).toEqual(REFUSED);
    expect(t.sent).toEqual([]);
    expect(t.snapshot()).toBe(before);
    expect(t.runs.start).not.toHaveBeenCalled();
    expect(t.agent.resolveAgentConfig).not.toHaveBeenCalled();
  });

  it('the AI draft of the texts of a dataset is allowed: it reads no connection', async () => {
    const t = await setup();
    const error = await t.drafts.draft(t.id, { kind: 'dataset', elementId: t.row('dataset', 'customers').id, mode: 'grounded' } as any, MARIA).catch((e) => e);
    // It gets as far as the missing AI provider
    expect(error.getResponse()).toMatchObject({ code: 'LLM_NOT_CONFIGURED' });
  });
});

describe('a model over several connections', () => {
  /** `returns` of a second connection, which María may use. */
  async function two() {
    const t = await setup();
    await t.prisma.semanticModelSource.create({ data: { semanticModelId: t.id, position: 1, key: 'own', connectionId: OWN, databaseName: 'owndb', connection: { name: 'Own', dbType: 'postgresql' } } });
    const key = (source_key: string) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_key } }) }];
    const [definition] = t.prisma.models[0].model.semantic_model;
    for (const d of definition.datasets) d.custom_extensions = key('shop');
    definition.datasets.push({ ...returnsDataset(), source: 'owndb.public.returns', custom_extensions: key('own') });
    t.prisma.elements.splice(0);
    await t.elements.ensureRows(t.id);
    return t;
  }
  const allowed = (t: World, name: string) => t.connections.assertMayReadDatasetsNamed(MARIA, sourcesOf(t), t.now().model, [name]);
  const sourcesOf = (t: World) => t.prisma.sources.map((s: any) => ({ key: s.key, connectionId: s.connectionId, databaseName: s.databaseName, dbType: 'postgresql', connectionName: s.key }));

  it('asks only for the connections of the datasets concerned', async () => {
    const t = await two();
    await expect(allowed(t, 'returns')).resolves.toBeUndefined();
    await expect(allowed(t, 'customers')).rejects.toBeInstanceOf(ForbiddenException);
    // A name that is not in the model does not tell: every connection
    await expect(allowed(t, 'unknown')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a dataset of the own connection can change, one of the other cannot', async () => {
    const t = await two();
    const reasons = (document: any) => t.models.update(t.id, { model: document } as any, MARIA, t.now().modelVersion);
    await reasons(t.edited((d) => void d.datasets.at(-1).fields.push(typed('note', 'text'))));
    expect(t.now().modelVersion).toBe(2);
    expect(await refusal(reasons(t.edited(addColumn)))).toEqual(REFUSED);
  });

  it('drift and a regeneration need every connection', async () => {
    const t = await two();
    expect(await refusal(t.regeneration.drift(t.id, MARIA))).toEqual(REFUSED);
    expect(await refusal(t.regeneration.createRun(t.id, { scope: 'datasets', datasets: ['returns'] } as any, MARIA, 1))).toEqual(REFUSED);
    expect(t.sent).toEqual([]);
  });
});

describe('ModelConnections', () => {
  it('describes what is missing to an editor: the key, the connection and its owner by name, never an email', async () => {
    const t = await setup();
    t.prisma.dataConnection.findMany = async () => [{ id: SHOP, owner: { displayName: null, providerDisplayName: 'Ana Pérez', email: 'ana@example.com' } }];
    const sources = [{ key: 'shop', connectionId: SHOP, connectionName: 'Shop', dbType: 'postgresql', databaseName: 'db' }];
    expect(await t.connections.describeModel(MARIA, t.id, sources)).toEqual({ canReadWarehouse: false, missingSources: [{ sourceKey: 'shop', connectionName: 'Shop', ownerName: 'Ana Pérez' }] });

    (t.connections.access as OpenAccessService).levelFor = (type) => (type === 'connection' ? null : 'use');
    expect(await t.connections.describeModel(MARIA, t.id, sources)).toEqual({ canReadWarehouse: false });
  });

  it('asks nothing about an administrator', async () => {
    const access = new OpenAccessService({} as never);
    const describeAccess = jest.spyOn(access, 'describe');
    const connections = new ModelConnections({} as never, access);
    const sources = [{ key: 'shop', connectionId: SHOP }];
    await connections.assertMayRead({ id: 'admin', roles: ['admin'] }, sources);
    expect(describeAccess).not.toHaveBeenCalled();
    await connections.assertMayRead(MARIA, sources);
    expect(describeAccess).toHaveBeenCalledTimes(1);
  });

  it('keeps nothing between two requests', async () => {
    const t = await setup();
    t.without.clear();
    await t.connections.assertMayReadModel(MARIA, t.id);
    t.without.add(SHOP);
    await expect(t.connections.assertMayReadModel(MARIA, t.id)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('compares connection ids without letter case', async () => {
    const access = new OpenAccessService({} as never);
    const connections = new ModelConnections({} as never, access);
    expect(await connections.missingOf(MARIA, [{ key: 'shop', connectionId: 'ABCDEF01' }])).toEqual(new Set());
  });

  it('gives the places on a connection the person may use', async () => {
    const t = await setup();
    const places = [{ connectionId: SHOP, table: 'orders' }, { connectionId: OWN, table: 'returns' }];
    expect(await t.connections.usable(MARIA, places)).toEqual([places[1]]);
  });
});
