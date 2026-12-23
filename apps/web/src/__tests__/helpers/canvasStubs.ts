/**
 * What jsdom lacks for the PNG download (#537): a 2D context that records what
 * is painted, `toBlob`, `createImageBitmap` and object URLs, and the anchor
 * click that saves a file.
 *
 * `installCanvasStubs()` in `beforeEach`, `restore()` in `afterEach`.
 */
import { vi } from 'vitest';
import type { SizedBlob } from './cytoscapeMock';

/** One thing painted. `x` and `y` are in canvas px, after the transform; `scale` is the transform's. */
export interface PaintOp {
  op: 'text' | 'fill' | 'stroke' | 'fillRect' | 'image' | 'clip';
  x: number;
  y: number;
  scale: number;
  text?: string;
  font?: string;
  color?: string;
  align?: string;
  width?: number;
  height?: number;
  /** The path drawn: the names of its segments and their first points. */
  path?: Array<{ kind: string; x: number; y: number; radius?: number }>;
}

/** Width of a character as a share of the font size. */
export const CHAR_WIDTH = 0.5;

const fontSize = (font: string) => Number(/([\d.]+)px/.exec(font)?.[1] ?? 10);

/** A recording 2D context: translate, scale and setTransform are followed, rotation is not used. */
export function recordingContext(options: { alpha?: () => number } = {}) {
  const ops: PaintOp[] = [];
  let m = { a: 1, d: 1, e: 0, f: 0 };
  const stack: Array<typeof m & { fillStyle: string; strokeStyle: string; font: string }> = [];
  let path: NonNullable<PaintOp['path']> = [];
  const at = (x: number, y: number) => ({ x: m.a * x + m.e, y: m.d * y + m.f });
  const segment = (kind: string) => (x: number, y: number) => {
    path.push({ kind, ...at(x, y) });
  };
  const ctx = {
    ops,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    letterSpacing: '0px',
    save() {
      stack.push({ ...m, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, font: ctx.font });
    },
    restore() {
      const s = stack.pop();
      if (!s) return;
      m = { a: s.a, d: s.d, e: s.e, f: s.f };
      ctx.fillStyle = s.fillStyle;
      ctx.strokeStyle = s.strokeStyle;
      ctx.font = s.font;
    },
    translate(x: number, y: number) {
      m = { ...m, e: m.e + m.a * x, f: m.f + m.d * y };
    },
    scale(x: number, y: number) {
      m = { ...m, a: m.a * x, d: m.d * y };
    },
    setTransform(a: number, _b: number, _c: number, d: number, e: number, f: number) {
      m = { a, d, e, f };
    },
    measureText(text: string) {
      const size = fontSize(ctx.font);
      return { width: text.length * size * CHAR_WIDTH, fontBoundingBoxAscent: size, fontBoundingBoxDescent: size * 0.25 };
    },
    fillText(text: string, x: number, y: number) {
      const size = fontSize(ctx.font);
      ops.push({ op: 'text', text, ...at(x, y), scale: m.a, font: ctx.font, color: ctx.fillStyle, align: ctx.textAlign, width: text.length * size * CHAR_WIDTH * m.a });
    },
    beginPath() {
      path = [];
    },
    moveTo: segment('moveTo'),
    lineTo: segment('lineTo'),
    arcTo: segment('arcTo'),
    arc(x: number, y: number, radius: number) {
      path.push({ kind: 'arc', ...at(x, y), radius: radius * m.a });
    },
    closePath() {},
    rect(x: number, y: number, w: number, h: number) {
      path.push({ kind: 'rect', ...at(x, y) });
      path.push({ kind: 'rectEnd', ...at(x + w, y + h) });
    },
    clip() {
      ops.push({ op: 'clip', x: path[0]?.x ?? 0, y: path[0]?.y ?? 0, scale: m.a, path: [...path] });
    },
    fill() {
      ops.push({ op: 'fill', x: path[0]?.x ?? 0, y: path[0]?.y ?? 0, scale: m.a, color: ctx.fillStyle, path: [...path] });
    },
    stroke() {
      ops.push({ op: 'stroke', x: path[0]?.x ?? 0, y: path[0]?.y ?? 0, scale: m.a, color: ctx.strokeStyle, path: [...path] });
    },
    setLineDash() {},
    fillRect(x: number, y: number, w: number, h: number) {
      ops.push({ op: 'fillRect', ...at(x, y), scale: m.a, width: w * m.a, height: h * m.d, color: ctx.fillStyle });
    },
    drawImage(image: { width: number; height: number }, x: number, y: number) {
      ops.push({ op: 'image', ...at(x, y), scale: m.a, width: image.width, height: image.height });
    },
    getImageData() {
      return { data: new Uint8ClampedArray([255, 255, 255, options.alpha?.() ?? 255]) };
    },
  };
  return ctx;
}

export type RecordingContext = ReturnType<typeof recordingContext>;

/** The recording context as the DOM type the painters take. */
export const asCtx = (ctx: RecordingContext) => ctx as unknown as CanvasRenderingContext2D;

export const textsOf = (ctx: RecordingContext) => ctx.ops.filter((o) => o.op === 'text');

/** One canvas a picture was made on, with its size when `toBlob` was asked (it is emptied afterwards). */
export interface MadeFile {
  width: number;
  height: number;
  ctx: RecordingContext;
}

export interface Saved {
  fileName: string;
  blob: Blob | null;
}

export function installCanvasStubs() {
  const contexts = new Map<HTMLCanvasElement, RecordingContext>();
  /** Canvases that reached `toBlob`, in order. */
  const made: MadeFile[] = [];
  const saved: Saved[] = [];
  const bitmaps: Array<{ closed: boolean }> = [];
  const control = {
    /** Return true for a canvas size the browser "cannot make": `getContext` answers null. */
    noContext: (_width: number, _height: number) => false,
    /** What `toBlob` answers. */
    blob: (_width: number, _height: number): Blob | null => new Blob(['file'], { type: 'image/png' }),
    /** Alpha of the pixel read back: 0 is a canvas that silently drew nothing. */
    alpha: 255,
  };

  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    if (control.noContext(this.width, this.height)) return null;
    let ctx = contexts.get(this);
    if (!ctx) {
      ctx = recordingContext({ alpha: () => control.alpha });
      contexts.set(this, ctx);
    }
    return ctx as never;
  });
  const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done: BlobCallback) {
    made.push({ width: this.width, height: this.height, ctx: contexts.get(this)! });
    const blob = control.blob(this.width, this.height);
    setTimeout(() => done(blob), 0);
  });
  vi.stubGlobal('createImageBitmap', async (blob: SizedBlob) => {
    const bitmap = {
      width: blob.pixelSize?.width ?? 0,
      height: blob.pixelSize?.height ?? 0,
      closed: false,
      close() {
        bitmap.closed = true;
      },
    };
    bitmaps.push(bitmap);
    return bitmap;
  });

  const urls = new Map<string, Blob>();
  const originalCreate = window.URL.createObjectURL;
  const originalRevoke = window.URL.revokeObjectURL;
  window.URL.createObjectURL = vi.fn((blob: Blob) => {
    const url = `blob:stub/${urls.size}`;
    urls.set(url, blob);
    return url;
  }) as typeof window.URL.createObjectURL;
  window.URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    if (this.download) saved.push({ fileName: this.download, blob: urls.get(this.getAttribute('href') ?? '') ?? null });
  });

  return {
    control,
    made,
    saved,
    bitmaps,
    restore() {
      getContext.mockRestore();
      toBlob.mockRestore();
      click.mockRestore();
      vi.unstubAllGlobals();
      window.URL.createObjectURL = originalCreate;
      window.URL.revokeObjectURL = originalRevoke;
    },
  };
}

export type CanvasStubs = ReturnType<typeof installCanvasStubs>;
