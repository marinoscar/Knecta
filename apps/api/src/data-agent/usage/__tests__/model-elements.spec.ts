import { modelElementNames } from '../model-elements';

const expression = { dialects: [{ dialect: 'ANSI_SQL', expression: 'x' }] };
const model = {
  semantic_model: [{
    name: 'shop',
    datasets: [
      { name: 'orders', source: 'db.shop.orders', fields: [{ name: 'id', expression }, { name: 'status', expression }] },
      { name: 'customers', source: 'db.shop.customers', fields: [{ name: 'id', expression }] },
    ],
    relationships: [{ name: 'order_customer', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] }],
    metrics: [{ name: 'revenue', expression }],
  }],
};

describe('modelElementNames', () => {
  it('names elements as usage records do', () => {
    expect(modelElementNames(model, 'dataset')).toEqual(['orders', 'customers']);
    expect(modelElementNames(model, 'field')).toEqual(['orders.id', 'orders.status', 'customers.id']);
    expect(modelElementNames(model, 'metric')).toEqual(['revenue']);
    expect(modelElementNames(model, 'relationship')).toEqual(['order_customer']);
  });

  it.each([null, undefined, {}, { semantic_model: [] }, 'text'])('is null for %j', (broken) => {
    expect(modelElementNames(broken, 'metric')).toBeNull();
  });
});
