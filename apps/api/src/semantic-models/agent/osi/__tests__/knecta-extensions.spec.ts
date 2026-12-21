import {
  KNECTA_EXTENSION_VENDOR,
  datasetLabel,
  inlineKnectaDocument,
  knectaValue,
  moveKnectaDataToExtensions,
  readKnectaExtension,
  withKnectaInline,
} from '../knecta-extensions';
import { checkOssieDocument, prepareOssieDocument } from '../ossie-document';
import { hashSemanticModel } from '../../../utils/semantic-model-hash';
import { diffSemanticModels } from '../../../../benchmarks/suites/suite-changes';
import { buildOsiModel } from '../../../../benchmarks/packs/knecta-fixture/osi-model';

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });

/** A model as the generator wrote it before SMQ.4: Knecta values in ai_context. */
const legacyModel = (): Record<string, any> => ({
  semantic_model: [
    {
      name: 'Sales',
      ai_context: { synonyms: [], instructions: 'Sales model' },
      datasets: [
        {
          name: 'orders',
          source: 'db.public.orders',
          label: 'Customer Orders',
          primary_key: ['id'],
          ai_context: { synonyms: ['purchases'] },
          fields: [
            {
              name: 'id',
              expression: expr('id'),
              label: 'ID',
              ai_context: { synonyms: [], data_type: 'integer', is_primary_key: true },
            },
            {
              name: 'status',
              expression: expr('status'),
              ai_context: { synonyms: ['state'], data_type: 'character varying', is_primary_key: false, sample_data: ['open', 'closed'] },
            },
            { name: 'note', expression: expr('note'), ai_context: 'free text' },
          ],
        },
        {
          name: 'customers',
          source: 'db.public.customers',
          fields: [{ name: 'id', expression: expr('id'), ai_context: { data_type: 'integer', is_primary_key: true } }],
        },
      ],
      relationships: [
        {
          name: 'orders_to_customers',
          from: 'orders',
          to: 'customers',
          from_columns: ['customer_id'],
          to_columns: ['id'],
          ai_context: {
            notes: 'Every order has one customer.',
            source: 'database_constraint',
            confidence: 'high',
            overlap_ratio: 1,
            column_types: { to_columns: { id: { data_type: 'integer' } } },
          },
        },
      ],
      metrics: [{ name: 'order_count', expression: expr('COUNT(*)'), ai_context: { synonyms: [] } }],
    },
  ],
});

describe('Knecta extension values (SMQ.4)', () => {
  it('moves every Knecta value out of ai_context into one COMMON extension per element', () => {
    const doc = legacyModel();
    const summary = moveKnectaDataToExtensions(doc);
    // orders label, orders.id, orders.status, customers.id, the relationship
    expect(summary).toEqual({ elements: 5, values: 1 + 2 + 3 + 2 + 4 });

    const orders = doc.semantic_model[0].datasets[0];
    expect(orders.label).toBeUndefined();
    expect(orders.custom_extensions).toEqual([
      { vendor_name: KNECTA_EXTENSION_VENDOR, data: JSON.stringify({ knecta: { label: 'Customer Orders' } }) },
    ]);
    const status = orders.fields[1];
    expect(status.ai_context).toEqual({ synonyms: ['state'] });
    expect(readKnectaExtension(status)).toEqual({
      data_type: 'character varying',
      is_primary_key: false,
      sample_data: ['open', 'closed'],
    });
    expect(orders.fields[2]).not.toHaveProperty('custom_extensions');
    const rel = doc.semantic_model[0].relationships[0];
    expect(rel.ai_context).toEqual({ notes: 'Every order has one customer.' });
    expect(readKnectaExtension(rel)).toMatchObject({ source: 'database_constraint', confidence: 'high', overlap_ratio: 1 });
  });

  it('is idempotent and keeps other vendors\' extensions', () => {
    const doc = legacyModel();
    doc.semantic_model[0].datasets[1].fields[0].custom_extensions = [{ vendor_name: 'DBT', data: '{"x":1}' }];
    moveKnectaDataToExtensions(doc);
    const once = JSON.stringify(doc);
    expect(moveKnectaDataToExtensions(doc)).toEqual({ elements: 0, values: 0 });
    expect(JSON.stringify(doc)).toBe(once);
    expect(doc.semantic_model[0].datasets[1].fields[0].custom_extensions[0]).toEqual({ vendor_name: 'DBT', data: '{"x":1}' });
  });

  it('reads a value from either place, extension first', () => {
    const legacy = legacyModel().semantic_model[0].datasets[0];
    const moved = legacyModel();
    moveKnectaDataToExtensions(moved);
    const now = moved.semantic_model[0].datasets[0];
    for (const ds of [legacy, now]) {
      expect(datasetLabel(ds)).toBe('Customer Orders');
      expect(knectaValue(ds.fields[0], 'data_type')).toBe('integer');
      expect(knectaValue(ds.fields[0], 'is_primary_key')).toBe(true);
      expect(knectaValue(ds.fields[1], 'sample_data')).toEqual(['open', 'closed']);
      expect(knectaValue(ds.fields[2], 'data_type')).toBeUndefined();
    }
    const both = { ai_context: { data_type: 'old' }, custom_extensions: [{ vendor_name: 'COMMON', data: '{"knecta":{"data_type":"new"}}' }] };
    expect(knectaValue(both, 'data_type')).toBe('new');
    // Malformed or foreign extensions are ignored
    expect(knectaValue({ custom_extensions: [{ vendor_name: 'COMMON', data: 'not json' }, { vendor_name: 'DBT', data: '{"knecta":{"data_type":"x"}}' }] }, 'data_type')).toBeUndefined();
  });

  it('withKnectaInline gives back the pre-SMQ.4 element', () => {
    const legacy = legacyModel();
    const moved = legacyModel();
    moveKnectaDataToExtensions(moved);
    expect(withKnectaInline(moved.semantic_model[0].datasets[0], 'dataset')).toEqual(legacy.semantic_model[0].datasets[0]);
    expect(withKnectaInline(moved.semantic_model[0].relationships[0], 'relationship')).toEqual(legacy.semantic_model[0].relationships[0]);
    // Unchanged elements come back as the same object
    const plain = legacy.semantic_model[0].datasets[1];
    expect(withKnectaInline(plain, 'dataset')).toBe(plain);
  });

  it('prepareOssieDocument adds the version, moves the values and never mutates its input', () => {
    const input = legacyModel();
    const before = JSON.stringify(input);
    const { document, normalization } = prepareOssieDocument(input);
    expect(JSON.stringify(input)).toBe(before);
    expect(Object.keys(document as object)[0]).toBe('version');
    expect(normalization.versionAdded).toBe(true);
    expect(normalization.knectaValuesMoved.values).toBe(12);
    expect(checkOssieDocument(input).schema.valid).toBe(true);
  });

  it('a pre-SMQ.4 model and its normalized copy hash the same and show no suite change', () => {
    const legacy = legacyModel();
    const { document } = prepareOssieDocument(legacy);
    expect(hashSemanticModel(document)).toBe(hashSemanticModel(legacy));
    expect(inlineKnectaDocument(document)).toEqual(legacy);

    const gold = buildOsiModel();
    const stored = prepareOssieDocument(gold).document;
    expect(hashSemanticModel(stored)).toBe(hashSemanticModel(gold));
    expect(diffSemanticModels(gold, stored)).toEqual([]);
  });

  it('a real change still changes the hash', () => {
    const { document } = prepareOssieDocument(legacyModel());
    const changed = JSON.parse(JSON.stringify(document));
    changed.semantic_model[0].datasets[0].fields[0].custom_extensions[0].data = JSON.stringify({ knecta: { data_type: 'bigint', is_primary_key: true } });
    expect(hashSemanticModel(changed)).not.toBe(hashSemanticModel(document));
  });
});
