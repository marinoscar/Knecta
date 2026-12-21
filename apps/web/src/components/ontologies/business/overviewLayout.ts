/**
 * Cluster layout of the Overview (epic #202, BO.12): every entity concept is
 * a dot; the dots of a domain form one cluster, the most connected in the
 * middle, the rest on a sunflower spiral around it; the clusters are packed
 * in rows, largest first. Pure and deterministic (same overview, same
 * positions), and free of DOM and React so it runs in a web worker
 * (`overviewLayout.worker.ts`) or, where workers are missing, on the page.
 */
import type { BusinessOverview } from '../../../services/businessOntology';

/** Distance between neighbouring dots of a cluster. */
export const DOT_SPACING = 16;
/** Space between two clusters (room for the domain name above each). */
export const CLUSTER_GAP = 90;
/** Names drawn besides the dot: the most connected of each domain, then overall, up to this many. */
export const MAX_LABELS = 40;
export const DOT_MIN = 7;
export const DOT_MAX = 26;

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export interface OverviewCluster {
  /** Index into `overview.domains`. */
  domain: number;
  name: string;
  count: number;
  x: number;
  y: number;
  radius: number;
}

export interface OverviewLayout {
  /** Per concept, parallel to `overview.names`. */
  x: number[];
  y: number[];
  size: number[];
  /** Indices of the concepts whose name is drawn. */
  labelled: number[];
  clusters: OverviewCluster[];
}

/** Dots of one domain on a sunflower spiral around (0, 0), most connected first. */
function spiral(count: number): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < count; i += 1) {
    const r = i === 0 ? 0 : DOT_SPACING * Math.sqrt(i + 0.5);
    const a = i * GOLDEN_ANGLE;
    out.push({ x: r * Math.cos(a), y: r * Math.sin(a) });
  }
  return out;
}

export function clusterRadius(count: number): number {
  return DOT_SPACING * Math.sqrt(Math.max(count, 1) + 0.5) + DOT_MAX / 2;
}

/** Row packing of circles of the given radii, rows about `aspect` times wider than the whole is tall. */
function packClusters(radii: number[], aspect: number): Array<{ x: number; y: number }> {
  const area = radii.reduce((sum, r) => sum + (2 * r + CLUSTER_GAP) ** 2, 0);
  const rowWidth = Math.max(Math.sqrt(area * Math.max(aspect, 0.3)), Math.max(0, ...radii) * 2 + CLUSTER_GAP);
  const out: Array<{ x: number; y: number }> = [];
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  for (const r of radii) {
    const d = 2 * r + CLUSTER_GAP;
    if (x > 0 && x + d > rowWidth) {
      y += rowHeight;
      x = 0;
      rowHeight = 0;
    }
    out.push({ x: x + d / 2, y: y + d / 2 });
    x += d;
    rowHeight = Math.max(rowHeight, d);
  }
  return out;
}

/** Lay out the overview. `aspect` is the canvas width over its height. */
export function computeOverviewLayout(overview: BusinessOverview, aspect = 16 / 9): OverviewLayout {
  const n = overview.names.length;
  const x = new Array<number>(n).fill(0);
  const y = new Array<number>(n).fill(0);
  const size = new Array<number>(n).fill(DOT_MIN);
  const maxDegree = Math.max(1, ...overview.degree);
  for (let i = 0; i < n; i += 1) {
    size[i] = Math.round(DOT_MIN + (DOT_MAX - DOT_MIN) * Math.sqrt(Math.max(0, overview.degree[i] ?? 0) / maxDegree));
  }

  // Members of each domain, most connected first (name order breaks ties: `names` is sorted).
  const members = new Map<number, number[]>();
  for (let i = 0; i < n; i += 1) {
    const d = overview.domain[i] ?? -1;
    const list = members.get(d) ?? [];
    list.push(i);
    members.set(d, list);
  }
  const byDegree = (a: number, b: number) => (overview.degree[b] ?? 0) - (overview.degree[a] ?? 0) || a - b;
  const clustersIn = [...members.entries()]
    .map(([domain, list]) => ({ domain, list: list.sort(byDegree) }))
    .sort((a, b) => b.list.length - a.list.length || a.domain - b.domain);

  const radii = clustersIn.map((c) => clusterRadius(c.list.length));
  const centres = packClusters(radii, aspect);
  const clusters: OverviewCluster[] = clustersIn.map((c, k) => {
    const points = spiral(c.list.length);
    c.list.forEach((index, j) => {
      x[index] = Math.round(centres[k].x + points[j].x);
      y[index] = Math.round(centres[k].y + points[j].y);
    });
    return {
      domain: c.domain,
      name: overview.domains[c.domain] ?? 'Unassigned',
      count: c.list.length,
      x: Math.round(centres[k].x),
      y: Math.round(centres[k].y),
      radius: Math.round(radii[k]),
    };
  });

  // Names: the most connected concept of each domain, then the most connected overall.
  const labelled = new Set<number>();
  for (const c of clustersIn) if (c.list.length > 0 && labelled.size < MAX_LABELS) labelled.add(c.list[0]);
  const all = Array.from({ length: n }, (_, i) => i).sort(byDegree);
  for (const i of all) {
    if (labelled.size >= Math.min(MAX_LABELS, n)) break;
    labelled.add(i);
  }

  return { x, y, size, labelled: [...labelled].sort((a, b) => a - b), clusters };
}
