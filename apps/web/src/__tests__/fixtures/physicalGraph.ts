/**
 * The dataset graph of a made-up sales warehouse, in the shapes of
 * `GET /graph/overview`, `/graph/datasets/:name` and `/graph` (#698).
 */
import type { OntologyGraph, OntologyGraphDataset, OntologyGraphOverview } from '../../types';

export interface Shape {
  /** Dataset names, in the order of the overview. */
  datasets: string[];
  /** Relationships as pairs of names. */
  joins?: Array<[string, string]>;
  /** Metrics and the datasets they use. */
  metrics?: Array<[string, string[]]>;
  /** The connection (source key) of a dataset, by name (#648). */
  sources?: Record<string, string>;
}

const between = (sources: Shape['sources'], from: string, to: string) => !!sources?.[from] && !!sources[to] && sources[from] !== sources[to];

export function overviewOf({ datasets, joins = [], metrics = [], sources }: Shape, ontologyId = 'o1'): OntologyGraphOverview {
  const at = (name: string) => datasets.indexOf(name);
  return {
    ontologyId,
    datasets: datasets.map((name) => ({ name, label: null, fieldCount: 2, ...(sources?.[name] ? { sourceKey: sources[name] } : {}) })),
    relationships: joins.map(([from, to]) => ({ name: `${from}_to_${to}`, from: at(from), to: at(to), ...(between(sources, from, to) ? { crossSource: true as const } : {}) })),
    metrics: metrics.map(([name, uses]) => ({ name, label: null, datasets: uses.map(at) })),
    totals: { datasets: datasets.length, fields: datasets.length * 2, relationships: joins.length, metrics: metrics.length },
    truncated: false,
  };
}

const node = (name: string, sources?: Shape['sources']) => ({
  id: `neo-d-${name}`,
  label: 'Dataset' as const,
  name,
  properties: { source: `db.sales.${name}`, ...(sources?.[name] ? { sourceKey: sources[name] } : {}) },
});
const metricNode = (name: string) => ({ id: `neo-m-${name}`, label: 'Metric' as const, name, properties: {} });

export function datasetOf({ joins = [], metrics = [], sources }: Shape, name: string, truncated = false): OntologyGraphDataset {
  const mine = joins.filter((pair) => pair.includes(name));
  const uses = metrics.filter(([, ds]) => ds.includes(name));
  return {
    dataset: node(name, sources),
    fields: [`${name}_id`, 'amount'].map((field) => ({
      id: `neo-f-${name}-${field}`,
      label: 'Field' as const,
      name: field,
      properties: { name: field, description: `About ${name}.${field}` },
    })),
    relationships: mine.map(([from, to]) => ({
      id: `neo-r-${from}-${to}`,
      source: `neo-d-${from}`,
      target: `neo-d-${to}`,
      type: 'RELATES_TO',
      properties: { name: `${from}_to_${to}`, fromColumns: `["${to}_id"]`, toColumns: '["id"]', ...(sources ? { crossSource: between(sources, from, to) } : {}) },
    })),
    related: [...new Set(mine.flat().filter((other) => other !== name))].map((other) => node(other, sources)),
    metrics: uses.map(([metric]) => metricNode(metric)),
    metricEdges: uses.map(([metric]) => ({ id: `neo-u-${metric}`, source: `neo-m-${metric}`, target: `neo-d-${name}`, type: 'USES', properties: {} })),
    truncated,
  };
}

export function fullGraphOf(shape: Shape): OntologyGraph {
  const details = shape.datasets.map((name) => datasetOf(shape, name));
  return {
    nodes: [...details.flatMap((d) => [d.dataset, ...d.fields]), ...(shape.metrics ?? []).map(([name]) => metricNode(name))],
    edges: [
      ...details.flatMap((d) => [
        ...d.fields.map((f) => ({ id: `h-${f.id}`, source: d.dataset.id, target: f.id, type: 'HAS_FIELD', properties: {} })),
        ...d.metricEdges,
      ]),
      ...details.flatMap((d) => d.relationships.filter((r) => r.source === d.dataset.id)),
    ],
  };
}

const numbered = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}_${String(i).padStart(3, '0')}`);

/**
 * More than 150 datasets: `orders` is the hub with `neighbours` around it,
 * `regions` is two hops away, `archive` is joined to nothing, and the rest
 * are filler so that the ontology is large.
 */
export function largeShape(neighbours = 5, filler = 160): Shape {
  const around = numbered('dim', neighbours);
  return {
    datasets: ['orders', ...around, 'regions', 'archive', ...numbered('other', filler)],
    joins: [...around.map((name): [string, string] => ['orders', name]), [around[0], 'regions']],
    metrics: [
      ['revenue', ['orders']],
      ['returns_per_region', ['orders', 'regions']],
    ],
  };
}
