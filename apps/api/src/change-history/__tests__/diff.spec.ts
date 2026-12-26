import { attachKnectaValues, moveKnectaDataToExtensions } from '../../semantic-models/agent/osi/knecta-extensions';
import { writeDomains } from '../../semantic-models/domains/domain-document';
import { shopModel } from '../../semantic-models/elements/__tests__/fixtures';
import type { ChangeItemData, HistoryState } from '../change-types';
import { diffStates, isAffectedOnly } from '../diff';
import { applyChangeSet, stateHash } from '../rebuild';
import { copy, expr, field, itemByKey, read, row, rowsFor, salesDocument, type Stored } from './fixtures';

const def = (s: Stored) => s.document.semantic_model[0];
const dataset = (s: Stored, name: string) => def(s).datasets.find((d: any) => d.name === name);
const metric = (s: Stored, name: string) => def(s).metrics.find((m: any) => m.name === name);
const rowOf = (s: Stored, kind: string, key: string) => s.rows.find((r) => r.kind === kind && r.key === key)!;
const short = (items: ChangeItemData[]) =>
  items.map((i) => `${i.change} ${i.kind} ${i.previousKey ? `${i.previousKey} > ` : ''}${i.key} [${i.fields.join(',')}]`).sort();

/** One write: the diff, checked to rebuild the state after. */
function change(edit: (s: Stored) => void, document: any = salesDocument()) {
  const stored: Stored = { document, rows: rowsFor(document), parts: [{ id: null, kind: 'text', title: 'Notes', text: 'one' }] };
  const before = read(stored);
  edit(stored);
  const after = read(stored, before);
  const diff = diffStates(before, after);
  const rebuilt = applyChangeSet(before, diff.items, diff.order);
  return { before, after, diff, exact: stateHash(rebuilt) === stateHash(after) };
}

function renameDataset(s: Stored, from: string, to: string) {
  dataset(s, from).name = to;
  for (const r of s.rows) {
    if (r.kind === 'dataset' && r.key === from) r.key = to;
    for (const mark of ['.', '::']) if (r.key.startsWith(from + mark)) r.key = to + r.key.slice(from.length);
  }
}

describe('what changed between two states', () => {
  it('nothing', () => {
    const { diff, exact, before, after } = change(() => undefined);
    expect(diff).toEqual({ items: [], order: null, summary: { counts: {}, labels: [] } });
    expect(exact).toBe(true);
    expect(stateHash(after)).toBe(stateHash(before));
  });

  it('a renamed dataset is one item, with one for each field and metric whose key changed; its domain follows', () => {
    const { diff, exact, before, after } = change((s) => {
      renameDataset(s, 'orders', 'sales_orders');
      def(s).relationships[0].from = 'sales_orders';
    });
    expect(short(diff.items)).toEqual(
      [
        'changed dataset orders > sales_orders [name]',
        'changed field orders.amount > sales_orders.amount []',
        'changed field orders.customer_id > sales_orders.customer_id []',
        'changed field orders.id > sales_orders.id []',
        'changed metric orders::average_order > sales_orders::average_order []',
        'changed relationship orders_customers [from_columns]',
      ].sort(),
    );
    expect(diff.order).toBeNull();
    expect(exact).toBe(true);
    expect(itemByKey(after, 'dataset', 'sales_orders').lineageId).toBe(itemByKey(before, 'dataset', 'orders').lineageId);
    expect(itemByKey(after, 'domains', 'domains').side.fragment).toMatchObject({ assignments: [{ dataset: 'customers' }, { dataset: 'sales_orders', domain: 'Sales' }] });
    expect(diff.summary).toEqual({
      counts: {
        dataset: { added: 0, changed: 1, removed: 0, affected: 0 },
        field: { added: 0, changed: 3, removed: 0, affected: 0 },
        metric: { added: 0, changed: 1, removed: 0, affected: 0 },
        relationship: { added: 0, changed: 1, removed: 0, affected: 0 },
      },
      labels: [
        { kind: 'dataset', key: 'sales_orders', fields: ['name'] },
        { kind: 'relationship', key: 'orders_customers', fields: ['from_columns'] },
        { kind: 'metric', key: 'sales_orders::average_order', fields: [] },
      ],
    });
  });

  it('two datasets that swap their names keep their own history', () => {
    const { diff, exact } = change((s) => {
      renameDataset(s, 'orders', 'tmp');
      renameDataset(s, 'customers', 'orders');
      renameDataset(s, 'tmp', 'customers');
      dataset(s, 'orders').source = 'ventas.public.customers';
    });
    expect(short(diff.items)).toContain('changed dataset orders > customers [name]');
    expect(short(diff.items)).toContain('changed dataset customers > orders [name]');
    // Their domains went along
    expect(diff.items.some((i) => i.kind === 'domains' || i.change !== 'changed')).toBe(false);
    expect(exact).toBe(true);
  });

  it('position alone is no change of an element', () => {
    const { diff, exact, before, after } = change((s) => {
      def(s).datasets.reverse();
      def(s).metrics.reverse();
      dataset(s, 'customers').fields.reverse();
    });
    expect(diff.items).toEqual([]);
    const customers = itemByKey(before, 'dataset', 'customers').lineageId;
    expect(Object.keys(diff.order!).sort()).toEqual(['datasets', `fields:${customers}`, 'metrics'].sort());
    expect(diff.order!.metrics).toEqual([...before.order.metrics].reverse());
    expect(exact).toBe(true);
    expect(stateHash(after)).not.toBe(stateHash(before));
  });

  it('names what differs in an element', () => {
    const { diff, exact } = change((s) => {
      Object.assign(metric(s, 'net_revenue'), { expression: expr('SUM(orders.amount) - 1'), description: 'New', ai_context: { synonyms: ['revenue'] } });
      Object.assign(metric(s, 'customers_count'), { ai_context: { instructions: 'Active ones' } });
      Object.assign(dataset(s, 'customers'), { source: 'ventas.v2.customers', primary_key: ['id', 'region'], unique_keys: [['id']] });
      def(s).datasets[2] = attachKnectaValues(def(s).datasets[2], { source_keys: ['shop', 'erp'], label: 'Monthly' });
      dataset(s, 'orders').fields[2].dimension = { is_time: true };
      Object.assign(def(s).relationships[0], { ai_context: 'Changed note', to_columns: ['id2'] });
      def(s).description = 'All sales';
      s.document['x-owner'].team = 'Finanzas';
      s.parts[0].text = 'two';
    });
    expect(short(diff.items)).toEqual(
      [
        'changed metric net_revenue [expression,description,synonyms]',
        'changed metric customers_count [other]',
        'changed dataset customers [source,primary_key,unique_keys]',
        'changed dataset monthly_sales [source,other]',
        'changed field orders.amount [dimension]',
        'changed relationship orders_customers [to_columns,relationship_note]',
        'changed model model [description,other]',
        'changed context Notes [content]',
      ].sort(),
    );
    expect(exact).toBe(true);
  });

  it('the order of keys and the place of Knecta values are no change, and the hash asks for a full copy when the document moved', () => {
    const reordered = change((s) => {
      s.document = JSON.parse(JSON.stringify(s.document), (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v));
    });
    expect(reordered.diff.items).toEqual([]);
    expect(reordered.exact).toBe(true);
    const moved = change((s) => void moveKnectaDataToExtensions(s.document), shopModel());
    expect(moved.diff.items).toEqual([]);
    expect(moved.exact).toBe(false);
  });

  describe('review state', () => {
    const reject = (s: Stored, kind: string, key: string) => {
      const list = kind === 'metric' ? def(s).metrics : def(s).datasets;
      const index = list.findIndex((e: any) => e.name === key);
      const [fragment] = list.splice(index, 1);
      Object.assign(rowOf(s, kind, key), { reviewStatus: 'rejected', inModel: false, proposal: { kind, key, index, fragment } });
    };

    it('rejecting is a change of the review status and not a removal', () => {
      const { diff, exact, before } = change((s) => reject(s, 'metric', 'net_revenue'));
      expect(short(diff.items)).toEqual(['changed metric net_revenue [review_status]']);
      expect(diff.items[0].after).toMatchObject({ fragment: null, row: { inModel: false, proposal: { index: 0, fragment: { name: 'net_revenue' } } } });
      expect(diff.order).toEqual({ metrics: [before.order.metrics[1]] });
      expect(exact).toBe(true);
    });

    it('a rejected dataset leaves the document with its lists and its domain', () => {
      const { diff, exact, before } = change((s) => {
        reject(s, 'dataset', 'customers');
        s.rows = s.rows.filter((r) => !r.key.startsWith('customers.'));
      });
      expect(short(diff.items)).toEqual(
        ['changed dataset customers [review_status]', 'removed field customers.id []', 'removed field customers.name []', 'removed field customers.region []'].sort(),
      );
      expect(diff.order![`fields:${itemByKey(before, 'dataset', 'customers').lineageId}`]).toBeNull();
      expect(exact).toBe(true);
    });

    it('evidence, who and when are stored but are no change', () => {
      const { diff, exact, after } = change((s) =>
        Object.assign(rowOf(s, 'metric', 'net_revenue'), { evidence: { rows: 4 }, decidedAt: new Date(), decidedByUserId: 'someone' }),
      );
      expect(diff.items).toEqual([]);
      expect(exact).toBe(true);
      expect(itemByKey(after, 'metric', 'net_revenue').side.row!.evidence).toEqual({ rows: 4 });
    });

    it('only another check result is affected, not changed', () => {
      const { diff } = change((s) => {
        Object.assign(rowOf(s, 'metric', 'net_revenue'), { checkStatus: 'failed', reasonCode: 'dry_run_failed' });
        Object.assign(rowOf(s, 'metric', 'customers_count'), { checkStatus: 'passed', reviewStatus: 'accepted' });
        Object.assign(rowOf(s, 'field', 'orders.id'), { editedByUser: true });
      });
      expect(short(diff.items)).toEqual(
        ['changed metric net_revenue [check_status]', 'changed metric customers_count [review_status,check_status]', 'changed field orders.id [other]'].sort(),
      );
      expect(diff.items.filter(isAffectedOnly).map((i) => i.key)).toEqual(['net_revenue']);
      expect(diff.summary.counts.metric).toEqual({ added: 0, changed: 1, removed: 0, affected: 1 });
      expect(diff.summary.labels.map((l) => l.key)).toEqual(['customers_count', 'orders.id', 'net_revenue']);
    });

    it('an edit names the edit, not the edited mark that comes with it', () => {
      const { diff } = change((s) => {
        metric(s, 'net_revenue').description = 'New';
        rowOf(s, 'metric', 'net_revenue').editedByUser = true;
      });
      expect(short(diff.items)).toEqual(['changed metric net_revenue [description]']);
    });

    it('a regenerated version that waits is a change', () => {
      const { diff, exact } = change((s) => {
        rowOf(s, 'metric', 'net_revenue').proposal = { kind: 'metric', key: 'net_revenue', index: 0, fragment: { name: 'net_revenue' }, source: 'regeneration' };
      });
      expect(short(diff.items)).toEqual(['changed metric net_revenue [other]']);
      expect(exact).toBe(true);
    });
  });

  it('domains are one item of their own', () => {
    const { diff, exact } = change((s) => {
      s.document = writeDomains(s.document, [{ name: 'Sales', description: 'New', origin: 'user', status: 'edited' }], { notes: { domain: 'Sales' } });
    });
    expect(short(diff.items)).toEqual(['changed domains domains [content]']);
    expect(exact).toBe(true);
  });

  it('a dataset that is removed takes its domain along', () => {
    const { diff, exact } = change((s) => {
      def(s).datasets.splice(1, 1);
      s.rows = s.rows.filter((r) => !/^orders(\.|::|$)/.test(r.key));
    });
    expect(diff.items.every((i) => i.change === 'removed')).toBe(true);
    expect(exact).toBe(true);
  });

  it('a row written again under another id is the same element', () => {
    const { diff, before, after } = change((s) => (s.rows = s.rows.map((r) => ({ ...r, id: row('x', 'y').id }))));
    expect(diff.items).toEqual([]);
    expect(stateHash(after)).toBe(stateHash(before));
  });

  it('an added element has only an after, a removed one only a before', () => {
    const { diff } = change((s) => {
      def(s).datasets[3].fields.push(field('body'));
      s.rows.push(row('field', 'notes.body', { origin: 'user' }));
      def(s).metrics.shift();
      s.rows = s.rows.filter((r) => r.key !== 'net_revenue');
    });
    const [added, removed] = ['added', 'removed'].map((c) => diff.items.find((i) => i.change === c)!);
    expect(added).toMatchObject({ key: 'notes.body', before: null, after: { row: { origin: 'user' } }, fields: [], previousKey: null });
    expect(removed).toMatchObject({ key: 'net_revenue', after: null, before: { fragment: { name: 'net_revenue' } } });
  });
});

describe('business elements', () => {
  const state = (concept: Record<string, unknown>, key = 'Customer'): HistoryState => ({
    items: new Map([
      ['c', { kind: 'concept', key, parentLineageId: null, elementId: null, side: { fragment: concept, row: null } }],
      ['r', { kind: 'concept_relationship', key: 'buys', parentLineageId: 'c', elementId: null, side: { fragment: { name: 'buys' }, row: null } }],
    ]),
    order: { concepts: ['c'] },
  });
  const customer = { name: 'Customer', annotations: { 'knecta:synonyms': ['client'], 'knecta:domain': 'People' }, reviewStatus: 'draft', origin: 'seeded' };

  it('names what differs in a concept', () => {
    const after = { ...customer, name: 'Client', description: 'Who buys', annotations: { ...customer.annotations, 'knecta:synonyms': [] }, reviewStatus: 'reviewed' };
    const { items } = diffStates(state(customer), state(after, 'Client'));
    expect(short(items)).toEqual(['changed concept Customer > Client [name,description,synonyms,review_status]']);
  });

  it('compares nothing of the items a partial reading shares with the state before', () => {
    const before = state(customer);
    expect(diffStates(before, { items: new Map(before.items), order: { ...before.order } })).toMatchObject({ items: [], order: null });
    expect(copy([...before.items])).toHaveLength(2);
  });
});
