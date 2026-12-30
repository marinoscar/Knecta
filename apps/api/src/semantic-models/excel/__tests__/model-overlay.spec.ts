import { readFileSync } from 'fs';
import { load } from 'js-yaml';
import { join } from 'path';
import { CUT_MARK } from '../../../common/excel/cell-text';
import { readWorkbook } from '../../../common/excel/workbook-reader';
import { writeWorkbook } from '../../../common/excel/workbook-writer';
import type { ReadWorkbook } from '../../../common/excel/workbook.types';
import { readKnectaExtension } from '../../agent/osi/knecta-extensions';
import { readDomains } from '../../domains/domain-document';
import { elementId, extractElements } from '../../elements/element-document';
import { checkDocument } from '../../interchange/import-document';
import { overlayModel, overlayModelYielding, type ModelOverlayResult } from '../model-overlay';
import { MODEL_SHEET_KEYS, modelSheetSpecs, modelWorkbook, templateWorkbook, type ModelSheetKey, type SourceInfo } from '../model-workbook';

jest.setTimeout(120_000);

const source = (key: string, databaseName: string): SourceInfo => ({ key, connectionId: `connection-${key}`, databaseName });
const ONE = [source('shop', 'shop')];
const TWO = [source('shop', 'shop'), source('support', 'support')];
const SPECS = Object.values(modelSheetSpecs());

const idsOf = (document: unknown) => new Map(extractElements(document).map((e, at) => [elementId(e.kind, e.key), `id-${at}`]));
const idOf = (document: unknown, kind: Parameters<typeof elementId>[0], key: string) => idsOf(document).get(elementId(kind, key))!;

/** The workbook of a document, written and read by the real writer and reader. */
async function exported(document: unknown, sources = ONE): Promise<ReadWorkbook> {
  const input = modelWorkbook({
    modelId: 'model-1',
    modelName: 'Shop',
    description: null,
    version: 1,
    exportedAt: new Date('2026-12-28T10:00:00.000Z'),
    document,
    ids: idsOf(document),
    sources,
  });
  return readWorkbook(await writeWorkbook(input), SPECS);
}

const overlay = (stored: unknown, workbook: ReadWorkbook, mode: 'merge' | 'replace' = 'merge', sources = ONE) =>
  overlayModel({ stored, ids: idsOf(stored), sources, databaseType: 'postgresql', workbook, mode });

/** The row whose cells hold all of `find`. */
function rowOf(wb: ReadWorkbook, sheet: ModelSheetKey, find: Record<string, string>) {
  const row = wb.sheets[sheet].rows.find((r) => Object.entries(find).every(([k, v]) => r.cells[k] === v));
  if (!row) throw new Error(`no row ${JSON.stringify(find)} on ${sheet}`);
  return row;
}
const edit = (wb: ReadWorkbook, sheet: ModelSheetKey, find: Record<string, string>, cells: Record<string, string | null>) => {
  const row = rowOf(wb, sheet, find);
  Object.assign(row.cells, cells);
  return row.row;
};
const addRow = (wb: ReadWorkbook, sheet: ModelSheetKey, cells: Record<string, string | null>, id: string | null = null) => {
  const rows = wb.sheets[sheet].rows;
  const row = (rows[rows.length - 1]?.row ?? 5) + 1;
  const empty = Object.fromEntries(modelSheetSpecs()[sheet].columns.filter((c) => c.kind !== 'information').map((c) => [c.key, null]));
  rows.push({ id, row, cells: { ...empty, ...cells } });
  return row;
};
const dropRow = (wb: ReadWorkbook, sheet: ModelSheetKey, find: Record<string, string>) => {
  const row = rowOf(wb, sheet, find);
  wb.sheets[sheet].rows = wb.sheets[sheet].rows.filter((r) => r !== row);
};

/** Every path where two documents differ, a Knecta extension read as JSON. */
function differences(a: unknown, b: unknown, path = ''): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return [path];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].flatMap((k) => differences((a as any)[k], (b as any)[k], `${path}/${k}`));
}

const def = (document: any) => document.semantic_model[0];
const ds = (document: any, name: string) => def(document).datasets.find((d: any) => d.name === name);
const fld = (document: any, dataset: string, name: string) => ds(document, dataset).fields.find((f: any) => f.name === name);
const codes = (result: ModelOverlayResult) => result.problems.map(({ code, sheet, row, column }) => ({ code, sheet, row, column }));
/** Errors of the import checks; a metric on a dataset is not in the Ossie schema, and `shop` keeps one. */
const validity = (document: unknown) =>
  checkDocument(document as Record<string, unknown>).errors.filter((e) => !e.message.includes('"metrics"'));

const sql = (expression: string, dialect = 'ANSI_SQL') => ({ dialects: [{ dialect, expression }] });
const knecta = (values: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) }];
const field = (name: string, more: Record<string, unknown> = {}) => ({ name, expression: sql(name), ...more });

const adventureWorks = () =>
  load(readFileSync(join(__dirname, '../../../../../../examples/adventure-works/semantic-model.yaml'), 'utf8')) as any;
const AW = [source('adventureworks', 'adventureworks')];

/** A small model with relationships, a metric and a domain. */
const shop = () => ({
  version: '0.1.1',
  semantic_model: [
    {
      name: 'shop',
      custom_extensions: knecta({ domains: [{ name: 'Sales', description: 'Selling.', origin: 'ai', status: 'accepted' }] }),
      datasets: [
        {
          name: 'orders',
          source: 'shop.public.orders',
          description: 'One row per order.',
          primary_key: ['id'],
          unique_keys: [['id'], ['customer_id', 'id']],
          custom_extensions: knecta({ label: 'Order', domain: 'Sales', domain_reason: 'Orders are sales.' }),
          fields: [field('id'), field('customer_id'), field('total', { label: 'Total due', description: 'Amount.' })],
          metrics: [{ name: 'scoped', expression: sql('COUNT(*)') }],
        },
        { name: 'customers', source: 'shop.public.customers', primary_key: ['id'], fields: [field('id'), field('name')] },
      ],
      relationships: [{ name: 'orders_to_customers', from: 'orders', from_columns: ['customer_id'], to: 'customers', to_columns: ['id'] }],
      metrics: [{ name: 'revenue', expression: sql('SUM(orders.total)') }],
    },
  ],
});

/** Everything a workbook cannot show, and every odd text. */
const rich = () => ({
  version: '0.1.1',
  semantic_model: [
    {
      name: 'rich',
      ai_context: { instructions: 'Model note.' },
      custom_extensions: [...knecta({ domains: [] }), { vendor_name: 'DBT', data: '{"x":1}' }],
      datasets: [
        {
          name: 'orders',
          source: 'shop.public.orders',
          description: `${'Long description. '.repeat(2300)}end`,
          ai_context: '  A note that is one text.\r\nSecond line.  ',
          unique_keys: [['a', 'b']],
          custom_extensions: [
            { vendor_name: 'SNOWFLAKE', data: 'not json' },
            { vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_key: 'shop', domain: 'Unlisted' }, other: 1 }) },
          ],
          fields: [
            field('a', {
              label: '  padded label ',
              description: '=HYPERLINK("x") _x000D_ _x0041_ *?~ "quoted"',
              expression: { dialects: [{ dialect: 'SNOWFLAKE', expression: 'A' }, { dialect: 'ANSI_SQL', expression: 'a + 0' }] },
              ai_context: { synonyms: ['one; two', ' three ', 'four', ''], data_type: 'integer', sample_data: [1, 2] },
              dimension: { is_time: false },
              extra_key: { nested: true },
            }),
            field('b', { expression: { dialects: [] }, description: '   ', ai_context: 'field note' }),
          ],
          metrics: [{ name: 'scoped', expression: sql('MAX(a)') }],
        },
        {
          name: 'tickets',
          label: 'Old place label',
          source: 'support.public.tickets',
          custom_extensions: knecta({ source_key: 'support' }),
          fields: [field('id')],
        },
        {
          name: 'both',
          source: `SELECT id FROM shop.public.orders WHERE note <> '${'x'.repeat(40_000)}'`,
          primary_key: ['id'],
          custom_extensions: knecta({ source_kind: 'query', source_keys: ['shop', 'support'] }),
          fields: [field('id')],
        },
      ],
      relationships: [
        {
          name: 'r',
          from: 'orders',
          from_columns: ['a', 'b'],
          to: 'tickets',
          to_columns: ['id', 'gone'],
          ai_context: { notes: '  Old notes.  ', source: 'declared', confidence: 0.5 },
        },
      ],
      metrics: [
        {
          name: 'm',
          description: 'd',
          expression: { dialects: [{ dialect: 'DATABRICKS', expression: 'COUNT(1)' }] },
          ai_context: { examples: ['How many?; And now?', 'x'] },
        },
      ],
    },
  ],
});

describe('an untouched workbook', () => {
  it.each([
    ['Adventure Works', adventureWorks(), AW],
    ['what a workbook cannot show', rich(), TWO],
    ['a small model', shop(), ONE],
    ['a model with no elements', { version: '0.1.1', semantic_model: [{ name: 'empty' }] }, ONE],
  ] as const)('changes nothing: %s', async (_, document, sources) => {
    const stored = JSON.parse(JSON.stringify(document));
    const workbook = await exported(stored, [...sources]);
    for (const mode of ['merge', 'replace'] as const) {
      // An empty Datasets sheet in Replace is refused, whatever the model holds
      if (mode === 'replace' && workbook.sheets.datasets.rows.length === 0) continue;
      const result = overlay(stored, workbook, mode, [...sources]);

      expect(result.changes).toEqual([]);
      expect(result.problems).toEqual([]);
      expect(result.renames).toEqual([]);
      expect(result.document).toEqual(document);
      expect(JSON.stringify(result.document)).toBe(JSON.stringify(document));
    }
    expect(stored).toEqual(document);
  });

  it('gives each element the row that stands for it', async () => {
    const result = overlay(shop(), await exported(shop()));

    expect(result.origin.get('dataset:orders')).toEqual({ sheet: 'Datasets', row: 6 });
    expect(result.origin.get('field:orders.total')).toEqual({ sheet: 'Fields', row: 8 });
    expect(result.origin.get('relationship:orders_to_customers')).toEqual({ sheet: 'Relationships', row: 6 });
    expect(result.origin.get('metric:revenue')).toEqual({ sheet: 'Metrics', row: 6 });
    expect(result.origin.get('domain:Sales')).toEqual({ sheet: 'Domains', row: 6 });
  });
});

describe('a changed cell', () => {
  it('changes exactly one value for one edited description', async () => {
    const stored = adventureWorks();
    const workbook = await exported(stored, AW);
    const row = edit(workbook, 'fields', { dataset: 'currencyrate', field: 'currencyratedate' }, { description: 'The day of the rate.' });

    const result = overlay(stored, workbook, 'replace', AW);

    const at = def(stored).datasets.findIndex((d: any) => d.name === 'currencyrate');
    const fieldAt = ds(stored, 'currencyrate').fields.findIndex((f: any) => f.name === 'currencyratedate');
    expect(differences(stored, result.document)).toEqual([`/semantic_model/0/datasets/${at}/fields/${fieldAt}/description`]);
    expect(result.changes).toEqual([
      {
        kind: 'field',
        key: 'currencyrate.currencyratedate',
        change: 'changed',
        fields: ['Description'],
        sheet: 'Fields',
        row,
        title: 'Currency Rate › Currency Rate Date',
      },
    ]);
    expect(result.problems).toEqual([]);
  });

  it('sets every value, keeping what has no column', async () => {
    const stored = rich();
    const workbook = await exported(stored, TWO);
    edit(workbook, 'fields', { field: 'a' }, { label: 'New', synonyms: 'x; "y; z"', dataType: 'text', timeField: 'Sí', expression: 'a * 2' });
    edit(workbook, 'fields', { field: 'b' }, { expression: 'b' });
    edit(workbook, 'datasets', { name: 'orders' }, { synonyms: 'purchases', primaryKey: 'a; b' });
    edit(workbook, 'datasets', { name: 'tickets' }, { label: 'Ticket', sourceKey: 'SHOP', source: 'shop.public.cases' });
    edit(workbook, 'relationships', { name: 'r' }, { instructions: 'New note.' });
    edit(workbook, 'metrics', { name: 'm' }, { label: 'M', examples: 'One?', formula: 'COUNT(2)', description: null });

    const result = overlay(stored, workbook, 'merge', TWO);

    const a = fld(result.document, 'orders', 'a');
    expect(a).toMatchObject({
      label: 'New',
      extra_key: { nested: true },
      dimension: { is_time: true },
      ai_context: { synonyms: ['x', 'y; z'], sample_data: [1, 2] },
      expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'a * 2' }] },
    });
    expect(a.ai_context.data_type).toBeUndefined();
    expect(readKnectaExtension(a)).toEqual({ data_type: 'text' });
    expect(fld(result.document, 'orders', 'b').expression).toEqual({ dialects: [{ dialect: 'ANSI_SQL', expression: 'b' }] });
    const orders = ds(result.document, 'orders');
    expect(orders.ai_context).toEqual({ instructions: '  A note that is one text.\r\nSecond line.  ', synonyms: ['purchases'] });
    expect(orders.primary_key).toEqual(['a', 'b']);
    expect(orders.description).toBe(ds(stored, 'orders').description);
    const tickets = ds(result.document, 'tickets');
    expect(tickets.source).toBe('shop.public.cases');
    expect(tickets.label).toBeUndefined();
    expect(readKnectaExtension(tickets)).toEqual({ source_key: 'shop', label: 'Ticket' });
    expect(def(result.document).relationships[0].ai_context).toEqual({ instructions: 'New note.', source: 'declared', confidence: 0.5 });
    const metric = def(result.document).metrics[0];
    expect(metric.expression).toEqual({ dialects: [{ dialect: 'DATABRICKS', expression: 'COUNT(2)' }] });
    expect(metric.ai_context).toEqual({ examples: ['One?'] });
    expect(metric.description).toBeUndefined();
    expect(readKnectaExtension(metric)).toEqual({ label: 'M' });
    expect(codes(result)).toEqual([{ code: 'OTHER_DIALECTS_REMOVED', sheet: 'Fields', row: 6, column: 'Expression' }]);
    expect(result.problems[0].severity).toBe('warning');
    expect(result.changes.map((c) => [c.kind, c.key, c.fields])).toEqual([
      ['dataset', 'orders', ['Synonyms', 'Primary key']],
      ['dataset', 'tickets', ['Label', 'Source key', 'Source']],
      ['field', 'orders.a', ['Label', 'Synonyms', 'Data type', 'Time field', 'Expression']],
      ['field', 'orders.b', ['Expression']],
      ['relationship', 'r', ['Instructions']],
      ['metric', 'm', ['Label', 'Description', 'Example questions', 'Formula']],
    ]);
  });

  it('removes an emptied optional value', async () => {
    const workbook = await exported(shop());
    edit(workbook, 'datasets', { name: 'orders' }, { label: null, description: null, primaryKey: null, domain: null });

    const result = overlay(shop(), workbook);

    const orders = ds(result.document, 'orders');
    expect([orders.description, orders.primary_key, readKnectaExtension(orders)]).toEqual([undefined, undefined, {}]);
    expect(result.changes[0].fields).toEqual(['Label', 'Domain', 'Description', 'Primary key']);
  });

  it('ignores reformatted lists, Yes written another way, information and Check columns', async () => {
    const stored = shop();
    const workbook = await exported(stored);
    edit(workbook, 'fields', { dataset: 'orders', field: 'id' }, { timeField: 'FALSE' });
    edit(workbook, 'datasets', { name: 'orders' }, { primaryKey: 'id;', domain: 'sales' });
    rowOf(workbook, 'relationships', { name: 'orders_to_customers' }).cells.cardinality = 'One to one';
    rowOf(workbook, 'fields', { field: 'total' }).cells.check = 'OK';

    const result = overlay(stored, workbook);

    expect([result.changes, result.problems]).toEqual([[], []]);
    expect(result.document).toEqual(stored);
  });

  it('changes nothing for a column that is not in the file', async () => {
    const workbook = await exported(shop());
    for (const row of workbook.sheets.fields.rows) delete row.cells.description;

    expect(overlay(shop(), workbook).changes).toEqual([]);
  });
});

describe('a renamed row', () => {
  it('renames a dataset and everything that names it follows, the other sheets still using the old name', async () => {
    const stored = shop();
    const workbook = await exported(stored);
    const row = edit(workbook, 'datasets', { name: 'orders' }, { name: 'sales' });

    const result = overlay(stored, workbook, 'replace');

    expect(result.problems).toEqual([]);
    expect(def(result.document).relationships[0].from).toBe('sales');
    expect(def(result.document).metrics[0].expression.dialects[0].expression).toBe('SUM(sales.total)');
    expect(ds(result.document, 'sales').metrics).toHaveLength(1);
    expect(readKnectaExtension(ds(result.document, 'sales'))).toMatchObject({ domain: 'Sales' });
    expect(result.changes).toEqual([
      {
        kind: 'dataset',
        key: 'sales',
        previousKey: 'orders',
        change: 'renamed',
        fields: ['Name'],
        sheet: 'Datasets',
        row,
        // The label stays "Order", so the technical names are shown
        title: 'sales',
        previousTitle: 'orders',
        followed: { relationships: 1, metrics: 1 },
      },
    ]);
    expect(result.renames.map((r) => [r.kind, r.from, r.to, r.elementId])).toEqual(
      expect.arrayContaining([
        ['dataset', 'orders', 'sales', idOf(stored, 'dataset', 'orders')],
        ['field', 'orders.total', 'sales.total', idOf(stored, 'field', 'orders.total')],
        ['metric', 'orders::scoped', 'sales::scoped', idOf(stored, 'metric', 'orders::scoped')],
      ]),
    );
    expect(result.renames).toHaveLength(5);
    expect(validity(result.document)).toEqual([]);
  });

  it('renames a field: keys and joins follow, and the row may say the old or the new dataset name', async () => {
    const stored = shop();
    const workbook = await exported(stored);
    edit(workbook, 'datasets', { name: 'customers' }, { name: 'clients' });
    edit(workbook, 'fields', { dataset: 'customers', field: 'id' }, { field: 'client_id' });
    edit(workbook, 'fields', { dataset: 'customers', field: 'name' }, { dataset: 'clients', description: 'Full name.' });

    const result = overlay(stored, workbook);

    expect(result.problems).toEqual([]);
    expect(ds(result.document, 'clients').primary_key).toEqual(['client_id']);
    expect(def(result.document).relationships[0]).toMatchObject({ to: 'clients', to_columns: ['client_id'] });
    expect(fld(result.document, 'clients', 'client_id').expression).toEqual(sql('id'));
    expect(result.changes.map((c) => [c.kind, c.previousKey, c.key, c.change, c.followed])).toEqual([
      ['dataset', 'customers', 'clients', 'renamed', { relationships: 1, metrics: 0 }],
      ['field', 'customers.id', 'clients.client_id', 'renamed', { relationships: 1, metrics: 0 }],
      ['field', 'customers.name', 'clients.name', 'changed', undefined],
    ]);
    expect(validity(result.document)).toEqual([]);
  });

  it('takes a reference cell updated by hand as no change of that row', async () => {
    const workbook = await exported(shop());
    edit(workbook, 'datasets', { name: 'orders' }, { name: 'sales' });
    for (const row of workbook.sheets.fields.rows) if (row.cells.dataset === 'orders') row.cells.dataset = 'sales';
    edit(workbook, 'relationships', { name: 'orders_to_customers' }, { from: 'sales' });
    edit(workbook, 'metrics', { name: 'revenue' }, { formula: 'SUM(sales.total)' });

    const result = overlay(shop(), workbook, 'replace');

    expect(result.problems).toEqual([]);
    expect(result.changes.map((c) => [c.kind, c.change])).toEqual([
      ['dataset', 'renamed'],
      ['metric', 'changed'],
    ]);
    expect(def(result.document).metrics[0].expression).toEqual(sql('SUM(sales.total)'));
  });

  it('reads an old name in an edited formula, a new row and a new relationship as the new name', async () => {
    const workbook = await exported(shop());
    edit(workbook, 'datasets', { name: 'orders' }, { name: 'sales' });
    edit(workbook, 'metrics', { name: 'revenue' }, { formula: 'SUM(orders.total) * 2' });
    addRow(workbook, 'metrics', { name: 'lines', formula: 'COUNT(orders.id)' });
    addRow(workbook, 'fields', { dataset: 'orders', field: 'note', expression: 'note' });
    addRow(workbook, 'relationships', { name: 'again', from: 'orders', fromColumns: 'id', to: 'customers', toColumns: 'id' });

    const result = overlay(shop(), workbook);

    expect(result.problems).toEqual([]);
    expect(def(result.document).metrics.map((m: any) => m.expression.dialects[0].expression)).toEqual([
      'SUM(sales.total) * 2',
      'COUNT(sales.id)',
    ]);
    expect(fld(result.document, 'sales', 'note')).toBeDefined();
    expect(def(result.document).relationships[1].from).toBe('sales');
  });

  it('swaps the names of two datasets and of two fields', async () => {
    const stored = shop();
    const workbook = await exported(stored);
    const orders = rowOf(workbook, 'datasets', { name: 'orders' });
    const customers = rowOf(workbook, 'datasets', { name: 'customers' });
    orders.cells.name = 'customers';
    customers.cells.name = 'orders';
    const id = rowOf(workbook, 'fields', { dataset: 'orders', field: 'id' });
    const total = rowOf(workbook, 'fields', { dataset: 'orders', field: 'total' });
    id.cells.field = 'total';
    total.cells.field = 'id';

    const result = overlay(stored, workbook, 'replace');

    expect(result.problems).toEqual([]);
    expect(def(result.document).datasets.map((d: any) => [d.name, d.source])).toEqual([
      ['customers', 'shop.public.orders'],
      ['orders', 'shop.public.customers'],
    ]);
    expect(def(result.document).relationships[0]).toMatchObject({ from: 'customers', to: 'orders' });
    expect(def(result.document).metrics[0].expression.dialects[0].expression).toBe('SUM(customers.total)');
    expect(ds(result.document, 'customers').fields.map((f: any) => [f.name, f.expression.dialects[0].expression])).toEqual([
      ['total', 'id'],
      ['customer_id', 'customer_id'],
      ['id', 'total'],
    ]);
    expect(ds(result.document, 'customers').primary_key).toEqual(['total']);
    expect(result.renames.find((r) => r.elementId === idOf(stored, 'dataset', 'orders'))).toMatchObject({ to: 'customers' });
    expect(result.renames.find((r) => r.elementId === idOf(stored, 'field', 'orders.id'))).toMatchObject({ to: 'customers.total' });
  });

  it('shows the technical names when the label of a renamed element stays', async () => {
    const workbook = await exported(shop());
    edit(workbook, 'fields', { field: 'total' }, { field: 'grand_total' });

    const result = overlay(shop(), workbook, 'replace');

    expect(result.changes.map((c) => [c.title, c.previousTitle])).toEqual([['Order › grand_total', 'Order › total']]);
  });

  it('keeps the labels in the titles when the label changes with the name', async () => {
    const workbook = await exported(shop());
    edit(workbook, 'fields', { field: 'total' }, { field: 'grand_total', label: 'Grand total' });

    const result = overlay(shop(), workbook, 'replace');

    expect(result.changes.map((c) => [c.title, c.previousTitle])).toEqual([['Order › Grand total', 'Order › Total due']]);
  });

  it('renames a relationship, a metric and a domain', async () => {
    const workbook = await exported(shop());
    edit(workbook, 'relationships', { name: 'orders_to_customers' }, { name: 'buyer' });
    edit(workbook, 'metrics', { name: 'revenue' }, { name: 'turnover' });
    edit(workbook, 'domains', { name: 'Sales' }, { name: 'Commerce' });

    const result = overlay(shop(), workbook, 'replace');

    expect(result.problems).toEqual([]);
    expect(def(result.document).relationships[0].name).toBe('buyer');
    expect(readKnectaExtension(ds(result.document, 'orders'))).toMatchObject({ domain: 'Commerce', domain_reason: 'Orders are sales.' });
    expect(readDomains(result.document).domains).toEqual([{ name: 'Commerce', description: 'Selling.', origin: 'ai', status: 'edited' }]);
    expect(result.changes.map((c) => [c.kind, c.previousKey, c.key, c.change])).toEqual([
      ['domain', 'Sales', 'Commerce', 'renamed'],
      ['relationship', 'orders_to_customers', 'buyer', 'renamed'],
      ['metric', 'revenue', 'turnover', 'renamed'],
    ]);
    expect(result.renames.map((r) => [r.kind, r.to])).toEqual([
      ['relationship', 'buyer'],
      ['metric', 'turnover'],
    ]);
  });
});

describe('matching', () => {
  it('gives a copied row’s Knecta ID to the row with the stored name; the other is new', async () => {
    const workbook = await exported(shop());
    const total = rowOf(workbook, 'fields', { field: 'total' });
    workbook.sheets.fields.rows.unshift({ ...total, row: 30, cells: { ...total.cells, field: 'total_copy' } });

    const result = overlay(shop(), workbook);

    expect(result.changes.map((c) => [c.key, c.change])).toEqual([['orders.total_copy', 'added']]);
  });

  it('matches by name, then ignoring letter case, without a Knecta ID', async () => {
    const workbook = await exported(shop());
    for (const key of MODEL_SHEET_KEYS) for (const row of workbook.sheets[key].rows) row.id = null;
    edit(workbook, 'fields', { field: 'total' }, { field: 'Total' });

    const result = overlay(shop(), workbook, 'replace');

    expect(result.changes.map((c) => [c.previousKey, c.key, c.change])).toEqual([['orders.total', 'orders.Total', 'renamed']]);
  });
});

describe('Merge and Replace', () => {
  const cut = async () => {
    const workbook = await exported(shop());
    dropRow(workbook, 'fields', { dataset: 'orders', field: 'total' });
    dropRow(workbook, 'relationships', { name: 'orders_to_customers' });
    dropRow(workbook, 'metrics', { name: 'revenue' });
    dropRow(workbook, 'domains', { name: 'Sales' });
    edit(workbook, 'datasets', { name: 'orders' }, { domain: null });
    return workbook;
  };

  it('removes nothing in Merge', async () => {
    const result = overlay(shop(), await cut());

    expect(result.changes.map((c) => [c.kind, c.change, c.fields])).toEqual([['dataset', 'changed', ['Domain']]]);
    expect(def(result.document).metrics).toHaveLength(1);
  });

  it('removes what has a sheet and no row in Replace', async () => {
    const result = overlay(shop(), await cut(), 'replace');

    expect(result.problems).toEqual([]);
    expect(result.changes.map((c) => [c.kind, c.key, c.change, c.row])).toEqual([
      ['domain', 'Sales', 'removed', null],
      ['dataset', 'orders', 'changed', 6],
      ['field', 'orders.total', 'removed', null],
      ['relationship', 'orders_to_customers', 'removed', null],
      ['metric', 'revenue', 'removed', null],
    ]);
    expect(def(result.document).relationships).toEqual([]);
    expect(def(result.document).metrics).toEqual([]);
    expect(ds(result.document, 'orders').metrics).toHaveLength(1);
    expect(readDomains(result.document).domains).toEqual([]);
  });

  it('removes nothing for a sheet that is not in the file', async () => {
    const workbook = await exported(shop());
    delete workbook.sheets.fields;
    delete workbook.sheets.metrics;

    expect(overlay(shop(), workbook, 'replace').changes).toEqual([]);
  });

  it('removes a dataset with its fields and its metrics', async () => {
    const workbook = await exported(shop());
    dropRow(workbook, 'datasets', { name: 'orders' });
    workbook.sheets.fields.rows = workbook.sheets.fields.rows.filter((r) => r.cells.dataset !== 'orders');
    workbook.sheets.relationships.rows = [];
    workbook.sheets.metrics.rows = [];

    const result = overlay(shop(), workbook, 'replace');

    expect(result.problems).toEqual([]);
    expect(result.changes.map((c) => c.key)).toEqual([
      'orders',
      'orders.id',
      'orders.customer_id',
      'orders.total',
      'orders_to_customers',
      'revenue',
      'orders::scoped',
    ]);
    expect(def(result.document).datasets.map((d: any) => d.name)).toEqual(['customers']);
    expect(validity(result.document)).toEqual([]);
  });

  it('gives a removed field’s name to a renamed one', async () => {
    const workbook = await exported(shop());
    dropRow(workbook, 'fields', { dataset: 'customers', field: 'name' });
    edit(workbook, 'fields', { dataset: 'customers', field: 'id' }, { field: 'name' });

    const result = overlay(shop(), workbook, 'replace');

    expect(result.problems).toEqual([]);
    expect(ds(result.document, 'customers').fields).toEqual([field('name', { expression: sql('id') })]);
  });
});

describe('new rows', () => {
  it('are added as valid Ossie elements, a new field last in its dataset', async () => {
    const workbook = await exported(shop());
    addRow(workbook, 'domains', { name: 'Service', description: 'After the sale.' });
    addRow(workbook, 'datasets', {
      name: 'returns',
      label: 'Return',
      domain: 'service',
      description: 'One row per return.',
      synonyms: 'refunds',
      instructions: 'Rare.',
      source: 'shop.public.returns',
      primaryKey: 'id',
    });
    addRow(workbook, 'fields', { dataset: 'returns', field: 'id', expression: 'id', dataType: 'integer', timeField: 'no' });
    addRow(workbook, 'fields', { dataset: 'returns', field: 'order_id', expression: 'order_id' });
    addRow(workbook, 'fields', { dataset: 'orders', field: 'placed_on', label: 'Placed', expression: 'placed_on', timeField: 'Yes' });
    addRow(workbook, 'relationships', { name: 'returns_to_orders', from: 'returns', fromColumns: 'order_id', to: 'orders', toColumns: 'id' });
    addRow(workbook, 'metrics', { name: 'return_count', label: 'Returns', formula: 'COUNT(returns.id)', examples: 'How many?' });

    const result = overlay(shop(), workbook);

    expect(result.problems).toEqual([]);
    expect(validity(result.document)).toEqual([]);
    const returns = ds(result.document, 'returns');
    expect(returns).toMatchObject({ primary_key: ['id'], ai_context: { synonyms: ['refunds'], instructions: 'Rare.' } });
    expect(readKnectaExtension(returns)).toEqual({ label: 'Return', domain: 'Service' });
    expect(returns.fields.map((f: any) => f.name)).toEqual(['id', 'order_id']);
    expect(ds(result.document, 'orders').fields.map((f: any) => f.name)).toEqual(['id', 'customer_id', 'total', 'placed_on']);
    expect(fld(result.document, 'orders', 'placed_on')).toMatchObject({ label: 'Placed', dimension: { is_time: true } });
    expect(result.changes.map((c) => [c.kind, c.key, c.change])).toEqual([
      ['domain', 'Service', 'added'],
      ['dataset', 'returns', 'added'],
      ['field', 'returns.id', 'added'],
      ['field', 'returns.order_id', 'added'],
      ['field', 'orders.placed_on', 'added'],
      ['relationship', 'returns_to_orders', 'added'],
      ['metric', 'return_count', 'added'],
    ]);
    expect(result.origin.get('dataset:returns')).toEqual({ sheet: 'Datasets', row: 8 });
    expect(result.renames).toEqual([]);
  });

  it('take a source key, also for a query', async () => {
    const workbook = await exported(rich(), TWO);
    addRow(workbook, 'datasets', { name: 't', source: 'support.public.t', sourceKey: 'support' });
    addRow(workbook, 'datasets', { name: 'q', source: 'SELECT 1 AS id', sourceKey: 'shop' });

    const result = overlay(rich(), workbook, 'merge', TWO);

    expect(readKnectaExtension(ds(result.document, 't'))).toEqual({ source_key: 'support' });
    expect(readKnectaExtension(ds(result.document, 'q'))).toEqual({ source_kind: 'query', source_keys: ['shop'] });
  });

  it('create a model from the filled template', async () => {
    const template = readWorkbook(await writeWorkbook(templateWorkbook()), SPECS);
    const stored = { version: '0.1.1', semantic_model: [{ name: 'new' }] };

    const result = overlay(stored, template, 'merge', AW);

    expect(result.problems).toEqual([]);
    expect(result.changes.every((c) => c.change === 'added')).toBe(true);
    expect(validity(result.document)).toEqual([]);
  });
});

describe('problems', () => {
  type Case = [string, (wb: ReadWorkbook) => number | null, ModelSheetKey, string | null, 'merge' | 'replace', SourceInfo[]?];
  const SHEETS = { datasets: 'Datasets', fields: 'Fields', relationships: 'Relationships', metrics: 'Metrics', domains: 'Domains' };

  const CASES: Case[] = [
    ['NAME_MISSING', (wb) => edit(wb, 'datasets', { name: 'orders' }, { name: null }), 'datasets', 'Name', 'merge'],
    ['NAME_MISSING', (wb) => addRow(wb, 'metrics', { formula: 'COUNT(1)' }), 'metrics', 'Name', 'merge'],
    ['NAME_DUPLICATE', (wb) => edit(wb, 'fields', { field: 'customer_id' }, { field: 'TOTAL' }), 'fields', 'Field', 'merge'],
    ['NAME_DUPLICATE', (wb) => addRow(wb, 'datasets', { name: 'Orders', source: 'shop.public.o' }), 'datasets', 'Name', 'merge'],
    ['NAME_DUPLICATE', (wb) => addRow(wb, 'domains', { name: 'sales' }), 'domains', 'Name', 'merge'],
    ['NAME_TOO_LONG', (wb) => addRow(wb, 'domains', { name: 'x'.repeat(61) }), 'domains', 'Name', 'merge'],
    ['NAME_TOO_LONG', (wb) => addRow(wb, 'relationships', { name: 'x'.repeat(501), from: 'orders', fromColumns: 'id', to: 'customers', toColumns: 'id' }), 'relationships', 'Name', 'merge'],
    ['CELL_REQUIRED', (wb) => edit(wb, 'datasets', { name: 'orders' }, { source: null }), 'datasets', 'Source', 'merge'],
    ['CELL_REQUIRED', (wb) => edit(wb, 'fields', { field: 'total' }, { expression: null }), 'fields', 'Expression', 'merge'],
    ['CELL_REQUIRED', (wb) => edit(wb, 'fields', { field: 'total' }, { dataset: null }), 'fields', 'Dataset', 'replace'],
    ['CELL_REQUIRED', (wb) => edit(wb, 'relationships', { name: 'orders_to_customers' }, { to: null }), 'relationships', 'To dataset', 'merge'],
    ['CELL_REQUIRED', (wb) => addRow(wb, 'metrics', { name: 'n' }), 'metrics', 'Formula', 'merge'],
    ['CELL_WAS_CUT', (wb) => edit(wb, 'datasets', { name: 'orders' }, { description: `edited ${CUT_MARK}` }), 'datasets', 'Description', 'merge'],
    ['UNKNOWN_DATASET', (wb) => addRow(wb, 'fields', { dataset: 'ordrs', field: 'f', expression: 'f' }), 'fields', 'Dataset', 'merge'],
    ['UNKNOWN_DATASET', (wb) => edit(wb, 'relationships', { name: 'orders_to_customers' }, { from: 'ordrs' }), 'relationships', 'From dataset', 'merge'],
    ['UNKNOWN_DOMAIN', (wb) => edit(wb, 'datasets', { name: 'orders' }, { domain: 'Sale' }), 'datasets', 'Domain', 'merge'],
    ['UNKNOWN_SOURCE_KEY', (wb) => edit(wb, 'datasets', { name: 'orders' }, { sourceKey: 'suport' }), 'datasets', 'Source key', 'merge', TWO],
    ['COLUMN_COUNT_DIFFERS', (wb) => edit(wb, 'relationships', { name: 'orders_to_customers' }, { fromColumns: 'customer_id; id' }), 'relationships', 'To columns', 'merge'],
    ['VALUE_NOT_ALLOWED', (wb) => edit(wb, 'fields', { field: 'total' }, { timeField: 'Maybe' }), 'fields', 'Time field', 'merge'],
    ['VALUE_NOT_ALLOWED', (wb) => edit(wb, 'domains', { name: 'Sales' }, { description: 'x'.repeat(301) }), 'domains', 'Description', 'merge'],
  ];

  it.each(CASES)('%s on %#', async (code, change, sheet, column, mode, sources = ONE) => {
    const workbook = await exported(shop(), sources);
    const row = change(workbook);

    const result = overlay(shop(), workbook, mode, sources);

    expect(codes(result)).toEqual([{ code, sheet: SHEETS[sheet], row, column }]);
    expect(result.problems[0].severity).toBe('error');
    expect(result.problems[0].message).not.toBe('');
    // What has a problem is not applied
    expect(result.changes).toEqual([]);
    expect(result.document).toEqual(shop());
  });

  it('suggests a close name', async () => {
    const workbook = await exported(shop(), TWO);
    addRow(workbook, 'fields', { dataset: 'ordrs', field: 'f', expression: 'f' });
    edit(workbook, 'datasets', { name: 'orders' }, { domain: 'Sale' });
    addRow(workbook, 'datasets', { name: 't', source: 'x.y.z', sourceKey: 'suport' });

    const messages = overlay(shop(), workbook, 'merge', TWO).problems.map((p) => p.message);

    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Did you mean “orders”?'),
        expect.stringContaining('Did you mean “Sales”?'),
        expect.stringContaining('Did you mean “support”?'),
      ]),
    );
  });

  it('reports a sheet without a required column, and removes nothing of it', async () => {
    const workbook = await exported(shop());
    workbook.sheets.fields = { missingColumns: ['Expression'], rows: [] };

    const result = overlay(shop(), workbook, 'replace');

    expect(codes(result)).toEqual([{ code: 'COLUMNS_MISSING', sheet: 'Fields', row: null, column: 'Expression' }]);
    expect(result.changes).toEqual([]);
  });

  it('never empties a model: SHEET_EMPTY', async () => {
    const workbook = await exported(shop());
    workbook.sheets.datasets.rows = [];
    delete workbook.sheets.fields;
    delete workbook.sheets.relationships;

    const result = overlay(shop(), workbook, 'replace');

    expect(codes(result)).toEqual([{ code: 'SHEET_EMPTY', sheet: 'Datasets', row: null, column: null }]);
    expect(def(result.document).datasets).toHaveLength(2);
    expect(overlay(shop(), workbook).problems).toEqual([]);
  });

  it('names the rows that still use a removed dataset or domain', async () => {
    const workbook = await exported(shop());
    dropRow(workbook, 'datasets', { name: 'customers' });
    dropRow(workbook, 'domains', { name: 'Sales' });

    const result = overlay(shop(), workbook, 'replace');

    expect(result.problems.map((p) => [p.code, p.sheet, p.column])).toEqual([
      ['UNKNOWN_DATASET', 'Fields', 'Dataset'],
      ['UNKNOWN_DATASET', 'Fields', 'Dataset'],
      ['UNKNOWN_DOMAIN', 'Datasets', 'Domain'],
      ['UNKNOWN_DATASET', 'Relationships', 'To dataset'],
    ]);
  });

  it('keeps an edited long text that was cut as a problem, and an untouched one whole', async () => {
    const stored = rich();
    const workbook = await exported(stored, TWO);
    expect(rowOf(workbook, 'datasets', { name: 'orders' }).cells.description!.endsWith(CUT_MARK)).toBe(true);
    const row = rowOf(workbook, 'datasets', { name: 'both' });
    row.cells.source = `x${row.cells.source}`;

    const result = overlay(stored, workbook, 'merge', TWO);

    expect(codes(result)).toEqual([{ code: 'CELL_WAS_CUT', sheet: 'Datasets', row: row.row, column: 'Source' }]);
    expect(result.document).toEqual(stored);
  });
});

it('lays 5,000 fields with one renamed dataset over the document quickly', async () => {
  const stored = {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'big',
        datasets: Array.from({ length: 100 }, (_, d) => ({
          name: `t${d}`,
          source: `shop.public.t${d}`,
          fields: Array.from({ length: 50 }, (_, f) => field(`c${f}`, { description: 'd' })),
        })),
      },
    ],
  };
  const workbook = await exported(stored);
  edit(workbook, 'datasets', { name: 't0' }, { name: 'u0' });
  const started = Date.now();

  const result = overlay(stored, workbook, 'replace');

  process.stdout.write(`5,000 fields overlaid in ${Date.now() - started} ms\n`);
  expect(result.changes).toHaveLength(1);
  expect(Date.now() - started).toBeLessThan(20_000);
});

describe('a large workbook (#1279)', () => {
  const column = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
  const large = () => ({
    version: '0.1.1',
    semantic_model: [
      {
        name: 'large',
        datasets: Array.from({ length: 100 }, (_, d) => ({
          name: `table_${d}`,
          source: `shop.public.table_${d}`,
          fields: Array.from({ length: 100 }, (_, f) => column(`column_${f}`)),
        })),
        metrics: [{ name: 'total', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(table_0.column_0)' }] } }],
      },
    ],
  });

  it('applies 2,000 renames and keeps every row', async () => {
    const stored = large();
    const wb = await exported(stored);
    for (const row of wb.sheets.fields.rows.slice(0, 2_000)) row.cells.field = `renamed_${row.cells.field}`;
    const started = Date.now();

    const result = await overlayModelYielding({ stored, ids: idsOf(stored), sources: ONE, databaseType: 'postgresql', workbook: wb, mode: 'merge' });

    expect(Date.now() - started).toBeLessThan(30_000);
    expect(result.problems.filter((p) => p.severity === 'error')).toEqual([]);
    expect(fld(result.document, 'table_19', 'renamed_column_99')).toBeDefined();
    // A formula names the column, which a new field name does not change
    expect(def(result.document).metrics[0].expression.dialects[0].expression).toBe('SUM(table_0.column_0)');
    expect(stored).toEqual(large());
  });

  it('names many unknown datasets in bounded time', async () => {
    const stored = large();
    const wb = await exported(stored);
    for (let i = 0; i < 5_000; i++) addRow(wb, 'fields', { dataset: `${'x'.repeat(30_000)}${i % 500}`, field: `new_${i}` });
    const started = Date.now();

    const result = overlay(stored, wb);

    expect(Date.now() - started).toBeLessThan(30_000);
    expect(result.problems.filter((p) => p.code === 'UNKNOWN_DATASET')).toHaveLength(5_000);
  });
});

describe('number formats (NF.7, #1491)', () => {
  const stored = (format: Record<string, unknown>) => ({ custom_extensions: knecta({ number_format: format }) });
  const KINDS = [
    { kind: 'year' },
    { kind: 'code' },
    { kind: 'count' },
    { kind: 'amount', decimals: 2, currency: 'USD' },
    { kind: 'percent', decimals: 1, percent_scale: 'fraction' },
    { kind: 'percent', percent_scale: 'percent' },
    { kind: 'unit', decimals: 1, unit: 'kg' },
    { kind: 'unit', unit: ' a;b "c" ' },
    { kind: 'unit', unit: 'tab\there _x000D_' },
    { kind: 'number', decimals: 4 },
  ];
  const everyKind = () => ({
    version: '0.1.1',
    semantic_model: [
      {
        name: 'f',
        datasets: [{ name: 'orders', source: 'shop.public.orders', fields: KINDS.map((k, i) => field(`c${i}`, stored(k))) }],
        metrics: KINDS.map((k, i) => ({ name: `m${i}`, expression: sql(`SUM(orders.c${i})`), ...stored(k) })),
      },
    ],
  });
  /** `total` and `revenue` have a format, `id` and nothing else has one. */
  const priced = () => {
    const document: any = shop();
    Object.assign(fld(document, 'orders', 'total'), stored({ kind: 'amount', decimals: 2, currency: 'USD' }));
    Object.assign(def(document).metrics[0], stored({ kind: 'count' }));
    return document;
  };
  const formatOf = (element: unknown) => readKnectaExtension(element).number_format;

  it.each(['merge', 'replace'] as const)('export then import with every kind changes nothing (%s)', async (mode) => {
    const result = overlay(everyKind(), await exported(everyKind()), mode);

    expect(result.problems).toEqual([]);
    expect(result.changes).toEqual([]);
    expect(result.document).toEqual(everyKind());
  });

  it.each(['merge', 'replace'] as const)('changes, adds and removes a format of a field and a metric (%s)', async (mode) => {
    const workbook = await exported(priced());
    edit(workbook, 'fields', { field: 'total' }, { numberFormat: 'unit; 1 decimal; kg' });
    edit(workbook, 'fields', { field: 'id' }, { numberFormat: 'Code' });
    edit(workbook, 'metrics', { name: 'revenue' }, { numberFormat: null });

    const result = overlay(priced(), workbook, mode);

    expect(result.problems).toEqual([]);
    expect(formatOf(fld(result.document, 'orders', 'total'))).toEqual({ kind: 'unit', decimals: 1, unit: 'kg' });
    expect(formatOf(fld(result.document, 'orders', 'id'))).toEqual({ kind: 'code' });
    expect(def(result.document).metrics[0].custom_extensions).toBeUndefined();
    expect(result.changes.map((c) => [c.kind, c.key, c.fields])).toEqual([
      ['field', 'orders.id', ['Number format']],
      ['field', 'orders.total', ['Number format']],
      ['metric', 'revenue', ['Number format']],
    ]);
    // Display only: no check becomes stale
    expect(result.stale).toEqual([]);
    expect(validity(result.document)).toEqual([]);
  });

  it('adds and removes the format of a metric and a field the other way round', async () => {
    const workbook = await exported(priced());
    edit(workbook, 'fields', { field: 'total' }, { numberFormat: null });
    edit(workbook, 'metrics', { name: 'revenue' }, { numberFormat: 'Amount; 0 decimals' });

    const result = overlay(priced(), workbook);

    expect(fld(result.document, 'orders', 'total').custom_extensions).toBeUndefined();
    expect(formatOf(def(result.document).metrics[0])).toEqual({ kind: 'amount', decimals: 0 });
  });

  it('takes the same format written another way as no change', async () => {
    const workbook = await exported(priced());
    edit(workbook, 'fields', { field: 'total' }, { numberFormat: 'AMOUNT;2 decimals;usd' });
    edit(workbook, 'metrics', { name: 'revenue' }, { numberFormat: ' count ' });

    const result = overlay(priced(), workbook);

    expect(result.changes).toEqual([]);
    expect(result.document).toEqual(priced());
  });

  it('keeps the formats for a file without the column, without a warning', async () => {
    const workbook = await exported(priced());
    for (const sheet of ['fields', 'metrics'] as const) for (const row of workbook.sheets[sheet].rows) delete row.cells.numberFormat;
    edit(workbook, 'fields', { field: 'total' }, { label: 'Changed' });

    const result = overlay(priced(), workbook, 'replace');

    expect(result.problems).toEqual([]);
    expect(formatOf(fld(result.document, 'orders', 'total'))).toEqual({ kind: 'amount', decimals: 2, currency: 'USD' });
    expect(formatOf(def(result.document).metrics[0])).toEqual({ kind: 'count' });
    expect(result.changes.map((c) => c.fields)).toEqual([['Label']]);
  });

  it('reads the columns of a file exported before them', async () => {
    const input = modelWorkbook({
      modelId: 'model-1',
      modelName: 'Shop',
      description: null,
      version: 1,
      exportedAt: new Date('2026-12-28T10:00:00.000Z'),
      document: priced(),
      ids: idsOf(priced()),
      sources: ONE,
    });
    for (const sheet of input.sheets) sheet.spec.columns = sheet.spec.columns.filter((c) => c.key !== 'numberFormat');

    const workbook = readWorkbook(await writeWorkbook(input), SPECS);
    const result = overlay(priced(), workbook);

    expect(workbook.sheets.fields.missingColumns).toEqual([]);
    expect([result.problems, result.changes]).toEqual([[], []]);
  });

  it.each([
    ['fields', { field: 'total' }, 'Fields'],
    ['metrics', { name: 'revenue' }, 'Metrics'],
  ] as const)('reports a text that cannot be read on %s', async (sheet, find, name) => {
    const workbook = await exported(priced());
    const row = edit(workbook, sheet, find, { numberFormat: 'Amount; a lot' });

    const result = overlay(priced(), workbook);

    expect(codes(result)).toEqual([{ code: 'VALUE_NOT_ALLOWED', sheet: name, row, column: 'Number format' }]);
    expect(result.problems[0]).toMatchObject({
      severity: 'error',
      message: expect.stringMatching(/^Number format: .+ Write for example “Amount; 2 decimals; USD”\.$/),
    });
    expect(result.changes).toEqual([]);
    expect(result.document).toEqual(priced());
  });

  it('gives a new field and a new metric their format, and reports one that breaks a rule', async () => {
    const workbook = await exported(shop());
    addRow(workbook, 'fields', { dataset: 'orders', field: 'f', expression: 'f', dataType: 'integer', numberFormat: 'Year' });
    addRow(workbook, 'metrics', { name: 'n', formula: 'COUNT(1)', numberFormat: 'Count' });
    const bad = addRow(workbook, 'metrics', { name: 'bad', formula: 'COUNT(1)', numberFormat: 'Count; 2 decimals' });

    const result = overlay(shop(), workbook);

    expect(readKnectaExtension(fld(result.document, 'orders', 'f'))).toEqual({ data_type: 'integer', number_format: { kind: 'year' } });
    expect(formatOf(def(result.document).metrics.find((m: any) => m.name === 'n'))).toEqual({ kind: 'count' });
    expect(codes(result)).toEqual([{ code: 'VALUE_NOT_ALLOWED', sheet: 'Metrics', row: bad, column: 'Number format' }]);
  });
});
