/** The overlay of an ontology workbook (XL.8, #1265). */
import { validateBusinessModel } from '../../business-validator';
import { body, composed, layerOf, newRow, overlay, sheetsOf, semanticModel, workbookOf, type Docs } from './fixtures';
import { overlayOntology, type OntologyOverlayResult } from '../ontology-overlay';
import { ontologyReport } from '../ontology-report';
import { dataLinkReport } from '../../data-links';

const shop = (): Docs =>
  composed(
    body('Product', {
      description: 'What we sell.',
      domain: 'Sales',
      synonyms: ['Item'],
      attributes: [
        { displayName: 'Code', valueKind: 'text', identifier: true },
        { displayName: 'Price', valueKind: 'decimal' },
      ],
    }),
    body('Order', {
      attributes: [{ displayName: 'Order number', valueKind: 'integer', identifier: true }],
      relationships: [{ verb: 'contains', concept: 'Product' }],
    }),
  );

async function problemsOf(result: OntologyOverlayResult) {
  const { problems } = await validateBusinessModel(
    { ontology: result.ontology, mapping: undefined, semanticModel } as never,
    'yielding',
  );
  return problems.filter((p) => p.severity === 'error');
}

const codes = (result: OntologyOverlayResult) => result.problems.map((p) => [p.code, p.sheet, p.row, p.column]);

describe('overlayOntology (#1265)', () => {
  it('changes nothing when the file was not edited, also with what the sheets do not show', async () => {
    const docs = shop();
    const concepts = docs.ontology.concepts;
    const product = concepts.find((c) => c.name === 'Product')!;
    product.annotations = { ...product.annotations, 'other:tool': 'kept' } as never;
    product.requires = ['Product has Price'];
    product.relationships!.push({ name: 'is_discontinued', roles: [], verbalizes: ['{Product} is discontinued'] } as never);
    docs.ontology.concepts.push({
      name: 'ExpensiveProduct',
      type: 'EntityType',
      extends: ['Product'],
      derived_by: ['Product where Product has Price > 10'],
    } as never);
    const layer = layerOf(docs);

    for (const mode of ['merge', 'replace'] as const) {
      const result = await overlay(layer, sheetsOf(layer), mode);
      expect(result.problems).toEqual([]);
      expect(result.changes).toEqual([]);
      expect(result.ontology).toBe(layer.document);
      expect(result.mappings).toBe(layer.mappings);
    }
  });

  it('changes one value for one edited description', async () => {
    const layer = layerOf(shop());
    const sheets = sheetsOf(layer);
    sheets.concepts.find((r) => r.cells.concept === 'Product')!.cells.description = 'Things we sell.';

    const result = await overlay(layer, sheets);

    const expected = structuredClone(layer.document);
    expected.concepts.find((c) => c.name === 'Product')!.description = 'Things we sell.';
    expect(result.ontology).toEqual(expected);
    expect(result.changes).toEqual([
      expect.objectContaining({ kind: 'concept', key: 'Product', change: 'changed', fields: ['Description'], concept: 'Product' }),
    ]);
  });

  it('places a validator problem of a concept the file did not add or rename', async () => {
    const layer = layerOf(shop());
    const sheets = sheetsOf(layer);
    const row = sheets.concepts.find((r) => r.cells.concept === 'Product')!;

    const result = await overlay(layer, sheets);

    expect(result.locate({ concept: 'Product', document: 'ontology' } as never)).toEqual({ sheet: 'Concepts', row: row.row });
    expect(result.locate({ concept: 'Nowhere', document: 'ontology' } as never)).toBeNull();
  });

  it('carries a rename to the references, keeping the row', async () => {
    const docs = shop();
    const stored = docs.ontology.concepts.find((c) => c.name === 'Order')!;
    stored.requires = ['Order contains Product'];
    stored.relationships![0].requires = ['Order contains Product'];
    docs.ontology.requires = ['Order contains Product'];
    docs.ontology.concepts.push({
      name: 'ProductOrder',
      type: 'EntityType',
      extends: ['Order'],
      derived_by: ['Order where Order contains Product'],
    } as never);
    const layer = layerOf(docs);
    const sheets = sheetsOf(layer);
    const row = sheets.concepts.find((r) => r.cells.concept === 'Product')!;
    row.cells.concept = 'Article';
    // The other sheets still say the old name, and mean this concept
    const result = await overlay(layer, sheets);

    expect(result.problems).toEqual([]);
    expect(result.renames).toEqual({ Product: 'Article' });
    expect(result.changes).toEqual([
      expect.objectContaining({
        kind: 'concept',
        key: 'Article',
        previousKey: 'Product',
        change: 'renamed',
        previousTitle: 'Product',
        title: 'Article',
        followed: { relationships: 1, metrics: 0 },
      }),
    ]);
    const order = result.ontology.concepts.find((c) => c.name === 'Order')!;
    expect(order.relationships!.some((r) => r.roles?.[0]?.concept === 'Article')).toBe(true);
    // The rules that name the concept are rewritten too
    expect(order.requires).toEqual(['Order contains Article']);
    expect(order.relationships!.find((r) => r.requires)!.requires).toEqual(['Order contains Article']);
    expect(result.ontology.requires).toEqual(['Order contains Article']);
    expect(result.ontology.concepts.find((c) => c.name === 'ProductOrder')!.derived_by).toEqual(['Order where Order contains Article']);
    expect(await problemsOf(result)).toEqual([]);
  });

  it('makes several renames and removals of attributes at once, and refuses two that would share a name', async () => {
    const layer = layerOf(shop());
    const sheets = sheetsOf(layer);
    sheets.concepts.find((r) => r.cells.concept === 'Product')!.cells.concept = 'Article';
    sheets.concepts.find((r) => r.cells.concept === 'Order')!.cells.concept = 'Purchase';
    sheets.attributes = sheets.attributes.filter((r) => r.cells.attribute !== 'Price');

    const result = await overlay(layer, sheets, 'replace');

    expect(result.problems).toEqual([]);
    expect(result.renames).toEqual({ Product: 'Article', Order: 'Purchase' });
    const names = result.ontology.concepts.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['Article', 'Purchase']));
    expect(names).not.toContain('ProductPrice');
    expect(await problemsOf(result)).toEqual([]);

    const clash = sheetsOf(layer);
    clash.concepts.find((r) => r.cells.concept === 'Product')!.cells.concept = 'Big thing';
    clash.concepts.find((r) => r.cells.concept === 'Order')!.cells.concept = 'Big-thing';
    expect((await overlay(layer, clash)).problems.map((p) => p.code)).toContain('NAME_DUPLICATE');
  });

  it('adds concepts that relate to each other, with attributes and Kind of', async () => {
    const layer = layerOf(shop());
    const sheets = sheetsOf(layer);
    sheets.concepts.push(newRow({ concept: 'Vendor', description: 'Who sells to us.' }, 20), newRow({ concept: 'Local vendor', kindOf: 'Vendor' }, 21));
    sheets.attributes.push(newRow({ concept: 'Vendor', attribute: 'Tax number', valueKind: 'Text', identifier: 'Yes' }, 30));
    sheets.relationships.push(
      newRow({ concept: 'Vendor', verb: 'supplies', related: 'Local vendor' }, 40),
      newRow({ concept: 'Product', verb: 'is bought from', related: 'Vendor' }, 41),
    );

    const result = await overlay(layer, sheets);

    expect(result.problems).toEqual([]);
    expect(result.changes.map((c) => [c.kind, c.change, c.row, c.concept])).toEqual([
      ['relationship', 'added', 41, 'Product'],
      ['concept', 'added', 20, 'Vendor'],
      ['attribute', 'added', 30, 'Vendor'],
      ['relationship', 'added', 40, 'Vendor'],
      ['concept', 'added', 21, 'Local vendor'],
    ]);
    expect(result.changes.every((c) => !c.key.includes('undefined'))).toBe(true);
    const local = result.ontology.concepts.find((c) => c.name === 'LocalVendor')!;
    expect(local.extends).toEqual(['Vendor']);
    expect(await problemsOf(result)).toEqual([]);
  });

  it('fills an empty ontology from a filled template', async () => {
    const layer = layerOf({ ontology: { name: 'Empty', concepts: [] } as never, mappings: [] });
    const result = await overlay(layer, {
      domains: [],
      concepts: [newRow({ concept: 'Vendor' }, 6)],
      attributes: [newRow({ concept: 'Vendor', attribute: 'Name', valueKind: 'Text' }, 6)],
      relationships: [],
    });
    expect(result.problems).toEqual([]);
    expect(result.changes).toHaveLength(2);
    expect(await problemsOf(result)).toEqual([]);
  });

  it('removes nothing in merge, and what has no row in replace', async () => {
    const layer = layerOf(shop());
    const sheets = sheetsOf(layer);
    sheets.concepts = sheets.concepts.filter((r) => r.cells.concept === 'Product');
    sheets.attributes = [];
    sheets.relationships = [];

    expect((await overlay(layer, sheets, 'merge')).changes).toEqual([]);

    const replaced = await overlay(layer, sheets, 'replace');
    expect(replaced.problems).toEqual([]);
    expect(replaced.changes.filter((c) => c.change === 'removed').map((c) => c.key).sort()).toEqual([
      'Order',
      'Order/contains_product',
      'Order/order_number',
      'Product/code',
      'Product/price',
    ]);
    expect(replaced.ontology.concepts.map((c) => c.name)).not.toContain('Order');
    expect(await problemsOf(replaced)).toEqual([]);
  });

  it('refuses to empty an ontology', async () => {
    const layer = layerOf(shop());
    const result = await overlay(layer, { domains: [], concepts: [], attributes: [], relationships: [] }, 'replace');
    expect(codes(result)).toEqual([['SHEET_EMPTY', 'Concepts', null, null]]);
    expect(result.changes).toEqual([]);
  });

  it('turns wrong cells into problems of their row and column', async () => {
    const layer = layerOf(shop());
    const sheets = sheetsOf(layer);
    const product = sheets.concepts.find((r) => r.cells.concept === 'Product')!;
    product.cells.description = 'x'.repeat(20_001);
    product.cells.domain = 'd'.repeat(61);
    product.cells.synonyms = 'y'.repeat(501);
    sheets.concepts.push(newRow({ concept: 'n'.repeat(501) }, 20), newRow({ concept: 'order' }, 21));
    sheets.attributes.push(
      newRow({ concept: 'Prodct', attribute: 'Colour', valueKind: 'Text' }, 30),
      newRow({ concept: 'Product', attribute: 'Size', valueKind: 'Huge' }, 31),
      newRow({ concept: 'Product', attribute: 'Price', valueKind: 'Text' }, 32),
    );
    sheets.relationships.push(newRow({ concept: 'Product', verb: 'fits', related: 'Nothing' }, 40));

    const result = await overlay(layer, sheets);

    expect(codes(result)).toEqual(
      expect.arrayContaining([
        ['TEXT_TOO_LONG', 'Concepts', product.row, 'Description'],
        ['NAME_TOO_LONG', 'Concepts', product.row, 'Domain'],
        ['TEXT_TOO_LONG', 'Concepts', product.row, 'Synonyms'],
        ['NAME_TOO_LONG', 'Concepts', 20, 'Concept'],
        ['NAME_DUPLICATE', 'Concepts', 21, 'Concept'],
        ['UNKNOWN_CONCEPT', 'Attributes', 30, 'Concept'],
        ['VALUE_NOT_ALLOWED', 'Attributes', 31, 'Kind of value'],
        ['NAME_DUPLICATE', 'Attributes', 32, 'Attribute'],
        ['UNKNOWN_CONCEPT', 'Relationships', 40, 'Related concept'],
      ]),
    );
    expect(result.problems.find((p) => p.row === 30)!.message).toContain('Did you mean “Product”?');
  });

  it('connects the data of a concept without data only', async () => {
    const layer = layerOf(shop());
    const sheets = sheetsOf(layer);
    const attribute = (name: string) => sheets.attributes.find((r) => r.cells.attribute === name)!;
    attribute('Code').cells.dataField = 'products.id';
    attribute('Price').cells.dataField = 'products.price';
    attribute('Order number').cells.dataField = 'orders.nothing';

    const result = await overlay(layer, sheets);

    expect(codes(result)).toEqual([['UNKNOWN_FIELD', 'Attributes', attribute('Order number').row, 'Data field']]);
    expect(result.mappings.map((m) => m.concept)).toEqual(['Product']);
    // The attribute link that does not fit is left out: its concept gets no data
    expect(result.changes.map((c) => c.fields)).toEqual([['Data field'], ['Data field']]);

    const connected = layerOf({ ontology: result.ontology, mappings: result.mappings });
    const again = sheetsOf(connected);
    again.attributes.find((r) => r.cells.attribute === 'Price')!.cells.dataField = 'orders.total';
    const second = await overlay(connected, again);
    expect(second.problems).toEqual([expect.objectContaining({ code: 'ALREADY_CONNECTED', severity: 'warning' })]);
    expect(second.changes).toEqual([]);
    expect(second.mappings).toBe(connected.mappings);
  });

  it('says the kind of value of an attribute and the verb of a relationship, removed ones too', async () => {
    const layer = layerOf(shop());
    const sheets = sheetsOf(layer);
    sheets.attributes = sheets.attributes.filter((r) => r.cells.attribute !== 'Price');
    sheets.attributes.push(newRow({ concept: 'Product', attribute: 'Start date', valueKind: 'date' }, 30));
    sheets.relationships = [newRow({ concept: 'Product', verb: 'delivers', related: 'Order' }, 40)];

    const result = await overlay(layer, sheets, 'replace');

    expect(result.problems).toEqual([]);
    const said = result.changes.map((c) => [c.kind, c.change, c.title, c.valueKind, c.verb]);
    expect(said).toEqual(
      expect.arrayContaining([
        ['attribute', 'added', 'Product › Start date', 'Date', undefined],
        ['attribute', 'removed', 'Product › Price', 'Decimal', undefined],
        ['relationship', 'added', 'Product › delivers Order', undefined, 'delivers'],
        ['relationship', 'removed', 'Order › contains Product', undefined, 'contains'],
      ]),
    );
    expect(said).toHaveLength(4);
  });

  it('names the concept of ALREADY_CONNECTED as stored, when only data cells and a rename were edited', async () => {
    const first = sheetsOf(layerOf(shop()));
    first.attributes.find((r) => r.cells.attribute === 'Code')!.cells.dataField = 'products.id';
    const built = await overlay(layerOf(shop()), first);
    const connected = layerOf({ ontology: built.ontology, mappings: built.mappings });
    const sheets = sheetsOf(connected);
    sheets.concepts.find((r) => r.cells.concept === 'Product')!.cells.concept = 'Article';
    sheets.attributes.find((r) => r.cells.attribute === 'Price')!.cells.dataField = 'products.price';

    const result = await overlay(connected, sheets);
    const expected = expect.objectContaining({ code: 'ALREADY_CONNECTED', concept: 'Article', conceptKey: 'Product' });

    expect(result.problems).toEqual([expected]);
    const report = ontologyReport({
      mode: 'merge',
      file: { name: 'shop.xlsx', exportedAt: null, version: null, sameSubject: true, rows: 1 },
      foreign: false,
      overlay: result,
      problems: [],
      since: null,
      dataLinks: dataLinkReport({ file: null, here: null, links: [] }),
      losingData: [],
    });
    expect(report.problems).toEqual([expected]);
  });

  it('refuses data columns without a semantic model, and two datasets for one concept', async () => {
    const without = layerOf(shop(), null);
    const sheets = sheetsOf(without);
    sheets.attributes.find((r) => r.cells.attribute === 'Code')!.cells.dataField = 'products.id';
    expect((await overlay(without, sheets)).problems.map((p) => p.code)).toEqual(['NO_SEMANTIC_MODEL']);

    const layer = layerOf(shop());
    const two = sheetsOf(layer);
    two.attributes.find((r) => r.cells.attribute === 'Code')!.cells.dataField = 'products.id';
    two.attributes.find((r) => r.cells.attribute === 'Price')!.cells.dataField = 'orders.total';
    expect((await overlay(layer, two)).problems.map((p) => p.code)).toEqual(['SEVERAL_DATASETS']);
  });

  it('takes the second row with one Knecta ID as a new one', async () => {
    const layer = layerOf(shop());
    const sheets = sheetsOf(layer);
    const price = sheets.attributes.find((r) => r.cells.attribute === 'Price')!;
    sheets.attributes.push({ id: price.id, row: 30, cells: { ...price.cells, attribute: 'Net price' } });

    const result = await overlay(layer, sheets, 'replace');

    expect(result.problems).toEqual([]);
    expect(result.changes.map((c) => [c.kind, c.change, c.title])).toEqual([['attribute', 'added', 'Product › Net price']]);
  });

  it('matches by name without ids, and tells a missing column', async () => {
    const layer = layerOf(shop());
    const sheets = sheetsOf(layer);
    for (const list of Object.values(sheets)) for (const row of list) row.id = null;
    expect((await overlay(layer, sheets, 'replace')).changes).toEqual([]);

    const workbook = workbookOf(sheets);
    workbook.sheets.concepts!.missingColumns = ['Domain'];
    const result = await overlayOntology({ layer, workbook, mode: 'merge' });
    expect(result.problems.map((p) => p.code)).toEqual(expect.arrayContaining(['COLUMNS_MISSING']));
  });

  it('spends little on a Knecta ID made of slashes, on many rows (#1282)', async () => {
    const layer = layerOf(shop());
    const sheets = sheetsOf(layer);
    sheets.attributes = Array.from({ length: 100 }, (_, i) => ({ id: '/'.repeat(32_760) + i, row: i + 6, cells: { concept: null, attribute: 'a' } }));
    const started = Date.now();

    const result = await overlay(layer, sheets);

    expect(Date.now() - started).toBeLessThan(3_000);
    expect(result.problems.filter((p) => p.code === 'CELL_REQUIRED')).toHaveLength(100);
  });

  it('gives a row without a Concept cell to the concept of its Knecta ID', async () => {
    const layer = layerOf(shop());
    const sheets = sheetsOf(layer);
    const row = sheets.attributes.find((r) => r.cells.attribute === 'Price')!;
    row.cells.concept = null;
    row.cells.attribute = 'Unit price';

    const result = await overlay(layer, sheets);

    expect(codes(result)).toEqual([['CELL_REQUIRED', 'Attributes', row.row, 'Concept']]);
    expect(result.changes.map((c) => [c.kind, c.change, c.title])).toEqual([['attribute', 'renamed', 'Product \u203a Unit price']]);
  });
});
