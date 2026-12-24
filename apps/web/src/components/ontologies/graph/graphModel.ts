/**
 * Pure view model for the ontology graph.
 *
 * Holds the filtering, labelling and counting rules of the graph view so they
 * can be unit-tested independently of the drawing library. This module must
 * not import React, MUI or any graph library: types only.
 */
import type { OntologyGraph, GraphNode, GraphEdge } from '../../../types';

export type ElementKind = 'dataset' | 'metric' | 'field' | 'metricGroup';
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
  /** List every dataset's fields inside its card (no field nodes are drawn). */
  showFields: boolean;
  showMetrics: boolean;
  /** Join columns as labels on join lines. Default true. */
  showJoinLabels?: boolean;
  /** Field lines in an open card before "+N more". Default 12. */
  maxFieldsPerCard?: number;
  /** Dataset node ids opened one by one (double tap), whatever `showFields` says. */
  expanded?: ReadonlySet<string>;
  /** More single-dataset metrics than this on one dataset collapse into one group. Default 6. */
  metricGroupThreshold?: number;
  /** Dataset node ids whose metric group is expanded into its metrics. */
  expandedGroups?: ReadonlySet<string>;
  /**
   * Focus mode (BO.17): keep only the nodes within `depth` hops of `nodeId`
   * over join (`RELATES_TO`) and `USES` edges, in either direction. A metric
   * group id focuses on its dataset. An unknown id behaves as no focus.
   */
  focus?: GraphFocus | null;
  /**
   * A large ontology (#698): only these node ids are drawn, and a dataset card
   * says how many fields it has (`properties.fieldCount`), as they may not be loaded.
   */
  visible?: ReadonlySet<string>;
}

export interface GraphFocus {
  nodeId: string;
  depth: 1 | 2;
}

export const DEFAULT_MAX_FIELDS_PER_CARD = 12;
export const DEFAULT_METRIC_GROUP_THRESHOLD = 6;
/** Plain text markers a canvas can draw (no icon font). */
export const KEY_MARKER = 'PK ';
export const TIME_MARKER = '\u23F1 ';
export const metricGroupId = (datasetId: string) => `mg:${datasetId}`;

/** One field listed inside an open dataset card. */
export interface CardField {
  name: string;
  isKey: boolean;
  isTime: boolean;
  node: GraphNode;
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
  { key: 'metricGroup', label: 'Metric group' },
  { key: 'relates', label: 'Join' },
  { key: 'uses', label: 'Uses' },
];

function nodeKind(node: GraphNode): ElementKind | undefined {
  return NODE_KINDS[node.label];
}

function edgeKind(edge: GraphEdge): EdgeKind {
  return EDGE_KINDS[edge.type] ?? 'relates';
}

function isNodeVisible(kind: ElementKind | undefined, opts: GraphViewOptions): boolean {
  if (kind === 'dataset') return true;
  if (kind === 'metric') return opts.showMetrics;
  // Fields are listed inside their dataset card, never drawn as nodes.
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

/**
 * The label of a join line: `customer_id = id` for one pair, `customer_id`
 * when both sides have the same name, pairs joined with ", " up to two then
 * " +N" for a composite key; the relationship name when there are no
 * columns; nothing when there is neither.
 */
export function joinLabel(fromColumns: string[], toColumns: string[], name = ''): string {
  const count = Math.max(fromColumns.length, toColumns.length);
  if (count === 0) return name;
  const pairs: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const a = fromColumns[i];
    const b = toColumns[i];
    if (a && b) pairs.push(a === b ? a : `${a} = ${b}`);
    else pairs.push(a || b);
  }
  const shown = pairs.slice(0, 2).join(', ');
  return pairs.length > 2 ? `${shown} +${pairs.length - 2}` : shown;
}

function isTrue(value: unknown): boolean {
  return value === true || value === 'true';
}

/**
 * The fields of each dataset, matched through HAS_FIELD (source = dataset)
 * or, when the edge is missing, `properties.datasetName`. Primary-key fields
 * first (in key order), then the rest in input order.
 */
export function fieldsByDataset(graph: OntologyGraph): Map<string, CardField[]> {
  const datasets = (graph.nodes ?? []).filter((n) => n.label === 'Dataset');
  const fields = (graph.nodes ?? []).filter((n) => n.label === 'Field');
  const byId = new Map(fields.map((f) => [f.id, f]));
  const owner = new Map<string, string>();
  const datasetIds = new Set(datasets.map((d) => d.id));
  for (const edge of graph.edges ?? []) {
    if (edge.type === 'HAS_FIELD' && datasetIds.has(edge.source) && byId.has(edge.target)) owner.set(edge.target, edge.source);
  }
  const byName = new Map(datasets.map((d) => [d.name, d.id]));
  for (const f of fields) {
    if (owner.has(f.id)) continue;
    const ds = byName.get(String(f.properties?.datasetName ?? ''));
    if (ds) owner.set(f.id, ds);
  }
  const result = new Map<string, CardField[]>();
  for (const ds of datasets) {
    const keys = parseColumns(ds.properties?.primaryKey);
    const own = fields.filter((f) => owner.get(f.id) === ds.id);
    const list = own.map((f) => {
      const name = String(f.properties?.name ?? '') || f.name;
      return { name, isKey: keys.includes(name), isTime: isTrue(f.properties?.isTime), node: f };
    });
    const keyed = keys.flatMap((k) => list.filter((f) => f.name === k));
    result.set(ds.id, [...keyed, ...list.filter((f) => !f.isKey)]);
  }
  return result;
}

/** One line of an open card per field, with markers, capped with "+N more". */
export function fieldLines(fields: CardField[], max = DEFAULT_MAX_FIELDS_PER_CARD): string[] {
  const lines = fields.slice(0, max).map((f) => `${f.isKey ? KEY_MARKER : ''}${f.isTime ? TIME_MARKER : ''}${f.name}`);
  if (fields.length > max) lines.push(`+${fields.length - max} more`);
  return lines;
}

/**
 * Ids of the graph nodes within `depth` hops of `nodeId` over `RELATES_TO`
 * and `USES` edges, either direction (the node included). A metric group id
 * (`mg:<dataset>`) starts from its dataset. Null when the node is unknown.
 */
export function focusNodeIds(graph: OntologyGraph, nodeId: string, depth: number): Set<string> | null {
  const ids = new Set((graph.nodes ?? []).map((n) => n.id));
  const start = !ids.has(nodeId) && nodeId.startsWith('mg:') ? nodeId.slice(3) : nodeId;
  if (!ids.has(start)) return null;
  const adjacent = new Map<string, string[]>();
  const link = (a: string, b: string) => adjacent.set(a, [...(adjacent.get(a) ?? []), b]);
  for (const edge of graph.edges ?? []) {
    if (edge.type !== 'RELATES_TO' && edge.type !== 'USES') continue;
    link(edge.source, edge.target);
    link(edge.target, edge.source);
  }
  const reached = new Set([start]);
  let frontier = [start];
  for (let hop = 0; hop < depth && frontier.length > 0; hop += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const other of adjacent.get(id) ?? []) {
        if (reached.has(other) || !ids.has(other)) continue;
        reached.add(other);
        next.push(other);
      }
    }
    frontier = next;
  }
  return reached;
}

const fieldCountText = (n: number) => (n === 0 ? 'No fields' : `${n.toLocaleString('en')} ${n === 1 ? 'field' : 'fields'}`);

/** Build the elements drawn for an ontology graph under the given view options. */
export function buildElements(graph: OntologyGraph, opts: GraphViewOptions): GraphElement[] {
  const nodes: GraphElement[] = [];
  const keptIds = new Set<string>();
  const showJoinLabels = opts.showJoinLabels !== false;
  const maxFields = opts.maxFieldsPerCard ?? DEFAULT_MAX_FIELDS_PER_CARD;
  const threshold = opts.metricGroupThreshold ?? DEFAULT_METRIC_GROUP_THRESHOLD;
  const fields = fieldsByDataset(graph);
  const focused = opts.visible ?? (opts.focus ? focusNodeIds(graph, opts.focus.nodeId, opts.focus.depth) : null);

  // Metrics that use exactly one dataset, per dataset: grouped above the threshold.
  const nodeById = new Map((graph.nodes ?? []).map((n) => [n.id, n]));
  const usesTargets = new Map<string, Set<string>>();
  for (const edge of graph.edges ?? []) {
    if (edge.type !== 'USES' || nodeById.get(edge.target)?.label !== 'Dataset') continue;
    if (!usesTargets.has(edge.source)) usesTargets.set(edge.source, new Set());
    usesTargets.get(edge.source)!.add(edge.target);
  }
  const singles = new Map<string, GraphNode[]>();
  for (const node of graph.nodes ?? []) {
    if (node.label !== 'Metric') continue;
    const targets = usesTargets.get(node.id);
    if (!targets || targets.size !== 1) continue;
    const ds = [...targets][0];
    singles.set(ds, [...(singles.get(ds) ?? []), node]);
  }
  const grouped = new Map<string, string>(); // metric id -> dataset id
  if (opts.showMetrics) {
    for (const [ds, metrics] of singles) {
      if (metrics.length > threshold && !opts.expandedGroups?.has(ds)) {
        for (const m of metrics) grouped.set(m.id, ds);
      }
    }
  }

  for (const node of graph.nodes ?? []) {
    const kind = nodeKind(node);
    if (!kind || !isNodeVisible(kind, opts) || grouped.has(node.id)) continue;
    if (focused && !focused.has(node.id)) continue;
    keptIds.add(node.id);
    const displayLabel = displayLabelOf(node);
    const head = displayLabel !== node.name ? [displayLabel, node.name] : [displayLabel];
    const open = kind === 'dataset' && (opts.showFields || !!opts.expanded?.has(node.id));
    const own = kind === 'dataset' ? (fields.get(node.id) ?? []) : [];
    const listed = open ? fieldLines(own, maxFields) : [];
    const fieldTotal = opts.visible && kind === 'dataset' ? Number(node.properties?.fieldCount ?? 0) : 0;
    const note = opts.visible && kind === 'dataset' ? fieldCountText(fieldTotal) : undefined;
    const cardLines = open
      ? [...head, '\u2500'.repeat(12), ...(listed.length > 0 ? listed : [note ?? 'No fields'])]
      : [...head, ...(note ? [note] : [])];
    nodes.push({
      group: 'nodes',
      data: {
        id: node.id,
        kind,
        name: node.name,
        displayLabel,
        label: cardLines.join('\n'),
        cardLines,
        ...(note ? { note } : {}),
        open,
        fieldCount: open ? own.length : 0,
        fields: kind === 'dataset' ? own : undefined,
        graphNode: node,
      },
      classes: open ? `${kind} open` : kind,
    });
  }

  // One node per collapsed group, joined to its dataset.
  const groupEdges: GraphElement[] = [];
  for (const [ds, metrics] of singles) {
    if (!keptIds.has(ds) || !metrics.every((m) => grouped.get(m.id) === ds)) continue;
    if (metrics.length === 0 || !grouped.has(metrics[0].id)) continue;
    if (focused && !metrics.some((m) => focused.has(m.id))) continue;
    const id = metricGroupId(ds);
    keptIds.add(id);
    nodes.push({
      group: 'nodes',
      data: { id, kind: 'metricGroup', name: `${metrics.length} metrics`, displayLabel: `${metrics.length} metrics`, label: `${metrics.length} metrics`, datasetId: ds, metrics, cardLines: [`${metrics.length} metrics`] },
      classes: 'metricGroup',
    });
    groupEdges.push({ group: 'edges', data: { id: `${id}:uses`, source: id, target: ds, kind: 'uses', type: 'USES', name: '', label: '' }, classes: 'uses' });
  }

  const edges: GraphElement[] = [];
  for (const edge of graph.edges ?? []) {
    if (!keptIds.has(edge.source) || !keptIds.has(edge.target)) continue;
    const kind = edgeKind(edge);
    const name = typeof edge.properties?.name === 'string' ? edge.properties.name : '';
    const fromColumns = parseColumns(edge.properties?.fromColumns);
    const toColumns = parseColumns(edge.properties?.toColumns);
    edges.push({
      group: 'edges',
      data: {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        kind,
        type: edge.type,
        name,
        fromColumns,
        toColumns,
        ...(isTrue(edge.properties?.crossSource) ? { crossSource: true } : {}),
        label: kind === 'relates' && showJoinLabels ? joinLabel(fromColumns, toColumns, name) : '',
        graphEdge: edge,
      },
      classes: kind,
    });
  }

  return [...nodes, ...edges, ...groupEdges];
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
      if (kind === 'dataset') {
        counts.datasets += 1;
        counts.fields += Number(el.data.fieldCount ?? 0);
      } else if (kind === 'metric') counts.metrics += 1;
      else if (kind === 'metricGroup') counts.metrics += Array.isArray(el.data.metrics) ? el.data.metrics.length : 0;
      else if (kind === 'field') counts.fields += 1;
    } else if (kind === 'relates') {
      counts.joins += 1;
    }
  }
  return counts;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Toolbar count text: `7 datasets · 7 joins`, plus metrics and fields when shown. It counts what is drawn. */
export function countText(counts: ReturnType<typeof countElements>, opts: Pick<GraphViewOptions, 'showMetrics'>): string {
  const parts = [plural(counts.datasets, 'dataset'), plural(counts.joins, 'join')];
  if (opts.showMetrics && counts.metrics > 0) parts.push(plural(counts.metrics, 'metric'));
  if (counts.fields > 0) parts.push(plural(counts.fields, 'field'));
  return parts.join(' \u00b7 ');
}

/** Legend entries for the node and edge kinds present, in a fixed order. */
export function legendEntries(elements: GraphElement[]): LegendEntry[] {
  const present = new Set<unknown>(elements.map((el) => el.data.kind));
  return LEGEND_ORDER.filter((entry) => present.has(entry.key));
}

/** The connection each dataset is on (a source key, #648), by dataset name. Empty for a graph built before that was stored. */
export function datasetSources(graph: OntologyGraph | null | undefined): Map<string, string> {
  const keys = new Map<string, string>();
  for (const n of graph?.nodes ?? []) {
    const key = n.label === 'Dataset' ? n.properties?.sourceKey : null;
    if (typeof key === 'string' && key) keys.set(n.name, key);
  }
  return keys;
}

/** The datasets are on more than one connection: only then is a connection named. */
export const hasSeveralSources = (keys: ReadonlyMap<string, string>): boolean => new Set(keys.values()).size > 1;

/** A dataset joined to another one, for "Related datasets" in the inspector. */
export interface RelatedDataset {
  node: GraphNode;
  displayLabel: string;
  /** The join as `fromColumn = toColumn`, from the dataset's side (see `joinLabel`). */
  join: string;
  edgeId: string;
  /** The two datasets are on different connections. */
  crossSource: boolean;
}

/**
 * Datasets joined to `datasetId` by a `RELATES_TO` edge, in either
 * direction, sorted by display label. The join text reads from the given
 * dataset's side. A self-join is listed once.
 */
export function relatedDatasets(graph: OntologyGraph, datasetId: string): RelatedDataset[] {
  const byId = new Map((graph.nodes ?? []).map((n) => [n.id, n]));
  const related: RelatedDataset[] = [];
  for (const edge of graph.edges ?? []) {
    if (edge.type !== 'RELATES_TO') continue;
    if (edge.source !== datasetId && edge.target !== datasetId) continue;
    const outgoing = edge.source === datasetId;
    const other = byId.get(outgoing ? edge.target : edge.source);
    if (!other || other.label !== 'Dataset') continue;
    const from = parseColumns(edge.properties?.fromColumns);
    const to = parseColumns(edge.properties?.toColumns);
    const name = typeof edge.properties?.name === 'string' ? edge.properties.name : '';
    related.push({
      node: other,
      displayLabel: displayLabelOf(other),
      join: outgoing ? joinLabel(from, to, name) : joinLabel(to, from, name),
      edgeId: edge.id,
      crossSource: isTrue(edge.properties?.crossSource),
    });
  }
  return related.sort((a, b) => a.displayLabel.localeCompare(b.displayLabel));
}
