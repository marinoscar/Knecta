/**
 * Geometry of the legend swatches, shared by the on-screen legend (SVG in
 * `GraphCanvas`) and the legend of a downloaded picture (`graphPaint`), so
 * both draw the same marks.
 */
import type { LegendSwatch } from './GraphCanvas';

export const SWATCH = {
  dot: { width: 12, height: 12, radius: 4.5, stroke: 1.5 },
  edge: { width: 26, height: 12, start: 1, end: 25, arrowStart: 19, stroke: 2, dashed: [4, 3], dotted: [1.5, 2.5] },
  node: { width: 26, height: 14, radius: 3, cut: 4, dashed: [3, 2] },
} as const;

/** The arrow head of an edge swatch. */
export const SWATCH_ARROW: ReadonlyArray<readonly [number, number]> = [
  [18, 2],
  [25, 6],
  [18, 10],
];

/** The box of a node swatch, inset so that its border stays inside. */
export function swatchBox(borderWidth: number): { x: number; y: number; w: number; h: number } {
  return { x: borderWidth / 2, y: borderWidth / 2, w: SWATCH.node.width - borderWidth, h: SWATCH.node.height - borderWidth };
}

/** The corners of a cut node swatch. */
export function cutSwatchPoints(borderWidth: number): Array<[number, number]> {
  const { x, y, w, h } = swatchBox(borderWidth);
  const cut = SWATCH.node.cut;
  return [
    [x + cut, y],
    [x + w - cut, y],
    [x + w, y + cut],
    [x + w, y + h - cut],
    [x + w - cut, y + h],
    [x + cut, y + h],
    [x, y + h - cut],
    [x, y + cut],
  ];
}

/** The dash pattern of a swatch's line; empty for a solid one. */
export function swatchDash(swatch: LegendSwatch): readonly number[] {
  if (swatch.type === 'edge') return swatch.dashed ? SWATCH.edge.dashed : swatch.dotted ? SWATCH.edge.dotted : [];
  return swatch.type === 'node' && swatch.dashed ? SWATCH.node.dashed : [];
}
