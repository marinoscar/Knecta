/**
 * Pure view model for the ontology graph.
 *
 * Holds the filtering, labelling and counting rules of the graph view so they
 * can be unit-tested independently of the drawing library. This module must
 * not import React, MUI or any graph library: types only.
 */
import type { OntologyGraph, GraphNode, GraphEdge } from '../../../types';

export type ElementKind = 'dataset' | 'metric' | 'field';
export type EdgeKind = 'relates' | 'uses' | 'hasField';

export interface GraphElement {
  group: 'nodes' | 'edges';
  /**
   * nodes: id, kind, name, displayLabel, label (text drawn), graphNode
   * edges: id, source, target, kind, type, name, fromColumns, toColumns, graphEdge
   */
  data: Record<string, unknown>;
  /** Space-separated: the kind, plus state classes added by later issues. */
  classes?: string;
}

export interface GraphViewOptions {
  showFields: boolean;
  showMetrics: boolean;
}

export interface LegendEntry {
  key: ElementKind | EdgeKind;
  label: string;
}

const NODE_KINDS: Record<GraphNode['label'], ElementKind> = {
  Dataset: 'dataset',
  Metric: 'metric',
  Field: 'field',
};

const EDGE_KINDS: Record<string, EdgeKind> = {
  RELATES_TO: 'relates',
  USES: 'uses',
  HAS_FIELD: 'hasField',
};

const LEGEND_ORDER: LegendEntry[] = [
  { key: 'dataset', label: 'Dataset' },
  { key: 'metric', label: 'Metric' },
  { key: 'field', label: 'Field' },
  { key: 'relates', label: 'Join' },
  { key: 'uses', label: 'Uses' },
  { key: 'hasField', label: 'Has field' },
];

function nodeKind(node: GraphNode): ElementKind | undefined {
  return NODE_KINDS[node.label];
}

function edgeKind(edge: GraphEdge): EdgeKind {
  return EDGE_KINDS[edge.type] ?? 'relates';
}

function isNodeVisible(kind: ElementKind | undefined, opts: GraphViewOptions): boolean {
  if (kind === 'dataset') return true;
  if (kind === 'field') return opts.showFields;
  if (kind === 'metric') return opts.showMetrics;
  return false;
}

function displayLabelOf(node: GraphNode): string {
  const label = node.properties?.label;
  return typeof label === 'string' && label.length > 0 ? label : node.name;
}

function toTrimmedStrings(values: unknown[]): string[] {
  return values
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
}

/**
 * Parse a column list from an edge property. Accepts a real array, a
 * JSON-encoded string array (the API form) or a comma-joined string (the
 * join plan form). Anything else returns []. Never throws.
 */
export function parseColumns(value: unknown): string[] {
  if (Array.isArray(value)) return toTrimmedStrings(value);
  if (typeof value !== 'string') return [];
  const text = value.trim();
  if (text.length === 0) return [];
  if (text.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(text);
      return Array.isArray(parsed) ? toTrimmedStrings(parsed) : [];
    } catch {
      return [];
    }
  }
  return toTrimmedStrings(text.split(','));
}

/** Build the elements drawn for an ontology graph under the given view options. */
export function buildElements(graph: OntologyGraph, opts: GraphViewOptions): GraphElement[] {
  const nodes: GraphElement[] = [];
  const keptIds = new Set<string>();

  for (const node of graph.nodes ?? []) {
    const kind = nodeKind(node);
    if (!kind || !isNodeVisible(kind, opts)) continue;
    keptIds.add(node.id);
    const displayLabel = displayLabelOf(node);
    nodes.push({
      group: 'nodes',
      data: {
        id: node.id,
        kind,
        name: node.name,
        displayLabel,
        label: displayLabel !== node.name ? `${displayLabel}\n${node.name}` : displayLabel,
        graphNode: node,
      },
      classes: kind,
    });
  }

  const edges: GraphElement[] = [];
  for (const edge of graph.edges ?? []) {
    if (!keptIds.has(edge.source) || !keptIds.has(edge.target)) continue;
    const kind = edgeKind(edge);
    const name = edge.properties?.name;
    edges.push({
      group: 'edges',
      data: {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        kind,
        type: edge.type,
        name: typeof name === 'string' ? name : '',
        fromColumns: parseColumns(edge.properties?.fromColumns),
        toColumns: parseColumns(edge.properties?.toColumns),
        graphEdge: edge,
      },
      classes: kind,
    });
  }

  return [...nodes, ...edges];
}

/** Count the nodes by kind and the joins (relates edges) among the elements. */
export function countElements(elements: GraphElement[]): {
  datasets: number;
  metrics: number;
  fields: number;
  joins: number;
} {
  const counts = { datasets: 0, metrics: 0, fields: 0, joins: 0 };
  for (const el of elements) {
    const kind = el.data.kind;
    if (el.group === 'nodes') {
      if (kind === 'dataset') counts.datasets += 1;
      else if (kind === 'metric') counts.metrics += 1;
      else if (kind === 'field') counts.fields += 1;
    } else if (kind === 'relates') {
      counts.joins += 1;
    }
  }
  return counts;
}

/** Legend entries for the node and edge kinds present, in a fixed order. */
export function legendEntries(elements: GraphElement[]): LegendEntry[] {
  const present = new Set<unknown>(elements.map((el) => el.data.kind));
  return LEGEND_ORDER.filter((entry) => present.has(entry.key));
}
