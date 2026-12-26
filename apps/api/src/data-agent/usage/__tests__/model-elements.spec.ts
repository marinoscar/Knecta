import { modelElements } from '../model-elements';

const ansi = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression }] });
const model = {
  semantic_model: [{
    name: 'shop',
    datasets: [
      { name: 'orders', source: 'db.shop.orders', fields: [{ name: 'id', expression: ansi('id') }, { name: 'status', expression: ansi('order_status') }] },
      { name: 'customers', source: 'db.shop.customers', fields: [{ name: 'id', expression: ansi('id') }] },
    ],
    relationships: [{ name: 'order_customer', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] }],
    metrics: [{ name: 'revenue', expression: ansi('SUM(orders.total)') }],
  }],
};

describe('modelElements', () => {
  it('names elements as usage records do', () => {
    expect(modelElements(model, 'dataset')).toEqual({ names: ['orders', 'customers'], untracked: 0 });
    expect(modelElements(model, 'field')).toEqual({ names: ['orders.id', 'orders.status', 'customers.id'], untracked: 0 });
    expect(modelElements(model, 'metric')).toEqual({ names: ['revenue'], untracked: 0 });
    expect(modelElements(model, 'relationship')).toEqual({ names: ['order_customer'], untracked: 0 });
  });

  it('counts the fields no record can name apart: calculated ones, and a second field on one column', () => {
    const fields = [
      { name: 'status_code', expression: ansi('status') },
      { name: 'status', expression: ansi('status') },
      { name: 'margin', expression: ansi('price - cost') },
      { name: 'price' },
    ];
    const orders = { semantic_model: [{ name: 'shop', datasets: [{ name: 'orders', source: 'db.shop.orders', fields }] }] };
    expect(modelElements(orders, 'field')).toEqual({ names: ['orders.status', 'orders.price'], untracked: 2 });
    expect(modelElements(orders, 'dataset')).toMatchObject({ untracked: 0 });
  });

  it.each([null, undefined, {}, { semantic_model: [] }, 'text'])('is null for %j', (broken) => {
    expect(modelElements(broken, 'metric')).toBeNull();
  });
});
