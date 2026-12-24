import * as jsYaml from 'js-yaml';
import { shopModel, field, expr } from '../elements/__tests__/fixtures';
import { validateAndFixModel } from '../agent/validation/structural-validator';
import { checkOssieDocument } from '../agent/osi/ossie-document';
import { toYaml } from '../agent/osi/yaml-serializer';
import {
  ImportDocumentError,
  checkDocument,
  datasetSources,
  diffDocuments,
  elementAtPointer,
  mergeDocuments,
  parseImportDocument,
  structuralPointer,
} from './import-document';
import { datasetTable } from '../sources/dataset-source';

/** The shop fixture as stored since SMQ.4: fixed, normalized, schema-valid. */
function storedShop(): any {
  const raw = shopModel();
  validateAndFixModel(raw);
  const checked = checkOssieDocument(raw);
  expect(checked.schema.valid).toBe(true);
  return checked.document;
}

const errCode = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof ImportDocumentError ? { code: e.code, problems: e.problems } : 'other';
  }
  return null;
};

describe('parseImportDocument', () => {
  it('reads YAML text, JSON text and objects', () => {
    const doc = storedShop();
    expect(parseImportDocument(toYaml(doc))).toEqual(doc);
    expect(parseImportDocument(JSON.stringify(doc), 'json')).toEqual(doc);
    expect(parseImportDocument(doc)).toEqual(doc);
  });

  it('keeps a date-like value a string (core schema)', () => {
    const out = parseImportDocument('version: "0.1.1"\nsemantic_model:\n  - name: m\n    description: 2024-01-01\n');
    expect(out.semantic_model[0].description).toBe('2024-01-01');
  });

  it('refuses unreadable text with a line and no snippet of the text', () => {
    const r = errCode(() => parseImportDocument('semantic_model:\n  - name: [unclosed\n  secret_text: x'));
    expect(r).toMatchObject({ code: 'IMPORT_UNREADABLE' });
    const p = (r as any).problems[0];
    expect(p.line).toBeGreaterThan(0);
    expect(p.message).not.toContain('secret_text');
    expect(errCode(() => parseImportDocument('{"a": secret}', 'json'))).toMatchObject({ code: 'IMPORT_UNREADABLE' });
    expect(JSON.stringify(errCode(() => parseImportDocument('{"a": secret}', 'json')))).not.toContain('secret');
    expect(errCode(() => parseImportDocument('- 1\n- 2'))).toMatchObject({ code: 'IMPORT_UNREADABLE' });
  });

  it('reads the Ossie 0.3 development shape and refuses other versions', () => {
    expect(parseImportDocument({ version: '0.3.0.dev0', datasets: [] })).toEqual({ version: '0.3.0.dev0', datasets: [] });
    expect(errCode(() => parseImportDocument({ version: '0.3.0', datasets: [] }))).toMatchObject({
      code: 'OSSIE_VERSION_UNSUPPORTED',
      problems: [{ pointer: '/version' }],
    });
    expect(errCode(() => parseImportDocument({ version: '9', semantic_model: [] }))).toMatchObject({ code: 'OSSIE_VERSION_UNSUPPORTED' });
  });

  it('refuses YAML aliases that expand past the node limit', () => {
    const lines = ['a0: &a0 [x, x, x, x, x, x, x, x, x, x]'];
    for (let i = 1; i < 8; i++) lines.push(`a${i}: &a${i} [*a${i - 1}, *a${i - 1}, *a${i - 1}, *a${i - 1}, *a${i - 1}, *a${i - 1}, *a${i - 1}, *a${i - 1}, *a${i - 1}, *a${i - 1}]`);
    expect(errCode(() => parseImportDocument(lines.join('\n')))).toMatchObject({ code: 'IMPORT_TOO_LARGE' });
  });
});

describe('locating problems', () => {
  it('maps structural messages to pointers', () => {
    expect(structuralPointer('Dataset[2] "orders".fields[1] "x": missing "name"')).toBe('/semantic_model/0/datasets/2/fields/1');
    expect(structuralPointer('Dataset[0] "orders": missing "source"')).toBe('/semantic_model/0/datasets/0');
    expect(structuralPointer('Relationship[3]: missing "from" dataset name')).toBe('/semantic_model/0/relationships/3');
    expect(structuralPointer('Metric[1] "m": missing "expression"')).toBe('/semantic_model/0/metrics/1');
    expect(structuralPointer('Model definition must have a "name" string')).toBe('/semantic_model/0');
    expect(structuralPointer('Root must have ...')).toBe('');
  });

  it('finds the element a pointer falls in', () => {
    const doc = storedShop();
    expect(elementAtPointer(doc, '/semantic_model/0/datasets/1/fields/2/expression')).toEqual({ kind: 'field', key: 'orders.amount' });
    expect(elementAtPointer(doc, '/semantic_model/0/datasets/1/source')).toEqual({ kind: 'dataset', key: 'orders' });
    expect(elementAtPointer(doc, '/semantic_model/0/relationships/0')).toEqual({ kind: 'relationship', key: 'orders_to_customers' });
    expect(elementAtPointer(doc, '/semantic_model/0/metrics/1/name')).toEqual({ kind: 'metric', key: 'order_count' });
    expect(elementAtPointer(doc, '/semantic_model/0/name')).toBeNull();
    expect(elementAtPointer(doc, '/semantic_model/0/datasets/99')).toBeNull();
  });

  it('checkDocument reports schema and structural errors with pointers and elements', () => {
    const doc = storedShop();
    doc.semantic_model[0].datasets[1].fields[0].unknown_key = true;
    delete doc.semantic_model[0].datasets[0].source;
    const check = checkDocument(doc);
    expect(check.structuralValid).toBe(false);
    expect(check.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'knecta', pointer: '/semantic_model/0/datasets/0', element: { kind: 'dataset', key: 'customers' } }),
        expect.objectContaining({ source: 'ossie', pointer: '/semantic_model/0/datasets/1/fields/0/unknown_key', element: { kind: 'field', key: 'orders.order_id' } }),
      ]),
    );
  });
});

describe('mergeDocuments', () => {
  it('adds and updates by name and never removes', () => {
    const base = storedShop();
    const incoming = {
      version: '0.1.1',
      semantic_model: [
        {
          name: 'shop',
          datasets: [
            { name: 'orders', source: 'db.public.orders', description: 'Updated', fields: [field('amount', { description: 'Changed' }), field('tax')] },
            { name: 'products', source: 'db.public.products', fields: [field('product_id')] },
          ],
          metrics: [{ name: 'order_count', expression: expr('COUNT(*)') }, { name: 'avg_amount', expression: expr('AVG(orders.amount)') }],
        },
      ],
    };
    const merged = mergeDocuments(base, incoming);
    const d = diffDocuments(base, merged);
    expect(d.counts.total.removed).toBe(0);
    expect(d.diff.dataset).toEqual({ added: ['products'], changed: ['orders'], removed: [] });
    // Own properties the import leaves out are kept
    expect(merged.semantic_model[0].datasets.find((x: any) => x.name === 'orders').primary_key).toEqual(['order_id']);
    expect(d.diff.field.added.sort()).toEqual(['orders.tax', 'products.product_id']);
    expect(d.diff.field.changed).toEqual(['orders.amount']);
    expect(d.diff.metric).toEqual({ added: ['avg_amount'], changed: ['order_count'], removed: [] });
    // Fields of a merged dataset that the import does not list stay, in place
    const orders = merged.semantic_model[0].datasets.find((x: any) => x.name === 'orders');
    expect(orders.fields.map((f: any) => f.name)).toEqual(['order_id', 'customer_id', 'amount', 'order_date', 'tax']);
    expect(merged.semantic_model[0].relationships).toHaveLength(1);
  });
});

describe('diffDocuments', () => {
  it('is empty for the same document, whatever the key order', () => {
    const doc = storedShop();
    const reordered = jsYaml.load(jsYaml.dump(doc, { sortKeys: true }));
    const d = diffDocuments(doc, reordered);
    expect(d.documentChanged).toBe(false);
    expect(d.modelChanged).toBe(false);
    expect(d.counts.total).toEqual({ added: 0, changed: 0, removed: 0 });
  });

  it('lists removed elements and model-level changes', () => {
    const doc = storedShop();
    const next = JSON.parse(JSON.stringify(doc));
    next.semantic_model[0].datasets.splice(2, 1);
    next.semantic_model[0].description = 'New';
    const d = diffDocuments(doc, next);
    expect(d.diff.dataset.removed).toEqual(['notes']);
    expect(d.diff.field.removed.sort()).toEqual(['notes.body', 'notes.note_id']);
    expect(d.modelChanged).toBe(true);
    expect(d.counts.total).toEqual({ added: 0, changed: 0, removed: 3 });
  });
});

describe('sources', () => {
  it('parses one, two and three part names with quotes', () => {
    expect(datasetTable({ source: 'db.public.orders' })).toMatchObject({ database: 'db', schema: 'public', table: 'orders' });
    expect(datasetTable({ source: '"My DB"."sales"."order.lines"' })).toMatchObject({ database: 'My DB', schema: 'sales', table: 'order.lines' });
    expect(datasetTable({ source: 'public.orders' }, [{ key: 'shop', connectionId: 'c1', databaseName: 'shop' }])).toMatchObject({ database: 'shop', schema: 'public', table: 'orders' });
    expect(datasetTable({ source: 'orders' })).toBeNull();
    expect(datasetTable({ source: 'a..b' })).toBeNull();
  });

  it('lists dataset sources with pointers', () => {
    expect(datasetSources(storedShop())[1]).toEqual({ dataset: 'orders', source: 'db.public.orders', pointer: '/semantic_model/0/datasets/1/source' });
  });
});
