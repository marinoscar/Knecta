// The Physical view rules (BO.9 appendix, former #197 and #199): join labels,
// fields inside cards, metric grouping, counts and legend.
import { describe, it, expect } from 'vitest';
import {
  buildElements,
  countElements,
  countText,
  fieldLines,
  fieldsByDataset,
  joinLabel,
  legendEntries,
  metricGroupId,
} from '../../../components/ontologies/graph/graphModel';
import type { GraphEdge, GraphNode, OntologyGraph } from '../../../types';

const node = (id: string, label: GraphNode['label'], name: string, properties: Record<string, unknown> = {}): GraphNode => ({ id, label, name, properties });
const edge = (id: string, source: string, target: string, type: string, properties: Record<string, unknown> = {}): GraphEdge => ({ id, source, target, type, properties });
const byId = (els: ReturnType<typeof buildElements>, id: string) => els.find((e) => e.data.id === id);

describe('joinLabel', () => {
  it('writes one pair as a = b', () => expect(joinLabel(['customer_id'], ['id'])).toBe('customer_id = id'));
  it('writes a same-name pair once', () => expect(joinLabel(['customer_id'], ['customer_id'])).toBe('customer_id'));
  it('joins composite pairs, two at most, then +N', () => {
    expect(joinLabel(['a', 'b'], ['x', 'b'])).toBe('a = x, b');
    expect(joinLabel(['a', 'b', 'c', 'd'], ['w', 'x', 'y', 'z'])).toBe('a = w, b = x +2');
  });
  it('falls back to the relationship name, then nothing', () => {
    expect(joinLabel([], [], 'orders_customers')).toBe('orders_customers');
    expect(joinLabel([], [])).toBe('');
  });

  it('labels RELATES_TO edges from both input forms, and can be switched off', () => {
    const g: OntologyGraph = {
      nodes: [node('d1', 'Dataset', 'orders'), node('d2', 'Dataset', 'customers')],
      edges: [
        edge('json', 'd1', 'd2', 'RELATES_TO', { fromColumns: '["customer_id"]', toColumns: '["id"]' }),
        edge('comma', 'd2', 'd1', 'RELATES_TO', { fromColumns: 'id, region', toColumns: 'customer_id, region' }),
      ],
    };
    const els = buildElements(g, { showFields: false, showMetrics: true });
    expect(byId(els, 'json')!.data.label).toBe('customer_id = id');
    expect(byId(els, 'comma')!.data.label).toBe('id = customer_id, region');
    const off = buildElements(g, { showFields: false, showMetrics: true, showJoinLabels: false });
    expect(byId(off, 'json')!.data.label).toBe('');
  });
});

describe('fields inside dataset cards', () => {
  const graph: OntologyGraph = {
    nodes: [
      node('d1', 'Dataset', 'orders', { label: 'Orders', primaryKey: '["order_id"]' }),
      node('d2', 'Dataset', 'customers'),
      node('f1', 'Field', 'amount', { name: 'amount' }),
      node('f2', 'Field', 'order_id', { name: 'order_id' }),
      node('f3', 'Field', 'ordered_at', { name: 'ordered_at', isTime: true }),
      node('f4', 'Field', 'id', { name: 'id', datasetName: 'customers' }), // no HAS_FIELD edge
    ],
    edges: [edge('h1', 'd1', 'f1', 'HAS_FIELD'), edge('h2', 'd1', 'f2', 'HAS_FIELD'), edge('h3', 'd1', 'f3', 'HAS_FIELD'), edge('j', 'd1', 'd2', 'RELATES_TO')],
  };

  it('matches fields by HAS_FIELD and by datasetName when the edge is missing', () => {
    const fields = fieldsByDataset(graph);
    expect(fields.get('d1')!.map((f) => f.name)).toEqual(['order_id', 'amount', 'ordered_at']);
    expect(fields.get('d2')!.map((f) => f.name)).toEqual(['id']);
  });

  it('lists primary keys first with a key marker, time fields with a clock marker', () => {
    expect(fieldLines(fieldsByDataset(graph).get('d1')!)).toEqual(['PK order_id', 'amount', '\u23F1 ordered_at']);
  });

  it('caps the list with +N more', () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ name: `f${i}`, isKey: false, isTime: false, node: node(`x${i}`, 'Field', `f${i}`) }));
    const lines = fieldLines(many, 12);
    expect(lines).toHaveLength(13);
    expect(lines[12]).toBe('+3 more');
  });

  it('opens every card with showFields, drawing no field node and no HAS_FIELD edge', () => {
    const els = buildElements(graph, { showFields: true, showMetrics: true });
    expect(els.filter((e) => e.data.kind === 'field' || e.data.kind === 'hasField')).toEqual([]);
    const orders = byId(els, 'd1')!;
    expect(orders.classes).toBe('dataset open');
    expect(orders.data.cardLines).toEqual(['Orders', 'orders', '\u2500'.repeat(12), 'PK order_id', 'amount', '\u23F1 ordered_at']);
    expect(byId(els, 'd2')!.classes).toBe('dataset open');
  });

  it('opens one card from the expanded set with showFields off', () => {
    const els = buildElements(graph, { showFields: false, showMetrics: true, expanded: new Set(['d2']) });
    expect(byId(els, 'd1')!.classes).toBe('dataset');
    expect(byId(els, 'd2')!.classes).toBe('dataset open');
    expect(byId(els, 'd2')!.data.cardLines).toContain('id');
  });

  it('counts the fields listed and keeps Field and Has field out of the legend', () => {
    const els = buildElements(graph, { showFields: true, showMetrics: true });
    expect(countElements(els)).toEqual({ datasets: 2, metrics: 0, fields: 4, joins: 1 });
    expect(legendEntries(els).map((e) => e.key)).toEqual(['dataset', 'relates']);
    expect(countText(countElements(els), { showMetrics: true })).toBe('2 datasets \u00b7 1 join \u00b7 4 fields');
  });
});

describe('metric grouping', () => {
  const metrics = (n: number, ds: string) => Array.from({ length: n }, (_, i) => node(`m${ds}${i}`, 'Metric', `metric_${ds}_${i}`));
  const withMetrics = (single: number): OntologyGraph => {
    const ms = metrics(single, 'a');
    return {
      nodes: [node('a', 'Dataset', 'orders'), node('b', 'Dataset', 'customers'), ...ms, node('multi', 'Metric', 'revenue_per_customer')],
      edges: [
        ...ms.map((m) => edge(`u-${m.id}`, m.id, 'a', 'USES')),
        edge('mu1', 'multi', 'a', 'USES'),
        edge('mu2', 'multi', 'b', 'USES'),
      ],
    };
  };

  it('keeps metrics at the threshold', () => {
    const els = buildElements(withMetrics(6), { showFields: false, showMetrics: true });
    expect(byId(els, metricGroupId('a'))).toBeUndefined();
    expect(els.filter((e) => e.data.kind === 'metric')).toHaveLength(7);
  });

  it('keeps metrics below the threshold', () => {
    const els = buildElements(withMetrics(3), { showFields: false, showMetrics: true });
    expect(els.filter((e) => e.data.kind === 'metric')).toHaveLength(4);
  });

  it('groups single-dataset metrics above the threshold into one node with one uses edge; multi-dataset metrics stay', () => {
    const els = buildElements(withMetrics(7), { showFields: false, showMetrics: true });
    const group = byId(els, metricGroupId('a'))!;
    expect(group.data).toMatchObject({ kind: 'metricGroup', label: '7 metrics', datasetId: 'a' });
    expect(group.classes).toBe('metricGroup');
    expect(els.filter((e) => e.data.kind === 'metric').map((e) => e.data.id)).toEqual(['multi']);
    expect(els.filter((e) => e.group === 'edges' && e.data.source === metricGroupId('a'))).toHaveLength(1);
    expect(countElements(els).metrics).toBe(8);
    expect(legendEntries(els).map((e) => e.key)).toContain('metricGroup');
  });

  it('honours a custom threshold', () => {
    const els = buildElements(withMetrics(3), { showFields: false, showMetrics: true, metricGroupThreshold: 2 });
    expect(byId(els, metricGroupId('a'))!.data.label).toBe('3 metrics');
  });

  it('expands a group from expandedGroups', () => {
    const els = buildElements(withMetrics(7), { showFields: false, showMetrics: true, expandedGroups: new Set(['a']) });
    expect(byId(els, metricGroupId('a'))).toBeUndefined();
    expect(els.filter((e) => e.data.kind === 'metric')).toHaveLength(8);
  });

  it('hides metrics and groups alike with showMetrics off', () => {
    const els = buildElements(withMetrics(7), { showFields: false, showMetrics: false });
    expect(els.filter((e) => e.data.kind === 'metric' || e.data.kind === 'metricGroup')).toEqual([]);
  });
});
