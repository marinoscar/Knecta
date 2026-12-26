/** Sample models for the change history tests: a document, its element rows and context, as the database would give them. */
import { randomUUID } from 'crypto';
import { attachKnectaValues } from '../../semantic-models/agent/osi/knecta-extensions';
import { extractElements, stableJson } from '../../semantic-models/elements/element-document';
import type { HistoryState } from '../change-types';
import { createLineageOf } from '../lineage';
import { documentFromState, modelEntriesOf, modelStateOf, type ModelContextPart, type ModelElementRow } from '../model-state';

export const expr = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression }] });
export const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export const field = (name: string, extra: Record<string, unknown> = {}) =>
  attachKnectaValues({ name, expression: expr(name), description: `The ${name}`, ...extra }, { data_type: 'text' });

/** Query dataset, domains, a dataset metric, extensions of other vendors, a second model and unknown root keys. */
export function salesDocument(): any {
  const dataset = (name: string, values: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    attachKnectaValues({ name, source: `ventas.public.${name}`, primary_key: ['id'], ai_context: { synonyms: [`${name} list`] }, ...extra }, values);
  return {
    version: '0.1.1',
    'x-owner': { team: 'Ventas', contact: null },
    semantic_model: [
      attachKnectaValues(
        {
          name: 'sales',
          description: 'Sales of the shop',
          ai_context: null,
          custom_extensions: [{ vendor_name: 'DBT', data: '{"project":"ventas"}' }],
          datasets: [
            {
              ...dataset('customers', { label: 'Customers', domain: 'People', domain_reason: 'Who buys' }),
              fields: [field('id'), field('name', { ai_context: { synonyms: ['client'], instructions: '' } }), field('region')],
            },
            {
              ...dataset('orders', { domain: 'Sales' }, { unique_keys: [['id', 'line']] }),
              fields: [field('id'), field('customer_id'), field('amount', { dimension: { is_time: false } })],
              metrics: [{ name: 'average_order', expression: expr('AVG(orders.amount)') }],
            },
            {
              ...dataset(
                'monthly_sales',
                { source_kind: 'query', source_keys: ['shop'] },
                { source: 'SELECT id, sum(amount) AS total\nFROM public.orders GROUP BY id' },
              ),
              fields: [field('id'), field('total')],
              metrics: [],
            },
            { ...dataset('notes', {}), fields: [] },
          ],
          relationships: [
            { name: 'orders_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'], ai_context: 'Every order has one' },
          ],
          metrics: [
            { name: 'net_revenue', expression: expr('SUM(orders.amount)'), description: 'Line one\nLine two' },
            { name: 'customers_count', expression: expr('COUNT(customers.id)') },
          ],
        },
        { domains: [{ name: 'Sales', description: '', origin: 'ai', status: 'accepted' }, { name: 'People', description: 'Persons', origin: 'user', status: 'edited' }] },
      ),
      { name: 'other', datasets: [{ name: 'untouched' }] },
    ],
  };
}

export const row = (kind: string, key: string, extra: Partial<ModelElementRow> = {}): ModelElementRow => ({
  id: randomUUID(),
  kind,
  key,
  origin: 'generated',
  reviewStatus: 'needs_review',
  checkStatus: 'not_checked',
  reasonCode: null,
  inModel: true,
  editedByUser: false,
  proposal: null,
  evidence: {},
  decidedByUserId: null,
  decidedAt: null,
  ...extra,
});

/** One row for each element, as `ensureRows` creates them. */
export const rowsFor = (document: unknown): ModelElementRow[] => {
  const seen = new Set<string>();
  return extractElements(document).flatMap((e) => (seen.has(`${e.kind}:${e.key}`) ? [] : (seen.add(`${e.kind}:${e.key}`), [row(e.kind, e.key)])));
};

export const rejectedRow = (kind: string, key: string, fragment: Record<string, unknown>, dataset?: string) =>
  row(kind, key, { reviewStatus: 'rejected', inModel: false, proposal: { kind, key, index: 1, fragment, ...(dataset ? { dataset } : {}) } });

export interface Stored {
  document: any;
  rows: ModelElementRow[];
  parts: ModelContextPart[];
}

/** Reads a state as a recorder does: copies from the database, lineages of the state before. */
export function read({ document, rows, parts }: Stored, previous: HistoryState | null = null, removed?: ReadonlyMap<string, string>): HistoryState {
  const [d, r, p] = [copy(document), copy(rows), copy(parts)];
  return modelStateOf(d, r, p, createLineageOf({ previous, entries: modelEntriesOf(d, r, p), removed }));
}

export const roundTrip = (document: unknown, rows: ModelElementRow[] = rowsFor(document)) => {
  const back = documentFromState(read({ document, rows, parts: [] }));
  return { expected: stableJson(document), actual: stableJson(back), back };
};

export const itemByKey = (state: HistoryState, kind: string, key: string) => {
  const found = [...state.items].filter(([, i]) => i.kind === kind && i.key === key);
  expect(found).toHaveLength(1);
  return { lineageId: found[0][0], ...found[0][1] };
};
