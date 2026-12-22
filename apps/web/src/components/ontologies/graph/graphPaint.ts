/**
 * Canvas 2D helpers of the picture download (#537): text placed as CSS places
 * a line box, rounded boxes, icons and legend swatches. The caller sets the
 * transform; every length here is in its units, so text stays vector sharp.
 */
import type { LegendSwatch } from './GraphCanvas';
import { ellipsize } from './graphLabel';
import { SWATCH, SWATCH_ARROW, cutSwatchPoints, swatchBox, swatchDash } from './legendSwatch';

export type Ctx = CanvasRenderingContext2D;

export interface TextFont {
  size: number;
  family: string;
  weight?: number;
}

export function fontOf(font: TextFont): string {
  return `${font.weight ?? 400} ${font.size}px ${font.family}`;
}

export function textWidth(ctx: Ctx, text: string, font: TextFont): number {
  ctx.font = fontOf(font);
  return ctx.measureText(text).width;
}

export interface TextLine extends TextFont {
  x: number;
  /** Top of the line box, and its height: the text sits in it as in CSS. */
  top: number;
  lineHeight: number;
  color: string;
  align?: 'left' | 'center' | 'right';
  /** Cut with an ellipsis past this width. */
  maxWidth?: number;
  letterSpacing?: number;
}

/** Draw one line of text; returns the text drawn (cut when it did not fit). */
export function paintText(ctx: Ctx, text: string, line: TextLine): string {
  ctx.font = fontOf(line);
  const spaced = ctx as Ctx & { letterSpacing?: string };
  const spacing = line.letterSpacing !== undefined && 'letterSpacing' in ctx;
  if (spacing) spaced.letterSpacing = `${line.letterSpacing}px`;
  const shown = line.maxWidth === undefined ? text : ellipsize(text, line.maxWidth, (t) => ctx.measureText(t).width);
  const box = ctx.measureText(shown);
  const ascent = box.fontBoundingBoxAscent ?? line.size * 0.97;
  const descent = box.fontBoundingBoxDescent ?? line.size * 0.24;
  ctx.fillStyle = line.color;
  ctx.textAlign = line.align ?? 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(shown, line.x, line.top + (line.lineHeight - ascent - descent) / 2 + ascent);
  if (spacing) spaced.letterSpacing = '0px';
  return shown;
}

/** Trace a rounded rectangle; `radius` is capped at half the shorter side. */
export function roundedRect(ctx: Ctx, x: number, y: number, w: number, h: number, radius: number): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

type Points = ReadonlyArray<readonly [number, number]>;

function polygon(ctx: Ctx, points: Points, x: number, y: number, scale = 1): void {
  ctx.beginPath();
  points.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(x + px * scale, y + py * scale) : ctx.lineTo(x + px * scale, y + py * scale)));
  ctx.closePath();
}

/** Outlines, in a 24 x 24 box, of the two icons a concept card uses (MUI `Check` and `Functions`). */
const ICONS = {
  check: [[9, 16.17], [4.83, 12], [3.41, 13.41], [9, 19], [21, 7], [19.59, 5.59]],
  functions: [[18, 4], [6, 4], [6, 6], [12.5, 12], [6, 18], [6, 20], [18, 20], [18, 17], [11, 17], [16, 12], [11, 7], [18, 7]],
} as const satisfies Record<string, Points>;

export function paintIcon(ctx: Ctx, icon: keyof typeof ICONS, x: number, y: number, size: number, color: string): void {
  ctx.fillStyle = color;
  polygon(ctx, ICONS[icon], x, y, size / 24);
  ctx.fill();
}

/** A round mark, hollow when `fill` is null. */
export function paintDot(ctx: Ctx, cx: number, cy: number, radius: number, fill: string | null, stroke?: { color: string; width: number }): void {
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.stroke();
  }
}

export function swatchWidth(swatch: LegendSwatch): number {
  return SWATCH[swatch.type].width;
}

/** The swatch of a legend entry, vertically centred on `middle`. */
export function paintSwatch(ctx: Ctx, swatch: LegendSwatch, x: number, middle: number): void {
  const y = middle - SWATCH[swatch.type].height / 2;
  ctx.save();
  if (swatch.type === 'dot') {
    const { width, height, radius, stroke } = SWATCH.dot;
    paintDot(ctx, x + width / 2, y + height / 2, radius, swatch.hollow ? null : swatch.color, { color: swatch.color, width: stroke });
  } else if (swatch.type === 'edge') {
    const { height, start, end, arrowStart, stroke } = SWATCH.edge;
    ctx.strokeStyle = swatch.color;
    ctx.lineWidth = stroke;
    ctx.setLineDash([...swatchDash(swatch)]);
    ctx.beginPath();
    ctx.moveTo(x + start, y + height / 2);
    ctx.lineTo(x + (swatch.arrow ? arrowStart : end), y + height / 2);
    ctx.stroke();
    if (swatch.arrow) {
      ctx.fillStyle = swatch.color;
      polygon(ctx, SWATCH_ARROW, x, y);
      ctx.fill();
    }
  } else {
    const box = swatchBox(swatch.borderWidth);
    if (swatch.shape === 'cut') polygon(ctx, cutSwatchPoints(swatch.borderWidth), x, y);
    else roundedRect(ctx, x + box.x, y + box.y, box.w, box.h, swatch.shape === 'pill' ? box.h / 2 : SWATCH.node.radius);
    ctx.fillStyle = swatch.fill;
    ctx.fill();
    ctx.strokeStyle = swatch.borderColor;
    ctx.lineWidth = swatch.borderWidth;
    ctx.setLineDash([...swatchDash(swatch)]);
    ctx.stroke();
  }
  ctx.restore();
}
