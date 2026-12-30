/**
 * Import of an Ossie 0.3 document through the import service (OS3.5, #768):
 * the round trip of an export is no change, and an edit in the 0.3 text is
 * never reverted by `keepStoredWording`. Mocked database, no discovery.
 */
import { load } from 'js-yaml';
import { buildOsiModel } from '../../../benchmarks/packs/knecta-fixture/osi-model';
import { scalePack } from '../../../benchmarks/packs/knecta-scale/pack';
import { replayGeneratedModel } from '../../agent/osi/__tests__/helpers/replay-generation';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { exportToOssie03, validateOssie03Document } from '../../agent/osi/ossie-03';
import { toYaml } from '../../agent/osi/yaml-serializer';
import { validateAndFixModel } from '../../agent/validation/structural-validator';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { databaseOfSource, setDatasetQuery, setSourceKey } from '../../sources/dataset-source';
import { SemanticModelInterchangeService } from '../semantic-model-interchange.service';
import { asAdmin } from '../../../../test/helpers/people';

interface Source {
  key: string;
  databaseName: string | null;
}

const rowsOf = (sources: Source[]) =>
  sources.map((s, i) => ({
    ...s,
    connectionId: `00000000-0000-4000-8000-00000000000${i + 1}`,
    connection: { name: s.key, dbType: 'postgresql' },
  }));

/** One source per database the model's datasets name. */
function sourcesOf(model: any): Source[] {
  const names = model.semantic_model[0].datasets.map((d: any) => databaseOfSource(d.source, []));
  const distinct = [...new Set<string>(names.filter(Boolean))];
  expect(distinct.length).toBeLessThanOrEqual(1);
  return [{ key: 'main', databaseName: distinct[0] ?? 'db' }];
}

const sourceRefs = (sources: Source[]) => rowsOf(sources).map(({ connection: _c, ...s }) => s);

async function dryRun(stored: any, document: unknown, sources: Source[], mode: 'replace' | 'merge' = 'replace') {
  const prisma = {
    semanticModel: { findUnique: jest.fn().mockResolvedValue({ id: 'm', modelVersion: 1, model: stored, sources: rowsOf(sources) }) },
    ontology: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const service = new SemanticModelInterchangeService(prisma as never);
  return service.importDocument('m', { document: document as any, mode, dryRun: true }, undefined, asAdmin('u'));
}

const exportOf = (stored: any, sources: Source[]) => exportToOssie03(stored, sourceRefs(sources)).document as any;

const NO_DIFF = { added: [], changed: [], removed: [] };

async function expectRoundTrip(stored: any, sources = sourcesOf(stored)) {
  const exported = exportOf(stored, sources);
  expect(validateOssie03Document(exported).problems).toEqual([]);
  for (const text of [toYaml(exported), JSON.stringify(exported)]) {
    const r = await dryRun(stored, text, sources);
    expect(r.problems).toEqual([]);
    expect(r.diff).toEqual({ dataset: NO_DIFF, field: NO_DIFF, relationship: NO_DIFF, metric: NO_DIFF });
    expect(r).toMatchObject({ specVersion: '0.3.0.dev0', valid: true, modelChanged: false, documentChanged: false, lossy: [] });
  }
}

const ansi = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression }] });
const knecta = (values: Record<string, unknown>) => ({ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) });

function shop(patch?: (def: any) => void): any {
  const def: any = {
    name: 'shop',
    description: 'Shop model',
    ai_context: { instructions: 'i', synonyms: ['store'] },
    datasets: [
      {
        name: 'orders',
        source: 'db.public.orders',
        primary_key: ['id'],
        description: 'Orders',
        fields: [
          { name: 'id', label: 'Order id', expression: ansi('id'), custom_extensions: [knecta({ data_type: 'bigint' })] },
          { name: 'ordered_at', expression: ansi('ordered_at'), custom_extensions: [knecta({ data_type: 'timestamptz' })] },
          { name: 'customer_id', expression: ansi('customer_id'), description: 'Buyer' },
        ],
        custom_extensions: [knecta({ label: 'Customer orders' })],
      },
      { name: 'customers', source: 'db.public.customers', primary_key: ['id'], fields: [{ name: 'id', expression: ansi('id') }] },
    ],
    relationships: [
      {
        name: 'orders_customers',
        from: 'orders',
        to: 'customers',
        from_columns: ['customer_id'],
        to_columns: ['id'],
        custom_extensions: [knecta({ cardinality: 'many_to_one' })],
      },
    ],
    metrics: [
      { name: 'order_count', expression: ansi('COUNT(orders.id)'), custom_extensions: [knecta({ label: 'Orders placed' })] },
      { name: 'buyers', expression: ansi('COUNT(DISTINCT orders.customer_id)'), description: 'Buyers' },
    ],
  };
  patch?.(def);
  return { version: '0.1.1', semantic_model: [def] };
}
const SHOP_SOURCES: Source[] = [{ key: 'main', databaseName: 'db' }];

describe('0.3 export imported back with mode replace (#768)', () => {
  it.each<[string, () => any]>([
    ['knecta-fixture gold', () => checkOssieDocument(buildOsiModel()).document],
    ['knecta-scale gold', () => checkOssieDocument(scalePack().model).document],
  ])('%s as stored: no change, nothing lossy', async (_name, model) => {
    await expectRoundTrip(model());
  });

  it.each<[string, () => any]>([
    ['knecta-fixture', () => buildOsiModel()],
    ['knecta-scale', () => scalePack().model],
  ])('%s gold in the pre-SMQ.4 pack shape: no element differs', async (_name, model) => {
    const stored = model();
    const r = await dryRun(stored, toYaml(exportOf(stored, sourcesOf(stored))), sourcesOf(stored));
    expect(r.diff).toEqual({ dataset: NO_DIFF, field: NO_DIFF, relationship: NO_DIFF, metric: NO_DIFF });
    expect(r).toMatchObject({ valid: true, lossy: [] });
  });

  it('the replayed generated model: no change, nothing lossy', async () => {
    await expectRoundTrip(await replayGeneratedModel());
  });

  it.each<[string, (def: any) => void]>([
    ['the small model', () => undefined],
    ['a temporal field with is_time unset', (d) => expect(d.datasets[0].fields[1].dimension).toBeUndefined()],
    ['quoted identifiers with dots, spaces and quotes', (d) => (d.datasets[0].source = 'db."sales data"."order.items ""x"""')],
    ['a source that names no database', (d) => (d.datasets[0].source = 'public.orders')],
    ['a query dataset', (d) => setDatasetQuery(d.datasets[1], 'SELECT id FROM public.customers', ['main'])],
  ])('%s', async (_name, patch) => {
    await expectRoundTrip(shop(patch), SHOP_SOURCES);
  });

  it('a query dataset leaves as a string source', () => {
    const stored = shop((d) => setDatasetQuery(d.datasets[1], 'SELECT id FROM public.customers', ['main']));
    expect(exportOf(stored, SHOP_SOURCES).datasets[1].source).toBe('SELECT id FROM public.customers');
  });

  it('several sources with source_key', async () => {
    const sources = [
      { key: 'crm', databaseName: 'db' },
      { key: 'erp', databaseName: 'db' },
    ];
    const stored = shop((d) => {
      setSourceKey(d.datasets[0], 'erp');
      setSourceKey(d.datasets[1], 'crm');
    });
    await expectRoundTrip(stored, sources);
  });
});

describe('an edit of the 0.3 text is applied, never reverted (#768)', () => {
  const none: Record<'dataset' | 'field' | 'relationship' | 'metric', string[]> = { dataset: [], field: [], relationship: [], metric: [] };
  type Changed = Partial<typeof none>;
  const changedOf = (diff: any) => Object.fromEntries(Object.entries(diff).map(([k, v]: any) => [k, v.changed]));

  /** As Knecta stores it: checked and normalized. */
  function storedShop(): any {
    const raw = shop();
    validateAndFixModel(raw);
    return checkOssieDocument(raw).document;
  }

  async function edit(patch: (d: any) => void, stored = storedShop()) {
    const exported = exportOf(stored, SHOP_SOURCES);
    patch(exported);
    const r = await dryRun(stored, toYaml(exported), SHOP_SOURCES);
    expect(r.problems).toEqual([]);
    return r;
  }

  it.each<[string, (d: any) => void, Changed]>([
    ['a dataset description', (d) => (d.datasets[0].description = 'New'), { dataset: ['orders'] }],
    ['a removed dataset description', (d) => delete d.datasets[0].description, { dataset: ['orders'] }],
    ['a field description', (d) => (d.datasets[0].fields[2].description = 'New'), { field: ['orders.customer_id'] }],
    ['a removed field description', (d) => delete d.datasets[0].fields[2].description, { field: ['orders.customer_id'] }],
    ['a field expression', (d) => (d.datasets[0].fields[2].expression = { sql: 'cust_id' }), { field: ['orders.customer_id'] }],
    ['a field label', (d) => (d.datasets[0].fields[0].display_name = 'Id'), { field: ['orders.id'] }],
    ['a removed field label', (d) => delete d.datasets[0].fields[0].display_name, { field: ['orders.id'] }],
    ['a metric expression', (d) => (d.metrics[0].expression = { sql: 'COUNT(orders.customer_id)' }), { metric: ['order_count'] }],
    ['a metric label', (d) => (d.metrics[0].display_name = 'Order total'), { metric: ['order_count'] }],
    ['a removed metric label', (d) => delete d.metrics[0].display_name, { metric: ['order_count'] }],
    ['a new metric label', (d) => (d.metrics[1].display_name = 'Buyers'), { metric: ['buyers'] }],
    ['a removed metric description', (d) => delete d.metrics[1].description, { metric: ['buyers'] }],
    ['a primary key', (d) => (d.datasets[0].primary_key = ['customer_id']), { dataset: ['orders'] }],
    ['a removed primary key', (d) => delete d.datasets[1].primary_key, { dataset: ['customers'] }],
    ['a table moved to another schema', (d) => (d.datasets[0].source.identifier = ['db', 'sales', 'orders']), { dataset: ['orders'] }],
    ['a table name in another letter case', (d) => (d.datasets[0].source.identifier = ['db', 'public', 'Orders']), { dataset: ['orders'] }],
    ['a join column', (d) => (d.relationships[0].from_columns = ['id']), { relationship: ['orders_customers'] }],
    ['a Knecta value', (d) => (d.datasets[0].fields[0].nonportable_extensions[0].data.data_type = 'integer'), { field: ['orders.id'] }],
    ['is_time set on a field that had none', (d) => (d.datasets[0].fields[1].dimension = { is_time: true }), { field: ['orders.ordered_at'] }],
  ])('%s', async (_name, patch, changed) => {
    const r = await edit(patch);
    expect(changedOf(r.diff)).toEqual({ ...none, ...changed });
    expect(r.documentChanged).toBe(true);
  });

  it.each<[string, (d: any) => void]>([
    ['the model description', (d) => (d.description = 'New')],
    ['a removed model description', (d) => delete d.description],
    ['the model synonyms', (d) => (d.ai_context.synonyms = ['shop'])],
  ])('%s', async (_name, patch) => {
    const r = await edit(patch);
    expect(r).toMatchObject({ modelChanged: true, documentChanged: true });
    expect(changedOf(r.diff)).toEqual(none);
  });

  it.each<[string, (d: any) => void, string, string[]]>([
    ['a field', (d) => d.datasets[0].fields.splice(1, 1), 'field', ['orders.ordered_at']],
    ['a dataset and its relationship', (d) => (d.datasets.splice(1, 1), delete d.relationships), 'dataset', ['customers']],
    ['one metric', (d) => d.metrics.splice(0, 1), 'metric', ['order_count']],
    ['the whole metrics list', (d) => delete d.metrics, 'metric', ['order_count', 'buyers']],
    ['the whole relationships list', (d) => delete d.relationships, 'relationship', ['orders_customers']],
  ])('deleting %s removes it in replace mode', async (_name, patch, kind, removed) => {
    const r = await edit(patch);
    expect((r.diff as any)[kind].removed).toEqual(removed);
  });

  it('merge changes only the named elements and removes nothing', async () => {
    const partial = {
      version: '0.3.0.dev0',
      name: 'shop',
      datasets: [{ name: 'orders', source: { kind: 'table', identifier: ['db', 'public', 'orders'] }, fields: [{ name: 'customer_id', expression: { sql: 'cust_id' } }] }],
    };
    const r = await dryRun(storedShop(), partial, SHOP_SOURCES, 'merge');
    expect(r.problems).toEqual([]);
    expect(changedOf(r.diff)).toEqual({ ...none, field: ['orders.customer_id'] });
    expect(r.counts!.total).toEqual({ added: 0, changed: 1, removed: 0 });
  });

  it.each(['0.1.1', '0.3.0.dev0'])('merge of a partial %s document keeps the model ai_context it leaves out', async (version) => {
    const table = version === '0.1.1' ? 'db.public.orders' : { kind: 'table', identifier: ['db', 'public', 'orders'] };
    const expression = version === '0.1.1' ? ansi('cust_id') : { sql: 'cust_id' };
    const model = { name: 'shop', datasets: [{ name: 'orders', source: table, fields: [{ name: 'customer_id', expression }] }] };
    const document = version === '0.1.1' ? { version, semantic_model: [model] } : { version, ...model };
    const r = await dryRun(storedShop(), document, SHOP_SOURCES, 'merge');
    expect(r.modelChanged).toBe(false);
  });

  // In 0.3 a temporal field without `dimension` is a time dimension, also when
  // the exporter's marker is still there.
  it('removing the exported `is_time: false` of a temporal field makes it a time dimension', async () => {
    const r = await edit((d) => delete d.datasets[0].fields[1].dimension);
    expect(changedOf(r.diff)).toEqual({ ...none, field: ['orders.ordered_at'] });
  });

  it('a Knecta value wins over the portable one, and that is reported', async () => {
    const r = await edit((d) => (d.datasets[0].fields[0].datatype = 'String'));
    expect(r.documentChanged).toBe(false);
    expect(r.lossy).toEqual([expect.objectContaining({ code: 'extension_value_kept', pointer: '/datasets/0/fields/0/datatype' })]);
  });

  it('a structural problem after a dropped metric points at the metric of the 0.3 text', async () => {
    const stored = storedShop();
    const exported = exportOf(stored, SHOP_SOURCES);
    exported.metrics = [{ name: 'gone', expression: { sql: 'AGG(orders.x)' } }, exported.metrics[0], { ...exported.metrics[0] }];
    const r = await dryRun(stored, exported, SHOP_SOURCES);
    expect(r.valid).toBe(false);
    expect(r.problems).toEqual([expect.objectContaining({ pointer: '/metrics/2', element: { kind: 'metric', key: 'order_count' } })]);
    expect(r.problems[0].message).not.toMatch(/Metric\[1\]/);
  });

  it('the exported text loads as YAML with no 0.1.1 wrapper', () => {
    expect(load(toYaml(exportOf(shop(), SHOP_SOURCES)))).not.toHaveProperty('semantic_model');
  });
});

describe('`ai_context` of an imported document (#773)', () => {
  const MODEL_CONTEXT = { instructions: 'i', synonyms: ['store'] };
  const ORDERS_CONTEXT = { synonyms: ['purchases'] };

  function storedShop(): any {
    const raw = shop((d) => (d.datasets[0].ai_context = ORDERS_CONTEXT));
    validateAndFixModel(raw);
    return checkOssieDocument(raw).document;
  }

  /** `orders` with one field, in either version; `model` and `orders` add properties. */
  function partial(version: string, { model = {}, orders = {}, added = false } = {}) {
    const old = version === '0.1.1';
    const dataset = (name: string, field: string) => ({
      name,
      source: old ? `db.public.${name}` : { kind: 'table', identifier: ['db', 'public', name] },
      fields: [{ name: field, expression: old ? ansi(field) : { sql: field } }],
    });
    const def = {
      name: 'shop',
      ...model,
      datasets: [{ ...dataset('orders', 'customer_id'), ...orders }, ...(added ? [dataset('returns', 'id')] : [])],
    };
    return old ? { version, semantic_model: [def] } : { version, ...def };
  }

  /** Applies the import and returns the result with the model as written. */
  async function apply(document: unknown, mode: 'replace' | 'merge' = 'merge') {
    const prisma: any = createFakePrisma();
    prisma.models.push({ id: 'm', name: 'shop', model: storedShop(), modelVersion: 1, sources: [] });
    const findUnique = prisma.semanticModel.findUnique;
    prisma.semanticModel.findUnique = async ({ where }: any) => ({ ...(await findUnique({ where })), sources: rowsOf(SHOP_SOURCES) });
    prisma.auditEvent = prisma.auditEvent ?? { create: jest.fn(async () => ({})) };
    const service = new SemanticModelInterchangeService(prisma as never);
    const result = await service.importDocument('m', { document: document as any, mode }, 1, asAdmin('u'));
    expect(result).toMatchObject({ valid: true, problems: [] });
    const [def] = prisma.models[0].model.semantic_model;
    const dataset = (name: string) => def.datasets.find((d: any) => d.name === name);
    return { result, def, dataset };
  }

  describe.each(['0.1.1', '0.3.0.dev0'])('%s', (version) => {
    it('merge keeps the stored model and dataset `ai_context` left out, and says nothing was added', async () => {
      const dry = await dryRun(storedShop(), partial(version), SHOP_SOURCES, 'merge');
      expect(dry.modelChanged).toBe(false);
      expect(dry.diff!.dataset).toEqual(NO_DIFF);

      const { result, def, dataset } = await apply(partial(version, { orders: { description: 'New' } }));
      expect(def.ai_context).toEqual(MODEL_CONTEXT);
      expect(dataset('orders')).toMatchObject({ description: 'New', ai_context: ORDERS_CONTEXT });
      expect(dataset('customers').ai_context).toEqual({ synonyms: [] });
      const claimed = /^(Added missing model-level ai_context|Dataset\[\d+\] "(orders|customers)": added missing ai_context)/;
      expect(result.fixedIssues.filter((i) => claimed.test(i))).toEqual([]);
    });

    it.each([
      ['a new', { synonyms: ['shop'], instructions: 'n' }, { synonyms: ['sales'] }],
      ['an empty', { synonyms: [], instructions: '' }, { synonyms: [] }],
    ])('merge replaces the stored one with %s `ai_context` the document gives', async (_name, modelContext, ordersContext) => {
      const { def, dataset } = await apply(partial(version, { model: { ai_context: modelContext }, orders: { ai_context: ordersContext } }));
      expect(def.ai_context).toEqual(modelContext);
      expect(dataset('orders').ai_context).toEqual(ordersContext);
    });

    it('merge gives a dataset it adds the default `ai_context`', async () => {
      const { def, dataset } = await apply(partial(version, { added: true }));
      expect(dataset('returns').ai_context).toEqual({ synonyms: [] });
      expect(dataset('orders').ai_context).toEqual(ORDERS_CONTEXT);
      expect(def.ai_context).toEqual(MODEL_CONTEXT);
    });

    it('replace gives a left-out `ai_context` the default', async () => {
      const { def, dataset } = await apply(partial(version), 'replace');
      expect(def.ai_context).toEqual({ synonyms: [], instructions: '' });
      expect(dataset('orders').ai_context).toEqual({ synonyms: [] });
    });
  });
});
