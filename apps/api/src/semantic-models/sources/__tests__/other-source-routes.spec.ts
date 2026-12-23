/**
 * #639: until the authoring, drift and import routes read every source (#647),
 * they read the first one only. A dataset of another source is never looked up
 * there: not "missing", not "removed", but unknown (`other_source`).
 */
import { HttpException, Logger } from '@nestjs/common';
import { AuthoringTablesService } from '../../authoring-tables/authoring-tables.service';
import { checkElementSchema } from '../../dto/elements.dto';
import { ElementCheckService } from '../../elements/element-check.service';
import { FieldRemapService } from '../../elements/field-remap.service';
import { SemanticModelElementsService } from '../../elements/semantic-model-elements.service';
import { authoringDocument } from '../../elements/__tests__/authoring-fixtures';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { SemanticModelInterchangeService } from '../../interchange/semantic-model-interchange.service';
import { SemanticModelRegenerationService } from '../../regeneration/regeneration.service';
import { statedSourceKey } from '../dataset-source';
import { SemanticModelSourcesService } from '../semantic-model-sources.service';
import { extension } from './two-sources.fixture';

const row = (key: string, connectionId: string, databaseName: string) => ({
  key,
  connectionId,
  databaseName,
  connection: { name: key, dbType: 'postgresql' },
});
const SOURCES = [row('ventas', 'conn-1', 'db'), row('ops', 'conn-2', 'opsdb')];

/** The shop model in `ventas`, plus `ops.public.orders` with the same table name. */
function document(): any {
  const doc = authoringDocument();
  const datasets = doc.semantic_model[0].datasets;
  for (const d of datasets) d.custom_extensions = [...(d.custom_extensions ?? []).filter((e: any) => !e.data.includes('source_key'))];
  const withKey = (d: any, key: string) => {
    const [entry] = d.custom_extensions.length > 0 ? d.custom_extensions : extension({});
    d.custom_extensions = [{ ...entry, data: JSON.stringify({ knecta: { ...JSON.parse(entry.data).knecta, source_key: key } }) }];
    return d;
  };
  datasets.forEach((d: any) => withKey(d, 'ventas'));
  const orders = datasets.find((d: any) => d.name === 'orders');
  datasets.push(withKey({ ...JSON.parse(JSON.stringify(orders)), name: 'ops_orders', source: 'opsdb.public.orders' }, 'ops'));
  return doc;
}

const columns = (...names: string[]) => names.map((name) => ({ name, dataType: 'text', nativeType: 'text', isNullable: true, isPrimaryKey: false }));

function warehouse() {
  return {
    supportsCatalog: jest.fn(async () => true),
    listSchemas: jest.fn(async () => ({ data: [{ name: 'public' }] })),
    listTables: jest.fn(async () => ({ data: ['customers', 'orders', 'notes', 'returns'].map((name) => ({ name, type: 'TABLE' })) })),
    listColumns: jest.fn(async () => ({ data: columns('id', 'order_id', 'customer_id', 'amount', 'order_date', 'fresh') })),
    listTableAccess: jest.fn(async () => []),
    getTableComment: jest.fn(async () => ({ data: null })),
    listUniqueConstraints: jest.fn(async () => ({ data: [] })),
    getForeignKeys: jest.fn(async () => ({ data: [] })),
    listForeignKeys: jest.fn(async () => ({ data: [] })),
  };
}

const connectionsRead = (w: ReturnType<typeof warehouse>) =>
  new Set(Object.values(w).flatMap((fn) => (fn.mock.calls as unknown[][]).map((c) => c[0])));

async function setup() {
  const prisma: any = createFakePrisma();
  const model = await prisma.semanticModel.create({
    data: { name: 'shop', model: document(), modelVersion: 1, connectionId: 'conn-1', databaseName: 'db', sources: SOURCES },
  });
  const elements = new SemanticModelElementsService(prisma);
  await elements.ensureRows(model.id);
  return { prisma, elements, id: model.id as string, discovery: warehouse() };
}

async function refusal(p: Promise<unknown>): Promise<any> {
  const e = await p.then(() => null, (x) => x);
  if (!(e instanceof HttpException)) throw e ?? new Error('expected an HTTP error');
  return { status: e.getStatus(), ...(e.getResponse() as object) };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('routes that read the first source only', () => {
  it('element check: a dataset of another source is inconclusive, and nothing is read for it', async () => {
    const { prisma, discovery, id } = await setup();
    const settings: any = { getSettings: async () => ({ semanticModel: { metrics: { dryRun: { enabled: false } } } }) };
    const service = new ElementCheckService(prisma, discovery as any, settings);
    const fragment = prisma.models[0].model.semantic_model[0].datasets.at(-1);
    const stored = prisma.elements.find((e: any) => e.kind === 'dataset' && e.key === 'ops_orders');
    const out: any = await service.check(id, checkElementSchema.parse({ kind: 'dataset', fragment, elementId: stored.id }), undefined, 'u1');
    expect(out.check).toMatchObject({ status: 'inconclusive', reasonCode: 'other_source' });
    expect([...connectionsRead(discovery)]).toEqual([]);
  });

  it('field remap: 503 `other_source`, nothing read and nothing written', async () => {
    const { prisma, elements, discovery, id } = await setup();
    const service = new FieldRemapService(prisma, discovery as any, elements);
    const field = prisma.elements.find((e: any) => e.kind === 'field' && e.key === 'ops_orders.amount');
    const before = JSON.stringify(prisma.models);
    const out = await refusal(service.remap(id, field.id, { toColumn: 'fresh' } as any, 1, { id: 'u1', canReadOntologies: false }));
    expect(out).toMatchObject({ status: 503, code: 'CATALOG_UNAVAILABLE' });
    expect(JSON.stringify(out)).toContain('other_source');
    expect([...connectionsRead(discovery)]).toEqual([]);
    expect(JSON.stringify(prisma.models)).toBe(before);
  });

  it('drift: the other source’s dataset is inconclusive, never removed', async () => {
    const { prisma, discovery, id } = await setup();
    // The first source has lost `orders`
    discovery.listTables.mockResolvedValue({ data: [{ name: 'customers', type: 'TABLE' }, { name: 'notes', type: 'TABLE' }] });
    prisma.semanticModelRun = { findMany: jest.fn(async () => []) };
    const service = new SemanticModelRegenerationService(prisma, discovery as any, {} as never, {} as never);
    const drift: any = await service.drift(id);
    expect(drift.removedTables.map((t: any) => t.dataset)).toEqual(['orders']);
    expect(drift.inconclusiveTables).toContainEqual({ dataset: 'ops_orders', table: 'public.orders', reasonCode: 'other_source' });
    expect(JSON.stringify([drift.removedColumns, drift.changedTypes, drift.newColumns])).not.toContain('ops_orders');
    expect([...connectionsRead(discovery)]).toEqual(['conn-1']);
  });

  it('import source check: unchecked `other_source`, and the check is inconclusive', async () => {
    const { prisma, discovery } = await setup();
    const service = new SemanticModelInterchangeService(prisma, discovery as any);
    const out = await service.checkSources({ connectionId: 'conn-1', databaseName: 'db', sources: SOURCES as any }, document());
    expect(out.status).toBe('inconclusive');
    expect(out.unchecked.map((u) => [u.dataset, u.reason])).toEqual([['ops_orders', 'other_source']]);
    expect(out.missing).toEqual([]);
    expect([...connectionsRead(discovery)]).toEqual(['conn-1']);
  });

  it('a table of the other source can still be added from the first, with its own name and source key', async () => {
    const { prisma, discovery, id } = await setup();
    const model = prisma.models[0].model.semantic_model[0];
    // `notes` is in `ops` only
    const notes = model.datasets.find((d: any) => d.name === 'notes');
    notes.source = 'opsdb.public.notes';
    notes.custom_extensions = extension({ source_key: 'ops' });
    const service = new AuthoringTablesService(prisma, discovery as any);
    const available = await service.listAvailable(id, { page: 1, pageSize: 50 } as any);
    expect(available.items.map((t) => t.table)).toEqual(['notes', 'returns']);
    const out = await service.datasetFromTable(id, 'public.notes');
    expect(out.fragment.name).toBe('public_notes');
    expect(out.fragment.source).toBe('db.public.notes');
    expect(statedSourceKey(out.fragment)).toBe('ventas');
    expect([...connectionsRead(discovery)]).toEqual(['conn-1']);
  });
});

describe('SemanticModelSourcesService.sourceOfDataset', () => {
  const service = new SemanticModelSourcesService({
    semanticModelSource: { findMany: jest.fn(async () => SOURCES) },
  } as never);
  const model = (extra: any) => ({ id: 'm', model: { semantic_model: [{ datasets: [{ name: 'd', ...extra }] }] } });

  it('takes `source_key` over the database of `source`', async () => {
    const out = await service.sourceOfDataset(model({ source: 'db.public.t', custom_extensions: extension({ source_key: 'ops' }) }), 'd');
    expect(out?.key).toBe('ops');
  });

  it('is null when neither tells', async () => {
    expect(await service.sourceOfDataset(model({ source: 'crm.public.t' }), 'd')).toBeNull();
  });
});
