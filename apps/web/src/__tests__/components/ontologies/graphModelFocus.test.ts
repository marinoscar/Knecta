import { describe, it, expect } from 'vitest';
import { buildElements, focusNodeIds, metricGroupId, relatedDatasets } from '../../../components/ontologies/graph/graphModel';
import type { GraphViewOptions } from '../../../components/ontologies/graph/graphModel';
import type { GraphEdge, GraphNode, OntologyGraph } from '../../../types';

const node = (id: string, label: GraphNode['label'], name: string, properties: Record<string, unknown> = {}): GraphNode => ({
  id,
  label,
  name,
  properties,
});
const edge = (id: string, source: string, target: string, type: string, properties: Record<string, unknown> = {}): GraphEdge => ({
  id,
  source,
  target,
  type,
  properties,
});

/**
 * orders -> customers -> regions (chain), items -> orders (edge into orders),
 * revenue USES orders, f1 is a field of orders, lonely has no edges.
 */
const graph: OntologyGraph = {
  nodes: [
    node('orders', 'Dataset', 'orders', { label: 'Orders' }),
    node('customers', 'Dataset', 'customers'),
    node('regions', 'Dataset', 'regions'),
    node('items', 'Dataset', 'order_items'),
    node('lonely', 'Dataset', 'lonely'),
    node('revenue', 'Metric', 'revenue'),
    node('f1', 'Field', 'orders.amount', { name: 'amount' }),
  ],
  edges: [
    edge('j1', 'orders', 'customers', 'RELATES_TO', { fromColumns: '["customer_id"]', toColumns: '["id"]' }),
    edge('j2', 'customers', 'regions', 'RELATES_TO', { fromColumns: 'region_id', toColumns: 'id' }),
    edge('j3', 'items', 'orders', 'RELATES_TO', { fromColumns: 'order_id', toColumns: 'id' }),
    edge('u1', 'revenue', 'orders', 'USES'),
    edge('h1', 'orders', 'f1', 'HAS_FIELD'),
  ],
};

const base: GraphViewOptions = { showFields: false, showMetrics: true };
const nodeIds = (opts: GraphViewOptions) =>
  buildElements(graph, opts)
    .filter((el) => el.group === 'nodes')
    .map((el) => String(el.data.id))
    .sort();
const edgeIds = (opts: GraphViewOptions) =>
  buildElements(graph, opts)
    .filter((el) => el.group === 'edges')
    .map((el) => String(el.data.id))
    .sort();

describe('focus mode (graphModel)', () => {
  it('keeps the 1-hop neighbourhood over joins in either direction and metrics through uses', () => {
    expect(nodeIds({ ...base, focus: { nodeId: 'orders', depth: 1 } })).toEqual(['customers', 'items', 'orders', 'revenue']);
    expect(edgeIds({ ...base, focus: { nodeId: 'orders', depth: 1 } })).toEqual(['j1', 'j3', 'u1']);
  });

  it('reaches two hops at depth 2', () => {
    expect(nodeIds({ ...base, focus: { nodeId: 'orders', depth: 2 } })).toEqual(['customers', 'items', 'orders', 'regions', 'revenue']);
    expect(nodeIds({ ...base, focus: { nodeId: 'regions', depth: 1 } })).toEqual(['customers', 'regions']);
    expect(nodeIds({ ...base, focus: { nodeId: 'regions', depth: 2 } })).toEqual(['customers', 'orders', 'regions']);
  });

  it('is direction-agnostic: an edge pointing into the node counts', () => {
    expect(nodeIds({ ...base, focus: { nodeId: 'items', depth: 1 } })).toEqual(['items', 'orders']);
    expect(nodeIds({ ...base, focus: { nodeId: 'revenue', depth: 1 } })).toEqual(['orders', 'revenue']);
  });

  it('lists the fields of a kept dataset only with showFields', () => {
    const open = buildElements(graph, { ...base, showFields: true, focus: { nodeId: 'customers', depth: 1 } });
    const orders = open.find((el) => el.data.id === 'orders')!;
    expect(orders.data.open).toBe(true);
    expect(orders.data.cardLines).toContain('amount');
    const closed = buildElements(graph, { ...base, focus: { nodeId: 'customers', depth: 1 } });
    expect(closed.find((el) => el.data.id === 'orders')!.data.open).toBe(false);
  });

  it('draws the whole graph for an unknown id or no focus', () => {
    const all = nodeIds(base);
    expect(nodeIds({ ...base, focus: { nodeId: 'nope', depth: 1 } })).toEqual(all);
    expect(nodeIds({ ...base, focus: null })).toEqual(all);
  });

  it('keeps an isolated node alone', () => {
    expect(nodeIds({ ...base, focus: { nodeId: 'lonely', depth: 2 } })).toEqual(['lonely']);
    expect(edgeIds({ ...base, focus: { nodeId: 'lonely', depth: 2 } })).toEqual([]);
  });

  it('focuses a metric group on its dataset and keeps the group', () => {
    const many: OntologyGraph = {
      nodes: [...graph.nodes, ...[1, 2, 3, 4, 5, 6, 7].map((i) => node(`m${i}`, 'Metric', `m${i}`))],
      edges: [...graph.edges, ...[1, 2, 3, 4, 5, 6, 7].map((i) => edge(`mu${i}`, `m${i}`, 'regions', 'USES'))],
    };
    const ids = buildElements(many, { ...base, focus: { nodeId: metricGroupId('regions'), depth: 1 } })
      .filter((el) => el.group === 'nodes')
      .map((el) => String(el.data.id))
      .sort();
    expect(ids).toEqual(['customers', 'mg:regions', 'regions']);
    // A focus that does not reach the group's metrics drops the group.
    const far = buildElements(many, { ...base, focus: { nodeId: 'items', depth: 1 } }).map((el) => String(el.data.id));
    expect(far).not.toContain('mg:regions');
  });

  it('exposes the reached ids', () => {
    expect([...focusNodeIds(graph, 'orders', 1)!].sort()).toEqual(['customers', 'items', 'orders', 'revenue']);
    expect(focusNodeIds(graph, 'nope', 1)).toBeNull();
  });
});

describe('relatedDatasets', () => {
  it('lists joined datasets in either direction with the join read from the given side', () => {
    const related = relatedDatasets(graph, 'orders');
    expect(related.map((r) => [r.node.id, r.displayLabel, r.join])).toEqual([
      ['customers', 'customers', 'customer_id = id'],
      ['items', 'order_items', 'id = order_id'],
    ]);
  });

  it('ignores uses and field edges, and is empty for a dataset with no joins', () => {
    expect(relatedDatasets(graph, 'lonely')).toEqual([]);
    expect(relatedDatasets(graph, 'regions').map((r) => r.node.id)).toEqual(['customers']);
  });
});
