import { createdModelReads } from '../../../../test/helpers/change-history-tables';
import { ConflictException } from '@nestjs/common';
import { shopModel } from '../../elements/__tests__/fixtures';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { exportToOssie03 } from '../../agent/osi/ossie-03';
import { validateAndFixModel } from '../../agent/validation/structural-validator';
import { SemanticModelInterchangeService } from '../semantic-model-interchange.service';
import { ModelFromFileService } from '../model-from-file.service';
import { asAdmin } from '../../../../test/helpers/people';

const A = '11111111-1111-4111-8111-111111111111';

function setup(tables = ['customers', 'orders', 'notes']) {
  const create = jest.fn(async ({ data }: any) => ({ id: 'model-1', name: data.name, modelVersion: 1 }));
  const rows = { findMany: jest.fn(async () => []), createMany: jest.fn(async (_args: any) => ({ count: 0 })) };
  const history = createdModelReads(create);
  const tx = { semanticModel: { create, ...history.reads }, semanticModelElement: rows, semanticModelContextPart: { findMany: jest.fn(async () => []) }, ...history.tables };
  const prisma: any = {
    dataConnection: { findMany: jest.fn(async () => [{ id: A, name: 'Ventas', dbType: 'postgresql' }]) },
    auditEvent: { create: jest.fn(async (_args: any) => ({})) },
    $transaction: jest.fn((fn: any) => fn(tx)),
  };
  const listTables = jest.fn(async (..._args: any[]) => ({ data: tables.map((name) => ({ name })) }));
  const models = { assertNameFree: jest.fn(async (_name: string) => undefined), assertNewSources: jest.fn(async (_ids: string[]) => undefined) };
  const service = new ModelFromFileService(prisma, models as any, new SemanticModelInterchangeService(prisma, { listTables } as any));
  return { service, prisma, create, rows, versions: history.tables.changeVersion.create, listTables, models };
}

function shop(): any {
  const raw = shopModel();
  validateAndFixModel(raw);
  return checkOssieDocument(raw).document;
}
const at = (database: string | null) => ({ sourceMap: { db: { connectionId: A, database } } });
const refusal = (promise: Promise<unknown>) => promise.then(() => null, (e) => e.getResponse());

describe('ModelFromFileService', () => {
  it('a dry run counts, looks the tables up in the chosen database and writes nothing', async () => {
    const t = setup(['customers', 'orders']);
    const result = await t.service.create({ name: 'Tienda', document: shop(), dryRun: true, ...at('sales') }, asAdmin('user-1'));
    expect(result).toMatchObject({
      dryRun: true,
      valid: true,
      problems: [],
      counts: { dataset: 3, field: 9, relationship: 1, metric: 3 },
      modelSources: [{ key: 'ventas', connectionId: A, databaseName: 'sales' }],
      databasesChanged: [{ from: 'db', to: 'sales', datasets: 3 }],
      suggestedName: 'shop',
      semanticModel: null,
    });
    expect(result.warnings.map((w) => w.code).filter(Boolean)).toEqual(['SOURCE_NOT_FOUND']);
    expect(t.listTables.mock.calls).toEqual([[A, 'sales', 'public']]);
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
    expect(t.prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it('creates the model with its sources and rows, and audits ids and counts only', async () => {
    const t = setup();
    const result = await t.service.create({ name: 'Tienda', document: shop(), ...at('db') }, asAdmin('user-1'));
    expect(result.semanticModel).toEqual({ id: 'model-1', name: 'Tienda', modelVersion: 1 });
    const { data } = t.create.mock.calls[0][0];
    expect(data).toMatchObject({ createdByUserId: 'user-1', ownerUserId: 'user-1' });
    expect(data).toMatchObject({ name: 'Tienda', description: 'Shop', status: 'ready', connectionId: A, databaseName: 'db', specValid: true, tableCount: 3, createdByUserId: 'user-1' });
    expect(data.sources.create).toEqual([{ connection: { connect: { id: A } }, databaseName: 'db', key: 'ventas', position: 0 }]);
    expect(data.model).toEqual(shop());
    const written = t.rows.createMany.mock.calls.flatMap(([args]) => args.data);
    expect(written).toHaveLength(16);
    expect(written.every((r: any) => r.origin === 'imported' && r.reviewStatus === 'needs_review' && r.checkStatus === 'not_checked')).toBe(true);
    const audit = t.prisma.auditEvent.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({ action: 'semantic_model.created_from_file', targetId: 'model-1', meta: { connectionIds: [A], sourceCheck: 'checked' } });
    expect(JSON.stringify(audit)).not.toMatch(/orders|public|Tienda|Shop/);
  });

  it('reads a 0.3 document, with pointers into it', async () => {
    const t = setup(['customers', 'orders']);
    const result = await t.service.create({ name: 'Tienda', document: exportToOssie03(shop(), []).document as any, dryRun: true, ...at('db') }, asAdmin('user-1'));
    expect(result).toMatchObject({ valid: true, specVersion: '0.3.0.dev0', counts: { dataset: 3 } });
    expect(result.warnings.find((w) => w.code === 'SOURCE_NOT_FOUND')?.pointer).toBe('/datasets/2/source');
  });

  it('a name in use is refused before the document is read', async () => {
    const t = setup();
    t.models.assertNameFree.mockRejectedValue(new ConflictException({ code: 'SEMANTIC_MODEL_NAME_TAKEN' }));
    expect((await refusal(t.service.create({ name: 'Tienda', document: '[', dryRun: true }, asAdmin('user-1')))).code).toBe('SEMANTIC_MODEL_NAME_TAKEN');
  });

  it('asks for the connections only once the document has no problem of its own', async () => {
    const t = setup();
    const broken = shop();
    broken.semantic_model[0].datasets[0].bogus = true;
    const dry = await t.service.create({ name: 'Tienda', document: broken, dryRun: true }, asAdmin('user-1'));
    expect(dry).toMatchObject({ valid: false, counts: null, problems: [{ pointer: '/semantic_model/0/datasets/0/bogus' }] });
    expect((await refusal(t.service.create({ name: 'Tienda', document: broken }, asAdmin('user-1')))).code).toBe('IMPORT_INVALID');
    const unmapped = await refusal(t.service.create({ name: 'Tienda', document: shop(), dryRun: true }, asAdmin('user-1')));
    expect(unmapped).toMatchObject({ code: 'IMPORT_SOURCE_UNMAPPED', details: { names: [{ name: 'db', databases: ['db'] }], unnamed: [] } });
    expect(t.models.assertNewSources).not.toHaveBeenCalled();
    expect(t.listTables).not.toHaveBeenCalled();
  });

  it('a query that reads a missing table blocks, and the model is not created', async () => {
    const t = setup(['customers', 'orders']);
    const document = shop();
    Object.assign(document.semantic_model[0].datasets[2], { source: 'SELECT note_id, body FROM public.lost', primary_key: ['note_id'] });
    const request = { name: 'Tienda', document, ...at('db') };
    const dry = await t.service.create({ ...request, dryRun: true }, asAdmin('user-1'));
    expect(dry).toMatchObject({ valid: false, counts: null, problems: [{ code: 'QUERY_TABLE_NOT_FOUND', pointer: '/semantic_model/0/datasets/2/source' }] });
    expect((await refusal(t.service.create(request, asAdmin('user-1')))).code).toBe('IMPORT_INVALID');
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
    // Another database than the chosen one is refused by its rules, not rewritten
    document.semantic_model[0].datasets[2].source = 'SELECT note_id, body FROM db.public.orders';
    const moved = await t.service.create({ ...request, dryRun: true, ...at('sales') }, asAdmin('user-1'));
    expect(moved.valid).toBe(false);
    expect(JSON.stringify(moved)).not.toContain('SELECT');
  });
});
