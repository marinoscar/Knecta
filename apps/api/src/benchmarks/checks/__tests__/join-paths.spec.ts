import { resolveJoinTree, type OntologyTopology } from '../../../ontologies/join-paths/join-path-resolver';
import { KNECTA_FIXTURE_PACK } from '../../packs/knecta-fixture/pack';
import { loadPack } from '../../suites/suite-registry';
import { goldEdges } from '../component-checks.service';
import {
  deriveExpectedJoins,
  edgeKey,
  gradeJoinQuestion,
  summarizeJoinPaths,
  treeToTableKeys,
  type KeyedEdge,
} from '../join-paths';

const edge = (name: string, from: string, to: string, fc: string, tc: string): KeyedEdge => ({
  name,
  from,
  to,
  fromColumns: [fc],
  toColumns: [tc],
});
const GOLD: KeyedEdge[] = [
  edge('order_items_to_orders', 'order_items', 'orders', 'order_id', 'order_id'),
  edge('order_items_to_products', 'order_items', 'products', 'product_id', 'product_id'),
  edge('products_to_categories', 'products', 'categories', 'category_id', 'category_id'),
  edge('orders_to_customers', 'orders', 'customers', 'customer_id', 'customer_id'),
  edge('orders_to_order_date', 'orders', 'dim_date', 'order_date', 'date_key'),
  edge('orders_to_ship_date', 'orders', 'dim_date', 'ship_date', 'date_key'),
  edge('stores_to_manager', 'stores', 'employees', 'manager_id', 'employee_id'),
  edge('employees_to_stores', 'employees', 'stores', 'store_id', 'store_id'),
];

const SQL_3 = `
  SELECT c.category_name, SUM(oi.line_total)
  FROM knecta_bench.order_items oi
  JOIN knecta_bench.products p ON p.product_id = oi.product_id
  JOIN knecta_bench.categories c ON c.category_id = p.category_id
  WHERE p.is_active = TRUE AND c.category_name <> 'x.y = a.b'
  GROUP BY c.category_name`;

describe('join path grader (BM.7)', () => {
  describe('deriveExpectedJoins', () => {
    it('finds the joins of the reference SQL, oriented by the gold relationships', () => {
      const e = deriveExpectedJoins(SQL_3, GOLD);
      expect(e.status).toBe('ok');
      if (e.status !== 'ok') return;
      expect(e.tables).toEqual(['categories', 'order_items', 'products']);
      expect(e.baseTable).toBe('order_items');
      // ON p.product_id = oi.product_id is written one-side first; the gold model orients it
      expect(e.edges.map(edgeKey)).toEqual([
        'order_items(product_id)>products(product_id)',
        'products(category_id)>categories(category_id)',
      ]);
    });

    it('tells two relationships between the same tables apart by their columns', () => {
      const e = deriveExpectedJoins(
        'SELECT COUNT(*) FROM knecta_bench.orders o JOIN knecta_bench.dim_date d ON d.date_key = o.ship_date',
        GOLD,
      );
      expect(e.status === 'ok' && e.edges.map((x) => x.name)).toEqual(['orders_to_ship_date']);
      const s = deriveExpectedJoins(
        'SELECT s.store_name FROM knecta_bench.stores s JOIN knecta_bench.employees e ON e.employee_id = s.manager_id',
        GOLD,
      );
      expect(s.status === 'ok' && s.edges.map((x) => x.name)).toEqual(['stores_to_manager']);
    });

    it('single table, undeclared join, CTE joins and reused aliases', () => {
      expect(deriveExpectedJoins('SELECT COUNT(*) FROM knecta_bench.orders', GOLD).status).toBe('single_table');
      expect(
        deriveExpectedJoins('SELECT 1 FROM knecta_bench.orders o JOIN knecta_bench.stores s ON s.store_id = o.store_id', GOLD),
      ).toEqual({ status: 'undeclared', tables: ['orders', 'stores'], joins: ['orders(store_id)=stores(store_id)'] });
      const cte = `
        WITH ship AS (
          SELECT o.customer_id, SUM(oi.line_total) AS v
          FROM knecta_bench.order_items oi JOIN knecta_bench.orders o ON o.order_id = oi.order_id
          GROUP BY o.customer_id)
        SELECT c.customer_name, ship.v FROM knecta_bench.customers c JOIN ship ON ship.customer_id = c.customer_id`;
      expect(deriveExpectedJoins(cte, GOLD).status).toBe('not_derivable');
      const reused = `
        WITH a AS (SELECT c.category_id FROM knecta_bench.products p JOIN knecta_bench.categories c ON c.category_id = p.category_id)
        SELECT 1 FROM knecta_bench.orders o JOIN knecta_bench.customers c ON c.customer_id = o.customer_id`;
      expect(deriveExpectedJoins(reused, GOLD)).toMatchObject({ status: 'not_derivable', reason: expect.stringContaining('alias') });
      const rolePlaying = `
        SELECT s.store_name, m.employee_name, COUNT(e.employee_id)
        FROM knecta_bench.stores s
        JOIN knecta_bench.employees m ON m.employee_id = s.manager_id
        JOIN knecta_bench.employees e ON e.store_id = s.store_id
        GROUP BY s.store_name, m.employee_name`;
      expect(deriveExpectedJoins(rolePlaying, GOLD)).toMatchObject({ status: 'not_derivable', reason: expect.stringContaining('role-playing') });
    });

    it('every reference SQL of the built-in pack is derivable or explicitly not derivable, never undeclared', () => {
      const suite = loadPack(KNECTA_FIXTURE_PACK);
      const gold = goldEdges(KNECTA_FIXTURE_PACK.buildSemanticModel());
      const statuses: Record<string, number> = {};
      const research = new Set(suite.questions.filter((q) => q.category === 'research').map((q) => q.id));
      for (const [id, sql] of Object.entries(suite.referenceSql)) {
        const e = deriveExpectedJoins(sql, gold);
        // Research questions (DA4.17) are not part of the check (their CTEs are
        // not derivable), but their joins must still be declared ones
        if (!research.has(id)) statuses[e.status] = (statuses[e.status] ?? 0) + 1;
        if (e.status === 'undeclared') throw new Error(`${id}: ${e.joins.join('; ')}`);
      }
      expect(statuses.ok).toBeGreaterThanOrEqual(15);
      // Joins through a CTE or role-playing joins are left out, and stay few
      expect(statuses.not_derivable ?? 0).toBeLessThanOrEqual(6);
    });
  });

  describe('gradeJoinQuestion', () => {
    const expected = deriveExpectedJoins(SQL_3, GOLD);
    const topology = (edges: KeyedEdge[]): OntologyTopology => ({
      datasets: ['categories', 'customers', 'dim_date', 'order_items', 'orders', 'products'],
      edges: edges.map((e) => ({ relationshipName: e.name, fromDataset: e.from, toDataset: e.to, fromColumns: e.fromColumns, toColumns: e.toColumns })),
    });
    const resolveWith = (edges: KeyedEdge[], required = ['order_items', 'categories', 'products']) => {
      const res = resolveJoinTree(topology(edges), required);
      return {
        status: res.status,
        ...(res.tree ? { edges: treeToTableKeys(res.tree, (n) => n) } : {}),
        ...(res.alternatives ? { alternatives: res.alternatives.map((t) => treeToTableKeys(t, (n) => n)) } : {}),
        ...(res.unknown ? { unknown: res.unknown } : {}),
        ...(res.disconnected ? { disconnected: res.disconnected } : {}),
      };
    };

    it('passes on the exact edge set, with fan-out labels', () => {
      const r = gradeJoinQuestion({ questionId: 'q', expected, resolution: resolveWith(GOLD) });
      expect(r.outcome).toBe('passed');
      // walking out from order_items: both steps many-to-one, no fan-out
      expect(r.data).toMatchObject({ expectedFanOut: false, resolvedFanOut: false });
    });

    it('fails with wrong_direction when the ontology points a relationship the other way', () => {
      const flipped = GOLD.map((e) =>
        e.name === 'products_to_categories' ? edge('categories_to_products', 'categories', 'products', 'category_id', 'category_id') : e,
      );
      const r = gradeJoinQuestion({ questionId: 'q', expected, resolution: resolveWith(flipped) });
      expect(r.outcome).toBe('failed');
      expect(r.data).toMatchObject({
        reason: 'wrong_direction',
        reversedEdges: ['products(category_id)>categories(category_id)'],
        resolvedFanOut: true,
      });
    });

    it('fails when the resolver cannot connect the tables, or a table is unknown', () => {
      const noCat = GOLD.filter((e) => e.name !== 'products_to_categories');
      expect(gradeJoinQuestion({ questionId: 'q', expected, resolution: resolveWith(noCat) }).data).toMatchObject({ reason: 'not_connected' });
      expect(
        gradeJoinQuestion({ questionId: 'q', expected, resolution: resolveWith(GOLD, ['order_items', 'nope']) }).data,
      ).toMatchObject({ reason: 'unknown_dataset', unknown: ['nope'] });
    });

    it('passes an ambiguous answer only when the reference joins are one of the alternatives', () => {
      const exp = deriveExpectedJoins(
        'SELECT 1 FROM knecta_bench.orders o JOIN knecta_bench.dim_date d ON d.date_key = o.order_date',
        GOLD,
      );
      const r = gradeJoinQuestion({ questionId: 'q', expected: exp, resolution: resolveWith(GOLD, ['orders', 'dim_date']) });
      expect(r.outcome).toBe('passed');
      expect(r.data).toMatchObject({ status: 'ambiguous', alternatives: 2 });
      const wrong = gradeJoinQuestion({
        questionId: 'q',
        expected: exp,
        resolution: { status: 'ambiguous', alternatives: [[GOLD[5]]] },
      });
      expect(wrong.outcome).toBe('failed');
    });

    it('is inconclusive when the resolver threw; skips single-table and not derivable questions', () => {
      expect(gradeJoinQuestion({ questionId: 'q', expected, resolution: null, error: 'neo4j' }).outcome).toBe('inconclusive');
      expect(gradeJoinQuestion({ questionId: 'q', expected: { status: 'single_table', tables: ['a'] }, resolution: null }).outcome).toBe('skipped');
      expect(
        gradeJoinQuestion({ questionId: 'q', expected: { status: 'not_derivable', tables: ['a', 'b'], reason: 'cte' }, resolution: null }).outcome,
      ).toBe('skipped');
    });

    it('summarizes the exact match rate over multi-table questions', () => {
      const q = [
        gradeJoinQuestion({ questionId: 'a', expected, resolution: resolveWith(GOLD) }),
        gradeJoinQuestion({ questionId: 'b', expected, resolution: resolveWith(GOLD.filter((e) => e.name !== 'products_to_categories')) }),
        gradeJoinQuestion({ questionId: 'c', expected: { status: 'single_table', tables: ['a'] }, resolution: null }),
        gradeJoinQuestion({ questionId: 'd', expected: { status: 'not_derivable', tables: ['a', 'b'], reason: 'cte' }, resolution: null }),
      ];
      const s = summarizeJoinPaths(q);
      expect(s).toMatchObject({ name: 'join_paths', outcome: 'failed', total: 2, passed: 1 });
      expect(s.metrics).toEqual({ questions: 2, exactMatchRate: 0.5, wrongDirection: 0, notDerivable: 1, inconclusive: 0 });
    });
  });
});
