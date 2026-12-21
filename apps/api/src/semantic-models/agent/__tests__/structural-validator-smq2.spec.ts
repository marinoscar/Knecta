/**
 * SMQ.2 (#310): fatal structural checks. Each check fails a model the agent
 * would otherwise have saved as ready.
 */
import { validateAndFixModel } from '../validation/structural-validator';

const field = (name: string) => ({
  name,
  label: name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
  ai_context: { synonyms: [], data_type: 'integer' },
});

function model(): any {
  return {
    semantic_model: [{
      name: 'Shop',
      ai_context: { synonyms: [], instructions: '' },
      datasets: [
        { name: 'customers', label: 'Customers', source: 'db.public.customers', primary_key: ['id'], fields: [field('id'), field('name')], ai_context: { synonyms: [] } },
        { name: 'orders', label: 'Orders', source: 'db.public.orders', primary_key: ['id'], fields: [field('id'), field('customer_id')], ai_context: { synonyms: [] } },
      ],
      relationships: [
        { name: 'orders_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] },
      ],
      metrics: [
        { name: 'order_count', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'COUNT(*)' }] } },
      ],
    }],
  };
}

const def = (m: any) => m.semantic_model[0];

describe('structural validator: SMQ.2 fatal checks', () => {
  it('accepts the base model', () => {
    const result = validateAndFixModel(model());
    expect(result.fatalIssues).toEqual([]);
    expect(result.isValid).toBe(true);
  });

  it('fails a relationship whose "from" names no dataset', () => {
    const m = model();
    def(m).relationships[0].from = 'invoices';
    const result = validateAndFixModel(m);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues).toEqual([expect.stringContaining('"from" references non-existent dataset "invoices"')]);
  });

  it('fails a relationship whose "to" names no dataset', () => {
    const m = model();
    def(m).relationships[0].to = 'clients';
    const result = validateAndFixModel(m);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues).toEqual([expect.stringContaining('"to" references non-existent dataset "clients"')]);
  });

  it('fails "from_columns" that name no field of the from dataset', () => {
    const m = model();
    def(m).relationships[0].from_columns = ['client_id'];
    const result = validateAndFixModel(m);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues).toEqual([expect.stringContaining('"from_columns" of "orders": column "client_id" names no field')]);
  });

  it('fails "to_columns" that name no field of the to dataset', () => {
    const m = model();
    def(m).relationships[0].to_columns = ['customer_id'];
    const result = validateAndFixModel(m);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues).toEqual([expect.stringContaining('"to_columns" of "customers": column "customer_id" names no field')]);
  });

  it('fixes a column that differs from a field only in letter case', () => {
    const m = model();
    def(m).relationships[0].from_columns = ['Customer_ID'];
    const result = validateAndFixModel(m);
    expect(result.isValid).toBe(true);
    expect(def(m).relationships[0].from_columns).toEqual(['customer_id']);
    expect(result.fixedIssues.some((f) => f.includes('"Customer_ID" renamed to field "customer_id"'))).toBe(true);
  });

  it('fails an arity mismatch between "from_columns" and "to_columns"', () => {
    const m = model();
    def(m).relationships[0].from_columns = ['customer_id', 'id'];
    const result = validateAndFixModel(m);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues.some((f) => f.includes('must have equal length'))).toBe(true);
  });

  it('fails duplicate dataset names', () => {
    const m = model();
    def(m).datasets[1].name = 'customers';
    def(m).relationships = [];
    const result = validateAndFixModel(m);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues).toEqual([expect.stringContaining('duplicate dataset name "customers"')]);
  });

  it('fails duplicate field names within a dataset', () => {
    const m = model();
    def(m).datasets[0].fields.push(field('name'));
    const result = validateAndFixModel(m);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues).toEqual([expect.stringContaining('duplicate field name "name" in dataset "customers"')]);
  });

  it('allows the same field name in two datasets', () => {
    const result = validateAndFixModel(model()); // both datasets have "id"
    expect(result.isValid).toBe(true);
  });

  it('fails duplicate relationship names', () => {
    const m = model();
    def(m).relationships.push({ ...def(m).relationships[0] });
    const result = validateAndFixModel(m);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues).toEqual([expect.stringContaining('duplicate relationship name "orders_customers"')]);
  });

  it('fails duplicate metric names', () => {
    const m = model();
    def(m).metrics.push({ ...def(m).metrics[0] });
    const result = validateAndFixModel(m);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues).toEqual([expect.stringContaining('duplicate metric name "order_count"')]);
  });

  it('fails a primary key that names no field', () => {
    const m = model();
    def(m).datasets[0].primary_key = ['customer_key'];
    const result = validateAndFixModel(m);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues).toEqual([expect.stringContaining('"primary_key": column "customer_key" names no field')]);
  });

  it('fails a primary key that is not an array of names', () => {
    const m = model();
    def(m).datasets[0].primary_key = 'id';
    const result = validateAndFixModel(m);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues).toEqual([expect.stringContaining('"primary_key" must be an array of field names')]);
  });
});
