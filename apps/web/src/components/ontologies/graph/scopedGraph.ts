/**
 * The dataset graph of a large ontology (#698), built from the overview
 * (`GET /graph/overview`: no fields, no YAML) and the datasets loaded one by
 * one (`GET /graph/datasets/:name`), and the part of it that is drawn: what
 * lies around one node, at most 150 datasets.
 *
 * The overview has no node ids, so nodes are identified by kind and name;
 * a loaded dataset is mapped onto the same ids and its node keeps its place.
 *
 * Pure: no React, MUI or graph library.
 */
import type { GraphEdge, GraphNode, OntologyGraph, OntologyGraphDataset, OntologyGraphOverview } from '../../../types';
import { focusNodeIds } from './graphModel';

/** Datasets on the canvas at once, as in the business views. Up to this many, the whole graph is drawn. */
export const DATASET_DRAW_LIMIT = 150;
/** Metrics over several datasets are drawn one by one: at most this many. */
export const SHARED_METRIC_DRAW_LIMIT = 150;

export const datasetNodeId = (name: string) => `d:${name}`;
export const metricNodeId = (name: string) => `m:${name}`;

/** Too many datasets to draw at once. */
export function isLargeOverview(overview: OntologyGraphOverview): boolean {
  return Math.max(overview.totals.datasets, overview.datasets.length) > DATASET_DRAW_LIMIT;
}

function canonicalId(node: GraphNode): string {
  if (node.label === 'Dataset') return datasetNodeId(node.name);
  if (node.label === 'Metric') return metricNodeId(node.name);
  return node.id;
}

const relationshipKey = (name: unknown, source: string, target: string) => JSON.stringify([String(name ?? ''), source, target]);

/** The overview as a graph; loaded datasets bring their properties, fields and join columns. */
export function overviewToGraph(overview: OntologyGraphOverview, loaded: OntologyGraphDataset[] = []): OntologyGraph {
  const nodes = new Map<string, GraphNode>();
  overview.datasets.forEach((d) => {
    const id = datasetNodeId(d.name);
    nodes.set(id, { id, label: 'Dataset', name: d.name, properties: { label: d.label ?? '', fieldCount: d.fieldCount, ...(d.sourceKey ? { sourceKey: d.sourceKey } : {}) } });
  });
  overview.metrics.forEach((m) => {
    const id = metricNodeId(m.name);
    nodes.set(id, { id, label: 'Metric', name: m.name, properties: { label: m.label ?? '', ...(m.datasets.length === 0 ? { unresolved: true } : {}) } });
  });

  const edges = new Map<string, GraphEdge>();
  const joins = new Set<string>();
  for (const detail of loaded) {
    // The ids of this answer, mapped onto ours.
    const ids = new Map<string, string>();
    for (const node of [detail.dataset, ...detail.related, ...detail.metrics]) ids.set(node.id, canonicalId(node));
    const own = canonicalId(detail.dataset);
    nodes.set(own, { ...detail.dataset, id: own, properties: { ...detail.dataset.properties, fieldCount: nodes.get(own)?.properties.fieldCount ?? detail.fields.length } });
    for (const metric of detail.metrics) nodes.set(canonicalId(metric), { ...metric, id: canonicalId(metric) });
    for (const other of detail.related) {
      const id = canonicalId(other);
      if (!nodes.has(id)) nodes.set(id, { ...other, id });
    }
    for (const field of detail.fields) {
      nodes.set(field.id, field);
      edges.set(`f:${field.id}`, { id: `f:${field.id}`, source: own, target: field.id, type: 'HAS_FIELD', properties: {} });
    }
    for (const edge of [...detail.relationships, ...detail.metricEdges]) {
      const source = ids.get(edge.source);
      const target = ids.get(edge.target);
      if (!source || !target) continue;
      if (edge.type === 'USES') {
        const id = `u:${source}>${target}`;
        edges.set(id, { ...edge, id, source, target });
      } else if (edge.type === 'RELATES_TO') {
        joins.add(relationshipKey(edge.properties?.name, source, target));
        edges.set(edge.id, { ...edge, source, target });
      }
    }
  }

  overview.relationships.forEach((r, i) => {
    const from = overview.datasets[r.from];
    const to = overview.datasets[r.to];
    if (!from || !to) return;
    const source = datasetNodeId(from.name);
    const target = datasetNodeId(to.name);
    // Already there, with its columns.
    if (joins.has(relationshipKey(r.name, source, target))) return;
    edges.set(`r:${i}`, { id: `r:${i}`, source, target, type: 'RELATES_TO', properties: { name: r.name, ...(r.crossSource ? { crossSource: true } : {}) } });
  });
  overview.metrics.forEach((m) => {
    for (const index of m.datasets) {
      const dataset = overview.datasets[index];
      if (!dataset) continue;
      const source = metricNodeId(m.name);
      const target = datasetNodeId(dataset.name);
      const id = `u:${source}>${target}`;
      if (!edges.has(id)) edges.set(id, { id, source, target, type: 'USES', properties: {} });
    }
  });
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}

/** The dataset with the most relationships (the first of them, else the first dataset); null without any. */
export function mostConnectedDataset(overview: OntologyGraphOverview): string | null {
  const degree = overview.datasets.map(() => 0);
  for (const { from, to } of overview.relationships) {
    if (from === to) continue;
    if (from in degree) degree[from] += 1;
    if (to in degree) degree[to] += 1;
  }
  let best = 0;
  degree.forEach((d, i) => {
    if (d > degree[best]) best = i;
  });
  return overview.datasets[best]?.name ?? null;
}

export interface DrawnPart {
  /** Ids of the dataset and metric nodes drawn. */
  visible: ReadonlySet<string>;
  datasets: number;
  /** Datasets within reach that are left out, by the limit. */
  datasetsLeftOut: number;
  /** Metrics over several datasets that are left out, by the limit. */
  metricsLeftOut: number;
}

/** What is drawn around a node: everything within `depth` hops, nearest first, up to the limits. Null for an unknown node. */
export function drawnAround(graph: OntologyGraph, centreId: string, depth: number, limit = DATASET_DRAW_LIMIT): DrawnPart | null {
  const reached = focusNodeIds(graph, centreId, depth);
  if (!reached) return null;
  const labels = new Map(graph.nodes.map((n) => [n.id, n.label]));
  const visible = new Set<string>();
  const metrics: string[] = [];
  let datasets = 0;
  let datasetsLeftOut = 0;
  // Nearest first: the set keeps the order in which the nodes were reached.
  for (const id of reached) {
    if (labels.get(id) === 'Metric') metrics.push(id);
    else if (datasets < limit) {
      visible.add(id);
      datasets += 1;
    } else datasetsLeftOut += 1;
  }
  const uses = new Map<string, string[]>();
  for (const edge of graph.edges) if (edge.type === 'USES') uses.set(edge.source, [...(uses.get(edge.source) ?? []), edge.target]);
  let shared = 0;
  let metricsLeftOut = 0;
  for (const id of metrics) {
    const targets = uses.get(id) ?? [];
    if (id !== centreId && !targets.some((t) => visible.has(t))) metricsLeftOut += 1;
    else if (targets.length > 1 && id !== centreId && shared >= SHARED_METRIC_DRAW_LIMIT) metricsLeftOut += 1;
    else {
      visible.add(id);
      if (targets.length > 1) shared += 1;
    }
  }
  return { visible, datasets, datasetsLeftOut, metricsLeftOut };
}

const nf = new Intl.NumberFormat('en');

/** What the canvas does not show, in words: always said when the graph is drawn in part. */
export function drawnPartText(part: DrawnPart, total: number, centre: string): string {
  const parts = [`Showing ${nf.format(part.datasets)} of ${nf.format(total)} datasets, around ${centre}.`];
  if (part.datasetsLeftOut > 0) {
    parts.push(`${nf.format(part.datasetsLeftOut)} more within reach ${part.datasetsLeftOut === 1 ? 'is' : 'are'} not drawn: the limit is ${DATASET_DRAW_LIMIT}.`);
  }
  if (part.metricsLeftOut > 0) parts.push(`${nf.format(part.metricsLeftOut)} ${part.metricsLeftOut === 1 ? 'metric is' : 'metrics are'} not drawn.`);
  return parts.join(' ');
}
