/**
 * Layout of the Overview ("Show every concept"; epic #202 BO.12, #512).
 *
 * Every entity concept gets a position and a reserved box. What is drawn in
 * the box depends on the detail (`show`): a dot, a pill with the name, or a
 * card with attributes. Three arrangements:
 *
 * - `domain`: one block per domain, blocks packed in rows, largest first.
 *   Dots sit on a sunflower spiral, the most connected in the middle; pills
 *   and cards fill grid cells outward from the centre, most connected first.
 * - `grid`: one block per domain, the concepts row by row in name order.
 * - `flow`: columns left to right along the links (breadth-first from the
 *   most connected concept of each connected group), the groups stacked one
 *   under another, the concepts without a link in a grid at the end.
 *
 * On a canvas narrower than tall (a phone), up to `NARROW_MAX_CONCEPTS` pills
 * or cards are laid out one per row instead (`narrow`): the blocks one under
 * another, the flow as an indented outline. The width then fits the canvas at
 * a zoom where the text is readable, and the rest is reached by panning down.
 *
 * Every arrangement reserves the drawn size of the chosen detail, so no two
 * boxes overlap by construction. Pure and deterministic (same overview, same
 * positions), O(n + links), and free of DOM and React, so it runs in a web
 * worker (`overviewLayout.worker.ts`) or, where workers are missing, on the
 * page.
 */
import type { BusinessOverview } from '../../../services/businessOntology';

export type OverviewArrange = 'domain' | 'flow' | 'grid';
export type OverviewShow = 'dots' | 'names' | 'attributes';

export const OVERVIEW_ARRANGES: OverviewArrange[] = ['domain', 'flow', 'grid'];
export const OVERVIEW_SHOWS: OverviewShow[] = ['dots', 'names', 'attributes'];
export const DEFAULT_ARRANGE: OverviewArrange = 'domain';
/** Up to this many concepts the overview opens on names; above, on dots. */
export const NAMES_DEFAULT_MAX = 200;

export function defaultShow(conceptCount: number): OverviewShow {
  return conceptCount <= NAMES_DEFAULT_MAX ? 'names' : 'dots';
}

/** The arrangement in the URL, else the default. */
export function parseArrange(value: string | null | undefined): OverviewArrange {
  return OVERVIEW_ARRANGES.includes(value as OverviewArrange) ? (value as OverviewArrange) : DEFAULT_ARRANGE;
}

/** The detail in the URL, else the default for the number of concepts. */
export function parseShow(value: string | null | undefined, conceptCount: number): OverviewShow {
  return OVERVIEW_SHOWS.includes(value as OverviewShow) ? (value as OverviewShow) : defaultShow(conceptCount);
}

/** Distance between neighbouring dots of a spiral cluster. */
export const DOT_SPACING = 18;
/** Space between two blocks (room for the domain name above each). */
export const CLUSTER_GAP = 90;
/** Concepts whose name is drawn first: the most connected of each domain, then overall, up to this many. */
export const MAX_LABELS = 40;
export const DOT_MIN = 6;
/**
 * The largest dot. Two neighbours of the spiral are at least about
 * 0.87 x DOT_SPACING apart on one axis, so dots up to this size never touch.
 */
export const DOT_MAX = 14;
/** Cell of a dot in the grid and flow arrangements. */
export const DOT_CELL = 20;
/** A pill (detail `names`): the drawn box, in the cell the layout reserves. */
export const PILL = { width: 176, height: 36, cellWidth: 196, cellHeight: 52, dotX: 17, dotRadius: 5 } as const;
/** A card (detail `attributes`): the drawn box, in the cell the layout reserves. */
export const ATTRIBUTE_CARD = { width: 176, height: 148, cellWidth: 196, cellHeight: 172 } as const;
/** Space between a block's border and its cells. */
export const BLOCK_PADDING = 14;
/** Space between two blocks of pills or cards (their titles are wider). */
export const BLOCK_GAP = 120;
/** Space between two columns of the flow, so the lines between them show. */
export const FLOW_COLUMN_GAP = { dots: 40, names: 72, attributes: 72 } as const;
/** Space between two connected groups of the flow. */
export const FLOW_GROUP_GAP = 56;

/** Below this canvas width over height, pills and cards are laid out one per row (`narrow`). */
export const NARROW_ASPECT = 1;
/** Above this many concepts a narrow canvas keeps the wide layout: one per row would be too long to pan. */
export const NARROW_MAX_CONCEPTS = 60;
/** Narrow layout: space between two blocks, one under another (room for the domain name). */
export const NARROW_BLOCK_GAP = 56;
/** Narrow layout of the flow: each link away from the most connected concept is this much further right, up to the cap. */
export const NARROW_FLOW_INDENT = 20;
export const NARROW_FLOW_MAX_INDENTS = 6;

/** Whether the layout is the narrow one: pills or cards, few enough, on a canvas narrower than tall. */
export function isNarrowOverview(conceptCount: number, aspect: number, show: OverviewShow): boolean {
  return show !== 'dots' && aspect < NARROW_ASPECT && conceptCount > 0 && conceptCount <= NARROW_MAX_CONCEPTS;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export interface OverviewCluster {
  /** Index into `overview.domains`. */
  domain: number;
  name: string;
  count: number;
  /** Centre of the block. */
  x: number;
  y: number;
  /** Radius of the circle around the block. */
  radius: number;
}

/** The rectangle of one domain (arrangements `domain` and `grid`). */
export interface OverviewBlock {
  /** Index into `overview.domains`; -1 for the concepts without a link (flow). */
  domain: number;
  name: string;
  count: number;
  /** Top-left corner and size. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OverviewLayout {
  arrange: OverviewArrange;
  show: OverviewShow;
  /**
   * One pill or card per row, for a canvas narrower than tall: the view fits
   * the width at a readable zoom and the rest is reached by panning.
   */
  narrow: boolean;
  /** Per concept, parallel to `overview.names`: the centre of its box. */
  x: number[];
  y: number[];
  /** Per concept: the reserved (and drawn) box. */
  w: number[];
  h: number[];
  /** Per concept: the diameter of its dot, by number of links. */
  size: number[];
  /** The cell the arrangement reserves per concept (grid, flow, and the blocks of pills and cards). */
  cell: { w: number; h: number };
  /** Indices of the concepts whose name is drawn first (at most `MAX_LABELS`). */
  labelled: number[];
  /** One per domain for `domain` and `grid`; none for `flow`. */
  clusters: OverviewCluster[];
  /** One rectangle per domain for `domain` and `grid`; none for `flow`. */
  blocks: OverviewBlock[];
  /** Flow only: the rectangle around the concepts without a link, when there are any. */
  unconnected: OverviewBlock | null;
  /** Per domain (parallel to `overview.domains`): its most connected concept, -1 when none has a link. */
  hubs: number[];
  /** Per concept: 1 when it has a link to another concept, else 0. */
  linked: number[];
}

export interface OverviewLayoutOptions {
  arrange?: OverviewArrange;
  show?: OverviewShow;
}

/** The cell reserved per concept and the box drawn in it (dots: the largest dot). */
export function overviewCell(show: OverviewShow): { cellW: number; cellH: number; boxW: number; boxH: number } {
  if (show === 'names') return { cellW: PILL.cellWidth, cellH: PILL.cellHeight, boxW: PILL.width, boxH: PILL.height };
  if (show === 'attributes') {
    return { cellW: ATTRIBUTE_CARD.cellWidth, cellH: ATTRIBUTE_CARD.cellHeight, boxW: ATTRIBUTE_CARD.width, boxH: ATTRIBUTE_CARD.height };
  }
  return { cellW: DOT_CELL, cellH: DOT_CELL, boxW: DOT_MAX, boxH: DOT_MAX };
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

/** Columns and rows of a grid of `count` cells, the whole about `aspect` times wider than tall. */
export function gridDims(count: number, cellW: number, cellH: number, aspect = 1.6): { cols: number; rows: number } {
  const n = Math.max(count, 1);
  const cols = Math.min(n, Math.max(1, Math.ceil(Math.sqrt((n * cellH * aspect) / cellW))));
  return { cols, rows: Math.ceil(n / cols) };
}

/**
 * The cells of a `cols` x `rows` grid in the order they are filled from the
 * centre outward (ring by ring), as [column, row]. The first `count` are used.
 */
export function centreOutCells(count: number, cols: number, rows: number): Array<[number, number]> {
  const cc = (cols - 1) / 2;
  const rc = (rows - 1) / 2;
  const cells: Array<{ c: number; r: number; ring: number; d: number }> = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const dx = c - cc;
      const dy = r - rc;
      // Rings follow the shape of the grid, so a wide grid fills as a wide block.
      const ring = Math.max(Math.abs(dx) / Math.max(cols / 2, 0.5), Math.abs(dy) / Math.max(rows / 2, 0.5));
      cells.push({ c, r, ring, d: dx * dx + dy * dy });
    }
  }
  cells.sort((a, b) => a.ring - b.ring || a.d - b.d || a.r - b.r || a.c - b.c);
  return cells.slice(0, count).map((cell) => [cell.c, cell.r]);
}

/** Rows of rectangles in the given order, a row ending before the rectangle that would pass `rowWidth`. */
function packRows(sizes: Array<{ w: number; h: number }>, rowWidth: number, gap: number): { corners: Array<{ x: number; y: number }>; width: number; height: number } {
  const corners: Array<{ x: number; y: number }> = [];
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  let width = 0;
  for (const s of sizes) {
    const dx = s.w + gap;
    if (x > 0 && x + dx > rowWidth) {
      y += rowHeight;
      x = 0;
      rowHeight = 0;
    }
    corners.push({ x: x + gap / 2, y: y + gap / 2 });
    x += dx;
    width = Math.max(width, x);
    rowHeight = Math.max(rowHeight, s.h + gap);
  }
  return { corners, width, height: y + rowHeight };
}

/** Row widths tried by `packRects` at most (the first row holding 1, 2, ... rectangles). */
const PACK_CANDIDATES = 64;

/**
 * Row packing of rectangles in the given order, `gap` between two: of the
 * row widths that end the first row after 1, 2, ... rectangles, the one whose
 * whole is nearest to `aspect` times wider than tall. Returns the top-left corners.
 */
export function packRects(sizes: Array<{ w: number; h: number }>, aspect: number, gap: number): Array<{ x: number; y: number }> {
  if (sizes.length === 0) return [];
  const target = Math.max(aspect, 0.3);
  const area = sizes.reduce((sum, s) => sum + (s.w + gap) * (s.h + gap), 0);
  const widest = sizes.reduce((max, s) => Math.max(max, s.w), 0);
  const widths = [Math.max(Math.sqrt(area * target), widest + gap)];
  let prefix = 0;
  for (let k = 0; k < sizes.length && k < PACK_CANDIDATES; k += 1) {
    prefix += sizes[k].w + gap;
    widths.push(Math.max(prefix, widest + gap));
  }
  let best: Array<{ x: number; y: number }> = [];
  let bestError = Infinity;
  for (const rowWidth of widths) {
    const packed = packRows(sizes, rowWidth, gap);
    const error = Math.abs(Math.log(packed.width / Math.max(packed.height, 1) / target));
    if (error < bestError - 1e-9) {
      bestError = error;
      best = packed.corners;
    }
  }
  return best;
}

/** Number of links per concept, from the link pairs (a pair with itself or out of range does not count). */
export function overviewLinkCounts(overview: BusinessOverview): number[] {
  const n = overview.names.length;
  const counts = new Array<number>(n).fill(0);
  for (let k = 0; k + 1 < overview.links.length; k += 2) {
    const a = overview.links[k];
    const b = overview.links[k + 1];
    if (a === b || a < 0 || b < 0 || a >= n || b >= n) continue;
    counts[a] += 1;
    counts[b] += 1;
  }
  return counts;
}

interface Working {
  overview: BusinessOverview;
  n: number;
  x: number[];
  y: number[];
  show: OverviewShow;
  narrow: boolean;
  cellW: number;
  cellH: number;
  /** Most connected first; the index breaks ties (`names` is sorted). */
  byDegree: (a: number, b: number) => number;
}

/** Members of each domain in index (name) order, the domains largest first. */
function domainMembers(overview: BusinessOverview): Array<{ domain: number; list: number[] }> {
  const members = new Map<number, number[]>();
  for (let i = 0; i < overview.names.length; i += 1) {
    const d = overview.domain[i] ?? -1;
    const list = members.get(d);
    if (list) list.push(i);
    else members.set(d, [i]);
  }
  return [...members.entries()].map(([domain, list]) => ({ domain, list })).sort((a, b) => b.list.length - a.list.length || a.domain - b.domain);
}

function blockOf(overview: BusinessOverview, domain: number, count: number, x: number, y: number, w: number, h: number): OverviewBlock {
  return { domain, name: overview.domains[domain] ?? 'Unassigned', count, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

function clusterOf(block: OverviewBlock, radius?: number): OverviewCluster {
  return {
    domain: block.domain,
    name: block.name,
    count: block.count,
    x: Math.round(block.x + block.w / 2),
    y: Math.round(block.y + block.h / 2),
    radius: Math.round(radius ?? Math.hypot(block.w, block.h) / 2),
  };
}

/** `domain` with dots: a sunflower spiral per domain in the square around its circle. */
function layoutSpirals(work: Working, aspect: number): { blocks: OverviewBlock[]; clusters: OverviewCluster[] } {
  const groups = domainMembers(work.overview).map((g) => ({ domain: g.domain, list: g.list.sort(work.byDegree) }));
  const radii = groups.map((g) => clusterRadius(g.list.length));
  const corners = packRects(
    radii.map((r) => ({ w: 2 * r, h: 2 * r })),
    aspect,
    CLUSTER_GAP,
  );
  const blocks: OverviewBlock[] = [];
  const clusters: OverviewCluster[] = [];
  groups.forEach((g, k) => {
    const cx = corners[k].x + radii[k];
    const cy = corners[k].y + radii[k];
    const points = spiral(g.list.length);
    g.list.forEach((index, j) => {
      work.x[index] = Math.round(cx + points[j].x);
      work.y[index] = Math.round(cy + points[j].y);
    });
    const block = blockOf(work.overview, g.domain, g.list.length, corners[k].x, corners[k].y, 2 * radii[k], 2 * radii[k]);
    blocks.push(block);
    clusters.push({ ...clusterOf(block, radii[k]), x: Math.round(cx), y: Math.round(cy) });
  });
  return { blocks, clusters };
}

/**
 * One block of grid cells per domain. `centreOut`: the most connected in the
 * centre cell and the rest outward; else row by row in name order. Narrow:
 * one cell per row and the blocks one under another, the most connected (or
 * the first by name) at the top.
 */
function layoutBlocks(work: Working, aspect: number, centreOut: boolean): { blocks: OverviewBlock[]; clusters: OverviewCluster[] } {
  const { cellW, cellH, narrow } = work;
  const groups = domainMembers(work.overview);
  const dims = groups.map((g) => (narrow ? { cols: 1, rows: Math.max(g.list.length, 1) } : gridDims(g.list.length, cellW, cellH)));
  const sizes = dims.map((d) => ({ w: d.cols * cellW + 2 * BLOCK_PADDING, h: d.rows * cellH + 2 * BLOCK_PADDING }));
  let stackY = 0;
  const corners = narrow
    ? sizes.map((s) => {
        const corner = { x: 0, y: stackY };
        stackY += s.h + NARROW_BLOCK_GAP;
        return corner;
      })
    : packRects(sizes, aspect, work.show === 'dots' ? CLUSTER_GAP : BLOCK_GAP);
  const blocks: OverviewBlock[] = [];
  groups.forEach((g, k) => {
    const { cols, rows } = dims[k];
    const order = centreOut ? [...g.list].sort(work.byDegree) : g.list;
    const cells = centreOut && !narrow ? centreOutCells(order.length, cols, rows) : null;
    order.forEach((index, j) => {
      const col = cells ? cells[j][0] : j % cols;
      const row = cells ? cells[j][1] : Math.floor(j / cols);
      work.x[index] = Math.round(corners[k].x + BLOCK_PADDING + col * cellW + cellW / 2);
      work.y[index] = Math.round(corners[k].y + BLOCK_PADDING + row * cellH + cellH / 2);
    });
    blocks.push(blockOf(work.overview, g.domain, g.list.length, corners[k].x, corners[k].y, sizes[k].w, sizes[k].h));
  });
  return { blocks, clusters: blocks.map((b) => clusterOf(b)) };
}

/**
 * `flow`: columns by distance from the most connected concept of each connected group.
 * Narrow: an outline instead, one concept per row, each under the concept it
 * was reached from and a step further right.
 */
function layoutFlow(work: Working, aspect: number, linkCounts: number[]): OverviewBlock | null {
  const { overview, n, cellW, cellH, narrow } = work;
  // Neighbours of each concept as one flat array (CSR), in link order.
  const start = new Array<number>(n + 1).fill(0);
  for (let i = 0; i < n; i += 1) start[i + 1] = start[i] + linkCounts[i];
  const fill = start.slice(0, n);
  const neighbours = new Array<number>(start[n]).fill(0);
  for (let k = 0; k + 1 < overview.links.length; k += 2) {
    const a = overview.links[k];
    const b = overview.links[k + 1];
    if (a === b || a < 0 || b < 0 || a >= n || b >= n) continue;
    neighbours[fill[a]] = b;
    fill[a] += 1;
    neighbours[fill[b]] = a;
    fill[b] += 1;
  }

  const byLinks = (a: number, b: number) => linkCounts[b] - linkCounts[a] || work.byDegree(a, b);
  const roots = Array.from({ length: n }, (_, i) => i)
    .filter((i) => linkCounts[i] > 0)
    .sort(byLinks);
  const connected = roots.length;
  // Rows a column may hold before it wraps: the height of the whole, were it one rectangle of the canvas shape.
  const maxRows = Math.max(6, Math.ceil(Math.sqrt((Math.max(connected, 1) * cellW) / (cellH * Math.max(aspect, 0.3)))));
  const columnGap = FLOW_COLUMN_GAP[work.show];

  // Breadth-first: a column per distance; children follow the order of their parents, which keeps linked concepts near.
  const seen = new Uint8Array(n);
  /** The concept each one was reached from; -1 for the first of its group. */
  const parent = new Int32Array(n).fill(-1);
  const groups: Array<{ columns: number[][]; size: number; w: number; h: number }> = [];
  for (const root of roots) {
    if (seen[root]) continue;
    seen[root] = 1;
    const columns: number[][] = [];
    let frontier = [root];
    let size = 0;
    while (frontier.length > 0) {
      columns.push(frontier);
      size += frontier.length;
      const next: number[] = [];
      for (const i of frontier) {
        for (let k = start[i]; k < start[i + 1]; k += 1) {
          const j = neighbours[k];
          if (seen[j]) continue;
          seen[j] = 1;
          parent[j] = i;
          next.push(j);
        }
      }
      frontier = next;
    }
    let w = 0;
    let h = 0;
    for (const column of columns) {
      const sub = Math.ceil(column.length / maxRows);
      w += sub * cellW;
      h = Math.max(h, Math.ceil(column.length / sub) * cellH);
    }
    w += (columns.length - 1) * columnGap;
    groups.push({ columns, size, w, h });
  }
  // The largest group first (a stable sort: equal groups keep the order of their roots).
  groups.sort((a, b) => b.size - a.size);

  // Groups one under another; past the height of the whole, the next ones start a new band to the right.
  const bandHeight = maxRows * cellH;
  let bandX = 0;
  let bandW = 0;
  let cursorY = 0;
  let right = 0;
  let bottom = 0;
  if (narrow) {
    // An outline: every concept on its own row, under the concept it was reached from.
    const children = new Map<number, number[]>();
    for (const group of groups) {
      for (const column of group.columns.slice(1)) {
        for (const index of column) {
          const list = children.get(parent[index]);
          if (list) list.push(index);
          else children.set(parent[index], [index]);
        }
      }
      const stack: Array<[number, number]> = [[group.columns[0][0], 0]];
      while (stack.length > 0) {
        const [index, depth] = stack.pop() as [number, number];
        work.x[index] = Math.min(depth, NARROW_FLOW_MAX_INDENTS) * NARROW_FLOW_INDENT + cellW / 2;
        work.y[index] = cursorY + cellH / 2;
        cursorY += cellH;
        const below = children.get(index) ?? [];
        for (let k = below.length - 1; k >= 0; k -= 1) stack.push([below[k], depth + 1]);
      }
      bottom = cursorY;
      cursorY += FLOW_GROUP_GAP;
    }
  }
  for (const group of narrow ? [] : groups) {
    if (cursorY > 0 && cursorY + group.h > bandHeight) {
      bandX += bandW + 2 * FLOW_GROUP_GAP;
      bandW = 0;
      cursorY = 0;
    }
    let columnX = bandX;
    for (const column of group.columns) {
      const sub = Math.ceil(column.length / maxRows);
      const per = Math.ceil(column.length / sub);
      const top = cursorY + Math.round((group.h - per * cellH) / 2);
      column.forEach((index, j) => {
        work.x[index] = columnX + Math.floor(j / per) * cellW + cellW / 2;
        work.y[index] = top + (j % per) * cellH + cellH / 2;
      });
      columnX += sub * cellW + columnGap;
    }
    bandW = Math.max(bandW, group.w);
    right = Math.max(right, bandX + group.w);
    cursorY += group.h + FLOW_GROUP_GAP;
    bottom = Math.max(bottom, cursorY - FLOW_GROUP_GAP);
  }

  // The concepts without a link: a grid under the groups, in name order.
  const alone: number[] = [];
  for (let i = 0; i < n; i += 1) if (linkCounts[i] === 0) alone.push(i);
  if (alone.length === 0) return null;
  const fitting = Math.floor((right - 2 * BLOCK_PADDING) / cellW);
  const cols = narrow ? 1 : Math.min(alone.length, Math.max(fitting, gridDims(alone.length, cellW, cellH, Math.max(aspect, 0.3)).cols));
  const rows = Math.ceil(alone.length / cols);
  const top = groups.length > 0 ? bottom + (narrow ? NARROW_BLOCK_GAP : BLOCK_GAP) : 0;
  alone.forEach((index, j) => {
    work.x[index] = BLOCK_PADDING + (j % cols) * cellW + cellW / 2;
    work.y[index] = top + BLOCK_PADDING + Math.floor(j / cols) * cellH + cellH / 2;
  });
  return { domain: -1, name: 'Not connected', count: alone.length, x: 0, y: top, w: cols * cellW + 2 * BLOCK_PADDING, h: rows * cellH + 2 * BLOCK_PADDING };
}

/**
 * Lay out the overview. `aspect` is the canvas width over its height. Without
 * options: arranged by domain, as dots.
 */
export function computeOverviewLayout(overview: BusinessOverview, aspect = 16 / 9, options: OverviewLayoutOptions = {}): OverviewLayout {
  const arrange = options.arrange ?? DEFAULT_ARRANGE;
  const show = options.show ?? 'dots';
  const n = overview.names.length;
  const { cellW, cellH, boxW, boxH } = overviewCell(show);
  const x = new Array<number>(n).fill(0);
  const y = new Array<number>(n).fill(0);
  const size = new Array<number>(n).fill(DOT_MIN);
  const maxDegree = Math.max(1, ...overview.degree);
  for (let i = 0; i < n; i += 1) {
    size[i] = Math.round(DOT_MIN + (DOT_MAX - DOT_MIN) * Math.sqrt(Math.max(0, overview.degree[i] ?? 0) / maxDegree));
  }
  const byDegree = (a: number, b: number) => (overview.degree[b] ?? 0) - (overview.degree[a] ?? 0) || a - b;
  const linkCounts = overviewLinkCounts(overview);
  const narrow = isNarrowOverview(n, aspect, show);
  const work: Working = { overview, n, x, y, show, narrow, cellW, cellH, byDegree };

  let blocks: OverviewBlock[] = [];
  let clusters: OverviewCluster[] = [];
  let unconnected: OverviewBlock | null = null;
  if (arrange === 'flow') unconnected = layoutFlow(work, aspect, linkCounts);
  else if (arrange === 'domain' && show === 'dots') ({ blocks, clusters } = layoutSpirals(work, aspect));
  else ({ blocks, clusters } = layoutBlocks(work, aspect, arrange === 'domain'));

  // The most connected concept of each domain, and the names drawn first: those, then the most connected overall.
  const hubs = new Array<number>(overview.domains.length).fill(-1);
  const first = new Map<number, number>();
  for (let i = 0; i < n; i += 1) {
    const d = overview.domain[i] ?? -1;
    const best = first.get(d);
    if (best === undefined || byDegree(i, best) < 0) first.set(d, i);
  }
  for (const [d, i] of first) if (d >= 0 && d < hubs.length && linkCounts[i] > 0) hubs[d] = i;
  const labelled = new Set<number>();
  for (const g of domainMembers(overview)) {
    const top = first.get(g.domain);
    if (top !== undefined && labelled.size < MAX_LABELS) labelled.add(top);
  }
  const all = Array.from({ length: n }, (_, i) => i).sort(byDegree);
  for (const i of all) {
    if (labelled.size >= Math.min(MAX_LABELS, n)) break;
    labelled.add(i);
  }

  return {
    arrange,
    show,
    narrow,
    x,
    y,
    w: show === 'dots' ? size.slice() : new Array<number>(n).fill(boxW),
    h: show === 'dots' ? size.slice() : new Array<number>(n).fill(boxH),
    size,
    cell: { w: cellW, h: cellH },
    labelled: [...labelled].sort((a, b) => a - b),
    clusters,
    blocks,
    unconnected,
    hubs,
    linked: linkCounts.map((c) => (c > 0 ? 1 : 0)),
  };
}

/** The model box around everything the layout draws (concepts and blocks). */
export function overviewBounds(layout: OverviewLayout): { x1: number; y1: number; x2: number; y2: number } {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (let i = 0; i < layout.x.length; i += 1) {
    x1 = Math.min(x1, layout.x[i] - layout.w[i] / 2);
    y1 = Math.min(y1, layout.y[i] - layout.h[i] / 2);
    x2 = Math.max(x2, layout.x[i] + layout.w[i] / 2);
    y2 = Math.max(y2, layout.y[i] + layout.h[i] / 2);
  }
  for (const b of layout.unconnected ? [...layout.blocks, layout.unconnected] : layout.blocks) {
    x1 = Math.min(x1, b.x);
    y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w);
    y2 = Math.max(y2, b.y + b.h);
  }
  return Number.isFinite(x1) ? { x1, y1, x2, y2 } : { x1: 0, y1: 0, x2: 0, y2: 0 };
}
