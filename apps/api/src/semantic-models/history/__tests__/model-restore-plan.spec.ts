/** What a restore of a whole model makes of the model (CH.7, #1168). The route is in test/model-restore.pg.integration.spec.ts. */
import type { ElementRowSide, HistoryItem, HistoryState } from '../../../change-history/change-types';
import { diffStates } from '../../../change-history/diff';
import { setDatasetQuery, statedSourceKey, statedSourceKeys } from '../../sources/dataset-source';
import { fieldsOrder } from '../../../change-history/model-state';
import { goalOf, returningLineages, rowWritesOf, touchedOf } from '../model-restore-plan';
import { onlySourceThen } from '../source-then';

const row = (rest: Partial<ElementRowSide> = {}): ElementRowSide => ({
  origin: 'generated',
  reviewStatus: 'accepted',
  checkStatus: 'passed',
  reasonCode: null,
  inModel: true,
  editedByUser: false,
  proposal: null,
  evidence: {},
  decidedByUserId: 'lucia',
  decidedAt: '2026-12-01T00:00:00.000Z',
  ...rest,
});
const item = (kind: HistoryItem['kind'], key: string, elementId: string | null, rest: { parent?: string; row?: ElementRowSide | null; fragment?: Record<string, unknown> | null } = {}): HistoryItem => ({
  kind,
  key,
  parentLineageId: rest.parent ?? null,
  elementId,
  side: { fragment: rest.fragment === undefined ? { name: key.split('.').at(-1) } : rest.fragment, row: rest.row === undefined ? row() : rest.row },
});
const state = (items: Record<string, HistoryItem>, order: HistoryState['order']): HistoryState => ({ items: new Map(Object.entries(items)), order });
const SHOP = [{ key: 'shop', connectionId: 'c1', databaseName: 'shop' }] as any;
const everyone = new Set(['lucia']);

describe('goalOf', () => {
  it('keeps the context of now and takes the rest of the older version', () => {
    const target = state({ a: item('metric', 'revenue', 'r1'), t: item('context', 'Old', 'p1', { row: null }) }, { metrics: ['a'], context: ['t'] });
    const current = state({ b: item('metric', 'cost', 'r2'), n: item('context', 'New', 'p2', { row: null }) }, { metrics: ['b'], context: ['n'] });
    const goal = goalOf(target, current, SHOP, everyone);
    expect([...goal.items.keys()]).toEqual(['a', 'n']);
    expect(goal.order).toEqual({ metrics: ['a'], context: ['n'] });
    expect([...returningLineages(current, goal).values()]).toEqual(['a']);
  });

  it('writes a dataset over the one of that name today, with its fields and lists', () => {
    const target = state(
      { d1: item('dataset', 'orders', 'r1'), f1: item('field', 'orders.id', 'r2', { parent: 'd1' }), f2: item('field', 'orders.amount', 'r3', { parent: 'd1' }) },
      { datasets: ['d1'], [fieldsOrder('d1')]: ['f1', 'f2'] },
    );
    const current = state({ d9: item('dataset', 'orders', 'r8'), f9: item('field', 'orders.id', 'r9', { parent: 'd9' }) }, { datasets: ['d9'], [fieldsOrder('d9')]: ['f9'] });
    const goal = goalOf(target, current, SHOP, everyone);
    expect(goal.order).toEqual({ datasets: ['d9'], [fieldsOrder('d9')]: ['f9', 'f2'] });
    expect(goal.items.get('f2')!.parentLineageId).toBe('d9');
    expect(rowWritesOf(current, goal)).toMatchObject({ deleted: [], renamed: [], updated: [], created: [{ kind: 'field', key: 'orders.amount' }] });
  });

  it('forgets who decided when that person is gone, and keeps when', () => {
    const target = state({ a: item('metric', 'revenue', 'r1') }, { metrics: ['a'] });
    expect(goalOf(target, target, SHOP, new Set()).items.get('a')!.side.row).toMatchObject({ decidedByUserId: null, decidedAt: '2026-12-01T00:00:00.000Z' });
  });

  it('gives a rejected dataset its source key too, once the model has two sources', () => {
    const sources = [...SHOP, { key: 'support', connectionId: 'c2', databaseName: 'support' }];
    const proposal = { kind: 'dataset', key: 'orders', index: 0, fragment: { name: 'orders', source: 'public.orders' } };
    const target = state({ a: item('dataset', 'orders', 'r1', { fragment: null, row: row({ inModel: false, proposal }) }) }, { datasets: [] });
    const side = goalOf(target, state({}, {}), sources, everyone).items.get('a')!.side;
    expect(JSON.stringify(side.row!.proposal)).toContain('shop');
    expect(JSON.stringify(target.items.get('a'))).not.toContain('shop');
  });

  it('gives a dataset from a query that named no source the first one, once the model has two (#1325)', () => {
    const sources = [...SHOP, { key: 'support', connectionId: 'c2', databaseName: 'support' }];
    const query = (name: string, sql: string, keys: string[] = []) => {
      const fragment: Record<string, unknown> = { name, source: sql };
      if (keys.length) setDatasetQuery(fragment, sql, keys);
      return fragment;
    };
    const [Q1, Q2] = ['SELECT o.id FROM public.orders o', 'SELECT t.id FROM public.tickets t'];
    const target = state(
      { a: item('dataset', 'q1', 'r1', { fragment: query('q1', Q1) }), b: item('dataset', 'q2', 'r2', { fragment: query('q2', Q2, ['shop']) }) },
      { datasets: ['a', 'b'] },
    );
    const goal = goalOf(target, state({}, {}), sources, everyone);
    expect(statedSourceKeys(goal.items.get('a')!.side.fragment)).toEqual(['shop']);
    expect(statedSourceKey(goal.items.get('a')!.side.fragment)).toBeNull();
    expect(statedSourceKeys(goal.items.get('b')!.side.fragment)).toEqual(['shop']);

    // Made again since, under its name and with the same query, on the other connection: it still goes back to the first
    const again = state({ a: item('dataset', 'q1', 'r9', { fragment: query('q1', Q1, ['support']) }) }, { datasets: ['a'] });
    expect(statedSourceKeys(goalOf(target, again, sources, everyone).items.get('a')!.side.fragment)).toEqual(['shop']);
  });

  it('onlySourceThen: the first source, unless the version names another or the model has one', () => {
    const sources = [...SHOP, { key: 'support', connectionId: 'c2', databaseName: 'support' }];
    const dataset = (keys: string[]) => {
      const fragment: Record<string, unknown> = { name: 'q', source: 'SELECT 1 AS id' };
      if (keys.length) setDatasetQuery(fragment, 'SELECT 1 AS id', keys);
      return state({ q: item('dataset', 'q', 'r1', { fragment }), t: item('dataset', 't', 'r2', { fragment: { name: 't', source: 'shop.public.t' } }) }, {});
    };
    expect(onlySourceThen(dataset([]), sources)).toBe('shop');
    expect(onlySourceThen(dataset(['shop']), sources)).toBe('shop');
    expect(onlySourceThen(dataset(['support']), sources)).toBeNull();
    expect(onlySourceThen(dataset(['shop', 'support']), sources)).toBeNull();
    expect(onlySourceThen(dataset([]), SHOP)).toBeNull();
  });
});

describe('rowWritesOf', () => {
  it('writes only what differs, and renames in two steps', () => {
    const current = state({ a: item('metric', 'x', 'r1'), b: item('metric', 'y', 'r2'), c: item('metric', 'z', 'r3') }, {});
    const goal = state({ a: item('metric', 'y', 'old'), b: item('metric', 'x', 'old', { row: row({ reviewStatus: 'rejected' }) }) }, {});
    expect(rowWritesOf(current, goal)).toEqual({
      deleted: ['r3'],
      renamed: ['r1', 'r2'],
      updated: [{ id: 'r1', data: { key: 'y' } }, { id: 'r2', data: { key: 'x', reviewStatus: 'rejected' } }],
      created: [],
    });
  });
});

describe('touchedOf', () => {
  it('names datasets and fields that go away or read something else, by their name of now', () => {
    const current = state(
      {
        d1: item('dataset', 'orders', 'r1'),
        f1: item('field', 'orders.id', 'r2', { parent: 'd1' }),
        d2: item('dataset', 'clients', 'r3'),
        f2: item('field', 'clients.city', 'r4', { parent: 'd2', fragment: { name: 'city', expression: 'a' } }),
        f3: item('field', 'clients.name', 'r5', { parent: 'd2', fragment: { name: 'name', description: 'a' } }),
        m: item('metric', 'revenue', 'r6'),
      },
      {},
    );
    const goal = state(
      {
        d2: item('dataset', 'clients', 'r3'),
        f2: item('field', 'clients.city', 'r4', { parent: 'd2', fragment: { name: 'city', expression: 'b' } }),
        f3: item('field', 'clients.name', 'r5', { parent: 'd2', fragment: { name: 'name', description: 'b' } }),
      },
      {},
    );
    expect(touchedOf(diffStates(current, goal))).toEqual([{ kind: 'field', key: 'clients.city' }, { kind: 'dataset', key: 'orders' }]);
  });
});
