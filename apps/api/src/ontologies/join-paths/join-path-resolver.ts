/**
 * Join path resolver: pure, deterministic graph algorithms over an ontology's
 * dataset topology (DA2.5, epic #108 section 6.4).
 *
 * No Neo4j, no LLM. Given the datasets a question needs, it returns the join
 * tree that connects them through declared RELATES_TO relationships, at any
 * depth up to a limit, with bridge datasets, alternatives when the choice is
 * ambiguous, and direction labels for the fan-out guard.
 *
 * Relationship direction convention: `fromDataset` is the many side and
 * `toDataset` is the one side.
 */

/** A declared relationship between two datasets (a RELATES_TO edge). */
export interface TopologyEdge {
  relationshipName: string;
  /** Many side. */
  fromDataset: string;
  /** One side. */
  toDataset: string;
  fromColumns: string[];
  toColumns: string[];
  aiContext?: string;
  /** The two datasets are in different connections (#649): never a join in SQL. */
  crossSource?: true;
  /** Of a `crossSource` relationship: whether it may join results of two connections. */
  usable?: boolean;
  /** Why it may not: neither checked nor accepted by a person, or the connection of an end is not known. */
  blockedBy?: 'not_checked' | 'source_unknown';
}

/** The dataset graph as Neo4j holds it: the topology, and the relationships that join only once a person accepts them (#1345). */
export interface StoredTopology extends OntologyTopology {
  heldBack?: TopologyEdge[];
}

/** Dataset names and declared relationships of one ontology. */
export interface OntologyTopology {
  datasets: string[];
  edges: TopologyEdge[];
  /** Source key per dataset, for the datasets whose graph node states it (several connections, #648). */
  sourceKeys?: Record<string, string>;
}

/** Marks the relationships of a topology that cross from one connection to another (`AnswerSources`). */
export interface TopologyMarker {
  markTopology(topology: OntologyTopology): OntologyTopology;
}

export type JoinTreeEdge = TopologyEdge;

export interface JoinTree {
  /** Required datasets (in request order, de-duplicated) followed by bridge datasets (sorted). */
  datasets: string[];
  /** Tree members that were not required. */
  bridgeDatasets: string[];
  /** Edges in join order: breadth-first from the first required dataset. */
  edges: JoinTreeEdge[];
}

export type JoinResolutionStatus =
  | 'ok'
  | 'ambiguous'
  | 'not_connected'
  | 'unknown_dataset';

export interface JoinResolution {
  status: JoinResolutionStatus;
  /** When `ok`. */
  tree?: JoinTree;
  /** When `ambiguous`: every candidate of minimum size, ordered by relationship names, at most `maxAlternatives`. */
  alternatives?: JoinTree[];
  /** When `ambiguous`: true when more candidates existed than were returned. */
  alternativesTruncated?: boolean;
  /** When `unknown_dataset`. */
  unknown?: string[];
  /** When `not_connected`: required pairs with no path within the depth limit. */
  disconnected?: Array<[string, string]>;
  /** When `not_connected`: relationships between connections that would connect them but may not be used. */
  blocked?: JoinTreeEdge[];
}

export interface ResolveOptions {
  /** Maximum number of hops between two required datasets. Default 6. */
  maxDepth?: number;
  /** Maximum alternatives returned when ambiguous. Default 5. */
  maxAlternatives?: number;
  /** The connections of the model, when it has several (read by `JoinPathResolverService.resolve`). */
  sources?: TopologyMarker;
}

export type JoinDirection = 'many_to_one' | 'one_to_many';

export interface LabeledJoinEdge extends JoinTreeEdge {
  /** Seen walking outward from the measure dataset. */
  direction: JoinDirection;
  /** Dataset the walk comes from. */
  walkFrom: string;
  /** Dataset the walk goes to. */
  walkTo: string;
}

export interface DirectionLabels {
  measureDataset: string;
  edges: LabeledJoinEdge[];
  /** True when any step is one-to-many (rows of the measure dataset can be multiplied). */
  fanOutRisk: boolean;
}

export const DEFAULT_MAX_DEPTH = 6;
export const DEFAULT_MAX_ALTERNATIVES = 5;

/** Caps that keep enumeration bounded on dense graphs. Deterministic either way. */
const MAX_PATHS_PER_PAIR = 8;
const MAX_PATH_COMBINATIONS = 256;
const MAX_CANDIDATES_ENUMERATED = 64;

// ─── helpers ────────────────────────────────────────────────────────────────

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const pairKey = (a: string, b: string): string =>
  a <= b ? `${a}\u0000${b}` : `${b}\u0000${a}`;

const edgeSortKey = (e: TopologyEdge): string =>
  [
    e.relationshipName,
    e.fromDataset,
    e.toDataset,
    e.fromColumns.join(','),
    e.toColumns.join(','),
  ].join('\u0000');

const compareEdges = (a: TopologyEdge, b: TopologyEdge): number =>
  cmp(edgeSortKey(a), edgeSortKey(b));

interface Graph {
  /** Sorted neighbour lists (no self loops). */
  neighbours: Map<string, string[]>;
  /** Parallel relationships per unordered dataset pair, sorted. Self loops keyed by (x, x). */
  pairEdges: Map<string, TopologyEdge[]>;
}

function buildGraph(topology: OntologyTopology): Graph {
  const neighbourSets = new Map<string, Set<string>>();
  const pairEdges = new Map<string, TopologyEdge[]>();
  for (const name of topology.datasets) neighbourSets.set(name, new Set());

  for (const edge of topology.edges) {
    const { fromDataset: a, toDataset: b } = edge;
    if (!neighbourSets.has(a) || !neighbourSets.has(b)) continue;
    const key = pairKey(a, b);
    const list = pairEdges.get(key) ?? [];
    list.push(edge);
    pairEdges.set(key, list);
    if (a !== b) {
      neighbourSets.get(a)!.add(b);
      neighbourSets.get(b)!.add(a);
    }
  }

  const neighbours = new Map<string, string[]>();
  for (const [name, set] of neighbourSets) {
    neighbours.set(name, [...set].sort(cmp));
  }
  for (const list of pairEdges.values()) list.sort(compareEdges);
  return { neighbours, pairEdges };
}

interface BfsResult {
  dist: Map<string, number>;
  /** All predecessors on a shortest path, sorted. */
  preds: Map<string, string[]>;
}

function bfs(graph: Graph, source: string, maxDepth: number): BfsResult {
  const dist = new Map<string, number>([[source, 0]]);
  const preds = new Map<string, string[]>([[source, []]]);
  let frontier = [source];
  let depth = 0;
  while (frontier.length > 0 && depth < maxDepth) {
    const next: string[] = [];
    for (const node of frontier) {
      for (const nb of graph.neighbours.get(node) ?? []) {
        const d = dist.get(nb);
        if (d === undefined) {
          dist.set(nb, depth + 1);
          preds.set(nb, [node]);
          next.push(nb);
        } else if (d === depth + 1) {
          preds.get(nb)!.push(node);
        }
      }
    }
    for (const node of next) preds.get(node)!.sort(cmp);
    frontier = next;
    depth++;
  }
  return { dist, preds };
}

/** All shortest node paths from `source` (the BFS root) to `target`, deterministic, capped. */
function shortestPaths(result: BfsResult, target: string, cap: number): string[][] {
  if (!result.dist.has(target)) return [];
  const paths: string[][] = [];
  const walk = (node: string, suffix: string[]): void => {
    if (paths.length >= cap) return;
    const preds = result.preds.get(node)!;
    if (preds.length === 0) {
      paths.push([node, ...suffix]);
      return;
    }
    for (const p of preds) walk(p, [node, ...suffix]);
  };
  walk(target, []);
  return paths;
}

/** Disjoint-set union over string keys. */
class UnionFind {
  private parent = new Map<string, string>();
  find(x: string): string {
    let root = this.parent.get(x) ?? x;
    while (root !== (this.parent.get(root) ?? root)) root = this.parent.get(root)!;
    this.parent.set(x, root);
    return root;
  }
  union(a: string, b: string): boolean {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return false;
    if (cmp(ra, rb) < 0) this.parent.set(rb, ra);
    else this.parent.set(ra, rb);
    return true;
  }
}

/**
 * Turn a union of paths into a tree: break any cycle with a deterministic
 * spanning tree, then prune leaves that are not required.
 */
function toPrunedTree(pairs: Array<[string, string]>, required: Set<string>): Array<[string, string]> {
  const sorted = [...pairs].sort((x, y) => cmp(pairKey(...x), pairKey(...y)));
  const uf = new UnionFind();
  let tree = sorted.filter(([a, b]) => uf.union(a, b));

  for (;;) {
    const degree = new Map<string, number>();
    for (const [a, b] of tree) {
      degree.set(a, (degree.get(a) ?? 0) + 1);
      degree.set(b, (degree.get(b) ?? 0) + 1);
    }
    const prunable = new Set(
      [...degree].filter(([n, d]) => d === 1 && !required.has(n)).map(([n]) => n),
    );
    if (prunable.size === 0) return tree;
    tree = tree.filter(([a, b]) => !prunable.has(a) && !prunable.has(b));
  }
}

function cartesian<T>(lists: T[][], cap: number): T[][] {
  let out: T[][] = [[]];
  for (const list of lists) {
    const next: T[][] = [];
    for (const prefix of out) {
      for (const item of list) {
        next.push([...prefix, item]);
        if (next.length >= cap) break;
      }
      if (next.length >= cap) break;
    }
    out = next;
  }
  return out;
}

/** Order edges breadth-first from `root`; self loops last. */
function orderEdges(edges: TopologyEdge[], root: string): TopologyEdge[] {
  const selfLoops = edges.filter((e) => e.fromDataset === e.toDataset).sort(compareEdges);
  const rest = edges.filter((e) => e.fromDataset !== e.toDataset).sort(compareEdges);
  const ordered: TopologyEdge[] = [];
  const used = new Set<TopologyEdge>();
  const visited = new Set<string>([root]);
  let frontier = [root];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const node of frontier) {
      const touching = rest
        .filter((e) => !used.has(e) && (e.fromDataset === node || e.toDataset === node))
        .sort((a, b) => {
          const oa = a.fromDataset === node ? a.toDataset : a.fromDataset;
          const ob = b.fromDataset === node ? b.toDataset : b.fromDataset;
          return cmp(oa, ob) || compareEdges(a, b);
        });
      for (const e of touching) {
        const other = e.fromDataset === node ? e.toDataset : e.fromDataset;
        if (visited.has(other)) continue;
        used.add(e);
        ordered.push(e);
        visited.add(other);
        next.push(other);
      }
    }
    frontier = next;
  }
  // Anything not reached (should not happen for a connected tree) keeps sorted order.
  for (const e of rest) if (!used.has(e)) ordered.push(e);
  return [...ordered, ...selfLoops];
}

function cloneEdge(e: TopologyEdge): JoinTreeEdge {
  const out: JoinTreeEdge = {
    relationshipName: e.relationshipName,
    fromDataset: e.fromDataset,
    toDataset: e.toDataset,
    fromColumns: [...e.fromColumns],
    toColumns: [...e.toColumns],
  };
  if (e.aiContext !== undefined && e.aiContext !== null && e.aiContext !== '') {
    out.aiContext = e.aiContext;
  }
  if (e.crossSource) {
    out.crossSource = true;
    out.usable = e.usable === true;
    if (e.blockedBy) out.blockedBy = e.blockedBy;
  }
  return out;
}

function buildTree(edges: TopologyEdge[], requiredOrder: string[]): JoinTree {
  const requiredSet = new Set(requiredOrder);
  const members = new Set<string>(requiredOrder);
  for (const e of edges) {
    members.add(e.fromDataset);
    members.add(e.toDataset);
  }
  const bridgeDatasets = [...members].filter((m) => !requiredSet.has(m)).sort(cmp);
  return {
    datasets: [...requiredOrder, ...bridgeDatasets],
    bridgeDatasets,
    edges: orderEdges(edges, requiredOrder[0]).map(cloneEdge),
  };
}

const treeSortKey = (tree: JoinTree): string =>
  [
    tree.edges.map((e) => e.relationshipName).sort(cmp).join('\u0001'),
    tree.datasets.join('\u0001'),
    tree.edges.map(edgeSortKey).sort(cmp).join('\u0001'),
  ].join('\u0002');

// ─── public API ─────────────────────────────────────────────────────────────

/**
 * Resolve the join tree connecting `requiredDatasets` in `topology`.
 *
 * Relationships between connections (`crossSource`) come second: they are
 * used only when the others do not connect the datasets, only when they are
 * `usable`, and as few as possible. The edges of the tree keep the mark.
 */
export function resolveJoinTree(
  topology: OntologyTopology,
  requiredDatasets: string[],
  options: ResolveOptions = {},
): JoinResolution {
  if (!topology.edges.some((e) => e.crossSource)) return resolveOver(topology, requiredDatasets, options);

  const over = (keep: (e: TopologyEdge) => boolean) =>
    resolveOver({ ...topology, edges: topology.edges.filter(keep) }, requiredDatasets, options);
  const within = over((e) => !e.crossSource);
  if (within.status !== 'not_connected') return within;
  const across = over((e) => !e.crossSource || e.usable === true);
  if (across.status !== 'not_connected') return across;
  // Not connected: name the relationships that would do it, so the reason can be given
  const any = over(() => true);
  const blocked = [any.tree, ...(any.alternatives ?? [])]
    .flatMap((t) => t?.edges ?? [])
    .filter((e) => e.crossSource && !e.usable);
  return blocked.length === 0
    ? across
    : { ...across, blocked: [...new Map(blocked.map((e) => [edgeSortKey(e), e])).values()].sort(compareEdges) };
}

const crossings = (tree: JoinTree): number => tree.edges.filter((e) => e.crossSource).length;

/**
 * The algorithm over every edge of `topology`.
 *
 * A dataset listed twice is a self-join by alias: its self-relationships are
 * then included. Otherwise self-relationships are ignored.
 */
function resolveOver(
  topology: OntologyTopology,
  requiredDatasets: string[],
  options: ResolveOptions,
): JoinResolution {
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxAlternatives = options.maxAlternatives ?? DEFAULT_MAX_ALTERNATIVES;

  const known = new Set(topology.datasets);
  const unknown = [...new Set(requiredDatasets.filter((d) => !known.has(d)))];
  if (unknown.length > 0) return { status: 'unknown_dataset', unknown };

  const counts = new Map<string, number>();
  for (const d of requiredDatasets) counts.set(d, (counts.get(d) ?? 0) + 1);
  const required = [...counts.keys()];
  if (required.length === 0) {
    return { status: 'ok', tree: { datasets: [], bridgeDatasets: [], edges: [] } };
  }
  const requiredSet = new Set(required);
  const graph = buildGraph(topology);

  // Self-join choices for datasets required more than once.
  const selfChoices: TopologyEdge[][] = required
    .filter((d) => (counts.get(d) ?? 0) > 1)
    .map((d) => graph.pairEdges.get(pairKey(d, d)) ?? [])
    .filter((list) => list.length > 0);

  // Node-level trees (sets of unordered dataset pairs) of minimum size.
  let nodeTrees: Array<Array<[string, string]>> = [[]];
  if (required.length > 1) {
    const bfsByRequired = new Map(required.map((d) => [d, bfs(graph, d, maxDepth)]));

    const disconnected: Array<[string, string]> = [];
    const terminalEdges: Array<{ a: string; b: string; d: number }> = [];
    for (let i = 0; i < required.length; i++) {
      for (let j = i + 1; j < required.length; j++) {
        const a = required[i];
        const b = required[j];
        const d = bfsByRequired.get(a)!.dist.get(b);
        if (d === undefined) disconnected.push([a, b]);
        else terminalEdges.push({ a, b, d });
      }
    }
    if (disconnected.length > 0) return { status: 'not_connected', disconnected };

    // Minimum spanning tree over shortest-path distances between required datasets.
    terminalEdges.sort(
      (x, y) => x.d - y.d || cmp(pairKey(x.a, x.b), pairKey(y.a, y.b)),
    );
    const uf = new UnionFind();
    const mst = terminalEdges.filter(({ a, b }) => uf.union(a, b));

    // Every combination of shortest paths for the MST pairs.
    const pathOptions = mst.map(({ a, b }) =>
      shortestPaths(bfsByRequired.get(a)!, b, MAX_PATHS_PER_PAIR),
    );
    const combos = cartesian(pathOptions, MAX_PATH_COMBINATIONS);

    const byKey = new Map<string, Array<[string, string]>>();
    for (const combo of combos) {
      const pairs = new Map<string, [string, string]>();
      for (const path of combo) {
        for (let k = 0; k + 1 < path.length; k++) {
          const [x, y] = cmp(path[k], path[k + 1]) <= 0
            ? [path[k], path[k + 1]]
            : [path[k + 1], path[k]];
          pairs.set(pairKey(x, y), [x, y]);
        }
      }
      const tree = toPrunedTree([...pairs.values()], requiredSet);
      const key = tree.map((p) => pairKey(...p)).sort(cmp).join('\u0001');
      if (!byKey.has(key)) byKey.set(key, tree);
    }
    const minSize = Math.min(...[...byKey.values()].map((t) => t.length));
    nodeTrees = [...byKey.entries()]
      .filter(([, t]) => t.length === minSize)
      .sort(([ka], [kb]) => cmp(ka, kb))
      .map(([, t]) => t);
  }

  // Expand each node-level tree into concrete relationships (parallel edges multiply).
  let candidates: JoinTree[] = [];
  let truncated = false;
  for (const nodeTree of nodeTrees) {
    const choices = [
      ...nodeTree.map(([a, b]) => graph.pairEdges.get(pairKey(a, b)) ?? []),
      ...selfChoices,
    ];
    const remaining = MAX_CANDIDATES_ENUMERATED - candidates.length;
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    const total = choices.reduce((n, list) => n * list.length, 1);
    if (total > remaining) truncated = true;
    for (const edges of cartesian(choices, remaining)) {
      candidates.push(buildTree(edges, required));
    }
  }

  if (candidates.some((t) => crossings(t) > 0)) {
    const fewest = Math.min(...candidates.map(crossings));
    candidates = candidates.filter((t) => crossings(t) === fewest);
  }
  candidates.sort((x, y) => cmp(treeSortKey(x), treeSortKey(y)));
  if (candidates.length === 1) return { status: 'ok', tree: candidates[0] };

  const alternatives = candidates.slice(0, maxAlternatives);
  const result: JoinResolution = { status: 'ambiguous', alternatives };
  if (truncated || candidates.length > maxAlternatives) {
    result.alternativesTruncated = true;
  }
  return result;
}

/**
 * Label each edge of `tree` as many-to-one or one-to-many, seen walking
 * outward from `measureDataset` (the dataset whose columns are aggregated).
 * `fromDataset` is the many side. Any one-to-many step is a fan-out risk.
 *
 * A self-relationship is walked from the measure to its alias as
 * many-to-one (for example employee to manager).
 *
 * @throws Error when `measureDataset` is not a member of the tree.
 */
export function labelDirections(tree: JoinTree, measureDataset: string): DirectionLabels {
  if (!tree.datasets.includes(measureDataset)) {
    throw new Error(`Measure dataset "${measureDataset}" is not part of the join tree`);
  }

  const labeled: LabeledJoinEdge[] = [];
  const used = new Set<number>();
  const visited = new Set<string>([measureDataset]);
  let frontier = [measureDataset];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const node of frontier) {
      tree.edges.forEach((e, idx) => {
        if (used.has(idx) || e.fromDataset === e.toDataset) return;
        let walkTo: string;
        if (e.fromDataset === node) walkTo = e.toDataset;
        else if (e.toDataset === node) walkTo = e.fromDataset;
        else return;
        if (visited.has(walkTo)) return;
        used.add(idx);
        visited.add(walkTo);
        next.push(walkTo);
        labeled.push({
          ...e,
          walkFrom: node,
          walkTo,
          direction: e.fromDataset === node ? 'many_to_one' : 'one_to_many',
        });
      });
    }
    frontier = next;
  }

  tree.edges.forEach((e, idx) => {
    if (e.fromDataset !== e.toDataset || used.has(idx)) return;
    labeled.push({
      ...e,
      walkFrom: e.fromDataset,
      walkTo: e.toDataset,
      direction: 'many_to_one',
    });
  });

  return {
    measureDataset,
    edges: labeled,
    fanOutRisk: labeled.some((e) => e.direction === 'one_to_many'),
  };
}
