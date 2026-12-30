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
 *
 * For the PNG download (#537) it also takes `options.elements`, has
 * `viewport` and `png` (see `pngControl`), and element handles answer
 * `isNode`, `classes` and `position`.
 */
import { vi } from 'vitest';

export interface FakeElement {
  group: 'nodes' | 'edges';
  data: Record<string, unknown>;
  classes?: string;
  selected: boolean;
  position: { x: number; y: number };
}

type Handler = (evt: { target: unknown; renderedPosition?: { x: number; y: number } }) => void;

/** What a handler sees of one element (the subset the app uses). */
export interface FakeElementHandle {
  id: () => string;
  data: () => Record<string, unknown>;
  hasClass: (name: string) => boolean;
  classes: () => string[];
  isNode: () => boolean;
  position: () => { x: number; y: number };
  renderedBoundingBox: () => { x1: number; y1: number; x2: number; y2: number; w: number; h: number };
}

function addClassTo(classes: string | undefined, name: string): string {
  const set = new Set(String(classes ?? '').split(/\s+/).filter(Boolean));
  set.add(name);
  return [...set].join(' ');
}

function removeClassFrom(classes: string | undefined, name: string): string {
  return String(classes ?? '')
    .split(/\s+/)
    .filter((c) => c && c !== name)
    .join(' ');
}

/** Fake card size used for bounding boxes when the element data has none. */
const DEFAULT_W = 120;
const DEFAULT_H = 40;

function sizeOf(el: FakeElement): { w: number; h: number } {
  const w = Number(el.data.cardWidth ?? DEFAULT_W);
  const h = Number(el.data.cardHeight ?? DEFAULT_H);
  return { w: Number.isFinite(w) ? w : DEFAULT_W, h: Number.isFinite(h) ? h : DEFAULT_H };
}

interface ElementInput {
  group?: string;
  data: object;
  classes?: string;
  position?: { x: number; y: number };
}

function toFakeElement(d: ElementInput): FakeElement {
  return {
    group: d.group === 'edges' ? 'edges' : 'nodes',
    data: { ...(d.data as Record<string, unknown>) },
    classes: d.classes,
    selected: false,
    position: { ...(d.position ?? { x: 0, y: 0 }) },
  };
}

export interface PngOptions {
  output?: string;
  full?: boolean;
  bg?: string;
  maxWidth?: number;
  maxHeight?: number;
  scale?: number;
}

/** A fake drawing: a blob that carries the pixel size the library would give it. */
export type SizedBlob = Blob & { pixelSize?: { width: number; height: number } };

/**
 * What `cy.png` of the library does without `full`: the container, scaled to
 * fit within `maxWidth` x `maxHeight`, whatever the pixel ratio.
 */
export function drawPng(cy: FakeCy, options: PngOptions): Promise<Blob> {
  const container = cy.options.container as HTMLElement | undefined;
  const w = parseFloat(container?.style.width ?? '') || cy.viewWidth;
  const h = parseFloat(container?.style.height ?? '') || cy.viewHeight;
  const ratio = Math.min((options.maxWidth ?? w) / w, (options.maxHeight ?? h) / h);
  const blob: SizedBlob = new Blob(['png'], { type: 'image/png' });
  blob.pixelSize = { width: Math.round(w * ratio), height: Math.round(h * ratio) };
  return Promise.resolve(blob);
}

/** Tests replace `draw` to make a drawing fail or wait; `resetCytoscapeMock` restores it. */
export const pngControl = { draw: drawPng };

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

  union(other: FakeCollection): FakeCollection {
    return new FakeCollection(this.cy, [...new Set([...this.items, ...other.items])]);
  }

  difference(other: FakeCollection): FakeCollection {
    return new FakeCollection(this.cy, this.items.filter((el) => !other.items.includes(el)));
  }

  /** The nodes joined to these by an edge, and those edges. */
  neighborhood(): FakeCollection {
    const ids = new Set(this.items.map((el) => el.data.id));
    const edges = this.cy.store.filter((el) => el.group === 'edges' && (ids.has(el.data.source) || ids.has(el.data.target)));
    const other = new Set(edges.flatMap((el) => [el.data.source, el.data.target]).filter((id) => !ids.has(id)));
    return new FakeCollection(this.cy, [...this.cy.store.filter((el) => el.group === 'nodes' && other.has(el.data.id)), ...edges]);
  }

  nonempty(): boolean {
    return this.items.length > 0;
  }

  empty(): boolean {
    return this.items.length === 0;
  }

  /** One collection per element. */
  toArray(): FakeCollection[] {
    return this.items.map((el) => new FakeCollection(this.cy, [el]));
  }

  outerWidth(): number {
    return this.items[0] ? sizeOf(this.items[0]).w : 0;
  }

  outerHeight(): number {
    return this.items[0] ? sizeOf(this.items[0]).h : 0;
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

  forEach(fn: (el: FakeElementHandle) => void): void {
    for (const el of this.items) fn(this.cy.handle(el));
  }

  map<T>(fn: (el: FakeElementHandle) => T): T[] {
    return this.items.map((el) => fn(this.cy.handle(el)));
  }

  filter(fn: (el: FakeElementHandle) => boolean): FakeCollection {
    return new FakeCollection(this.cy, this.items.filter((el) => fn(this.cy.handle(el))));
  }

  addClass(name: string): this {
    for (const el of this.items) el.classes = addClassTo(el.classes, name);
    return this;
  }

  removeClass(name: string): this {
    for (const el of this.items) el.classes = removeClassFrom(el.classes, name);
    return this;
  }

  /** Position of the first node; with a value, moves the nodes there. */
  position(next?: { x: number; y: number }): { x: number; y: number } {
    if (next) for (const el of this.items) el.position = { ...next };
    return { ...(this.items[0]?.position ?? { x: 0, y: 0 }) };
  }

  /** Jumps to the end of a node animation, then fires its `position` handlers. */
  animate(props: { position?: { x: number; y: number } }): this {
    for (const el of this.nodes().items) {
      if (!props.position) continue;
      this.cy.calls.nodeAnimate.push(String(el.data.id));
      this.cy.moveNode(String(el.data.id), props.position);
    }
    return this;
  }

  /** Rendered box of the first element: model box × zoom + pan. */
  renderedBoundingBox() {
    const bb = this.boundingBox();
    const z = this.cy.zoomLevel;
    const { x, y } = this.cy.panPos;
    return { x1: bb.x1 * z + x, y1: bb.y1 * z + y, x2: bb.x2 * z + x, y2: bb.y2 * z + y, w: bb.w * z, h: bb.h * z };
  }

  id(): string {
    return String(this.items[0]?.data.id ?? '');
  }

  /** Data of the first element; with a value, merges it into every element. */
  data(patch?: Record<string, unknown>): Record<string, unknown> {
    if (patch) for (const el of this.items) Object.assign(el.data, patch);
    return this.items[0]?.data ?? {};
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
  zoomLevel = 1;
  panPos = { x: 0, y: 0 };
  viewWidth = 1000;
  viewHeight = 700;
  readonly calls = {
    zoom: [] as unknown[],
    animate: [] as Record<string, unknown>[],
    /** Ids of the nodes a node animation moved. */
    nodeAnimate: [] as string[],
    center: [] as unknown[],
    add: [] as Record<string, unknown>[][],
    png: [] as PngOptions[],
    viewport: [] as { zoom: number; pan: { x: number; y: number } }[],
    layout: [] as { options: Record<string, unknown>; ids: string[] }[],
    fit: [] as unknown[][],
    style: [] as unknown[],
    on: [] as { event: string; selector?: string }[],
    resize: 0,
    destroy: 0,
  };

  constructor(readonly options: Record<string, unknown>) {
    if (options.style) this.calls.style.push(options.style);
    // Elements given at creation are not an `add` call.
    const initial = (options.elements ?? []) as ElementInput[];
    this.store.push(...initial.map(toFakeElement));
  }

  on(event: string, selectorOrHandler: string | Handler, maybeHandler?: Handler): this {
    const selector = typeof selectorOrHandler === 'string' ? selectorOrHandler : undefined;
    const handler = (typeof selectorOrHandler === 'function' ? selectorOrHandler : maybeHandler) as Handler;
    this.handlers.push({ event, selector, handler });
    this.calls.on.push({ event, selector });
    return this;
  }

  off(event: string, handler?: Handler): this {
    for (let i = this.handlers.length - 1; i >= 0; i -= 1) {
      const h = this.handlers[i];
      if (h.event === event && (!handler || h.handler === handler)) this.handlers.splice(i, 1);
    }
    return this;
  }

  batch(fn: () => void): void {
    fn();
  }

  add(defs: ElementInput[]): FakeCollection {
    this.calls.add.push(defs as unknown as Record<string, unknown>[]);
    const added = defs.map(toFakeElement);
    this.store.push(...added);
    return new FakeCollection(this, added);
  }

  /** No drawing: the fake knows no endpoints or curves of lines. */
  container(): null {
    return null;
  }

  /** An empty collection. */
  collection(): FakeCollection {
    return new FakeCollection(this, []);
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

  zoom(arg?: number | { level: number }): number | this {
    if (arg === undefined) return this.zoomLevel;
    this.calls.zoom.push(arg);
    this.zoomLevel = typeof arg === 'number' ? arg : arg.level;
    return this;
  }

  minZoom(): number {
    return Number(this.options.minZoom ?? 0.08);
  }

  maxZoom(): number {
    return Number(this.options.maxZoom ?? 3);
  }

  pan(): { x: number; y: number } {
    return this.panPos;
  }

  width(): number {
    return this.viewWidth;
  }

  height(): number {
    return this.viewHeight;
  }

  /** The visible model box. */
  extent() {
    const z = this.zoomLevel;
    const x1 = -this.panPos.x / z;
    const y1 = -this.panPos.y / z;
    return { x1, y1, x2: x1 + this.viewWidth / z, y2: y1 + this.viewHeight / z, w: this.viewWidth / z, h: this.viewHeight / z };
  }

  animate(opts: Record<string, unknown>): this {
    this.calls.animate.push(opts);
    if (typeof opts.zoom === 'number') this.zoomLevel = opts.zoom;
    if (opts.pan) this.panPos = { ...(opts.pan as { x: number; y: number }) };
    return this;
  }

  /** Animations of the fake end at once: nothing to stop. */
  stop(): this {
    return this;
  }

  center(eles?: unknown): this {
    this.calls.center.push(eles);
    return this;
  }

  /** A handle for one stored element, as event targets and iteration see it. */
  handle(el: FakeElement): FakeElementHandle {
    return {
      id: () => String(el.data.id),
      data: () => el.data,
      hasClass: (name: string) => String(el.classes ?? '').split(/\s+/).includes(name),
      classes: () => String(el.classes ?? '').split(/\s+/).filter(Boolean),
      isNode: () => el.group === 'nodes',
      position: () => ({ ...el.position }),
      renderedBoundingBox: () => new FakeCollection(this, [el]).renderedBoundingBox(),
    };
  }

  viewport(opts: { zoom: number; pan: { x: number; y: number } }): this {
    this.calls.viewport.push(opts);
    this.zoomLevel = opts.zoom;
    this.panPos = { ...opts.pan };
    return this;
  }

  png(options: PngOptions): Promise<Blob> {
    this.calls.png.push(options);
    return pngControl.draw(this, options);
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

  /** Fire a double tap on a node. */
  doubleTapNode(id: string): void {
    const el = this.node(id);
    if (!el) throw new Error(`no node ${id}`);
    const target = this.handle(el);
    for (const h of this.handlers) if (h.event === 'dbltap' && h.selector === 'node') h.handler({ target });
  }

  /** Fire a pointer event ('mouseover', 'mouseout') on an element, at a rendered position. */
  pointer(event: string, id: string, renderedPosition = { x: 100, y: 100 }): void {
    const el = this.store.find((e) => e.data.id === id);
    if (!el) throw new Error(`no element ${id}`);
    const target = this.handle(el);
    for (const h of this.handlers) {
      if (!h.event.split(/\s+/).includes(event) || !h.selector) continue;
      const matches = h.selector.split(',').some((part) => {
        const [group, ...classes] = part.trim().split('.');
        if (group === 'node' && el.group !== 'nodes') return false;
        if (group === 'edge' && el.group !== 'edges') return false;
        return classes.every((c) => target.hasClass(c));
      });
      if (matches) h.handler({ target, renderedPosition });
    }
  }

  /** Move a node, as a drag or a node animation does: fires the `position` handlers. */
  moveNode(id: string, position: { x: number; y: number }): void {
    const el = this.node(id);
    if (!el) throw new Error(`no node ${id}`);
    el.position = { ...position };
    const target = {
      id: () => id,
      data: (key?: string) => (key === undefined ? el.data : el.data[key]),
      position: () => ({ ...el.position }),
    };
    for (const h of this.handlers) if (h.event === 'position') h.handler({ target });
  }

  /** Fire a core event such as 'scrollzoom' (handlers may listen to several, space-separated). */
  emit(event: string): void {
    for (const h of this.handlers) if (!h.selector && h.event.split(/\s+/).includes(event)) h.handler({ target: this });
  }

  /** Drop a node somewhere else, as at the end of a drag: fires the `dragfree` handlers. */
  dropNode(id: string, position: { x: number; y: number }): void {
    this.moveNode(id, position);
    for (const h of this.handlers) if (h.event === 'dragfree') h.handler({ target: { id: () => id } });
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
  pngControl.draw = drawPng;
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
