import {
  OntologyTopology,
  TopologyEdge,
  labelDirections,
  resolveJoinTree,
} from './join-path-resolver';

const edge = (
  relationshipName: string,
  fromDataset: string,
  toDataset: string,
  aiContext?: string,
): TopologyEdge => ({
  relationshipName,
  fromDataset,
  toDataset,
  fromColumns: [`${toDataset}_id`],
  toColumns: ['id'],
  ...(aiContext ? { aiContext } : {}),
});

const topo = (datasets: string[], edges: TopologyEdge[]): OntologyTopology => ({
  datasets,
  edges,
});

/** A -> B -> C -> ... chain (each dataset is the many side of the next). */
const chain = (n: number): OntologyTopology => {
  const names = Array.from({ length: n }, (_, i) => `t${i}`);
  const edges = names.slice(1).map((name, i) => edge(`r${i}`, names[i], name));
  return topo(names, edges);
};

/** Deterministic pseudo random generator (mulberry32). */
const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('resolveJoinTree', () => {
  describe('single and direct', () => {
    it('returns a tree with no edges for one required dataset', () => {
      const result = resolveJoinTree(chain(3), ['t1']);
      expect(result).toEqual({
        status: 'ok',
        tree: { datasets: ['t1'], bridgeDatasets: [], edges: [] },
      });
    });

    it('resolves a direct join', () => {
      const t = topo(['orders', 'customers'], [edge('orders_customer', 'orders', 'customers', 'Each order has one customer')]);
      const result = resolveJoinTree(t, ['orders', 'customers']);
      expect(result.status).toBe('ok');
      expect(result.tree).toEqual({
        datasets: ['orders', 'customers'],
        bridgeDatasets: [],
        edges: [
          {
            relationshipName: 'orders_customer',
            fromDataset: 'orders',
            toDataset: 'customers',
            fromColumns: ['customers_id'],
            toColumns: ['id'],
            aiContext: 'Each order has one customer',
          },
        ],
      });
    });

    it('treats edges as undirected (required order does not matter)', () => {
      const t = topo(['orders', 'customers'], [edge('oc', 'orders', 'customers')]);
      const result = resolveJoinTree(t, ['customers', 'orders']);
      expect(result.status).toBe('ok');
      expect(result.tree!.datasets).toEqual(['customers', 'orders']);
      expect(result.tree!.edges[0].fromDataset).toBe('orders');
    });
  });

  describe('multi-hop paths', () => {
    it.each([
      [2, ['t1']],
      [3, ['t1', 't2']],
      [4, ['t1', 't2', 't3']],
    ])('resolves a %i-hop path with bridge datasets', (hops, bridges) => {
      const result = resolveJoinTree(chain(6), ['t0', `t${hops}`]);
      expect(result.status).toBe('ok');
      expect(result.tree!.edges).toHaveLength(hops);
      expect(result.tree!.bridgeDatasets).toEqual(bridges);
      expect(result.tree!.datasets).toEqual(['t0', `t${hops}`, ...bridges]);
      // Edges come in join order from the first required dataset.
      expect(result.tree!.edges.map((e) => e.relationshipName)).toEqual(
        Array.from({ length: hops }, (_, i) => `r${i}`),
      );
    });

    it('keeps the edge between two bridges (A-B-C-D with A and D required)', () => {
      const result = resolveJoinTree(chain(4), ['t0', 't3']);
      expect(result.tree!.edges.map((e) => [e.fromDataset, e.toDataset])).toEqual([
        ['t0', 't1'],
        ['t1', 't2'],
        ['t2', 't3'],
      ]);
    });

    it('connects several required datasets through a shared bridge', () => {
      const t = topo(
        ['sales', 'customers', 'products', 'stores', 'regions'],
        [
          edge('sales_customer', 'sales', 'customers'),
          edge('sales_product', 'sales', 'products'),
          edge('sales_store', 'sales', 'stores'),
          edge('store_region', 'stores', 'regions'),
        ],
      );
      const result = resolveJoinTree(t, ['customers', 'products', 'regions']);
      expect(result.status).toBe('ok');
      expect(result.tree!.bridgeDatasets).toEqual(['sales', 'stores']);
      expect(result.tree!.edges.map((e) => e.relationshipName).sort()).toEqual([
        'sales_customer',
        'sales_product',
        'sales_store',
        'store_region',
      ]);
    });

    it('does not duplicate edges when required datasets lie on one path', () => {
      const result = resolveJoinTree(chain(5), ['t0', 't2', 't4']);
      expect(result.status).toBe('ok');
      expect(result.tree!.edges).toHaveLength(4);
      expect(result.tree!.bridgeDatasets).toEqual(['t1', 't3']);
    });

    it('prunes branches that lead to no required dataset', () => {
      const t = topo(
        ['a', 'b', 'c', 'x'],
        [edge('ab', 'a', 'b'), edge('bc', 'b', 'c'), edge('bx', 'b', 'x')],
      );
      const result = resolveJoinTree(t, ['a', 'c']);
      expect(result.tree!.datasets).toEqual(['a', 'c', 'b']);
      expect(result.tree!.edges.map((e) => e.relationshipName)).toEqual(['ab', 'bc']);
    });

    it('prefers the shortest route when routes have different lengths', () => {
      const t = topo(
        ['a', 'b', 'c', 'd'],
        [edge('ab', 'a', 'b'), edge('bc', 'b', 'c'), edge('cd', 'c', 'd'), edge('ad', 'a', 'd')],
      );
      const result = resolveJoinTree(t, ['a', 'd']);
      expect(result.status).toBe('ok');
      expect(result.tree!.edges.map((e) => e.relationshipName)).toEqual(['ad']);
    });
  });

  describe('ambiguity', () => {
    it('returns parallel relationships as alternatives, ordered by name', () => {
      const t = topo(
        ['orders', 'dates'],
        [
          edge('ship_date', 'orders', 'dates', 'Date the order shipped'),
          edge('order_date', 'orders', 'dates', 'Date the order was placed'),
        ],
      );
      const result = resolveJoinTree(t, ['orders', 'dates']);
      expect(result.status).toBe('ambiguous');
      expect(result.tree).toBeUndefined();
      expect(result.alternatives!.map((a) => a.edges.map((e) => e.relationshipName))).toEqual([
        ['order_date'],
        ['ship_date'],
      ]);
      expect(result.alternatives![0].edges[0].aiContext).toBe('Date the order was placed');
    });

    it('returns two equal bridge routes as alternatives', () => {
      const t = topo(
        ['a', 'b', 'c', 'd'],
        [edge('a_b', 'a', 'b'), edge('b_d', 'b', 'd'), edge('a_c', 'a', 'c'), edge('c_d', 'c', 'd')],
      );
      const result = resolveJoinTree(t, ['a', 'd']);
      expect(result.status).toBe('ambiguous');
      expect(result.alternatives).toHaveLength(2);
      expect(result.alternatives!.map((a) => a.bridgeDatasets)).toEqual([['b'], ['c']]);
      expect(result.alternatives![0].edges.map((e) => e.relationshipName)).toEqual(['a_b', 'b_d']);
    });

    it('multiplies parallel edges with route choices and caps the alternatives at 5', () => {
      const t = topo(
        ['a', 'b', 'c', 'd'],
        [
          edge('ab1', 'a', 'b'),
          edge('ab2', 'a', 'b'),
          edge('ab3', 'a', 'b'),
          edge('bd', 'b', 'd'),
          edge('ac1', 'a', 'c'),
          edge('ac2', 'a', 'c'),
          edge('ac3', 'a', 'c'),
          edge('cd', 'c', 'd'),
        ],
      );
      const result = resolveJoinTree(t, ['a', 'd']);
      expect(result.status).toBe('ambiguous');
      expect(result.alternatives).toHaveLength(5);
      expect(result.alternativesTruncated).toBe(true);
      expect(result.alternatives!.map((a) => a.edges.map((e) => e.relationshipName).sort().join('+'))).toEqual([
        'ab1+bd',
        'ab2+bd',
        'ab3+bd',
        'ac1+cd',
        'ac2+cd',
      ]);
    });

    it('honours maxAlternatives', () => {
      const t = topo(
        ['orders', 'dates'],
        [edge('x', 'orders', 'dates'), edge('y', 'orders', 'dates'), edge('z', 'orders', 'dates')],
      );
      const result = resolveJoinTree(t, ['orders', 'dates'], { maxAlternatives: 2 });
      expect(result.alternatives!.map((a) => a.edges[0].relationshipName)).toEqual(['x', 'y']);
      expect(result.alternativesTruncated).toBe(true);
    });

    it('is not ambiguous when a parallel pair lies off the tree', () => {
      const t = topo(
        ['a', 'b', 'x'],
        [edge('ab', 'a', 'b'), edge('bx1', 'b', 'x'), edge('bx2', 'b', 'x')],
      );
      expect(resolveJoinTree(t, ['a', 'b']).status).toBe('ok');
    });
  });

  describe('failures', () => {
    it('reports a disconnected pair', () => {
      const t = topo(['a', 'b', 'x'], [edge('ab', 'a', 'b')]);
      const result = resolveJoinTree(t, ['a', 'b', 'x']);
      expect(result).toEqual({
        status: 'not_connected',
        disconnected: [
          ['a', 'x'],
          ['b', 'x'],
        ],
      });
    });

    it('reports unknown datasets before anything else', () => {
      const t = topo(['a', 'b'], [edge('ab', 'a', 'b')]);
      expect(resolveJoinTree(t, ['a', 'nope', 'zzz', 'nope'])).toEqual({
        status: 'unknown_dataset',
        unknown: ['nope', 'zzz'],
      });
    });

    it('ignores edges that reference datasets outside the topology', () => {
      const t = topo(['a', 'b'], [edge('a_ghost', 'a', 'ghost'), edge('ghost_b', 'ghost', 'b')]);
      expect(resolveJoinTree(t, ['a', 'b']).status).toBe('not_connected');
    });
  });

  describe('depth limit', () => {
    it('does not connect beyond the default depth of 6', () => {
      expect(resolveJoinTree(chain(8), ['t0', 't6']).status).toBe('ok');
      expect(resolveJoinTree(chain(8), ['t0', 't7'])).toEqual({
        status: 'not_connected',
        disconnected: [['t0', 't7']],
      });
    });

    it('honours a custom maxDepth', () => {
      expect(resolveJoinTree(chain(8), ['t0', 't7'], { maxDepth: 7 }).status).toBe('ok');
      expect(resolveJoinTree(chain(4), ['t0', 't3'], { maxDepth: 2 }).status).toBe('not_connected');
    });
  });

  describe('self-relationships', () => {
    const t = topo(
      ['employees', 'departments'],
      [
        edge('employee_manager', 'employees', 'employees', 'Manager of the employee'),
        edge('employee_department', 'employees', 'departments'),
      ],
    );

    it('ignores a self-relationship when the dataset is required once', () => {
      const result = resolveJoinTree(t, ['employees', 'departments']);
      expect(result.status).toBe('ok');
      expect(result.tree!.edges.map((e) => e.relationshipName)).toEqual(['employee_department']);
    });

    it('returns the self-relationship when the dataset is required twice (alias)', () => {
      const result = resolveJoinTree(t, ['employees', 'employees']);
      expect(result.status).toBe('ok');
      expect(result.tree!.datasets).toEqual(['employees']);
      expect(result.tree!.edges.map((e) => e.relationshipName)).toEqual(['employee_manager']);
    });

    it('adds the self-relationship after the connecting edges', () => {
      const result = resolveJoinTree(t, ['employees', 'departments', 'employees']);
      expect(result.tree!.edges.map((e) => e.relationshipName)).toEqual([
        'employee_department',
        'employee_manager',
      ]);
    });

    it('does not use a self-relationship for connectivity', () => {
      const lonely = topo(['a', 'b'], [edge('aa', 'a', 'a')]);
      expect(resolveJoinTree(lonely, ['a', 'b']).status).toBe('not_connected');
    });
  });

  describe('determinism', () => {
    const build = (order: number[]): OntologyTopology => {
      const edges = [
        edge('sales_customer', 'sales', 'customers'),
        edge('sales_product', 'sales', 'products'),
        edge('sales_date', 'sales', 'dates'),
        edge('ship_date', 'sales', 'dates'),
        edge('product_category', 'products', 'categories'),
        edge('returns_product', 'returns', 'products'),
      ];
      return topo(
        ['sales', 'customers', 'products', 'dates', 'categories', 'returns'],
        order.map((i) => edges[i]),
      );
    };

    it('returns identical output for the same input', () => {
      const a = resolveJoinTree(build([0, 1, 2, 3, 4, 5]), ['customers', 'categories', 'dates']);
      const b = resolveJoinTree(build([0, 1, 2, 3, 4, 5]), ['customers', 'categories', 'dates']);
      expect(a).toEqual(b);
      expect(a.status).toBe('ambiguous');
    });

    it('does not depend on the order of edges in the topology', () => {
      const a = resolveJoinTree(build([0, 1, 2, 3, 4, 5]), ['customers', 'categories']);
      const b = resolveJoinTree(build([5, 3, 1, 4, 0, 2]), ['customers', 'categories']);
      expect(JSON.stringify(a)).toEqual(JSON.stringify(b));
    });

    it('produces the same tree on a random graph across runs', () => {
      const graph = generateGraph(200, 400, 7);
      const required = ['d3', 'd50', 'd99', 'd150', 'd199'];
      expect(JSON.stringify(resolveJoinTree(graph, required))).toEqual(
        JSON.stringify(resolveJoinTree({ ...graph, edges: [...graph.edges].reverse() }, required)),
      );
    });
  });

  describe('performance', () => {
    it('resolves 5 datasets in a 200-dataset, 400-edge topology in under 20 ms', () => {
      const graph = generateGraph(200, 400, 42);
      const required = ['d0', 'd37', 'd88', 'd141', 'd199'];
      resolveJoinTree(graph, required); // warm up the JIT

      const timings: number[] = [];
      for (let i = 0; i < 5; i++) {
        const start = process.hrtime.bigint();
        const result = resolveJoinTree(graph, required);
        timings.push(Number(process.hrtime.bigint() - start) / 1e6);
        expect(['ok', 'ambiguous']).toContain(result.status);
      }
      timings.sort((a, b) => a - b);
      expect(timings[2]).toBeLessThan(20);
    });
  });
});

describe('labelDirections', () => {
  it('labels a star from the fact table as many-to-one without fan-out', () => {
    const t = topo(
      ['sales', 'customers', 'products'],
      [edge('sales_customer', 'sales', 'customers'), edge('sales_product', 'sales', 'products')],
    );
    const tree = resolveJoinTree(t, ['sales', 'customers', 'products']).tree!;
    const labels = labelDirections(tree, 'sales');
    expect(labels.fanOutRisk).toBe(false);
    expect(labels.edges.map((e) => [e.relationshipName, e.direction])).toEqual([
      ['sales_customer', 'many_to_one'],
      ['sales_product', 'many_to_one'],
    ]);
  });

  it('labels walking from a dimension to a fact as one-to-many (fan-out)', () => {
    const t = topo(['sales', 'customers'], [edge('sales_customer', 'sales', 'customers')]);
    const tree = resolveJoinTree(t, ['sales', 'customers']).tree!;
    const labels = labelDirections(tree, 'customers');
    expect(labels.edges[0]).toMatchObject({
      direction: 'one_to_many',
      walkFrom: 'customers',
      walkTo: 'sales',
    });
    expect(labels.fanOutRisk).toBe(true);
  });

  it('flags two facts meeting through a shared dimension', () => {
    const t = topo(
      ['orders', 'returns', 'customers'],
      [edge('orders_customer', 'orders', 'customers'), edge('returns_customer', 'returns', 'customers')],
    );
    const tree = resolveJoinTree(t, ['orders', 'returns']).tree!;
    expect(tree.bridgeDatasets).toEqual(['customers']);

    const fromOrders = labelDirections(tree, 'orders');
    expect(fromOrders.edges.map((e) => [e.walkFrom, e.walkTo, e.direction])).toEqual([
      ['orders', 'customers', 'many_to_one'],
      ['customers', 'returns', 'one_to_many'],
    ]);
    expect(fromOrders.fanOutRisk).toBe(true);

    const fromReturns = labelDirections(tree, 'returns');
    expect(fromReturns.edges.map((e) => [e.walkFrom, e.walkTo, e.direction])).toEqual([
      ['returns', 'customers', 'many_to_one'],
      ['customers', 'orders', 'one_to_many'],
    ]);
    expect(fromReturns.fanOutRisk).toBe(true);
  });

  it('labels a multi-hop snowflake outward from the measure', () => {
    const tree = resolveJoinTree(chain(4), ['t0', 't3']).tree!;
    expect(labelDirections(tree, 't0').edges.map((e) => e.direction)).toEqual([
      'many_to_one',
      'many_to_one',
      'many_to_one',
    ]);
    const fromMiddle = labelDirections(tree, 't1');
    expect(fromMiddle.edges.map((e) => [e.walkTo, e.direction])).toEqual([
      ['t0', 'one_to_many'],
      ['t2', 'many_to_one'],
      ['t3', 'many_to_one'],
    ]);
    expect(fromMiddle.fanOutRisk).toBe(true);
  });

  it('labels a self-relationship as many-to-one', () => {
    const t = topo(['employees'], [edge('employee_manager', 'employees', 'employees')]);
    const tree = resolveJoinTree(t, ['employees', 'employees']).tree!;
    const labels = labelDirections(tree, 'employees');
    expect(labels.edges).toHaveLength(1);
    expect(labels.edges[0].direction).toBe('many_to_one');
    expect(labels.fanOutRisk).toBe(false);
  });

  it('throws when the measure dataset is not in the tree', () => {
    const tree = resolveJoinTree(chain(2), ['t0', 't1']).tree!;
    expect(() => labelDirections(tree, 'other')).toThrow(/not part of the join tree/);
  });
});

/** Connected random graph: a random spanning tree plus extra random edges. */
function generateGraph(nodes: number, edgeCount: number, seed: number): OntologyTopology {
  const random = rng(seed);
  const names = Array.from({ length: nodes }, (_, i) => `d${i}`);
  const edges: TopologyEdge[] = [];
  for (let i = 1; i < nodes; i++) {
    const parent = Math.floor(random() * i);
    edges.push(edge(`e${edges.length}`, names[i], names[parent]));
  }
  while (edges.length < edgeCount) {
    const a = Math.floor(random() * nodes);
    const b = Math.floor(random() * nodes);
    if (a === b) continue;
    edges.push(edge(`e${edges.length}`, names[a], names[b]));
  }
  return topo(names, edges);
}
