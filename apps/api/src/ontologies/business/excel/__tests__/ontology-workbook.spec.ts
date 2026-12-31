import { readFileSync } from 'fs';
import { load } from 'js-yaml';
import { join } from 'path';
import { CUT_MARK, readCellText, textForCell } from '../../../../common/excel/cell-text';
import { WorkbookProcess } from '../../../../common/excel/workbook-process';
import { readWorkbook } from '../../../../common/excel/workbook-reader';
import { writeWorkbook } from '../../../../common/excel/workbook-writer';
import type { ReadWorkbook, WorkbookInput } from '../../../../common/excel/workbook.types';
import { composeNew, type ComposeBody } from '../../business-compose';
import { seedBusinessModel } from '../../business-seed';
import type { ConceptDocument, ConceptMapping, OntologyDocument } from '../../business.types';
import { buildMappings } from '../../mapping-suggestions/mapping-builder';
import {
  ONTOLOGY_FORMAT,
  ONTOLOGY_SHEET_KEYS,
  conceptLabels,
  ontologyRows,
  ontologySheetSpecs,
  ontologyTemplate,
  ontologyWorkbook,
  type OntologyWorkbookInput,
} from '../ontology-workbook';

jest.setTimeout(240_000);

type Layer = { ontology: OntologyDocument; mappings: ConceptMapping[] };
type Input = OntologyWorkbookInput['layer'];

const adventureWorks = () =>
  load(readFileSync(join(__dirname, '../../../../../../../examples/adventure-works/semantic-model.yaml'), 'utf8')) as any;

const seeded = (semanticModel: unknown): Layer => {
  const { ontology, mapping } = seedBusinessModel({ ontologyName: 'Adventure Works', semanticModel, semanticModelName: 'aw' } as any);
  return { ontology, mappings: mapping.concept_mappings };
};

/** The layer as `loadLayer` returns it, with `withSemanticModel`. */
const loaded = ({ ontology, mappings }: Layer, semanticModel: unknown = null): Input => ({
  ontology: { id: 'ontology-1', name: ontology.name, description: null, semanticModelName: null, semanticModel },
  model: { version: 7 } as Input['model'],
  document: ontology,
  concepts: ontology.concepts.map((document, at) => ({
    id: `c${at}`,
    document,
    mapping: mappings.find((m) => m.concept === document.name) ?? null,
  })) as Input['concepts'],
});

const inputOf = (layer: Input): OntologyWorkbookInput => ({ layer, exportedAt: new Date('2026-12-28T10:42:31.000Z') });

const SPECS = Object.values(ontologySheetSpecs());
const written = async (input: WorkbookInput) => readWorkbook(await writeWorkbook(input), SPECS);
const asRead = (value: string | null | undefined) => readCellText(textForCell(value ?? ''));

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

/** A row as `[id, ...cells]`, in column order. */
const tuples = (rows: ReturnType<typeof ontologyRows>, concept: string) =>
  Object.fromEntries(
    ONTOLOGY_SHEET_KEYS.map((key) => [
      key,
      rows[key]
        .filter((row) => row.cells.concept === concept)
        .map((row) => [row.id, ...ontologySheetSpecs()[key].columns.map((column) => row.cells[column.key])]),
    ]),
  );

const empty = (): Layer => ({ ontology: { name: 'Shop', concepts: [] }, mappings: [] });
const body = (displayName: string, more: Partial<ComposeBody> = {}): ComposeBody => ({
  displayName,
  synonyms: [],
  attributes: [],
  relationships: [],
  ...more,
});
const composed = (...bodies: ComposeBody[]): Layer => bodies.reduce<Layer>((layer, b) => composeNew(layer, b), empty());
const conceptIn = (layer: Layer, name: string) => layer.ontology.concepts.find((c) => c.name === name) as ConceptDocument;

describe('the seeded Adventure Works ontology', () => {
  const model = adventureWorks();
  const layer = seeded(model);
  const rows = ontologyRows(loaded(layer, model));
  const idOf = (label: string) => rows.concepts.find((row) => row.cells.concept === label)!.id!;

  it('has a row for every concept, attribute and relationship', () => {
    expect(ONTOLOGY_SHEET_KEYS.map((key) => rows[key].length)).toEqual([2, 14, 127, 12]);
    expect(rows.domains.map((row) => row.cells.domain)).toEqual(['Product Management', 'Sales']);
    expect(rows.concepts.map((row) => row.cells.data)).toEqual(Array(14).fill('Connected'));
    expect(rows.attributes.filter((row) => !row.cells.dataField)).toEqual([]);
    expect(rows.relationships.filter((row) => !row.cells.dataRelationship)).toEqual([]);
  });

  it('gives every cell of three concepts', () => {
    const [rate, category, subcategory] = ['Currency Rate', 'Product Category', 'Product Subcategory'].map(idOf);
    const attribute = (id: string, concept: string, field: string, name: string, kind: string, key: string, text: string, dataset: string) => [
      `${id}/${field}`, concept, name, kind, key, text, `${dataset}.${field}`,
    ];
    const of = (id: string, concept: string, dataset: string) => (field: string, name: string, kind: string, key: string, text: string) =>
      attribute(id, concept, field, name, kind, key, text, dataset);

    const currency = of(rate, 'Currency Rate', 'currencyrate');
    expect(tuples(rows, 'Currency Rate')).toEqual({
      domains: [],
      concepts: [[rate, 'Currency Rate', 'Sales', null,
        'Currency exchange rates by date and source and destination currency, including average and end-of-day rates.',
        'exchange rates; currency exchange rates; foreign exchange rates', 'Connected']],
      attributes: [
        currency('currencyrateid', 'Currency Rate ID', 'Integer', 'Yes', 'Unique identifier for a currency rate record.'),
        currency('currencyratedate', 'Currency Rate Date', 'Date', 'No', 'Date associated with the currency rates.'),
        currency('fromcurrencycode', 'From Currency Code', 'Text', 'No', 'Code for the source currency in the currency pair.'),
        currency('tocurrencycode', 'To Currency Code', 'Text', 'No', 'Code for the destination currency in the currency pair.'),
        currency('averagerate', 'Average Rate', 'Decimal', 'No', 'Average exchange rate for the currency pair.'),
        currency('endofdayrate', 'End-of-Day Rate', 'Decimal', 'No', 'End-of-day exchange rate for the currency pair.'),
        currency('modifieddate', 'Modified Date', 'Date', 'No', 'Date the currency rate record was modified.'),
      ],
      relationships: [],
    });

    const productCategory = of(category, 'Product Category', 'productcategory');
    expect(tuples(rows, 'Product Category')).toEqual({
      domains: [],
      concepts: [[category, 'Product Category', 'Product Management', null,
        'Product categories used to classify Adventure Works products.', 'product categories; categories', 'Connected']],
      attributes: [
        productCategory('productcategoryid', 'Product Category ID', 'Integer', 'Yes', 'Identifier for a product category.'),
        productCategory('name', 'Name', 'Text', 'No', 'Name of the product category.'),
        productCategory('rowguid', 'Row GUID', 'Text', 'No', 'Unique identifier for the product category row.'),
        productCategory('modifieddate', 'Modified Date', 'Date', 'No', 'Date the product category record was modified.'),
      ],
      relationships: [],
    });

    const sub = of(subcategory, 'Product Subcategory', 'productsubcategory');
    expect(tuples(rows, 'Product Subcategory')).toEqual({
      domains: [],
      concepts: [[subcategory, 'Product Subcategory', 'Product Management', null,
        'Product subcategories and their associated product category IDs.', 'product subcategories; product types', 'Connected']],
      attributes: [
        sub('productsubcategoryid', 'Product Subcategory ID', 'Integer', 'Yes', 'Unique identifier for a product subcategory.'),
        sub('productcategoryid', 'Product Category ID', 'Integer', 'No', 'Identifier of the product category associated with the subcategory.'),
        sub('name', 'Name', 'Text', 'No', 'Name of the product subcategory.'),
        sub('rowguid', 'Row GUID', 'Text', 'No', 'Unique row identifier stored as text.'),
        sub('modifieddate', 'Modified Date', 'Date', 'No', 'Date the product subcategory record was last modified.'),
      ],
      relationships: [[`${subcategory}/productsubcategory_to_productcategory`, 'Product Subcategory', 'relates to', 'Product Category',
        null, 'productsubcategory_to_productcategory']],
    });
  });

  it('writes a workbook that reads back as the same rows', async () => {
    const input = ontologyWorkbook(inputOf(loaded(layer, model)));
    const read = await written(input);

    expectSameRows(read, input);
    expect(read.meta).toEqual({
      format: ONTOLOGY_FORMAT,
      ontology_id: 'ontology-1',
      layer_version: '7',
      exported_at: '2026-12-28T10:42:31.000Z',
      other_sheets_note: expect.stringContaining('Do not edit'),
    });
    expect(input.start.facts).toEqual([
      ['Ontology', 'Adventure Works'],
      ['Description', layer.ontology.description],
      ['Exported (UTC)', '2026-12-28 10:42'],
      ['Version', '7'],
      ['Data from', 'No semantic model yet'],
      ['With data', expect.any(String)],
      ['No data needed', 'A concept can exist before any data does. Leave the data columns empty.'],
      ['Not in this file', expect.any(String)],
      ['What the columns mean', expect.any(String)],
      ['Import it safely', expect.any(String)],
    ]);
    expect(input.lists.DomainNames).toEqual({ sheet: 'domains', column: 'domain' });
  });

  it('gives the same rows twice and changes nothing in the layer', () => {
    const input = loaded(layer, model);
    const copy = JSON.stringify(input);

    expect(ontologyWorkbook(inputOf(input))).toEqual(ontologyWorkbook(inputOf(input)));
    expect(JSON.stringify(input)).toBe(copy);
  });

  it('works without data: the same words, and empty data columns', () => {
    const without = ontologyRows(loaded({ ontology: layer.ontology, mappings: [] }));

    expect(without.concepts.map((row) => row.cells.data)).toEqual(Array(14).fill('No data yet'));
    expect(without.attributes.map((row) => row.cells.dataField)).toEqual(Array(127).fill(null));
    expect(without.relationships.map((row) => row.cells.dataRelationship)).toEqual(Array(12).fill(null));
    const words = (all: typeof rows) =>
      ONTOLOGY_SHEET_KEYS.map((key) =>
        all[key].map(({ id, cells }) => ({ id, ...cells, data: undefined, dataField: undefined, dataRelationship: undefined })),
      );
    expect(words(without)).toEqual(words(rows));
  });
});

describe('what a layer may hold', () => {
  const long = 'x'.repeat(40_000);
  // Two concepts named "Product", one with no relationship, a long description, a calculated concept
  const layer = composed(
    body('Product', { description: long }),
    body('Offer', { relationships: [{ verb: 'is for', concept: 'Product' }] }),
  );
  layer.ontology.concepts.push(
    { name: 'ProductVariant', type: 'EntityType', extends: ['Product'], annotations: { 'knecta:display_name': 'product' } },
    { name: 'BigSale', type: 'EntityType', extends: ['Offer'], derived_by: ['Offer.amount > 100'] },
  );
  const rows = ontologyRows(loaded(layer));
  const labels = ['Product (Product)', 'Offer', 'product (ProductVariant)', 'Big Sale'];

  it('tells two concepts with one display name apart on every sheet', () => {
    expect(rows.concepts.map((row) => row.cells.concept)).toEqual([...labels.slice(0, 3), 'BigSale']);
    expect(rows.concepts[2].cells.kindOf).toBe('Product (Product)');
    expect(rows.relationships).toEqual([
      expect.objectContaining({ cells: expect.objectContaining({ concept: 'Offer', verb: 'is for', related: 'Product (Product)' }) }),
    ]);
    // A display name that reads like a qualified one is qualified too
    const same = (name: string, displayName: string): ConceptDocument => ({
      name,
      type: 'EntityType',
      annotations: { 'knecta:display_name': displayName },
    });
    expect([...conceptLabels([same('A', 'X'), same('B', 'x'), same('C', 'X (A)')]).values()]).toEqual(['X (A)', 'x (B)', 'X (A) (C)']);
  });

  it('exports a calculated concept and a concept with no relationship', () => {
    expect(rows.concepts[3].cells).toMatchObject({ kindOf: 'Offer', data: 'Calculated' });
    expect(rows.relationships.filter((row) => row.cells.concept === 'Product (Product)')).toEqual([]);
  });

  it('exports a 40,000 character description, cut and marked', async () => {
    const input = ontologyWorkbook(inputOf(loaded(layer)));
    const read = await written(input);

    expect(input.sheets[1].rows[0].cells.description).toBe(long);
    expect(read.sheets.concepts.rows[0].cells.description!.endsWith(CUT_MARK)).toBe(true);
    expectSameRows(read, input);
  });

  it('says what is kept without a column, in words', () => {
    const hidden = composed(body('Store', { attributes: [{ displayName: 'Code', valueKind: 'text' }] }));
    const store = conceptIn(hidden, 'Store');
    store.requires = ['Store.code <> \'\''];
    store.relationships!.push({ name: 'open', verbalizes: ['{Store} is open'] });
    hidden.ontology.concepts.push({ name: 'Flagship', type: 'EntityType', derived_by: ['Store.open'] });
    const facts = (l: Layer) => new Map(ontologyWorkbook(inputOf(loaded(l))).start.facts);

    expect(facts(hidden).get('Not in this file')).toBe(
      '1 rule, calculated concepts, yes or no facts about one concept. They stay in Knecta when you import this file.',
    );
    expect(ontologyRows(loaded(hidden)).attributes).toHaveLength(1);
    expect(facts(composed(body('Store'))).get('Not in this file')).toContain('stays in Knecta');
  });

  it('exports an ontology without concepts', async () => {
    const input = ontologyWorkbook(inputOf(loaded(empty())));

    expect(input.sheets.map((sheet) => sheet.rows.length)).toEqual([0, 0, 0, 0]);
    await expect(writeWorkbook(input)).resolves.toBeInstanceOf(Buffer);
  });
});

describe('the Domains sheet', () => {
  const annotated = () => {
    const layer = composed(body('Store', { domain: 'Sales' }), body('Offer', { domain: 'Sales' }), body('Worker', { domain: 'people' }));
    layer.ontology.concepts.push({ name: 'Code', type: 'ValueType', extends: ['String'], annotations: { 'knecta:domain': 'Codes' } } as ConceptDocument);
    layer.ontology.annotations = {
      'knecta:domains': [{ name: 'Empty' }, { name: 'Sales', description: 'What we sell.', colour: 'red' }],
    };
    return layer;
  };

  it('is the first sheet, one row per listed or named domain in name order, with its entity concepts', () => {
    const input = ontologyWorkbook(inputOf(loaded(annotated())));

    expect(input.sheets[0].spec.name).toBe('Domains');
    expect(input.sheets[0].spec.columns.map((c) => [c.header, c.kind])).toEqual([
      ['Domain', 'required'],
      ['Description', 'optional'],
      ['Concepts', 'information'],
    ]);
    expect(input.sheets[0].rows.map(({ id, cells }) => [id, cells.domain, cells.description, cells.concepts])).toEqual([
      ['domain/Codes', 'Codes', null, '0'],
      ['domain/Empty', 'Empty', null, '0'],
      ['domain/Sales', 'Sales', 'What we sell.', '2'],
      ['domain/people', 'people', null, '1'],
    ]);
    expect(new Map(input.start.facts).get('Not in this file')).toContain('other facts about domains');
  });

  it('reads back as the same rows', async () => {
    const input = ontologyWorkbook(inputOf(loaded(annotated())));

    expectSameRows(await written(input), input);
  });
});

describe('the data columns', () => {
  const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
  const dataset = (name: string, fields: string[]) => ({
    name,
    source: `shop.public.${name}`,
    primary_key: [fields[0]],
    fields: fields.map(field),
  });
  const join = (name: string, column: string) => ({ name, from: 'orders', from_columns: [column], to: 'customers', to_columns: ['id'] });
  const model = {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'shop',
        datasets: [dataset('customers', ['id', 'name']), dataset('orders', ['id', 'buyer_id', 'payer_id'])],
        relationships: [join('bought_by', 'buyer_id'), join('paid_by', 'payer_id')],
      },
    ],
  };
  const number = { displayName: 'Number', valueKind: 'integer' as const, identifier: true };
  // Each order knows its buyer; each customer knows the orders it paid: the other way round
  const layer = composed(
    body('Customer', { attributes: [number], relationships: [{ verb: 'pays', concept: 'Order', createIfMissing: true }] }),
  );
  const order = composeNew(empty(), body('Order', { attributes: [number] })).ontology.concepts;
  layer.ontology.concepts = [
    conceptIn(layer, 'Customer'),
    ...order.map((c) =>
      c.name === 'Order'
        ? { ...c, relationships: [...c.relationships!, { name: 'bought_by', roles: [{ concept: 'Customer' }], multiplicity: 'ManyToOne' as const, verbalizes: ['{Order} is bought by {Customer}'] }] }
        : c,
    ),
    ...layer.ontology.concepts.filter((c) => c.type === 'ValueType'),
  ];
  const built = buildMappings({
    semanticModel: model,
    concepts: layer.ontology.concepts,
    mappings: [],
    items: [
      { concept: 'Customer', dataset: 'customers', fields: [{ attribute: 'number', field: 'id' }], relationships: [{ name: 'pays_order', semanticRelationship: 'paid_by' }] },
      { concept: 'Order', dataset: 'orders', fields: [{ attribute: 'number', field: 'id' }], relationships: [{ name: 'bought_by', semanticRelationship: 'bought_by' }] },
    ],
  });
  const mapped = { ontology: layer.ontology, mappings: built.mappings };

  it('names the declared relationship a link uses, whichever table has the key', () => {
    expect(built.problems).toEqual([]);
    const rows = ontologyRows(loaded(mapped, model));

    expect(rows.relationships.map((row) => [row.cells.concept, row.cells.dataRelationship])).toEqual([
      ['Customer', 'paid_by'],
      ['Order', 'bought_by'],
    ]);
    expect(rows.attributes.map((row) => row.cells.dataField)).toEqual(['customers.id', 'orders.id']);
  });

  it('leaves them empty when the data is not one field or one relationship', () => {
    const twoJoins = structuredClone(model);
    twoJoins.semantic_model[0].relationships.push(join('paid_again', 'payer_id'));
    const changed = structuredClone(mapped);
    const [customer] = changed.mappings;
    customer.link_mappings![0].children![0].object_mapping = { concept: 'x', expression: 'CONCAT(customers.id, customers.name)' };
    const rows = ontologyRows(loaded(changed, twoJoins));

    expect(rows.attributes[0].cells.dataField).toBeNull();
    expect(rows.relationships[0].cells.dataRelationship).toBeNull();
  });
});

describe('the template', () => {
  const input = ontologyTemplate();
  const [domains, concepts, attributes, relationships] = input.sheets.map((sheet) => sheet.rows);

  it('creates one domain with its description, holding the three concepts', () => {
    expect(domains).toEqual([{ id: null, cells: { domain: 'Sales', description: 'What we sell, and to whom.', concepts: '3' } }]);
  });

  it('is a small consistent example without ids, data or a version', async () => {
    expect(concepts.map((row) => row.cells.concept)).toEqual(['Sales order', 'Customer', 'Product']);
    expect([attributes.length, relationships.length]).toEqual([6, 2]);
    expect([...concepts, ...attributes, ...relationships].filter((row) => row.id !== null)).toEqual([]);
    expect(attributes.filter((row) => row.cells.dataField !== null)).toEqual([]);
    expect(relationships.filter((row) => row.cells.dataRelationship !== null)).toEqual([]);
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
    const names = concepts.map((row) => row.cells.concept);
    for (const row of [...attributes, ...relationships]) expect(names).toContain(row.cells.concept);
    for (const row of relationships) expect(names).toContain(row.cells.related);
  });
});

it('exports 3,000 concepts with 10,000 attributes in under 60 s without holding the event loop', async () => {
  const description = 'What one value of this column means to the people who ask about it. '.repeat(3);
  const datasets = Array.from({ length: 3000 }, (_, d) => ({
    name: `table_${d}`,
    description,
    source: `shop.public.table_${d}`,
    primary_key: ['column_0'],
    // 1,000 tables of four columns and 2,000 of three
    fields: Array.from({ length: d < 1000 ? 4 : 3 }, (_, f) => ({
      name: `column_${f}`,
      description,
      expression: { dialects: [{ dialect: 'ANSI_SQL', expression: `column_${f}` }] },
    })),
  }));
  const relationships = datasets.slice(1).map(({ name }, at) => ({
    name: `${name}_to_table_${at}`,
    from: name,
    from_columns: ['column_1'],
    to: `table_${at}`,
    to_columns: ['column_0'],
  }));
  const model = { version: '0.1.1', semantic_model: [{ name: 'shop', datasets, relationships }] };
  const layer = loaded(seeded(model), model);

  let blocked = 0;
  let last = Date.now();
  const tick = setInterval(() => {
    blocked = Math.max(blocked, Date.now() - last);
    last = Date.now();
  }, 20);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const started = Date.now();

  const input = ontologyWorkbook(inputOf(layer));
  const built = Date.now() - started;
  await new Promise((resolve) => setTimeout(resolve, 50));
  blocked = 0;
  last = Date.now();
  const bytes = await new WorkbookProcess().write(input);

  const elapsed = Date.now() - started;
  clearInterval(tick);
  process.stdout.write(
    `3,000 concepts exported in ${elapsed} ms (rows ${built} ms; longest event loop gap while writing ${blocked} ms), ${bytes.length} bytes\n`,
  );
  expect(input.sheets.map((sheet) => sheet.rows.length)).toEqual([0, 3000, 10000, 2999]);
  expect(elapsed).toBeLessThan(60_000);
  // The rows are built on this thread, the file in a process of its own
  expect(built).toBeLessThan(5_000);
  expect(blocked).toBeLessThan(2_000);
});
