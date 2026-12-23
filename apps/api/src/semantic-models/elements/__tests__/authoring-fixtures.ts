/** #620: the shop model with the data types the metric checks need, stored as every model is since SMQ.4. */
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { setKnectaValues } from '../../agent/osi/knecta-extensions';
import { validateAndFixModel } from '../../agent/validation/structural-validator';
import { expr, shopModel } from './fixtures';

export const typed = (name: string, dataType = 'integer', expression = name, extra: Record<string, unknown> = {}) => {
  const f: any = { name, expression: expr(expression), ...extra };
  setKnectaValues(f, { data_type: dataType });
  return f;
};

/**
 * `customers`, `orders`, `notes`; `orders_to_customers`; three metrics, one of
 * which (`avg_order`) is not a plain aggregate.
 */
export function authoringDocument(): any {
  const raw = shopModel();
  const [, orders] = raw.semantic_model[0].datasets;
  const types: Record<string, string> = { order_id: 'integer', customer_id: 'text', amount: 'numeric', order_date: 'date' };
  orders.fields = orders.fields.map((f: any) => ({ ...f, ai_context: { synonyms: [], data_type: types[f.name] } }));
  raw.semantic_model[0].metrics.push({ name: 'avg_order', expression: expr('SUM(orders.amount) / COUNT(DISTINCT orders.order_id)') });
  validateAndFixModel(raw);
  const checked = checkOssieDocument(raw);
  if (!checked.schema.valid) throw new Error('fixture is not valid');
  return checked.document;
}

export const returnsDataset = (extra: Record<string, unknown> = {}): any => ({
  name: 'returns',
  source: 'db.public.returns',
  primary_key: ['return_id'],
  fields: [typed('return_id'), typed('order_id'), typed('reason', 'text')],
  ...extra,
});

export const returnsToOrders = (name = 'returns_to_orders', extra: Record<string, unknown> = {}): any => ({
  name,
  from: 'returns',
  to: 'orders',
  from_columns: ['order_id'],
  to_columns: ['order_id'],
  ...extra,
});
