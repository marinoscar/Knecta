/**
 * Card text for graph nodes: wrap and clamp lines to a pixel width, so a node
 * can be sized to its text before the drawing library sees it.
 *
 * A Cytoscape label is one block of text in one font: it honours "\n" and
 * wraps at `text-max-width`, but it cannot clamp a paragraph to N lines or
 * style one line differently from the next. This module does the clamping in
 * code (measured with the same font the canvas uses) and returns the final
 * text plus its size, which the view stores in the element's data and the
 * stylesheet reads as `width: data(cardWidth)`, `height: data(cardHeight)`.
 *
 * Pure apart from `canvasMeasure`, which falls back to an estimate where no
 * canvas exists (jsdom, server side).
 */

/** Width in pixels of a string in one fixed font. */
export type MeasureText = (text: string) => number;

/** One logical line of a card: a title, a description, a status line. */
export interface CardLine {
  text: string;
  /** Wrapped lines this logical line may take; the last one ends with an ellipsis if cut. */
  maxLines: number;
}

export interface CardBox {
  /** Text drawn in the card, lines joined with "\n". */
  label: string;
  /** Drawn lines, after wrapping and clamping. */
  lines: string[];
  /** Outer card width in pixels, padding included. */
  width: number;
  /** Outer card height in pixels, padding included. */
  height: number;
}

export interface CardMetrics {
  fontSize: number;
  /** Line height as a multiple of the font size; must match the stylesheet's `line-height`. */
  lineHeight: number;
  /** Space between the text and the card edge on every side. */
  padding: number;
  /** Widest a line of text may be. */
  maxTextWidth: number;
  /** Narrowest a card may be, so very short names still read as cards. */
  minWidth?: number;
}

const ELLIPSIS = '\u2026';

/** A rough measure (average glyph ≈ 0.58 em) for where no canvas exists. */
export function estimateMeasure(fontSize: number): MeasureText {
  return (text) => text.length * fontSize * 0.58;
}

const measureCache = new Map<string, MeasureText>();

/**
 * Measure with a 2D canvas in the given CSS font (`600 12px Inter, sans-serif`).
 * Falls back to `estimateMeasure` when the canvas has no 2D context.
 */
export function canvasMeasure(font: string, fontSize: number): MeasureText {
  const cached = measureCache.get(font);
  if (cached) return cached;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    // jsdom has no canvas and reports every attempt as an error; skip it there.
    const isJsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
    if (typeof document !== 'undefined' && !isJsdom) {
      ctx = document.createElement('canvas').getContext('2d');
    }
  } catch {
    ctx = null;
  }
  let measure: MeasureText;
  if (ctx) {
    const context = ctx;
    context.font = font;
    measure = (text) => context.measureText(text).width;
  } else {
    measure = estimateMeasure(fontSize);
  }
  measureCache.set(font, measure);
  return measure;
}

/** Split a word that alone is wider than the line, at character boundaries. */
function breakWord(word: string, maxWidth: number, measure: MeasureText): string[] {
  const parts: string[] = [];
  let current = '';
  for (const ch of word) {
    if (current && measure(current + ch) > maxWidth) {
      parts.push(current);
      current = ch;
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

/** Cut a line so that it plus an ellipsis fits the width. */
function withEllipsis(line: string, maxWidth: number, measure: MeasureText): string {
  let text = line.trimEnd();
  while (text.length > 0 && measure(text + ELLIPSIS) > maxWidth) {
    text = text.slice(0, -1).trimEnd();
  }
  return text + ELLIPSIS;
}

/** One line cut at the character that no longer fits, as CSS `text-overflow: ellipsis` does. */
export function ellipsize(text: string, maxWidth: number, measure: MeasureText): string {
  return measure(text) <= maxWidth ? text : withEllipsis(text, maxWidth, measure);
}

/**
 * Greedy word wrap to `maxWidth`, at most `maxLines` lines. When text is left
 * over, the last line ends with an ellipsis. Whitespace collapses.
 */
export function wrapText(text: string, maxWidth: number, maxLines: number, measure: MeasureText): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || maxLines < 1) return [];

  const lines: string[] = [];
  let current = '';
  let truncated = false;
  const pushLine = (line: string) => {
    if (lines.length < maxLines) lines.push(line);
    else truncated = true;
  };

  for (const word of words) {
    const pieces = measure(word) > maxWidth ? breakWord(word, maxWidth, measure) : [word];
    for (const piece of pieces) {
      const candidate = current ? `${current} ${piece}` : piece;
      if (!current || measure(candidate) <= maxWidth) {
        current = candidate;
      } else {
        pushLine(current);
        current = piece;
      }
    }
  }
  if (current) pushLine(current);

  if (truncated && lines.length > 0) {
    lines[lines.length - 1] = withEllipsis(lines[lines.length - 1], maxWidth, measure);
  }
  return lines;
}

/** Wrap and clamp each logical line, then size the card around the result. */
export function fitCardText(parts: CardLine[], metrics: CardMetrics, measure: MeasureText): CardBox {
  const lines = parts.flatMap((part) => wrapText(part.text, metrics.maxTextWidth, part.maxLines, measure));
  const textWidth = lines.reduce((max, line) => Math.max(max, measure(line)), 0);
  const lineCount = Math.max(lines.length, 1);
  const width = Math.max(Math.ceil(textWidth) + 2 * metrics.padding, metrics.minWidth ?? 0);
  const height = Math.ceil(lineCount * metrics.fontSize * metrics.lineHeight) + 2 * metrics.padding;
  return { label: lines.join('\n'), lines, width, height };
}
