import { readFileSync } from 'fs';
import { load } from 'js-yaml';
import { join } from 'path';
import * as XLSX from 'xlsx';
import { splitList } from '../../../common/excel/cell-list';
import { CUT_MARK, readCellText, textForCell } from '../../../common/excel/cell-text';
import { WorkbookProcess } from '../../../common/excel/workbook-process';
import { readWorkbook } from '../../../common/excel/workbook-reader';
import { writeWorkbook } from '../../../common/excel/workbook-writer';
import type { ReadWorkbook, WorkbookInput } from '../../../common/excel/workbook.types';
import { elementId, extractElements } from '../../elements/element-document';
import {
  MODEL_FORMAT,
  MODEL_SHEET_KEYS,
  modelRows,
  modelSheetSpecs,
  modelWorkbook,
  templateWorkbook,
  type ModelWorkbookInput,
  type SourceInfo,
} from '../model-workbook';

jest.setTimeout(120_000);

const adventureWorks = () =>
  load(readFileSync(join(__dirname, '../../../../../../examples/adventure-works/semantic-model.yaml'), 'utf8')) as any;

const source = (key: string, databaseName: string): SourceInfo => ({ key, connectionId: `connection-${key}`, databaseName });
const ONE_SOURCE = [source('adventureworks', 'adventureworks')];

const idsOf = (document: unknown) =>
  new Map(extractElements(document).map((e, at) => [elementId(e.kind, e.key), `id-${at}`]));

const inputOf = (document: unknown, sources = ONE_SOURCE): ModelWorkbookInput => ({
  modelId: 'model-1',
  modelName: 'Adventure Works sales',
  description: null,
  version: 7,
  exportedAt: new Date('2026-12-28T10:42:31.000Z'),
  document,
  ids: idsOf(document),
  sources,
});

const SPECS = Object.values(modelSheetSpecs());
const written = async (input: WorkbookInput) => readWorkbook(await writeWorkbook(input), SPECS);

/** What a read back cell holds for the stored text. */
const asRead = (value: string | null | undefined) => readCellText(textForCell(value ?? ''));

/** Every row of the file is the row of `modelRows`, as the reader normalizes it. */
function expectSameRows(read: ReadWorkbook, input: WorkbookInput): void {
  for (const { spec, rows } of input.sheets) {
    const information = new Set(spec.columns.filter((c) => c.kind === 'information').map((c) => c.key));
    expect(read.sheets[spec.key].rows.map(({ id, cells }) => ({ id, cells }))).toEqual(
      rows.map(({ id, cells }) => ({
        id,
        cells: Object.fromEntries(
          Object.entries(cells).flatMap(([key, value]) => (information.has(key) ? [] : [[key, asRead(value)]])),
        ),
      })),
    );
  }
}

/** The numbers of the To fix column of Start here. */
const toFix = async (input: WorkbookInput) =>
  (Object.values(XLSX.read(await writeWorkbook(input), { type: 'buffer' }).Sheets['Start here']) as XLSX.CellObject[])
    .filter((cell) => cell.f?.startsWith('SUMPRODUCT'))
    .map((cell) => cell.v);

const dataset = (name: string, more: Record<string, unknown> = {}) => ({
  name,
  source: `shop.public.${name}`,
  fields: [{ name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] } }],
  ...more,
});
const documentOf = (more: Record<string, unknown>) => ({ version: '0.1.1', semantic_model: [{ name: 'shop', ...more }] });
const knecta = (values: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) }];

describe('the Adventure Works example', () => {
  const document = adventureWorks();
  const ids = idsOf(document);
  const rows = modelRows(document, ids, ONE_SOURCE);
  const id = (...element: Parameters<typeof elementId>) => ids.get(elementId(...element))!;

  it('has a row for every element, each with its id', () => {
    expect(MODEL_SHEET_KEYS.map((key) => [key, rows[key].length])).toEqual([
      ['datasets', 14],
      ['fields', 127],
      ['relationships', 12],
      ['metrics', 12],
      ['domains', 2],
    ]);
    expect(MODEL_SHEET_KEYS.flatMap((key) => rows[key]).filter((row) => !row.id)).toEqual([]);
    expect(rows.domains.map((row) => row.id)).toEqual(['Product Management', 'Sales']);
  });

  it('gives every cell of a dataset', () => {
    expect(rows.datasets[0]).toEqual({
      id: id('dataset', 'countryregioncurrency'),
      cells: {
        name: 'countryregioncurrency',
        label: 'Country/Region Currency',
        domain: 'Sales',
        description: 'Associates country or region codes with currency codes.',
        synonyms: 'country currency mapping; regional currencies',
        instructions: 'Do not assume that either country/region code or currency code is unique in this table.',
        source: 'adventureworks.main.countryregioncurrency',
        primaryKey: null,
      },
    });
  });

  it('gives every cell of a field', () => {
    expect(rows.fields.find((row) => row.cells.field === 'currencyratedate')).toEqual({
      id: id('field', 'currencyrate.currencyratedate'),
      cells: {
        dataset: 'currencyrate',
        field: 'currencyratedate',
        label: 'Currency Rate Date',
        description: 'Date associated with the currency rates.',
        synonyms: 'rate date; exchange rate date',
        dataType: 'date',
        numberFormat: null,
        timeField: 'Yes',
        expression: 'currencyratedate',
      },
    });
  });

  it('gives every cell of a relationship and of a metric', () => {
    expect(rows.relationships.find((row) => row.cells.name === 'product_to_productsubcategory')).toEqual({
      id: id('relationship', 'product_to_productsubcategory'),
      cells: {
        name: 'product_to_productsubcategory',
        from: 'product',
        fromColumns: 'productsubcategoryid',
        to: 'productsubcategory',
        toColumns: 'productsubcategoryid',
        cardinality: 'Many to one',
        instructions: null,
      },
    });
    expect(rows.metrics[0]).toEqual({
      id: id('metric', 'net_sales_revenue'),
      cells: {
        name: 'net_sales_revenue',
        label: null,
        description: 'Sales value after line-item discounts, excluding tax and freight.',
        synonyms: 'net sales; discounted sales',
        examples: 'How much sales revenue did orders generate after discounts?',
        formula: 'SUM(salesorderdetail.orderqty * salesorderdetail.unitprice * (1 - salesorderdetail.unitpricediscount))',
        numberFormat: null,
      },
    });
  });

  it('writes a workbook that reads back as the same rows', async () => {
    const input = modelWorkbook(inputOf(document));
    const read = await written(input);

    expectSameRows(read, input);
    expect(read.meta).toEqual({
      format: MODEL_FORMAT,
      semantic_model_id: 'model-1',
      model_version: '7',
      exported_at: '2026-12-28T10:42:31.000Z',
      other_sheets_note: expect.stringContaining('Do not edit'),
    });
    expect(input.start.facts).toEqual([
      ['Model', 'Adventure Works sales'],
      ['Description', 'Semantic model for adventureworks'],
      ['Exported (UTC)', '2026-12-28 10:42'],
      ['Version', '7'],
      ['Kept but not shown', expect.stringContaining('stays as it is')],
    ]);
  });

  it('gives the same rows twice and changes nothing in the document', () => {
    const copy = JSON.stringify(document);

    expect(modelWorkbook(inputOf(document))).toEqual(modelWorkbook(inputOf(document)));
    expect(JSON.stringify(document)).toBe(copy);
  });
});

describe('the Source key column', () => {
  const document = documentOf({
    datasets: [
      dataset('orders'),
      dataset('tickets', { source: 'support.public.tickets', custom_extensions: knecta({ source_key: 'support' }) }),
      dataset('both', {
        source: 'SELECT 1 AS id',
        custom_extensions: knecta({ source_kind: 'query', source_keys: ['shop', 'support'] }),
      }),
    ],
  });

  it('is there for a model with two sources', async () => {
    const input = modelWorkbook(inputOf(document, [source('shop', 'shop'), source('support', 'support')]));

    expect(input.sheets[0].spec.columns.map((c) => c.header)).toContain('Source key');
    // A query over both belongs to neither
    expect(input.sheets[0].rows.map((row) => row.cells.sourceKey)).toEqual(['shop', 'support', null]);
    expect(input.lists.SourceKeys).toEqual(['shop', 'support']);
    expectSameRows(await written(input), input);
  });

  it('is not there for a model with one', () => {
    const input = modelWorkbook(inputOf(document, [source('shop', 'shop')]));

    expect(input.sheets[0].spec.columns.map((c) => c.header)).not.toContain('Source key');
    expect(input.sheets[0].rows.every((row) => !('sourceKey' in row.cells))).toBe(true);
    expect(input.lists).not.toHaveProperty('SourceKeys');
  });
});

describe('what a model may hold', () => {
  const query = `SELECT id FROM shop.public.orders WHERE note <> '${'x'.repeat(40_000)}'`;
  const document = documentOf({
    datasets: [
      dataset('long_query', { source: query, custom_extensions: knecta({ source_kind: 'query' }) }),
      dataset('bare', {
        ai_context: 'Use for totals.',
        fields: [
          {
            name: 'net',
            ai_context: { synonyms: ['net; after discounts', 'net "value"'] },
            expression: { dialects: [{ dialect: 'SNOWFLAKE', expression: 'NET' }] },
          },
        ],
        metrics: [{ name: 'scoped', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'COUNT(*)' }] } }],
      }),
    ],
    relationships: [{ name: 'r', from: 'bare', from_columns: ['a', 'b'], to: 'long_query', to_columns: ['c', 'd'], ai_context: 'A note.' }],
  });
  const input = modelWorkbook(inputOf(document));

  it('exports a query longer than a cell, cut and marked', async () => {
    const read = await written(input);

    expect(input.sheets[0].rows[0].cells.source).toBe(query);
    expect(read.sheets.datasets.rows[0].cells.source!.endsWith(CUT_MARK)).toBe(true);
    expectSameRows(read, input);
  });

  it('exports elements without ai_context, a note that is one text, and synonyms with a semicolon', () => {
    const [bare] = input.sheets[0].rows.slice(1);
    const net = input.sheets[1].rows.find((row) => row.cells.field === 'net')!;

    expect(bare.cells).toMatchObject({ label: null, description: null, synonyms: null, instructions: 'Use for totals.' });
    expect(splitList(net.cells.synonyms)).toEqual(['net; after discounts', 'net "value"']);
    expect(net.cells).toMatchObject({ expression: 'NET', timeField: 'No', dataType: null });
    expect(input.sheets[2].rows[0].cells).toMatchObject({ fromColumns: 'a; b', toColumns: 'c; d', instructions: 'A note.', cardinality: null });
  });

  it('leaves out a metric of a dataset', () => {
    expect(input.sheets[3].rows).toEqual([]);
  });

  it('exports a model with no domains, with nothing to fix on the empty sheets', async () => {
    expect(input.sheets[4].rows).toEqual([]);
    expect((await written(input)).sheets.domains.rows).toEqual([]);
    expect(await toFix(input)).toEqual([0, 0, 0, 0, 0]);
  });

  it('exports an empty document', async () => {
    const empty = modelWorkbook(inputOf({}));

    expect(empty.sheets.map((sheet) => sheet.rows.length)).toEqual([0, 0, 0, 0, 0]);
    await expect(writeWorkbook(empty)).resolves.toBeInstanceOf(Buffer);
  });
});

describe('the template', () => {
  const input = templateWorkbook();

  it('is a small consistent example without ids or a version', async () => {
    expect(input.sheets.map((sheet) => sheet.rows.length)).toEqual([2, 8, 1, 1, 1]);
    expect(input.sheets.flatMap((sheet) => sheet.rows).filter((row) => row.id !== null)).toEqual([]);
    expect(input.start.facts).toEqual([['Example rows', 'Example rows: replace them with yours.']]);
    const read = await written(input);
    expect(Object.keys(read.meta)).toEqual(['format', 'other_sheets_note']);
    expectSameRows(read, input);
  });

  it('has what the required columns ask for, and names that exist', () => {
    for (const { spec, rows } of input.sheets) {
      for (const column of spec.columns.filter((c) => c.kind === 'required')) {
        expect(rows.filter((row) => !row.cells[column.key])).toEqual([]);
      }
    }
    const names = input.sheets[0].rows.map((row) => row.cells.name);
    for (const row of input.sheets[1].rows) expect(names).toContain(row.cells.dataset);
    expect(input.sheets[0].rows.map((row) => row.cells.domain)).toEqual(['Sales', 'Sales']);
  });
});

it('exports 5,000 fields in under 30 s, in a process of its own', async () => {
  const description = 'What one value of this column means to the people who ask about it. '.repeat(3);
  const document = documentOf({
    datasets: Array.from({ length: 100 }, (_, d) =>
      dataset(`table_${d}`, {
        fields: Array.from({ length: 50 }, (_, f) => ({
          name: `column_${f}`,
          label: `Column ${f}`,
          description,
          ai_context: { synonyms: ['one', 'two', 'three'] },
          expression: { dialects: [{ dialect: 'ANSI_SQL', expression: `column_${f}` }] },
        })),
      }),
    ),
  });
  const started = Date.now();

  const input = modelWorkbook(inputOf(document));
  const bytes = await new WorkbookProcess().write(input);

  const elapsed = Date.now() - started;
  process.stdout.write(`5,000 fields exported in ${elapsed} ms, ${bytes.length} bytes\n`);
  expect(input.sheets[1].rows).toHaveLength(5000);
  expect(elapsed).toBeLessThan(30_000);
});
