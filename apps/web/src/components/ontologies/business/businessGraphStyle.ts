/**
 * Look of the business graph (BO.9): card text and size, the Cytoscape
 * stylesheet and the legend, all from the Petrol & Copper theme tokens. No
 * colour literal lives here.
 *
 * Concept cards are drawn by the canvas as plain boxes; their text (bold
 * title, two-line muted description or sources, flag chips, status line) is
 * an HTML layer over the canvas (`CardLabelLayer`). The canvas label of a
 * concept is its title only, shown when zoomed out below the layer's
 * threshold. Card size is computed here, in code, with the fonts the layer
 * uses, so the layout knows every card's size before it runs.
 */
import { alpha } from '@mui/material';
import type { Theme } from '@mui/material';
import type { ElementDefinition, StylesheetJson } from 'cytoscape';
import { canvasMeasure, wrapText } from '../graph/graphLabel';
import type { MeasureText } from '../graph/graphLabel';
import { graphFontFamily } from '../graph/graphStyle';
import { highlightStyles } from '../graph/graphHighlight';
import type { GraphLegendItem, LegendSwatch } from '../graph/GraphCanvas';
import type { BusinessElement, BusinessLegendEntry } from './businessGraphModel';
import type { MappingStatus } from '../../../services/businessOntology';

/** Concept card geometry, shared with the HTML layer so text and box agree. */
export const CARD = {
  width: 248,
  paddingX: 14,
  paddingY: 12,
  title: { size: 15, weight: 600, lineHeight: 1.3, maxLines: 2 },
  body: { size: 12.5, weight: 400, lineHeight: 1.4, maxLines: 2 },
  source: { size: 11.5, weight: 400, lineHeight: 1.45, maxLines: 2 },
  chips: { height: 22, gap: 6, size: 11.5, paddingX: 8, iconSize: 12, iconGap: 3, maxWidth: 140, tint: 0.14 },
  calculated: { size: 11, lineHeight: 18, paddingX: 6, iconSize: 12, iconGap: 2, gap: 8 },
  status: { size: 12.5, weight: 500, lineHeight: 1.4, dot: 9, dotBorder: 1.5, gap: 6 },
  gap: 4,
} as const;

export const CARD_TEXT_WIDTH = CARD.width - 2 * CARD.paddingX;

/** Below this zoom the HTML text layer hides and the canvas shows titles only. */
export const CARD_LAYER_MIN_ZOOM = 0.5;
/** Below this zoom concepts are drawn as dots (BO.12); between the two, titles only. */
export const FAR_ZOOM = 0.22;
/** The name of a relationship on its line: its font, and the frame around it. */
export const LINE_NAME = { size: 11.5, padding: 3, border: 1 } as const;
/** Diameter of a concept dot, in model units. */
export const FAR_DOT_SIZE = 48;

export const MONO_FONT = '"JetBrains Mono", "SFMono-Regular", Menlo, Consolas, monospace';

export interface CardText {
  title: string[];
  /** Description (Business view) or mapped sources (Mapping view), clamped. */
  body: string[];
  /** True when the body lists sources (monospace). */
  bodyIsSource: boolean;
}

export type MeasureFor = (font: string, size: number) => MeasureText;

/** Clamp a concept's text and size its card. */
export function conceptCard(
  data: Record<string, unknown>,
  fontFamily: string,
  measureFor: MeasureFor = canvasMeasure,
): CardText & { width: number; height: number } {
  const titleMeasure = measureFor(`${CARD.title.weight} ${CARD.title.size}px ${fontFamily}`, CARD.title.size);
  const title = wrapText(String(data.title ?? ''), CARD_TEXT_WIDTH, CARD.title.maxLines, titleMeasure);

  const mapping = data.view === 'mapping';
  let body: string[];
  if (mapping) {
    const sources = (data.sources as string[] | undefined) ?? [];
    const sourceMeasure = measureFor(`${CARD.source.weight} ${CARD.source.size}px ${MONO_FONT}`, CARD.source.size);
    const shown = sources.slice(0, CARD.source.maxLines);
    body = shown.map((s) => wrapText(s, CARD_TEXT_WIDTH, 1, sourceMeasure)[0] ?? '');
    if (sources.length > shown.length) body[body.length - 1] = `${body[body.length - 1]} +${sources.length - shown.length}`;
    if (sources.length === 0) body = ['No mapped source'];
  } else {
    const bodyMeasure = measureFor(`${CARD.body.weight} ${CARD.body.size}px ${fontFamily}`, CARD.body.size);
    body = wrapText(String(data.description ?? ''), CARD_TEXT_WIDTH, CARD.body.maxLines, bodyMeasure);
  }

  const flags = (data.flags as string[] | undefined) ?? [];
  const hasChips = !mapping && (flags.length > 0 || Number(data.moreFlags ?? 0) > 0);
  const hasStatus = String(data.statusLabel ?? '') !== '';
  const lineBody = mapping ? CARD.source : CARD.body;

  let height = 2 * CARD.paddingY + Math.max(title.length, 1) * CARD.title.size * CARD.title.lineHeight;
  if (body.length > 0) height += CARD.gap + body.length * lineBody.size * lineBody.lineHeight;
  if (hasChips) height += CARD.gap + 2 + CARD.chips.height;
  if (hasStatus) height += CARD.gap + 2 + CARD.status.size * CARD.status.lineHeight;
  return { title, body, bodyIsSource: mapping && ((data.sources as string[] | undefined)?.length ?? 0) > 0, width: CARD.width, height: Math.ceil(height) };
}

/** Size a pill or group card around canvas text. */
function boxAround(lines: string[], size: number, measure: MeasureText, padX: number, padY: number, minWidth: number) {
  const textWidth = lines.reduce((max, l) => Math.max(max, measure(l)), 0);
  return {
    width: Math.max(Math.ceil(textWidth) + 2 * padX, minWidth),
    height: Math.ceil(lines.length * size * 1.35) + 2 * padY,
  };
}

/**
 * Turn model elements into Cytoscape elements with text and size. `measureFor`
 * is injectable for tests.
 */
export function toBusinessCardElements(
  elements: BusinessElement[],
  fontFamily: string,
  measureFor: MeasureFor = canvasMeasure,
): ElementDefinition[] {
  return elements.map((el) => {
    if (el.group !== 'nodes') {
      const name = String(el.data.label ?? '');
      const { size, padding, border } = LINE_NAME;
      const frame = 2 * (padding + border);
      // The layout places the name from its size (`businessGraphLayout`).
      const extra = name
        ? { nameWidth: Math.ceil(measureFor(`italic 400 ${size}px ${fontFamily}`, size)(name)) + frame, nameHeight: Math.ceil(size) + frame }
        : {};
      return { group: 'edges', data: { ...(el.data as ElementDefinition['data']), ...extra }, classes: el.classes };
    }
    const kind = el.data.kind;
    let extra: Record<string, unknown>;
    if (kind === 'concept') {
      const card = conceptCard(el.data, fontFamily, measureFor);
      extra = { label: card.title.join('\n'), card, cardWidth: card.width, cardHeight: card.height };
    } else if (kind === 'relationshipNode') {
      const measure = measureFor(`italic 500 12px ${fontFamily}`, 12);
      const lines = [String(el.data.title ?? ''), String(el.data.subtitle ?? '')].filter(Boolean);
      const box = boxAround(lines, 12, measure, 22, 10, 140);
      extra = { label: lines.join('\n'), cardWidth: box.width, cardHeight: box.height };
    } else if (kind === 'group') {
      const measure = measureFor(`500 12.5px ${fontFamily}`, 12.5);
      const lines = [String(el.data.title ?? ''), 'Click to show them'];
      const box = boxAround(lines, 12.5, measure, 16, 12, 180);
      extra = { label: lines.join('\n'), cardWidth: box.width, cardHeight: box.height };
    } else {
      const measure = measureFor(`500 12.5px ${fontFamily}`, 12.5);
      const lines = [String(el.data.title ?? '')];
      const box = boxAround(lines, 12.5, measure, 18, 8, 110);
      extra = { label: lines[0], cardWidth: box.width, cardHeight: box.height };
    }
    return { group: 'nodes', data: { ...(el.data as ElementDefinition['data']), ...extra }, classes: el.classes };
  });
}

/** Colour of each data status; "No data yet" is hollow and dashed, never colour alone. */
export function statusColors(theme: Theme): Record<MappingStatus, string> {
  const p = theme.palette;
  return {
    mapped: p.success.main,
    partial: p.warning.main,
    conflicting: p.error.main,
    none: p.text.secondary,
  };
}

export function businessPalette(theme: Theme) {
  const p = theme.palette;
  return {
    card: p.background.paper,
    text: p.text.primary,
    muted: p.text.secondary,
    border: p.primary.main,
    accent: p.secondary.main,
    line: p.text.secondary,
    faint: p.divider,
    selected: p.text.primary,
    status: statusColors(theme),
  };
}

/** The Cytoscape stylesheet of the business graph, from theme tokens only. */
export function buildBusinessStylesheet(theme: Theme): StylesheetJson {
  const c = businessPalette(theme);
  const font = graphFontFamily(theme);
  const tint = (color: string) => alpha(color, theme.palette.mode === 'dark' ? 0.16 : 0.1);
  return [
    {
      selector: 'node',
      style: {
        shape: 'round-rectangle',
        'corner-radius': 10,
        width: 'data(cardWidth)',
        height: 'data(cardHeight)',
        label: 'data(label)',
        'text-wrap': 'wrap',
        'text-valign': 'center',
        'text-halign': 'center',
        'font-family': font,
        'font-size': 12.5,
        'min-zoomed-font-size': 4,
        color: c.text,
        'background-color': c.card,
        'border-width': 1.5,
        'border-color': c.border,
        'overlay-opacity': 0,
        'underlay-color': c.border,
        'underlay-opacity': 0,
        'underlay-padding': 6,
        'underlay-shape': 'round-rectangle',
      },
    },
    {
      // The title, drawn by the canvas only while the HTML layer is hidden (zoomed out).
      selector: 'node.concept',
      style: {
        'font-size': 18,
        'font-weight': 600,
        'text-max-width': `${CARD_TEXT_WIDTH}px`,
      },
    },
    { selector: 'node.concept.html-text', style: { 'text-opacity': 0 } },
    { selector: 'node.concept.status-none', style: { 'border-style': 'dashed', color: c.muted } },
    { selector: 'node.concept.calculated', style: { 'border-style': 'dashed', 'border-color': c.accent } },
    { selector: 'node.concept.mapping.status-mapped', style: { 'background-color': tint(c.status.mapped), 'border-color': c.status.mapped } },
    { selector: 'node.concept.mapping.status-partial', style: { 'background-color': tint(c.status.partial), 'border-color': c.status.partial } },
    { selector: 'node.concept.mapping.status-conflicting', style: { 'background-color': tint(c.status.conflicting), 'border-color': c.status.conflicting } },
    { selector: 'node.concept.mapping.status-none', style: { 'border-color': c.muted } },
    {
      selector: 'node.relationshipNode',
      style: {
        'corner-radius': 999,
        'font-style': 'italic',
        'font-size': 12,
        'font-weight': 500,
        'border-color': c.line,
        'border-width': 1.2,
      },
    },
    { selector: 'node.relationshipNode.calculated', style: { 'border-style': 'dashed', 'border-color': c.accent } },
    {
      selector: 'node.group',
      style: { 'border-style': 'dashed', 'border-color': c.line, color: c.muted, 'font-size': 12.5 },
    },
    {
      selector: 'node.kpi',
      style: { 'corner-radius': 999, 'border-color': c.accent, 'border-width': 1.5, 'font-size': 12.5, 'font-weight': 500 },
    },
    {
      selector: 'node:selected',
      style: { 'border-width': 3, 'underlay-opacity': 0.18 },
    },
    {
      selector: 'edge',
      style: {
        'curve-style': 'bezier',
        width: 1.4,
        'line-color': c.line,
        'target-arrow-shape': 'triangle',
        'target-arrow-color': c.line,
        'arrow-scale': 0.85,
        label: 'data(label)',
        'font-family': font,
        'font-size': LINE_NAME.size,
        'font-style': 'italic',
        color: c.text,
        'text-rotation': 'none',
        'text-background-color': c.card,
        'text-background-opacity': 0.95,
        'text-background-padding': `${LINE_NAME.padding}px`,
        'text-background-shape': 'round-rectangle',
        'text-border-color': c.faint,
        'text-border-width': LINE_NAME.border,
        'text-border-opacity': 1,
        'min-zoomed-font-size': 7,
        'overlay-opacity': 0,
      },
    },
    // The place the layout gave the name, as a distance along the line: it follows the line while a card is dragged.
    { selector: 'edge.named', style: { label: '', 'source-label': 'data(label)', 'source-text-offset': 'data(nameAt)' } },
    { selector: 'edge.role.owner', style: { 'target-arrow-shape': 'none' } },
    // Wide enough to leave the card at its side: a smaller loop stays inside it and is not drawn at all.
    { selector: 'edge.loop', style: { 'loop-direction': '45deg', 'loop-sweep': '-60deg', 'control-point-step-size': 115 } },
    { selector: 'edge.calculated', style: { 'line-style': 'dashed', 'line-color': c.accent, 'target-arrow-color': c.accent } },
    { selector: 'edge.inherited', style: { 'line-style': 'dotted' } },
    { selector: 'edge.group-edge', style: { 'line-style': 'dashed', 'target-arrow-shape': 'none' } },
    {
      selector: 'edge.kpi',
      style: { 'line-style': 'dashed', 'line-color': c.accent, 'target-arrow-shape': 'none', width: 1.6 },
    },
    { selector: 'edge.status-none', style: { 'line-style': 'dashed' } },
    { selector: 'edge:selected', style: { width: 2.6 } },
    // BO.12: far away, a concept is a dot (level of detail: dots, then titles, then full cards).
    {
      selector: 'node.concept.far',
      style: { shape: 'ellipse', width: FAR_DOT_SIZE, height: FAR_DOT_SIZE, label: '', 'background-color': c.border, 'border-width': 0 },
    },
    { selector: 'node.concept.far.status-none', style: { 'background-color': c.card, 'border-width': 4, 'border-color': c.muted, 'border-style': 'dashed' } },
    { selector: 'node.concept.far.calculated', style: { 'background-color': c.accent } },
    // BO.12: the relationship a search result named.
    { selector: 'edge.search-hit', style: { width: 4, 'line-color': c.accent, 'target-arrow-color': c.accent, 'z-index': 10 } },
    { selector: 'node.relationshipNode.search-hit', style: { 'border-width': 3, 'border-color': c.accent } },
    // Neighbour highlight (BO.17): last, so a faded element wins over its kind.
    ...(highlightStyles(2.2) as object[]),
  ] as StylesheetJson;
}

/** Legend items (swatches matching the stylesheet) for the entries on screen. */
export function buildBusinessLegend(entries: BusinessLegendEntry[], theme: Theme): GraphLegendItem[] {
  const c = businessPalette(theme);
  const fill = c.card;
  const swatches: Record<BusinessLegendEntry['key'], LegendSwatch> = {
    concept: { type: 'node', shape: 'round', borderColor: c.border, borderWidth: 1.5, fill },
    calculated: { type: 'node', shape: 'round', borderColor: c.accent, borderWidth: 1.5, fill, dashed: true },
    kpi: { type: 'node', shape: 'pill', borderColor: c.accent, borderWidth: 1.5, fill },
    relationship: { type: 'edge', color: c.line, arrow: true },
    relationshipNode: { type: 'node', shape: 'pill', borderColor: c.line, borderWidth: 1.2, fill },
    calculatedLink: { type: 'edge', color: c.accent, arrow: true, dashed: true },
    inherited: { type: 'edge', color: c.line, arrow: true, dotted: true },
    group: { type: 'node', shape: 'round', borderColor: c.line, borderWidth: 1.2, fill, dashed: true },
    'status-mapped': { type: 'dot', color: c.status.mapped },
    'status-partial': { type: 'dot', color: c.status.partial },
    'status-conflicting': { type: 'dot', color: c.status.conflicting },
    'status-none': { type: 'dot', color: c.status.none, hollow: true },
  };
  return entries.map((entry) => ({ key: entry.key, label: entry.label, swatch: swatches[entry.key], ...(entry.help ? { help: entry.help } : {}) }));
}
