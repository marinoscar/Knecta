import { UnprocessableEntityException } from '@nestjs/common';
import * as yaml from 'js-yaml';
import { SemanticModelsService } from './semantic-models.service';
import { readKnectaExtension } from './agent/osi/knecta-extensions';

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
      findUnique: jest.fn(async () => row),
      update: jest.fn(async (args: any) => ({ ...row, ...args.data })),
    },
    semanticModelRun: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
    auditEvent: { create: jest.fn(async () => ({})) },
    // SMQ.5: a new document reconciles the element rows in the same transaction
    semanticModelElement: {
      count: jest.fn(async () => 0),
      findMany: jest.fn(async () => []),
      createMany: jest.fn(async ({ data }: any) => ({ count: data.length })),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    $transaction: jest.fn(async (fn: (tx: any) => unknown) => fn(prisma)),
  };
  return { service: new SemanticModelsService(prisma as any), prisma, row };
}

describe('SemanticModelsService: Ossie conformance on writes (SMQ.4)', () => {
  it('PATCH stores the normalized document and its schema result', async () => {
    const { service, prisma } = setup();
    const result: any = await service.update('m-1', { model: legacyModel() }, 'u-1');

    const data = prisma.semanticModel.update.mock.calls[0][0].data;
    expect(data.model.version).toBe('0.1.1');
    const ds = data.model.semantic_model[0].datasets[0];
    expect(ds.label).toBeUndefined();
    expect(readKnectaExtension(ds)).toEqual({ label: 'Orders' });
    expect(readKnectaExtension(ds.fields[0])).toEqual({ data_type: 'integer', is_primary_key: true });
    expect(data).toMatchObject({ specVersion: '0.1.1', specValid: true, specProblems: [], modelVersion: 2 });
    expect(data.specValidatedAt).toBeInstanceOf(Date);

    expect(result).toMatchObject({ specVersion: '0.1.1', specValid: true });
    expect(result.validation.normalization).toEqual({ versionAdded: true, knectaValuesMoved: { elements: 2, values: 3 } });
  });

  it('PATCH refuses a model that does not match the schema with 422 and located problems', async () => {
    const { service, prisma } = setup();
    const bad = legacyModel();
    bad.semantic_model[0].datasets[0].fields[0].colour = 'red';
    bad.semantic_model[0].datasets[0].fields[0].expression.dialects[0].dialect = 'POSTGRES';

    const err = await service.update('m-1', { model: bad }, 'u-1').catch((e) => e);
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

  it('PATCH of name only does not touch the spec columns', async () => {
    const { service, prisma } = setup();
    await service.update('m-1', { name: 'New' }, 'u-1');
    const data = prisma.semanticModel.update.mock.calls[0][0].data;
    expect(data).toEqual({ name: 'New' });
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

  it('a model with no semantic model to export is a 400', async () => {
    const { service } = setup({ model: { version: '0.1.1', semantic_model: [] } });
    await expect(service.exportDocument('m-1', { spec: '0.3', format: 'yaml' })).rejects.toThrow('no semantic model');
  });
});
