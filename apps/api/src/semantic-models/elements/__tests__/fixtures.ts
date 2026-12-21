/** A small, already-normalised Ossie document for the SMQ.5 element tests. */
export const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });

export const field = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  expression: expr(name),
  label: name,
  ai_context: { synonyms: [], data_type: 'text' },
  ...extra,
});

export function shopModel(): any {
  return {
    semantic_model: [
      {
        name: 'shop',
        description: 'Shop',
        ai_context: { synonyms: [], instructions: '' },
        datasets: [
          {
            name: 'customers',
            source: 'db.public.customers',
            label: 'Customers',
            primary_key: ['customer_id'],
            ai_context: { synonyms: [] },
            fields: [field('customer_id'), field('name'), field('region')],
          },
          {
            name: 'orders',
            source: 'db.public.orders',
            label: 'Orders',
            primary_key: ['order_id'],
            ai_context: { synonyms: [] },
            fields: [field('order_id'), field('customer_id'), field('amount'), field('order_date', { dimension: { is_time: true } })],
          },
          {
            name: 'notes',
            source: 'db.public.notes',
            label: 'Notes',
            ai_context: { synonyms: [] },
            fields: [field('note_id'), field('body')],
          },
        ],
        relationships: [
          {
            name: 'orders_to_customers',
            from: 'orders',
            to: 'customers',
            from_columns: ['customer_id'],
            to_columns: ['customer_id'],
          },
        ],
        metrics: [
          { name: 'total_revenue', expression: expr('SUM(orders.amount)'), description: 'Revenue\nSecond line' },
          { name: 'order_count', expression: expr('COUNT(DISTINCT orders.order_id)') },
          { name: 'customer_count', expression: expr('COUNT(DISTINCT customers.customer_id)') },
        ],
      },
    ],
  };
}
