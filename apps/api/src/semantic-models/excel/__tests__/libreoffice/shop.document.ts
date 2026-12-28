/** The model behind the files of `people-files.spec.ts`, and the input of its export. */
import { elementId, extractElements } from '../../../elements/element-document';
import { modelWorkbook, type SourceInfo } from '../../model-workbook';

export const SOURCES: SourceInfo[] = [{ key: 'shop', connectionId: 'connection-shop', databaseName: 'shop' }];

const field = (name: string, description: string) => ({
  name,
  description,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
});

export const document = () => ({
  version: '0.1.1',
  semantic_model: [
    {
      name: 'shop',
      datasets: [
        {
          name: 'orders',
          source: 'shop.public.orders',
          description: 'One row per order.',
          primary_key: ['id'],
          fields: [field('id', 'The order.'), field('customer_id', 'Who bought.'), field('total', 'Amount.')],
        },
        {
          name: 'customers',
          source: 'shop.public.customers',
          primary_key: ['id'],
          fields: [field('id', 'The customer.'), field('name', 'Their name.')],
        },
      ],
      relationships: [{ name: 'orders_to_customers', from: 'orders', from_columns: ['customer_id'], to: 'customers', to_columns: ['id'] }],
      metrics: [{ name: 'revenue', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(orders.total)' }] } }],
    },
  ],
});

export const ids = () => new Map(extractElements(document()).map((e, at) => [elementId(e.kind, e.key), `id-${at}`]));

export const exportInput = () =>
  modelWorkbook({
    modelId: 'model-1',
    modelName: 'Shop',
    description: null,
    version: 1,
    exportedAt: new Date('2026-12-28T10:00:00.000Z'),
    document: document(),
    ids: ids(),
    sources: SOURCES,
  });
