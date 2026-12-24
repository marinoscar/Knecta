import { describe, it, expect } from 'vitest';
import {
  DATASET_DRAW_LIMIT,
  SHARED_METRIC_DRAW_LIMIT,
  drawnAround,
  drawnPartText,
  isLargeOverview,
  mostConnectedDataset,
  overviewToGraph,
} from '../../../components/ontologies/graph/scopedGraph';
import { datasetSources, relatedDatasets } from '../../../components/ontologies/graph/graphModel';
import { datasetOf, largeShape, overviewOf, type Shape } from '../../fixtures/physicalGraph';

const names = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);

describe('isLargeOverview', () => {
  it('draws up to 150 datasets whole', () => {
    expect(isLargeOverview(overviewOf({ datasets: names(150) }))).toBe(false);
    expect(isLargeOverview(overviewOf({ datasets: names(151) }))).toBe(true);
  });

  it('goes by the total when the list was cut', () => {
    const cut = overviewOf({ datasets: names(3) });
    cut.totals.datasets = 2000;
    expect(isLargeOverview(cut)).toBe(true);
  });
});

describe('mostConnectedDataset', () => {
  it('is the dataset with the most relationships, not counting one with itself', () => {
    const shape: Shape = { datasets: ['a', 'b', 'c'], joins: [['a', 'a'], ['a', 'a'], ['b', 'c'], ['c', 'a']] };
    expect(mostConnectedDataset(overviewOf(shape))).toBe('c');
  });

  it('is the first dataset without relationships, and null without datasets', () => {
    expect(mostConnectedDataset(overviewOf({ datasets: ['x', 'y'] }))).toBe('x');
    expect(mostConnectedDataset(overviewOf({ datasets: [] }))).toBeNull();
  });
});

describe('overviewToGraph', () => {
  const shape: Shape = { datasets: ['orders', 'customers', 'regions'], joins: [['orders', 'customers']], metrics: [['revenue', ['orders']], ['orphan', []]] };

  it('has datasets, joins and metrics and no fields', () => {
    const graph = overviewToGraph(overviewOf(shape));
    expect(graph.nodes.map((n) => `${n.label}:${n.name}`)).toEqual(['Dataset:orders', 'Dataset:customers', 'Dataset:regions', 'Metric:revenue', 'Metric:orphan']);
    expect(graph.edges.map((e) => `${e.source}-${e.type}-${e.target}`)).toEqual(['d:orders-RELATES_TO-d:customers', 'm:revenue-USES-d:orders']);
    expect(graph.nodes.find((n) => n.name === 'orphan')?.properties.unresolved).toBe(true);
  });

  it('carries the connection of a dataset and marks a join between two, before and after a dataset is loaded (#648)', () => {
    const two: Shape = { ...shape, joins: [['orders', 'customers'], ['customers', 'regions']], sources: { orders: 'crm', customers: 'lake', regions: 'lake' } };
    for (const loaded of [[], [datasetOf(two, 'customers')]]) {
      const graph = overviewToGraph(overviewOf(two), loaded);
      expect([...datasetSources(graph)]).toEqual([['orders', 'crm'], ['customers', 'lake'], ['regions', 'lake']]);
      expect(relatedDatasets(graph, 'd:customers').map((r) => [r.node.name, r.crossSource])).toEqual([['orders', true], ['regions', false]]);
    }
    const plain = overviewToGraph(overviewOf(shape));
    expect(datasetSources(plain).size).toBe(0);
    expect(plain.edges[0].properties).toEqual({ name: 'orders_to_customers' });
  });

  it('adds fields and join columns of a loaded dataset once, keeping the node ids', () => {
    const graph = overviewToGraph(overviewOf(shape), [datasetOf(shape, 'orders'), datasetOf(shape, 'customers')]);
    const joins = graph.edges.filter((e) => e.type === 'RELATES_TO');
    expect(joins).toHaveLength(1);
    expect(joins[0]).toMatchObject({ source: 'd:orders', target: 'd:customers', properties: { fromColumns: '["customers_id"]' } });
    expect(graph.edges.filter((e) => e.type === 'USES')).toHaveLength(1);
    expect(graph.edges.filter((e) => e.type === 'HAS_FIELD' && e.source === 'd:orders')).toHaveLength(2);
    const orders = graph.nodes.filter((n) => n.name === 'orders');
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ id: 'd:orders', properties: { source: 'db.sales.orders', fieldCount: 2 } });
  });

  it('ignores indices that point outside a cut list', () => {
    const overview = overviewOf(shape);
    overview.relationships.push({ name: 'gone', from: 0, to: 99 });
    overview.metrics.push({ name: 'cut', label: null, datasets: [42] });
    const graph = overviewToGraph(overview);
    expect(graph.edges.every((e) => graph.nodes.some((n) => n.id === e.source) && graph.nodes.some((n) => n.id === e.target))).toBe(true);
  });
});

describe('drawnAround', () => {
  const graphOf = (shape: Shape) => overviewToGraph(overviewOf(shape));

  it('reaches one or two hops, and leaves disconnected datasets out', () => {
    const graph = graphOf(largeShape(3, 2));
    const one = drawnAround(graph, 'd:orders', 1)!;
    expect(one.visible.has('d:dim_000')).toBe(true);
    expect(one.visible.has('d:regions')).toBe(false);
    expect(one.visible.has('d:archive')).toBe(false);
    const two = drawnAround(graph, 'd:orders', 2)!;
    expect(two.visible.has('d:regions')).toBe(true);
    expect(two.visible.has('d:archive')).toBe(false);
  });

  it('draws a disconnected dataset alone', () => {
    const part = drawnAround(graphOf(largeShape(3, 2)), 'd:archive', 2)!;
    expect([...part.visible]).toEqual(['d:archive']);
    expect(part).toMatchObject({ datasets: 1, datasetsLeftOut: 0, metricsLeftOut: 0 });
  });

  it('centres on a metric and draws the datasets it uses', () => {
    const part = drawnAround(graphOf(largeShape(3, 2)), 'm:returns_per_region', 1)!;
    expect([...part.visible].sort()).toEqual(['d:orders', 'd:regions', 'm:returns_per_region']);
  });

  it('draws at most 150 datasets, the centre among them, and counts the rest', () => {
    const part = drawnAround(graphOf(largeShape(200, 0)), 'd:orders', 1)!;
    expect(DATASET_DRAW_LIMIT).toBe(150);
    expect(part.datasets).toBe(150);
    expect([...part.visible].filter((id) => id.startsWith('d:'))).toHaveLength(150);
    expect(part.visible.has('d:orders')).toBe(true);
    // 200 neighbours, 149 places beside the centre.
    expect(part.datasetsLeftOut).toBe(51);
  });

  it('draws at most 150 metrics over several datasets, and always the centre', () => {
    const metrics = Array.from({ length: 160 }, (_, i): [string, string[]] => [`m${i}`, ['a', 'b']]);
    const graph = graphOf({ datasets: ['a', 'b'], metrics });
    const part = drawnAround(graph, 'd:a', 1)!;
    expect([...part.visible].filter((id) => id.startsWith('m:'))).toHaveLength(SHARED_METRIC_DRAW_LIMIT);
    expect(part.metricsLeftOut).toBe(10);
    expect(drawnAround(graph, 'm:m159', 1)!.visible.has('m:m159')).toBe(true);
  });

  it('is null for a node it does not know', () => {
    expect(drawnAround(graphOf(largeShape(1, 0)), 'd:nothing', 1)).toBeNull();
  });
});

describe('drawnPartText', () => {
  it('says how much is drawn', () => {
    expect(drawnPartText({ visible: new Set(), datasets: 7, datasetsLeftOut: 0, metricsLeftOut: 0 }, 2000, 'orders')).toBe('Showing 7 of 2,000 datasets, around orders.');
  });

  it('says what was left out by the limits', () => {
    const text = drawnPartText({ visible: new Set(), datasets: 150, datasetsLeftOut: 51, metricsLeftOut: 1 }, 500, 'orders');
    expect(text).toContain('51 more within reach are not drawn: the limit is 150.');
    expect(text).toContain('1 metric is not drawn.');
    expect(drawnPartText({ visible: new Set(), datasets: 150, datasetsLeftOut: 1, metricsLeftOut: 3 }, 500, 'x')).toContain('1 more within reach is not drawn');
  });
});
