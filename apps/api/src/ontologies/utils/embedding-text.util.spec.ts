import { datasetEmbeddingText, fieldEmbeddingText, metricEmbeddingText } from './embedding-text.util';

describe('embedding texts', () => {
  it('describes a dataset by name, label, description and synonyms', () => {
    expect(
      datasetEmbeddingText({ name: 'fct_orders', label: 'Orders', description: 'One row per order', synonyms: ['sales', ' purchases '] }),
    ).toBe('fct_orders (Orders): One row per order. Synonyms: sales, purchases.');
    expect(datasetEmbeddingText({ name: 'orders', label: 'orders', description: '' })).toBe('orders.');
  });

  it('describes a field with its dataset label (or name) first', () => {
    expect(
      fieldEmbeddingText({
        datasetName: 'fct_orders',
        datasetLabel: 'Orders',
        name: 'amt',
        label: 'Order amount',
        description: 'Total in USD.',
        synonyms: ['revenue'],
      }),
    ).toBe('Orders . Order amount: Total in USD. Synonyms: revenue.');
    expect(fieldEmbeddingText({ datasetName: 'orders', name: 'id', label: '' })).toBe('orders . id.');
  });

  it('describes a metric by name, description and synonyms', () => {
    expect(metricEmbeddingText({ name: 'aov', description: 'Average order\nvalue', synonyms: ['basket size'] })).toBe(
      'aov: Average order value. Synonyms: basket size.',
    );
    expect(metricEmbeddingText({ name: 'units' })).toBe('units.');
  });
});
