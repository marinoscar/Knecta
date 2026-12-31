import { changeHistoryTables } from '../../test/helpers/change-history-tables';
import { UnprocessableEntityException } from '@nestjs/common';
import * as yaml from 'js-yaml';
import { SemanticModelsService } from './semantic-models.service';
import { readKnectaExtension } from './agent/osi/knecta-extensions';
import { setDatasetQuery } from './sources/dataset-source';
import { asAdmin } from '../../test/helpers/people';

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });

/** A model as stored before SMQ.4: no version, Knecta values in ai_context, dataset label. */
const legacyModel = (): Record<string, any> => ({
  semantic_model: [
    {
      name: 'Shop',
      ai_context: { synonyms: [], instructions: 'Shop' },
      datasets: [
        {
          name: 'orders',
          source: 'shop.public.orders',
          label: 'Orders',
          ai_context: { synonyms: [] },
          fields: [{ name: 'id', label: 'ID', expression: expr('id'), ai_context: { synonyms: [], data_type: 'integer', is_primary_key: true } }],
        },
      ],
    },
  ],
});

function setup(stored: Record<string, unknown> = {}) {
  const row = {
    id: 'm-1',
    name: 'Shop',
    description: null,
    connectionId: 'c-1',
    connection: { name: 'conn', dbType: 'postgresql' },
    databaseName: 'shop',
    status: 'ready',
    model: legacyModel(),
    modelVersion: 1,
    tableCount: 1,
    fieldCount: 1,
    relationshipCount: 0,
    metricCount: 0,
    specVersion: null,
    specValid: null,
    specProblems: null,
    specValidatedAt: null,
    createdByUserId: 'u-1',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...stored,
  };
  const prisma: any = {
    semanticModel: {
      findUnique: jest.fn(async () => ({ ...row })),
      update: jest.fn(async ({ data }: any) =>
        ({ ...Object.assign(row, data, data.modelVersion ? { modelVersion: row.modelVersion + data.modelVersion.increment } : {}) })),
    },
    semanticModelContextPart: { findMany: jest.fn(async () => []) },
    ...changeHistoryTables(),
    semanticModelRun: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
    auditEvent: { create: jest.fn(async () => ({})) },
    ontology: { findMany: jest.fn(async () => []) },
    // SMQ.5: a new document reconciles the element rows in the same transaction
    semanticModelElement: {
      count: jest.fn(async () => 0),
      findMany: jest.fn(async () => []),
      createMany: jest.fn(async ({ data }: any) => ({ count: data.length })),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    $queryRaw: jest.fn(async () => [{ status: 'ready' }]),
    $transaction: jest.fn(async (fn: (tx: any) => unknown) => fn(prisma)),
  };
  return { service: new SemanticModelsService(prisma as any), prisma, row };
}

describe('SemanticModelsService: Ossie conformance on writes (SMQ.4)', () => {
  it('PATCH stores the normalized document and its schema result', async () => {
    const { service, prisma, row } = setup();
    const result: any = await service.update('m-1', { model: legacyModel() }, asAdmin('u-1'));

    const data = prisma.semanticModel.update.mock.calls[0][0].data;
    expect(data.model.version).toBe('0.1.1');
    const ds = data.model.semantic_model[0].datasets[0];
    expect(ds.label).toBeUndefined();
    expect(readKnectaExtension(ds)).toEqual({ label: 'Orders' });
    expect(readKnectaExtension(ds.fields[0])).toEqual({ data_type: 'integer', is_primary_key: true });
    expect(data).toMatchObject({ specVersion: '0.1.1', specValid: true, specProblems: [], modelVersion: { increment: 1 } });
    expect(row.modelVersion).toBe(2);
    expect(result.modelVersion).toBe(2);
    expect(data.specValidatedAt).toBeInstanceOf(Date);

    expect(result).toMatchObject({ specVersion: '0.1.1', specValid: true });
    expect(result.validation.normalization).toEqual({ versionAdded: true, knectaValuesMoved: { elements: 2, values: 3 } });
  });

  it('PATCH refuses a model that does not match the schema with 422 and located problems', async () => {
    const { service, prisma } = setup();
    const bad = legacyModel();
    bad.semantic_model[0].datasets[0].fields[0].colour = 'red';
    bad.semantic_model[0].datasets[0].fields[0].expression.dialects[0].dialect = 'POSTGRES';

    const err = await service.update('m-1', { model: bad }, asAdmin('u-1')).catch((e) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    const body = err.getResponse();
    expect(body.code).toBe('OSSIE_SCHEMA_INVALID');
    expect(body.details.specVersion).toBe('0.1.1');
    expect(body.details.problems).toEqual(
      expect.arrayContaining([
        { pointer: '/semantic_model/0/datasets/0/fields/0/colour', message: expect.stringContaining('unknown property "colour"') },
        { pointer: '/semantic_model/0/datasets/0/fields/0/expression/dialects/0/dialect', message: expect.stringContaining('must be one of') },
      ]),
    );
    expect(prisma.semanticModel.update).not.toHaveBeenCalled();
  });

  it('PATCH refuses a broken number format with MODEL_INVALID and the element (NF.4)', async () => {
    const { service, prisma } = setup();
    const bad = legacyModel();
    bad.semantic_model[0].datasets[0].fields[0].custom_extensions = [
      { vendor_name: 'COMMON', data: JSON.stringify({ knecta: { number_format: { kind: 'percent' } } }) },
    ];

    const err = await service.update('m-1', { model: bad }, asAdmin('u-1')).catch((e) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect(err.getResponse()).toMatchObject({
      code: 'MODEL_INVALID',
      details: { problems: [{ pointer: '/semantic_model/0/datasets/0/fields/0/custom_extensions', code: 'structural' }] },
    });
    expect(prisma.semanticModel.update).not.toHaveBeenCalled();
  });

  it('PATCH of name only does not touch the spec columns', async () => {
    const { service, prisma } = setup();
    await service.update('m-1', { name: 'New' }, asAdmin('u-1'));
    const data = prisma.semanticModel.update.mock.calls[0][0].data;
    expect(data).toEqual({ name: 'New' });
    expect(prisma.changeVersion.create).not.toHaveBeenCalled();
  });

  it('POST validate returns the schema result without saving', async () => {
    const { service, prisma } = setup();
    const ok = await service.validateModel(legacyModel());
    expect(ok).toMatchObject({ isValid: true, specVersion: '0.1.1', specValid: true, problems: [], truncated: false });

    const bad = legacyModel();
    bad.unknown_root = true;
    const refused = await service.validateModel(bad);
    expect(refused.isValid).toBe(false);
    expect(refused.specValid).toBe(false);
    expect(refused.problems).toEqual([{ pointer: '/unknown_root', message: expect.stringContaining('unknown property') }]);
    expect(prisma.semanticModel.update).not.toHaveBeenCalled();
  });

  it('GET returns the spec version, validity and time of the last validation (null before the first)', async () => {
    const at = new Date('2026-12-21T00:00:00Z');
    expect(await setup().service.getById('m-1')).toMatchObject({ specVersion: null, specValid: null, specValidatedAt: null });
    expect(
      await setup({ specVersion: '0.1.1', specValid: true, specProblems: [], specValidatedAt: at }).service.getById('m-1'),
    ).toMatchObject({ specVersion: '0.1.1', specValid: true, specProblems: [], specValidatedAt: at });
  });

  it('YAML export is the normalized document with its schema result', async () => {
    const { service } = setup();
    const out = await service.exportYaml('m-1');
    expect(out).toMatchObject({ name: 'Shop', specVersion: '0.1.1', specValid: true, problems: [] });
    const parsed = yaml.load(out.yaml) as any;
    expect(parsed.version).toBe('0.1.1');
    expect(out.yaml.indexOf('version')).toBe(0);
    expect(parsed.semantic_model[0].datasets[0].fields[0].ai_context).toEqual({ synonyms: [] });
  });
});

describe('SemanticModelsService: a model that is being deleted (#826)', () => {
  const deletion = { status: 'running', steps: [], errorCode: null, startedAt: new Date(), updatedAt: new Date(), stoppedAt: null, startedByUser: null };

  it('is read with its deletion while that runs or is stopped, and is gone without one (#928)', async () => {
    const read = (row: unknown) => setup({ status: 'deleting', deletion: row }).service.getById('m-1');
    await expect(read(deletion)).resolves.toMatchObject({ status: 'deleting', deletion: { status: 'running' } });
    await expect(read({ ...deletion, status: 'stopped', errorCode: 'internal', stoppedAt: new Date() })).resolves.toMatchObject({
      status: 'deleting',
      deletion: { status: 'stopped' },
    });
    await expect(read(null)).rejects.toMatchObject({ status: 404, message: 'Semantic model with ID m-1 not found' });
  });
});

describe('SemanticModelsService: export (SMQ.17)', () => {
  it('spec 0.3 gives the development shape, its schema result and the lossy mappings', async () => {
    const { service } = setup();
    const out = await service.exportDocument('m-1', { spec: '0.3', format: 'json' });
    expect(out).toMatchObject({
      contentType: 'application/json; charset=utf-8',
      fileName: 'Shop.ossie-0.3.json',
      specVersion: '0.3.0.dev0',
      developmentVersion: true,
      schemaValid: true,
      problems: [],
      lossyMappings: 1,
    });
    expect(out.findings).toEqual([{ sourcePointer: '/semantic_model/0/datasets/0', code: 'dataset_label_nonportable', lossy: true }]);
    const doc = JSON.parse(out.body);
    expect(doc).toMatchObject({ version: '0.3.0.dev0', name: 'Shop' });
    expect(doc.datasets[0].fields[0]).toMatchObject({ display_name: 'ID', datatype: 'Integer', expression: { sql: 'id' } });
  });

  it('spec 0.1.1 gives the stored (normalized) shape as YAML', async () => {
    const { service } = setup();
    const out = await service.exportDocument('m-1', { spec: '0.1.1', format: 'yaml' });
    expect(out).toMatchObject({ fileName: 'Shop.yaml', specVersion: '0.1.1', developmentVersion: false, schemaValid: true, findings: [], lossyMappings: 0 });
    expect((yaml.load(out.body) as any).semantic_model[0].name).toBe('Shop');
  });

  it('a dataset whose query reads several sources keeps its query and is listed as lossy, in both versions (#676)', async () => {
    const sql = 'SELECT o.id, c.name FROM shop.public.orders o JOIN crm.public.customers c ON c.id = o.customer_id';
    const model = legacyModel();
    const across: any = { name: 'order_names', source: 'x', primary_key: ['id'], fields: [{ name: 'id', expression: expr('id') }, { name: 'name', expression: expr('name') }] };
    setDatasetQuery(across, sql, ['shop', 'crm']);
    const one: any = { name: 'big_orders', source: 'x', primary_key: ['id'], fields: [{ name: 'id', expression: expr('id') }] };
    setDatasetQuery(one, 'SELECT id FROM public.orders WHERE amount > 100', ['shop']);
    model.semantic_model[0].datasets.push(across, one);
    const { service, prisma } = setup({ model });

    const stored = await service.exportDocument('m-1', { spec: '0.1.1', format: 'json' }, 'u-1');
    // Only the query over several sources: one source reads its own query as it is
    expect(stored).toMatchObject({ specVersion: '0.1.1', lossyMappings: 1, crossSourceQueryDatasets: ['order_names'] });
    const kept = JSON.parse(stored.body).semantic_model[0].datasets.find((d: any) => d.name === 'order_names');
    expect(kept.source).toBe(sql);
    expect(readKnectaExtension(kept)).toMatchObject({ source_kind: 'query', source_keys: ['shop', 'crm'] });

    const next = await service.exportDocument('m-1', { spec: '0.3', format: 'json' });
    expect(next.crossSourceQueryDatasets).toEqual(['order_names']);
    expect(next.lossyMappings).toBe(next.findings.filter((f) => f.lossy).length + 1);
    expect(JSON.stringify(JSON.parse(next.body).datasets.find((d: any) => d.name === 'order_names'))).toContain('shop.public.orders');

    // The audit row has counts, never the query
    const audit = JSON.stringify(prisma.auditEvent.create.mock.calls);
    expect(audit).toContain('"crossSourceQueryDatasets":1');
    expect(audit).not.toContain('shop.public.orders o');
  });

  it('a model with no semantic model to export is a 400', async () => {
    const { service } = setup({ model: { version: '0.1.1', semantic_model: [] } });
    await expect(service.exportDocument('m-1', { spec: '0.3', format: 'yaml' })).rejects.toThrow('no semantic model');
  });
});
