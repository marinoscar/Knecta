/**
 * Look of the dataset (physical) graph: the Cytoscape stylesheet, the card
 * sizes and the legend swatches, all from the Petrol & Copper theme. No
 * colour literal lives here: every colour is a theme token.
 *
 * Plain functions, so another view (the business graph) can supply
 * its own stylesheet and still reuse the canvas, the card text fitting and
 * the layout.
 */
import type { Theme } from '@mui/material';
import type { ElementDefinition, StylesheetJson } from 'cytoscape';
import type { GraphElement, LegendEntry, ElementKind, EdgeKind } from './graphModel';
import type { GraphLegendItem, LegendSwatch } from './GraphCanvas';
import { canvasMeasure, fitCardText } from './graphLabel';
import { highlightStyles } from './graphHighlight';
import type { CardMetrics, MeasureText } from './graphLabel';

/** Card padding, line height and wrap width shared by every node kind. */
export const CARD_PADDING = 10;
export const CARD_LINE_HEIGHT = 1.3;
export const CARD_MAX_TEXT_WIDTH = 220;

/** Font size and weight per node kind. */
export const NODE_TEXT: Record<ElementKind, { size: number; weight: number; minWidth: number }> = {
  dataset: { size: 12, weight: 600, minWidth: 96 },
  metric: { size: 11, weight: 500, minWidth: 80 },
  field: { size: 10.5, weight: 400, minWidth: 56 },
  metricGroup: { size: 11, weight: 500, minWidth: 80 },
};

/** Text of an open dataset card (its fields listed inside). */
export const OPEN_CARD = { size: 11, weight: 500, lineHeight: 1.35, maxTextWidth: 260 } as const;

const NODE_BORDER: Record<ElementKind, number> = { dataset: 2, metric: 2, field: 1, metricGroup: 2 };

export function graphFontFamily(theme: Theme): string {
  return String(theme.typography.fontFamily ?? 'sans-serif');
}

function cardMetrics(kind: ElementKind): CardMetrics {
  const text = NODE_TEXT[kind];
  return {
    fontSize: text.size,
    lineHeight: CARD_LINE_HEIGHT,
    padding: CARD_PADDING,
    maxTextWidth: CARD_MAX_TEXT_WIDTH,
    minWidth: text.minWidth,
  };
}

function nodeKindOf(el: GraphElement): ElementKind {
  const kind = el.data.kind;
  return kind === 'metric' || kind === 'field' || kind === 'metricGroup' ? kind : 'dataset';
}

/**
 * Turn view-model elements into Cytoscape elements with card text and size.
 * A node shows its display name (up to two lines) and, when it differs, its
 * technical name (one line). `measureFor` is injectable for tests.
 */
export function toCardElements(
  elements: GraphElement[],
  fontFamily: string,
  measureFor: (font: string, size: number) => MeasureText = canvasMeasure,
): ElementDefinition[] {
  return elements.map((el) => {
    if (el.group !== 'nodes') {
      return { group: 'edges', data: el.data as ElementDefinition['data'], classes: el.classes };
    }
    const kind = nodeKindOf(el);
    if (el.data.open) {
      // An open dataset card: one line per field, left aligned, in a smaller font.
      const measure = measureFor(`${OPEN_CARD.weight} ${OPEN_CARD.size}px ${fontFamily}`, OPEN_CARD.size);
      const lines = ((el.data.cardLines as string[] | undefined) ?? []).map((text) => ({ text, maxLines: 1 }));
      const card = fitCardText(
        lines,
        { fontSize: OPEN_CARD.size, lineHeight: OPEN_CARD.lineHeight, padding: CARD_PADDING, maxTextWidth: OPEN_CARD.maxTextWidth, minWidth: 140 },
        measure,
      );
      return {
        group: 'nodes',
        data: { ...(el.data as ElementDefinition['data']), label: card.label, cardWidth: card.width, cardHeight: card.height },
        classes: el.classes,
      };
    }
    const text = NODE_TEXT[kind];
    const measure = measureFor(`${text.weight} ${text.size}px ${fontFamily}`, text.size);
    const name = String(el.data.name ?? '');
    const displayLabel = String(el.data.displayLabel ?? name);
    const lines = [{ text: displayLabel, maxLines: 2 }];
    if (name && name !== displayLabel) lines.push({ text: name, maxLines: 1 });
    if (typeof el.data.note === 'string') lines.push({ text: el.data.note, maxLines: 1 });
    const card = fitCardText(lines, cardMetrics(kind), measure);
    return {
      group: 'nodes',
      data: { ...(el.data as ElementDefinition['data']), label: card.label, cardWidth: card.width, cardHeight: card.height },
      classes: el.classes,
    };
  });
}

/** The smallest text on the cards drawn, in model units (the small-text notice of the picture download). */
export function smallestCardText(elements: ElementDefinition[]): number {
  const sizes = elements
    .filter((el) => el.group === 'nodes')
    .map((el) => (el.data.open ? OPEN_CARD.size : (NODE_TEXT[el.data.kind as ElementKind] ?? NODE_TEXT.dataset).size));
  return Math.min(NODE_TEXT.dataset.size, ...sizes);
}

/** Colours of each kind, shared by the stylesheet and the legend so they always match. */
export function graphPalette(theme: Theme) {
  const p = theme.palette;
  return {
    canvas: p.background.default,
    card: p.background.paper,
    text: p.text.primary,
    mutedText: p.text.secondary,
    selected: p.text.primary,
    node: {
      dataset: p.primary.main,
      metric: p.secondary.main,
      field: p.divider,
      metricGroup: p.secondary.main,
    } as Record<ElementKind, string>,
    edge: {
      base: p.text.disabled,
      relates: p.text.secondary,
      uses: p.secondary.main,
      hasField: p.divider,
    } as Record<EdgeKind | 'base', string>,
  };
}

/** The Cytoscape stylesheet of the dataset graph, from theme tokens only. */
export function buildGraphStylesheet(theme: Theme): StylesheetJson {
  const c = graphPalette(theme);
  const font = graphFontFamily(theme);
  return [
    {
      selector: 'core',
      style: {
        'active-bg-color': c.node.dataset,
        'active-bg-opacity': 0.12,
        'selection-box-color': c.node.dataset,
        'selection-box-border-color': c.node.dataset,
        'selection-box-opacity': 0.12,
      },
    },
    {
      selector: 'node',
      style: {
        shape: 'round-rectangle',
        width: 'data(cardWidth)',
        height: 'data(cardHeight)',
        label: 'data(label)',
        'text-valign': 'center',
        'text-halign': 'center',
        'text-wrap': 'wrap',
        'text-max-width': `${CARD_MAX_TEXT_WIDTH + 8}px`,
        'line-height': CARD_LINE_HEIGHT,
        'font-family': font,
        'font-size': NODE_TEXT.dataset.size,
        'min-zoomed-font-size': 5,
        color: c.text,
        'background-color': c.card,
        'border-width': 1,
        'border-color': c.node.field,
        'overlay-color': c.selected,
        'overlay-padding': 4,
        'overlay-opacity': 0,
      },
    },
    {
      selector: 'node.dataset',
      style: {
        'border-width': NODE_BORDER.dataset,
        'border-color': c.node.dataset,
        'font-weight': NODE_TEXT.dataset.weight,
      },
    },
    {
      selector: 'node.metric',
      style: {
        shape: 'cut-rectangle',
        'font-size': NODE_TEXT.metric.size,
        'font-weight': NODE_TEXT.metric.weight,
        'border-width': NODE_BORDER.metric,
        'border-color': c.node.metric,
      },
    },
    {
      selector: 'node.field',
      style: {
        'font-size': NODE_TEXT.field.size,
        'font-weight': NODE_TEXT.field.weight,
        color: c.mutedText,
        'border-width': NODE_BORDER.field,
        'border-color': c.node.field,
      },
    },
    {
      selector: 'node.dataset.open',
      style: {
        'text-justify': 'left',
        'font-size': OPEN_CARD.size,
        'font-weight': OPEN_CARD.weight,
        'line-height': OPEN_CARD.lineHeight,
        'text-max-width': `${OPEN_CARD.maxTextWidth + 8}px`,
      },
    },
    {
      selector: 'node.metricGroup',
      style: {
        shape: 'cut-rectangle',
        'font-size': NODE_TEXT.metricGroup.size,
        'font-weight': NODE_TEXT.metricGroup.weight,
        'border-width': NODE_BORDER.metricGroup,
        'border-style': 'dashed',
        'border-color': c.node.metricGroup,
      },
    },
    {
      selector: 'node:selected',
      style: {
        'border-width': 3.5,
        'border-color': c.selected,
        'background-color': c.card,
      },
    },
    {
      selector: 'node:active',
      style: { 'overlay-opacity': 0.08 },
    },
    {
      selector: 'edge',
      style: {
        'curve-style': 'bezier',
        width: 1.4,
        'line-color': c.edge.base,
        'target-arrow-shape': 'triangle',
        'target-arrow-color': c.edge.base,
        'arrow-scale': 0.9,
        'overlay-color': c.selected,
        'overlay-opacity': 0,
      },
    },
    {
      selector: 'edge.relates',
      style: {
        'line-color': c.edge.relates,
        'target-arrow-color': c.edge.relates,
        label: 'data(label)',
        'font-family': font,
        'font-size': 10,
        color: c.text,
        'text-rotation': 'autorotate',
        'text-background-color': c.card,
        'text-background-opacity': 0.9,
        'text-background-padding': '2px',
        // A zoomed-out large graph is not a wall of text.
        'min-zoomed-font-size': 8,
      },
    },
    {
      selector: 'edge.relates:loop',
      style: { 'text-rotation': 'none' },
    },
    {
      selector: 'edge.uses',
      style: { 'line-style': 'dashed', 'line-color': c.edge.uses, 'target-arrow-color': c.edge.uses },
    },
    {
      selector: 'edge.hasField',
      style: { width: 1, 'line-color': c.edge.hasField, 'target-arrow-shape': 'none' },
    },
    {
      selector: 'edge:selected',
      style: { width: 2.4 },
    },
    // Neighbour highlight (BO.17): last, so a faded element wins over its kind.
    ...(highlightStyles(2.2) as object[]),
  ] as StylesheetJson;
}

/** Legend items (with swatches matching the stylesheet) for the given entries. */
export function buildGraphLegend(entries: LegendEntry[], theme: Theme): GraphLegendItem[] {
  const c = graphPalette(theme);
  const fill = c.card;
  const swatches: Record<LegendEntry['key'], LegendSwatch> = {
    dataset: { type: 'node', shape: 'round', borderColor: c.node.dataset, borderWidth: NODE_BORDER.dataset, fill },
    metric: { type: 'node', shape: 'cut', borderColor: c.node.metric, borderWidth: NODE_BORDER.metric, fill },
    field: { type: 'node', shape: 'round', borderColor: c.node.field, borderWidth: NODE_BORDER.field, fill },
    metricGroup: { type: 'node', shape: 'cut', borderColor: c.node.metricGroup, borderWidth: NODE_BORDER.metricGroup, fill, dashed: true },
    relates: { type: 'edge', color: c.edge.relates, arrow: true },
    uses: { type: 'edge', color: c.edge.uses, dashed: true, arrow: true },
    hasField: { type: 'edge', color: c.edge.hasField },
  };
  return entries.map((entry) => ({ key: entry.key, label: entry.label, swatch: swatches[entry.key] }));
}
