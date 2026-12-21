import { describe, it, expect } from 'vitest';
import {
  buildElements,
  parseColumns,
  countElements,
  legendEntries,
} from '../../../components/ontologies/graph/graphModel';
import type { OntologyGraph, GraphNode, GraphEdge } from '../../../types';

const node = (
  id: string,
  label: GraphNode['label'],
  name: string,
  properties: Record<string, unknown> = {},
): GraphNode => ({ id, label, name, properties });

const edge = (
  id: string,
  source: string,
  target: string,
  type: string,
  properties: Record<string, unknown> = {},
): GraphEdge => ({ id, source, target, type, properties });

const full: OntologyGraph = {
  nodes: [
    node('d1', 'Dataset', 'orders'),
    node('d2', 'Dataset', 'customers'),
    node('f1', 'Field', 'orders.id'),
    node('f2', 'Field', 'customers.id'),
    node('m1', 'Metric', 'revenue'),
  ],
  edges: [
    edge('e1', 'd1', 'd2', 'RELATES_TO', { name: 'orders_customers', fromColumns: '["cid"]', toColumns: 'id' }),
    edge('e2', 'd1', 'f1', 'HAS_FIELD'),
    edge('e3', 'd2', 'f2', 'HAS_FIELD'),
    edge('e4', 'm1', 'd1', 'USES'),
  ],
};

const ids = (els: ReturnType<typeof buildElements>, group: 'nodes' | 'edges') =>
  els.filter((e) => e.group === group).map((e) => e.data.id);

describe('buildElements filters', () => {
  it('keeps only datasets and dataset-dataset edges when both toggles are off', () => {
    const els = buildElements(full, { showFields: false, showMetrics: false });
    expect(ids(els, 'nodes')).toEqual(['d1', 'd2']);
    expect(ids(els, 'edges')).toEqual(['e1']);
  });

  it('lists fields inside the dataset cards when showFields only: no field nodes, no HAS_FIELD edges', () => {
    const els = buildElements(full, { showFields: true, showMetrics: false });
    expect(ids(els, 'nodes')).toEqual(['d1', 'd2']);
    expect(ids(els, 'edges')).toEqual(['e1']);
    const d1 = els.find((e) => e.data.id === 'd1')!;
    expect(d1.classes).toBe('dataset open');
    expect(d1.data.cardLines).toContain('orders.id');
  });

  it('adds metrics and USES edges when showMetrics only', () => {
    const els = buildElements(full, { showFields: false, showMetrics: true });
    expect(ids(els, 'nodes')).toEqual(['d1', 'd2', 'm1']);
    expect(ids(els, 'edges')).toEqual(['e1', 'e4']);
  });

  it('keeps datasets and metrics when both toggles are on (fields inside cards)', () => {
    const els = buildElements(full, { showFields: true, showMetrics: true });
    expect(ids(els, 'nodes')).toEqual(['d1', 'd2', 'm1']);
    expect(ids(els, 'edges')).toEqual(['e1', 'e4']);
  });

  it('drops edges whose end is filtered out, including dangling ends', () => {
    const g: OntologyGraph = {
      nodes: [node('d1', 'Dataset', 'a')],
      edges: [edge('x', 'd1', 'missing', 'RELATES_TO')],
    };
    const els = buildElements(g, { showFields: true, showMetrics: true });
    expect(ids(els, 'edges')).toEqual([]);
  });

  it('returns [] for an empty graph', () => {
    expect(buildElements({ nodes: [], edges: [] }, { showFields: true, showMetrics: true })).toEqual([]);
  });
});

describe('buildElements ordering and ids', () => {
  it('puts nodes before edges, each in input order', () => {
    const els = buildElements(full, { showFields: true, showMetrics: true });
    const groups = els.map((e) => e.group);
    const firstEdge = groups.indexOf('edges');
    expect(groups.slice(0, firstEdge).every((g) => g === 'nodes')).toBe(true);
    expect(groups.slice(firstEdge).every((g) => g === 'edges')).toBe(true);
  });

  it('is deterministic', () => {
    const o = { showFields: true, showMetrics: true };
    expect(buildElements(full, o)).toEqual(buildElements(full, o));
  });

  it('keeps the original objects by reference', () => {
    const els = buildElements(full, { showFields: true, showMetrics: true });
    const n = els.find((e) => e.data.id === 'd1')!;
    const e = els.find((x) => x.data.id === 'e1')!;
    expect(n.data.graphNode).toBe(full.nodes[0]);
    expect(e.data.graphEdge).toBe(full.edges[0]);
  });
});

describe('node data', () => {
  const build = (n: GraphNode) =>
    buildElements({ nodes: [n], edges: [] }, { showFields: false, showMetrics: true })[0];

  it('never draws a field as a node', () => {
    expect(buildElements({ nodes: [node('n', 'Field', 'nm')], edges: [] }, { showFields: true, showMetrics: true })).toEqual([]);
  });

  it.each([
    ['Dataset', 'dataset'],
    ['Metric', 'metric'],
  ] as const)('maps label %s to kind %s and classes', (label, kind) => {
    const el = build(node('n', label, 'nm'));
    expect(el.group).toBe('nodes');
    expect(el.data.kind).toBe(kind);
    expect(el.classes).toBe(kind);
    expect(el.data.name).toBe('nm');
  });

  it('falls back to name when there is no label property', () => {
    const el = build(node('n', 'Dataset', 'orders'));
    expect(el.data.displayLabel).toBe('orders');
    expect(el.data.label).toBe('orders');
  });

  it('ignores empty or non-string label properties', () => {
    expect(build(node('n', 'Dataset', 'orders', { label: '' })).data.displayLabel).toBe('orders');
    expect(build(node('n', 'Dataset', 'orders', { label: 42 })).data.displayLabel).toBe('orders');
  });

  it('adds the technical name on a second line when label differs', () => {
    const el = build(node('n', 'Dataset', 'orders', { label: 'Orders' }));
    expect(el.data.displayLabel).toBe('Orders');
    expect(el.data.label).toBe('Orders\norders');
  });

  it('does not repeat the name when label equals name', () => {
    const el = build(node('n', 'Dataset', 'orders', { label: 'orders' }));
    expect(el.data.label).toBe('orders');
  });
});

describe('edge data', () => {
  const build = (type: string, properties: Record<string, unknown> = {}) =>
    buildElements(
      { nodes: [node('a', 'Dataset', 'a'), node('b', 'Dataset', 'b')], edges: [edge('e', 'a', 'b', type, properties)] },
      { showFields: true, showMetrics: true },
    ).find((x) => x.group === 'edges')!;

  it.each([
    ['RELATES_TO', 'relates'],
    ['USES', 'uses'],
    ['HAS_FIELD', 'hasField'],
  ])('maps %s to %s', (type, kind) => {
    const el = build(type);
    expect(el.data.kind).toBe(kind);
    expect(el.classes).toBe(kind);
    expect(el.data.type).toBe(type);
    expect(el.data.source).toBe('a');
    expect(el.data.target).toBe('b');
    expect(el.data.id).toBe('e');
  });

  it('keeps an unknown type as relates with its original type', () => {
    const el = build('SOMETHING_ELSE');
    expect(el.data.kind).toBe('relates');
    expect(el.data.type).toBe('SOMETHING_ELSE');
  });

  it('reads name and parses columns', () => {
    const el = build('RELATES_TO', { name: 'j', fromColumns: ['x', 'y'], toColumns: 'p, q' });
    expect(el.data.name).toBe('j');
    expect(el.data.fromColumns).toEqual(['x', 'y']);
    expect(el.data.toColumns).toEqual(['p', 'q']);
  });

  it('defaults name to empty string and columns to []', () => {
    const el = build('RELATES_TO', { name: 5 });
    expect(el.data.name).toBe('');
    expect(el.data.fromColumns).toEqual([]);
    expect(el.data.toColumns).toEqual([]);
  });
});

describe('parseColumns', () => {
  it('accepts a real array, trimming and dropping empties', () => {
    expect(parseColumns([' a ', '', 'b', '  '])).toEqual(['a', 'b']);
  });

  it('accepts a JSON string array', () => {
    expect(parseColumns('["a","b"]')).toEqual(['a', 'b']);
  });

  it('accepts a comma string', () => {
    expect(parseColumns('a, b')).toEqual(['a', 'b']);
    expect(parseColumns('a,,b, ')).toEqual(['a', 'b']);
  });

  it('returns [] for an empty string', () => {
    expect(parseColumns('')).toEqual([]);
  });

  it('returns [] for non-string, non-array input', () => {
    expect(parseColumns(undefined)).toEqual([]);
    expect(parseColumns(null)).toEqual([]);
    expect(parseColumns(42)).toEqual([]);
    expect(parseColumns({ a: 1 })).toEqual([]);
  });

  it('does not throw on malformed JSON and returns []', () => {
    expect(() => parseColumns('["a",')).not.toThrow();
    expect(parseColumns('["a",')).toEqual([]);
  });
});

describe('countElements', () => {
  it('counts kinds and joins (relates edges only)', () => {
    const els = buildElements(full, { showFields: true, showMetrics: true });
    expect(countElements(els)).toEqual({ datasets: 2, metrics: 1, fields: 2, joins: 1 });
  });

  it('counts only visible elements', () => {
    const els = buildElements(full, { showFields: false, showMetrics: false });
    expect(countElements(els)).toEqual({ datasets: 2, metrics: 0, fields: 0, joins: 1 });
  });

  it('returns zeros for no elements', () => {
    expect(countElements([])).toEqual({ datasets: 0, metrics: 0, fields: 0, joins: 0 });
  });
});

describe('legendEntries', () => {
  it('returns [] for an empty graph', () => {
    expect(legendEntries(buildElements({ nodes: [], edges: [] }, { showFields: true, showMetrics: true }))).toEqual([]);
  });

  it('lists Dataset only for datasets without edges', () => {
    const g: OntologyGraph = { nodes: [node('d1', 'Dataset', 'a')], edges: [] };
    expect(legendEntries(buildElements(g, { showFields: false, showMetrics: false }))).toEqual([
      { key: 'dataset', label: 'Dataset' },
    ]);
  });

  it('lists Dataset and Join for a datasets-only graph with joins', () => {
    const els = buildElements(full, { showFields: false, showMetrics: false });
    expect(legendEntries(els)).toEqual([
      { key: 'dataset', label: 'Dataset' },
      { key: 'relates', label: 'Join' },
    ]);
  });

  it('lists every entry in fixed order for a full graph', () => {
    const els = buildElements(full, { showFields: true, showMetrics: true });
    expect(legendEntries(els)).toEqual([
      { key: 'dataset', label: 'Dataset' },
      { key: 'metric', label: 'Metric' },
      { key: 'relates', label: 'Join' },
      { key: 'uses', label: 'Uses' },
    ]);
  });
});
