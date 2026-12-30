/**
 * SMQ.16 (#324): the merge rules of a regeneration (`mergeRegeneration`),
 * pure, on the small shop model of the SMQ.5 element tests.
 */
import { expr, field, shopModel } from '../../elements/__tests__/fixtures';
import { definitionOf, extractElements } from '../../elements/element-document';
import { alignGeneratedNames, fieldColumn, mergeCounts, mergeRegeneration } from '../merge-regeneration';
import type { MergeRow } from '../regeneration-types';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** One needs_review row per element of the document (origin generated). */
function rowsFor(doc: unknown, overrides: Record<string, Partial<MergeRow>> = {}): MergeRow[] {
  return extractElements(doc).map((e, i) => ({
    id: `row-${i}`,
    kind: e.kind,
    key: e.key,
    origin: 'generated',
    reviewStatus: 'needs_review' as const,
    editedByUser: false,
    inModel: true,
    ...(overrides[`${e.kind}:${e.key}`] ?? {}),
  }));
}

/** What a run regenerating `orders` produced: new descriptions, one new field, the join again. */
function generatedOrders(): any {
  return {
    semantic_model: [
      {
        name: 'shop',
        datasets: [
          {
            name: 'orders',
            source: 'db.public.orders',
            label: 'Orders',
            description: 'One row per order (regenerated)',
            primary_key: ['order_id'],
            ai_context: { synonyms: ['purchases'] },
            fields: [
              field('order_id', { description: 'Order id (regenerated)' }),
              field('customer_id'),
              field('amount', { description: 'Order amount (regenerated)' }),
              field('order_date', { dimension: { is_time: true } }),
              field('channel', { description: 'Sales channel' }),
            ],
          },
        ],
        relationships: [
          { name: 'orders_to_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'], ai_context: { notes: 'regenerated' } },
        ],
        metrics: [{ name: 'avg_order', expression: expr('AVG(orders.amount)') }],
      },
    ],
  };
}

const elementsOf = (doc: unknown, dataset?: string) =>
  extractElements(doc)
    .filter((e) => !dataset || e.dataset === dataset || (e.kind === 'relationship' && (e.fragment.from === dataset || e.fragment.to === dataset)))
    .map((e) => ({ id: `${e.kind}:${e.key}`, content: e.content }));

describe('mergeRegeneration (SMQ.16)', () => {
  const scope = { datasets: ['orders'], includeMetrics: false };

  it('changes no element of another dataset', () => {
    const current = shopModel();
    const merge = mergeRegeneration({ current, rows: rowsFor(current), generated: generatedOrders(), scope });
    const before = elementsOf(current).filter((e) => !e.id.includes('orders'));
    const after = elementsOf(merge.document).filter((e) => !e.id.includes('orders'));
    expect(after).toEqual(before);
    // Model metrics are out of scope when metrics were not asked for
    expect(definitionOf(merge.document)!.metrics).toEqual(definitionOf(current)!.metrics);
    expect(merge.owned.every((id) => id.includes('orders'))).toBe(true);
  });

  it('replaces needs_review elements nobody edited and adds new ones as owned', () => {
    const current = shopModel();
    const merge = mergeRegeneration({ current, rows: rowsFor(current), generated: generatedOrders(), scope });
    const orders = definitionOf(merge.document)!.datasets.find((d: any) => d.name === 'orders');
    expect(orders.description).toBe('One row per order (regenerated)');
    expect(orders.fields.find((f: any) => f.name === 'amount').description).toBe('Order amount (regenerated)');
    expect(merge.replaced).toEqual(expect.arrayContaining(['dataset:orders', 'field:orders.order_id', 'field:orders.amount', 'relationship:orders_to_customers']));
    expect(merge.unchanged).toEqual(expect.arrayContaining(['field:orders.customer_id', 'field:orders.order_date']));
    expect(merge.added).toEqual(['field:orders.channel']);
    expect(merge.proposals).toEqual([]);
  });

  it('never overwrites an accepted or edited element: the new version becomes a proposal', () => {
    const current = shopModel();
    definitionOf(current)!.datasets[1].description = 'Written by a person';
    definitionOf(current)!.datasets[1].fields[2].description = 'Accepted wording';
    const rows = rowsFor(current, {
      'dataset:orders': { editedByUser: true },
      'field:orders.amount': { reviewStatus: 'accepted' },
    });
    const merge = mergeRegeneration({ current, rows, generated: generatedOrders(), scope });
    const orders = definitionOf(merge.document)!.datasets.find((d: any) => d.name === 'orders');
    expect(orders.description).toBe('Written by a person');
    expect(orders.fields.find((f: any) => f.name === 'amount').description).toBe('Accepted wording');
    // Its fields are still merged one by one under a kept dataset
    expect(orders.fields.find((f: any) => f.name === 'order_id').description).toBe('Order id (regenerated)');
    expect(merge.keptProtected.sort()).toEqual(['dataset:orders', 'field:orders.amount']);
    const byKey = Object.fromEntries(merge.proposals.map((p) => [`${p.kind}:${p.key}`, p]));
    expect(byKey['dataset:orders'].fragment).toMatchObject({ description: 'One row per order (regenerated)' });
    expect(byKey['dataset:orders'].fragment.fields).toBeUndefined();
    expect(byKey['field:orders.amount']).toMatchObject({ dataset: 'orders', index: 2, fragment: { description: 'Order amount (regenerated)' } });
  });

  it('offers no proposal when the kept element is unchanged', () => {
    const current = shopModel();
    const rows = rowsFor(current, { 'field:orders.customer_id': { reviewStatus: 'accepted' } });
    const merge = mergeRegeneration({ current, rows, generated: generatedOrders(), scope });
    expect(merge.keptProtected).toContain('field:orders.customer_id');
    expect(merge.proposals.find((p) => p.key === 'orders.customer_id')).toBeUndefined();
  });

  it('keeps a rejected element rejected', () => {
    const current = shopModel();
    const rows = [
      ...rowsFor(current),
      { id: 'rej', kind: 'field' as const, key: 'orders.channel', origin: 'generated', reviewStatus: 'rejected' as const, editedByUser: false, inModel: false },
    ];
    const merge = mergeRegeneration({ current, rows, generated: generatedOrders(), scope });
    const orders = definitionOf(merge.document)!.datasets.find((d: any) => d.name === 'orders');
    expect(orders.fields.map((f: any) => f.name)).not.toContain('channel');
    expect(merge.keptRejected).toEqual(['field:orders.channel']);
  });

  it('keeps what the run no longer produces, flagged; a missing column is column_missing; user elements are left alone', () => {
    const current = shopModel();
    const orders = definitionOf(current)!.datasets[1];
    orders.fields.push(field('legacy_flag'), field('note_by_user'));
    const generated = generatedOrders();
    generated.semantic_model[0].relationships = [];
    const rows = rowsFor(current, { 'field:orders.note_by_user': { origin: 'user' } });
    const merge = mergeRegeneration({
      current,
      rows,
      generated,
      scope,
      liveColumns: { 'public.orders': ['order_id', 'customer_id', 'amount', 'order_date', 'channel', 'note_by_user'] },
    });
    const names = definitionOf(merge.document)!.datasets.find((d: any) => d.name === 'orders').fields.map((f: any) => f.name);
    expect(names).toEqual(expect.arrayContaining(['legacy_flag', 'note_by_user']));
    expect(merge.columnMissing).toEqual(['orders.legacy_flag']);
    expect(merge.noLongerGenerated).toEqual(['relationship:orders_to_customers']);
    expect(definitionOf(merge.document)!.relationships.map((r: any) => r.name)).toContain('orders_to_customers');
  });

  it('reports column_missing for a gone column with a space, a hyphen or a leading digit only (#614)', () => {
    const current = shopModel();
    const quoted = { name: 'ship_to', expression: expr('"Ship To"') };
    definitionOf(current)!.datasets[1].fields.push(field('Customer Name'), field('unit-price'), field('2024_total'), quoted);
    const run = (columns: string[]) =>
      mergeRegeneration({
        current,
        rows: rowsFor(current),
        generated: generatedOrders(),
        scope,
        liveColumns: { 'public.orders': ['order_id', 'customer_id', 'amount', 'order_date', 'channel', ...columns] },
      }).columnMissing;
    expect(run(['Customer Name', 'unit-price', '2024_total', 'Ship To'])).toEqual([]);
    expect(run(['unit-price'])).toEqual(['orders.Customer Name', 'orders.2024_total', 'orders.ship_to']);
  });

  it('adds a new table as a new dataset; a clashing name gets the schema prefix', () => {
    const current = shopModel();
    const generated = {
      semantic_model: [
        {
          datasets: [{ name: 'notes', source: 'db.archive.notes', fields: [field('note_id')] }],
          relationships: [{ name: 'notes_to_customers', from: 'notes', to: 'customers', from_columns: ['note_id'], to_columns: ['customer_id'] }],
        },
      ],
    };
    const merge = mergeRegeneration({ current, rows: rowsFor(current), generated, scope: { datasets: [], includeMetrics: false } });
    expect(merge.renamed).toEqual([{ from: 'notes', to: 'archive_notes' }]);
    expect(merge.added).toEqual(['dataset:archive_notes', 'field:archive_notes.note_id', 'relationship:notes_to_customers']);
    const rel = definitionOf(merge.document)!.relationships.find((r: any) => r.name === 'notes_to_customers');
    expect(rel.from).toBe('archive_notes');
    // The existing notes dataset is untouched
    expect(definitionOf(merge.document)!.datasets.find((d: any) => d.name === 'notes')).toEqual(definitionOf(current)!.datasets[2]);
  });

  it('maps a generated dataset onto the model dataset of the same table, and the same join onto its existing name', () => {
    const current = shopModel();
    const generated = generatedOrders();
    generated.semantic_model[0].datasets[0].name = 'order';
    generated.semantic_model[0].relationships = [
      { name: 'order_customer', from: 'order', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] },
    ];
    const merge = mergeRegeneration({ current, rows: rowsFor(current), generated, scope });
    expect(merge.renamed).toEqual([{ from: 'order', to: 'orders' }]);
    expect(definitionOf(merge.document)!.relationships.map((r: any) => r.name)).toEqual(['orders_to_customers']);
    expect(merge.owned).toContain('relationship:orders_to_customers');
  });

  it('merges metrics over a dataset in scope only when asked', () => {
    const current = shopModel();
    const generated = generatedOrders();
    generated.semantic_model[0].metrics.push({ name: 'customer_count', expression: expr('COUNT(*)') }); // not over orders
    const rows = rowsFor(current, { 'metric:total_revenue': { reviewStatus: 'accepted' } });
    const merge = mergeRegeneration({ current, rows, generated, scope: { datasets: ['orders'], includeMetrics: true } });
    const metrics = definitionOf(merge.document)!.metrics.map((m: any) => m.name);
    expect(merge.added).toContain('metric:avg_order');
    expect(metrics).toContain('avg_order');
    // Not produced again: kept and flagged; total_revenue is accepted and stays, order_count was not accepted
    expect(merge.noLongerGenerated).toEqual(expect.arrayContaining(['metric:total_revenue', 'metric:order_count']));
    expect(merge.noLongerGenerated).not.toContain('metric:customer_count');
    expect(definitionOf(merge.document)!.metrics.find((m: any) => m.name === 'customer_count')).toEqual(definitionOf(current)!.metrics[2]);
  });

  it('leaves a dataset the run produced nothing for unchanged', () => {
    const current = shopModel();
    const merge = mergeRegeneration({ current, rows: rowsFor(current), generated: { semantic_model: [{ datasets: [] }] }, scope });
    expect(merge.notRegenerated).toEqual(['orders']);
    expect(merge.document).toEqual(current);
    expect(mergeCounts(merge)).toMatchObject({ replaced: 0, added: 0, notRegenerated: 1 });
  });

  it('compares stored (normalized) and generated (inline) values on content', () => {
    const current = shopModel();
    const orders = definitionOf(current)!.datasets[1];
    // The stored shape since SMQ.4: data_type in the Knecta extension
    orders.fields[1] = {
      name: 'customer_id',
      expression: expr('customer_id'),
      label: 'customer_id',
      ai_context: { synonyms: [] },
      custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { data_type: 'text' } }) }],
    };
    const merge = mergeRegeneration({ current: clone(current), rows: rowsFor(current), generated: generatedOrders(), scope });
    expect(merge.unchanged).toContain('field:orders.customer_id');
  });
});

describe('alignGeneratedNames and fieldColumn', () => {
  it('leaves names alone when nothing clashes', () => {
    const out = alignGeneratedNames(shopModel(), { semantic_model: [{ datasets: [{ name: 'payments', source: 'db.public.payments' }] }] });
    expect(out.renamed).toEqual([]);
  });

  it('reads the column of a plain field and none of a computed one', () => {
    expect(fieldColumn(field('Amount'))).toBe('amount');
    expect(fieldColumn({ name: 'x', expression: expr('"Order Id"') })).toBe('order id');
    expect(fieldColumn({ name: 'total', expression: expr('price * qty') })).toBeNull();
    expect(fieldColumn({ name: 'bare' })).toBe('bare');
  });

  it.each(['Customer Name', 'unit-price', '2024_total'])('reads the column %s raw and in every quoting (#614)', (name) => {
    for (const expression of [name, `"${name}"`, `\`${name}\``, `[${name}]`]) {
      expect(fieldColumn({ name, expression: expr(expression) })).toBe(name.toLowerCase());
    }
    expect(fieldColumn({ name: 'renamed', expression: expr(`"${name}"`) })).toBe(name.toLowerCase());
  });
});

describe('a number format a run proposes (NF.6)', () => {
  const withFormat = (format: unknown) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { number_format: format } }) }];

  it('neither replaces a stated format nor offers a version because of it', () => {
    const current = shopModel();
    const amount = () => definitionOf(current)!.datasets.find((d: any) => d.name === 'orders').fields.find((f: any) => f.name === 'amount');
    amount().custom_extensions = withFormat({ kind: 'amount', currency: 'EUR' });
    const generated = generatedOrders();
    const theirs = generated.semantic_model[0].datasets[0].fields;
    // The same field as stored, with another format
    theirs[theirs.findIndex((f: any) => f.name === 'amount')] = { ...clone(amount()), custom_extensions: withFormat({ kind: 'amount', currency: 'USD' }) };

    const rows = rowsFor(current, { 'field:orders.amount': { reviewStatus: 'accepted' } });
    const merge = mergeRegeneration({ current, rows, generated, scope: { datasets: ['orders'], includeMetrics: false } });

    expect(merge.proposals.map((p) => p.key)).not.toContain('orders.amount');
    const after = definitionOf(merge.document)!.datasets.find((d: any) => d.name === 'orders').fields.find((f: any) => f.name === 'amount');
    expect(after.custom_extensions).toEqual(withFormat({ kind: 'amount', currency: 'EUR' }));
  });
});
