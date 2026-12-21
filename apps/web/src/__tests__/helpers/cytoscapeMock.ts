/**
 * A fake Cytoscape for tests (jsdom has no canvas). It records what the code
 * under test asks of the library: `add`, `layout`, `fit`, `style`, `on`,
 * `destroy`, and lets a test tap a node or the background.
 *
 * Use it in a test file (paths relative to that file):
 *
 *   vi.mock('cytoscape', () => import('../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
 *   vi.mock('cytoscape-dagre', () => import('../helpers/cytoscapeMock').then((m) => m.dagreModule()));
 *   import { cyInstances, lastCy, resetCytoscapeMock } from '../helpers/cytoscapeMock';
 *
 * Shared by the graph renderer (#196) and the business graph (#211).
 */
import { vi } from 'vitest';

export interface FakeElement {
  group: 'nodes' | 'edges';
  data: Record<string, unknown>;
  classes?: string;
  selected: boolean;
  position: { x: number; y: number };
}

type Handler = (evt: { target: unknown }) => void;

/** Fake card size used for bounding boxes when the element data has none. */
const DEFAULT_W = 120;
const DEFAULT_H = 40;

function sizeOf(el: FakeElement): { w: number; h: number } {
  const w = Number(el.data.cardWidth ?? DEFAULT_W);
  const h = Number(el.data.cardHeight ?? DEFAULT_H);
  return { w: Number.isFinite(w) ? w : DEFAULT_W, h: Number.isFinite(h) ? h : DEFAULT_H };
}

export class FakeCollection {
  constructor(
    private readonly cy: FakeCy,
    readonly items: FakeElement[],
  ) {}

  get length(): number {
    return this.items.length;
  }

  nodes(): FakeCollection {
    return new FakeCollection(this.cy, this.items.filter((el) => el.group === 'nodes'));
  }

  edges(): FakeCollection {
    return new FakeCollection(this.cy, this.items.filter((el) => el.group === 'edges'));
  }

  remove(): this {
    const ids = new Set(this.items.map((el) => el.data.id));
    this.cy.store = this.cy.store.filter((el) => !ids.has(el.data.id));
    return this;
  }

  /** Connected components, by union-find over the edges, in element order. */
  components(): FakeCollection[] {
    const nodes = this.items.filter((el) => el.group === 'nodes');
    const parent = new Map<unknown, unknown>(nodes.map((n) => [n.data.id, n.data.id]));
    const find = (id: unknown): unknown => {
      let root = id;
      while (parent.get(root) !== root) root = parent.get(root);
      return root;
    };
    for (const edge of this.cy.store.filter((el) => el.group === 'edges')) {
      const a = edge.data.source;
      const b = edge.data.target;
      if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b));
    }
    const groups = new Map<unknown, FakeElement[]>();
    for (const node of nodes) {
      const root = find(node.data.id);
      groups.set(root, [...(groups.get(root) ?? []), node]);
    }
    return [...groups.values()].map((members) => {
      const ids = new Set(members.map((m) => m.data.id));
      const edges = this.cy.store.filter((el) => el.group === 'edges' && ids.has(el.data.source));
      return new FakeCollection(this.cy, [...members, ...edges]);
    });
  }

  /** A fake layout: stacks the nodes in a column, then records the call. */
  layout(options: Record<string, unknown>) {
    return {
      run: () => {
        this.cy.calls.layout.push({ options, ids: this.nodes().items.map((n) => String(n.data.id)) });
        let y = 0;
        for (const node of this.nodes().items) {
          node.position = { x: 0, y };
          y += sizeOf(node).h + 90;
        }
      },
    };
  }

  positions(pos: { x: number; y: number }): this {
    for (const node of this.nodes().items) node.position = { ...pos };
    return this;
  }

  shift(delta: { x: number; y: number }): this {
    for (const node of this.nodes().items) node.position = { x: node.position.x + delta.x, y: node.position.y + delta.y };
    return this;
  }

  boundingBox() {
    const nodes = this.nodes().items;
    if (nodes.length === 0) return { x1: 0, y1: 0, x2: 0, y2: 0, w: 0, h: 0 };
    let x1 = Infinity;
    let y1 = Infinity;
    let x2 = -Infinity;
    let y2 = -Infinity;
    for (const node of nodes) {
      const { w, h } = sizeOf(node);
      x1 = Math.min(x1, node.position.x - w / 2);
      y1 = Math.min(y1, node.position.y - h / 2);
      x2 = Math.max(x2, node.position.x + w / 2);
      y2 = Math.max(y2, node.position.y + h / 2);
    }
    return { x1, y1, x2, y2, w: x2 - x1, h: y2 - y1 };
  }

  select(): this {
    for (const el of this.items) el.selected = true;
    return this;
  }

  unselect(): this {
    for (const el of this.items) el.selected = false;
    return this;
  }
}

export class FakeCy {
  store: FakeElement[] = [];
  destroyed = false;
  readonly handlers: { event: string; selector?: string; handler: Handler }[] = [];
  readonly calls = {
    add: [] as Record<string, unknown>[][],
    layout: [] as { options: Record<string, unknown>; ids: string[] }[],
    fit: [] as unknown[][],
    style: [] as unknown[],
    on: [] as { event: string; selector?: string }[],
    resize: 0,
    destroy: 0,
  };

  constructor(readonly options: Record<string, unknown>) {
    if (options.style) this.calls.style.push(options.style);
  }

  on(event: string, selectorOrHandler: string | Handler, maybeHandler?: Handler): this {
    const selector = typeof selectorOrHandler === 'string' ? selectorOrHandler : undefined;
    const handler = (typeof selectorOrHandler === 'function' ? selectorOrHandler : maybeHandler) as Handler;
    this.handlers.push({ event, selector, handler });
    this.calls.on.push({ event, selector });
    return this;
  }

  batch(fn: () => void): void {
    fn();
  }

  add(defs: { group?: string; data: Record<string, unknown>; classes?: string }[]): FakeCollection {
    this.calls.add.push(defs as Record<string, unknown>[]);
    const added = defs.map<FakeElement>((d) => ({
      group: d.group === 'edges' ? 'edges' : 'nodes',
      data: { ...d.data },
      classes: d.classes,
      selected: false,
      position: { x: 0, y: 0 },
    }));
    this.store.push(...added);
    return new FakeCollection(this, added);
  }

  elements(selector?: string): FakeCollection {
    const items = selector === ':selected' ? this.store.filter((el) => el.selected) : this.store;
    return new FakeCollection(this, items);
  }

  nodes(): FakeCollection {
    return this.elements().nodes();
  }

  edges(): FakeCollection {
    return this.elements().edges();
  }

  getElementById(id: string): FakeCollection {
    return new FakeCollection(this, this.store.filter((el) => el.data.id === id));
  }

  fit(...args: unknown[]): this {
    this.calls.fit.push(args);
    return this;
  }

  style(sheet?: unknown): this {
    if (sheet !== undefined) this.calls.style.push(sheet);
    return this;
  }

  resize(): this {
    this.calls.resize += 1;
    return this;
  }

  destroy(): void {
    this.destroyed = true;
    this.calls.destroy += 1;
  }

  // --- test helpers ---------------------------------------------------------

  /** Ids of the nodes currently drawn. */
  nodeIds(): string[] {
    return this.store.filter((el) => el.group === 'nodes').map((el) => String(el.data.id));
  }

  /** Ids of the edges currently drawn. */
  edgeIds(): string[] {
    return this.store.filter((el) => el.group === 'edges').map((el) => String(el.data.id));
  }

  node(id: string): FakeElement | undefined {
    return this.store.find((el) => el.group === 'nodes' && el.data.id === id);
  }

  /** Fire a tap on a node, as the user would. */
  tapNode(id: string): void {
    const el = this.node(id);
    if (!el) throw new Error(`no node ${id}`);
    const target = { data: () => el.data, id: () => id };
    for (const h of this.handlers) if (h.event === 'tap' && h.selector === 'node') h.handler({ target });
    for (const h of this.handlers) if (h.event === 'tap' && !h.selector) h.handler({ target });
  }

  /** Fire a core event such as 'scrollzoom' (handlers may listen to several, space-separated). */
  emit(event: string): void {
    for (const h of this.handlers) if (!h.selector && h.event.split(/\s+/).includes(event)) h.handler({ target: this });
  }

  /** Fire a tap on the empty canvas. */
  tapBackground(): void {
    for (const h of this.handlers) if (h.event === 'tap' && !h.selector) h.handler({ target: this });
  }
}

/** Every instance created since the last reset, oldest first. */
export const cyInstances: FakeCy[] = [];
/** Extensions registered with `cytoscape.use`. */
export const cyExtensions: unknown[] = [];

export function lastCy(): FakeCy {
  const cy = cyInstances[cyInstances.length - 1];
  if (!cy) throw new Error('no cytoscape instance was created');
  return cy;
}

export function resetCytoscapeMock(): void {
  cyInstances.length = 0;
}

/** The module object for `vi.mock('cytoscape', ...)`. */
export function cytoscapeModule() {
  const factory = vi.fn((options: Record<string, unknown> = {}) => {
    const cy = new FakeCy(options);
    cyInstances.push(cy);
    return cy;
  }) as unknown as ((options?: Record<string, unknown>) => FakeCy) & { use: (ext: unknown) => void };
  factory.use = (ext: unknown) => {
    cyExtensions.push(ext);
  };
  return { default: factory };
}

/** The module object for `vi.mock('cytoscape-dagre', ...)`. */
export function dagreModule() {
  return { default: function fakeDagre() {} };
}
