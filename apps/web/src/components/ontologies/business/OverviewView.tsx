/**
 * Overview (BO.12, #512): every entity concept of the ontology at once.
 *
 * Show decides what a concept is drawn as: a dot (sized by its links), a pill
 * with its name, or a card with its first attributes. Arrange decides where:
 * by domain, in columns along the links (flow) or in a grid per domain. The
 * layout (`overviewLayout.ts`, in a web worker) reserves the drawn size of
 * every concept, so nothing overlaps. Domain titles, the names of dots and
 * the content of the cards are HTML over the canvas (`OverviewLayers`), at a
 * readable size whatever the zoom. A fit never zooms in past 100%. On a
 * canvas narrower than tall the layout is one pill or card per row (`narrow`)
 * and the view opens on its width at a readable zoom; the rest is panned to.
 *
 * A click on a concept opens Explore on it. A concept can be dragged; "Auto
 * arrange" puts every concept back and fits the view.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, CircularProgress, alpha, useTheme } from '@mui/material';
import type { Theme } from '@mui/material';
import { AutoFixHigh as ArrangeIcon, ScatterPlotOutlined as OverviewIcon } from '@mui/icons-material';
import type { Core, ElementDefinition, EventObject, StylesheetJson } from 'cytoscape';
import type { BusinessOverview } from '../../../services/businessOntology';
import { domainColour } from '../../../theme/brand';
import { EmptyState } from '../../../ui';
import { GRAPH_FIT_PADDING, GRAPH_MAX_ZOOM, GRAPH_MIN_ZOOM, GraphCanvas } from '../graph/GraphCanvas';
import type { GraphLegendItem } from '../graph/GraphCanvas';
import { fitGraph, zoomBy, ZOOM_STEP } from '../graph/graphCamera';
import { FADED_CLASS, FADED_OPACITY, HIGHLIGHTED_CLASS } from '../graph/graphHighlight';
import { graphFontFamily } from '../graph/graphStyle';
import { useGraphPng } from '../graph/useGraphPng';
import { GraphToolbar } from './GraphToolbar';
import type { ToolbarAction, ToolbarChoice } from './GraphToolbar';
import type { ScaleToolbarProps } from './DomainsView';
import { FAR_CLASS, HTML_TEXT_CLASS, OverviewLayers } from './OverviewLayers';
import {
  ATTRIBUTE_CARD,
  DEFAULT_ARRANGE,
  OVERVIEW_ARRANGES,
  OVERVIEW_SHOWS,
  PILL,
  computeOverviewLayout,
  defaultShow,
  overviewBounds,
} from './overviewLayout';
import type { OverviewArrange, OverviewLayout, OverviewLayoutOptions, OverviewShow } from './overviewLayout';
import {
  ARRANGE_LABELS,
  CANVAS_NAME_FONT,
  CARD_MIN_ZOOM,
  MAX_CARDS_IN_VIEW,
  MIN_READABLE_FONT,
  NAME_MIN_ZOOM,
  SHOW_LABELS,
  conceptsInView,
  nearestConcept,
  overviewAriaLabel,
  zoomForCount,
} from './overviewModel';
import type { ConceptBoxes, Extent } from './overviewModel';
import { ATTRIBUTE_TEXT, loadAttributes } from './overviewLabels';
import type { AttributeCache } from './overviewLabels';
import { MAX_EXPORT_ATTRIBUTE_CARDS, overviewPainter } from './overviewPaint';

/** Lines drawn at most (pairs beyond are left out; the concepts stay). */
export const OVERVIEW_MAX_LINES = 5000;
/** A fit of the overview never zooms in past this: a small ontology keeps its text at its real size. */
export const OVERVIEW_MAX_FIT_ZOOM = 1;
/** Duration of "Auto arrange" and of the notice's "Zoom in". */
const MOVE_MS = 300;

/** What a concept is drawn as, per detail: the `kind` of its element. */
const CONCEPT_KIND: Record<OverviewShow, 'dot' | 'pill' | 'card'> = { dots: 'dot', names: 'pill', attributes: 'card' };
const CONCEPT_KINDS = new Set<string>(Object.values(CONCEPT_KIND));

/**
 * The layout of an overview, computed in a web worker where there is one and
 * on the page otherwise (tests, old browsers). `ms` is how long it took.
 * While another arrangement or detail is computed, the last layout stays.
 */
export function useOverviewLayout(
  overview: BusinessOverview | null,
  aspect = 16 / 9,
  options: OverviewLayoutOptions = {},
): { layout: OverviewLayout | null; ms: number | null } {
  const [state, setState] = useState<{ layout: OverviewLayout | null; ms: number | null; overview: BusinessOverview | null }>({
    layout: null,
    ms: null,
    overview: null,
  });
  const { arrange, show } = options;
  useEffect(() => {
    if (!overview) return undefined;
    let cancelled = false;
    const started = performance.now();
    const request = { arrange, show };
    const done = (layout: OverviewLayout) => {
      if (!cancelled) setState({ layout, ms: Math.round(performance.now() - started), overview });
    };
    let worker: Worker | null = null;
    if (typeof Worker !== 'undefined') {
      try {
        worker = new Worker(new URL('./overviewLayout.worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (e: MessageEvent<OverviewLayout>) => done(e.data);
        worker.onerror = () => done(computeOverviewLayout(overview, aspect, request));
        worker.postMessage({ overview, aspect, options: request });
      } catch {
        worker = null;
      }
    }
    if (!worker) {
      const timer = setTimeout(() => done(computeOverviewLayout(overview, aspect, request)), 0);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }
    return () => {
      cancelled = true;
      worker?.terminate();
    };
  }, [overview, aspect, arrange, show]);
  // A layout of another overview has other indices: never pair them.
  return state.overview === overview ? { layout: state.layout, ms: state.ms } : { layout: null, ms: null };
}

/** The domain-colour dot at the left of a pill, as an image the canvas draws in the node. */
function pillDotImage(color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${PILL.width}" height="${PILL.height}"><circle cx="${PILL.dotX}" cy="${PILL.height / 2}" r="${PILL.dotRadius}" fill="${color}"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/**
 * Canvas elements of an overview and its layout: one node per concept (a
 * dot, a pill or a card, by the layout's detail), one rectangle per block and
 * the link lines. Colours come from the domain palette of the theme.
 */
export function buildOverviewElements(overview: BusinessOverview, layout: OverviewLayout, mode: 'light' | 'dark'): ElementDefinition[] {
  const show = layout.show ?? 'dots';
  const kind = CONCEPT_KIND[show];
  const hubs = new Set((layout.hubs ?? []).filter((i) => i >= 0));
  const images = new Map<string, string>();
  const nodes: ElementDefinition[] = overview.names.map((name, i) => {
    const color = domainColour(mode, overview.domain[i] ?? 0);
    const data: Record<string, unknown> = { id: `o:${i}`, kind, i, name, size: layout.size[i], w: layout.w?.[i] ?? layout.size[i], h: layout.h?.[i] ?? layout.size[i], color };
    if (show === 'names') {
      if (!images.has(color)) images.set(color, pillDotImage(color));
      data.dot = images.get(color);
    }
    const marks = `${hubs.has(i) ? ' hub' : ''}${layout.linked && layout.linked[i] === 0 ? ' isolated' : ''}`;
    return { group: 'nodes', data, position: { x: layout.x[i], y: layout.y[i] }, classes: `concept ${kind}${marks}` };
  });
  const blocks: ElementDefinition[] = (layout.blocks ?? []).map((b) => ({
    group: 'nodes',
    data: { id: `ob:${b.domain}`, kind: 'block', name: b.name, count: b.count, w: b.w, h: b.h, color: domainColour(mode, b.domain) },
    position: { x: b.x + b.w / 2, y: b.y + b.h / 2 },
    classes: 'block',
    grabbable: false,
    selectable: false,
  }));
  if (layout.unconnected) {
    const b = layout.unconnected;
    blocks.push({
      group: 'nodes',
      data: { id: 'ob:unconnected', kind: 'block', name: b.name, count: b.count, w: b.w, h: b.h },
      position: { x: b.x + b.w / 2, y: b.y + b.h / 2 },
      classes: 'block plain',
      grabbable: false,
      selectable: false,
    });
  }
  const edges: ElementDefinition[] = [];
  const n = overview.names.length;
  // In a grid the lines cross the concepts between two linked ones: dimmed.
  const lineClasses = layout.arrange === 'grid' ? 'line dim' : 'line';
  for (let k = 0; k + 1 < overview.links.length && edges.length < OVERVIEW_MAX_LINES; k += 2) {
    const a = overview.links[k];
    const b = overview.links[k + 1];
    if (a === b || a < 0 || b < 0 || a >= n || b >= n) continue;
    edges.push({ group: 'edges', data: { id: `ox:${a}:${b}:${k}`, source: `o:${a}`, target: `o:${b}` }, classes: lineClasses });
  }
  return [...blocks, ...nodes, ...edges];
}

export function buildOverviewStylesheet(theme: Theme): StylesheetJson {
  const p = theme.palette;
  const font = graphFontFamily(theme);
  const dark = p.mode === 'dark';
  const box = {
    shape: 'round-rectangle',
    width: 'data(w)',
    height: 'data(h)',
    'background-color': p.background.paper,
    'border-width': 1.5,
    'border-color': 'data(color)',
    'font-family': font,
    'font-size': CANVAS_NAME_FONT,
    'font-weight': 600,
    color: p.text.primary,
    label: 'data(name)',
    'min-zoomed-font-size': MIN_READABLE_FONT,
    'overlay-opacity': 0,
    'z-index': 2,
  };
  return [
    {
      selector: 'node.block',
      style: {
        shape: 'round-rectangle',
        width: 'data(w)',
        height: 'data(h)',
        'background-color': 'data(color)',
        'background-opacity': dark ? 0.07 : 0.05,
        'border-width': 1,
        'border-color': 'data(color)',
        'border-opacity': 0.5,
        'overlay-opacity': 0,
        'z-index': 0,
        events: 'no',
      },
    },
    {
      selector: 'node.block.plain',
      style: { 'background-color': p.text.secondary, 'background-opacity': 0.04, 'border-color': p.text.disabled, 'border-style': 'dashed', 'border-opacity': 1 },
    },
    {
      selector: 'node.dot',
      style: {
        shape: 'ellipse',
        width: 'data(size)',
        height: 'data(size)',
        'background-color': 'data(color)',
        'border-width': 0,
        'overlay-opacity': 0,
        'z-index': 2,
      },
    },
    // The most connected concept of its domain: a thicker border.
    { selector: 'node.dot.hub', style: { 'border-width': 2.5, 'border-color': p.text.primary } },
    // No link to any concept: a dashed outline, no fill.
    { selector: 'node.dot.isolated', style: { 'background-opacity': 0, 'border-width': 1.5, 'border-style': 'dashed', 'border-color': 'data(color)' } },
    {
      selector: 'node.pill',
      style: {
        ...box,
        // The label starts after the dot: anchored at the right edge and pulled back over the pill.
        'text-halign': 'right',
        'text-valign': 'center',
        'text-margin-x': -(PILL.width - 30),
        'text-wrap': 'ellipsis',
        'text-max-width': `${PILL.width - 30 - 12}px`,
        'background-image': 'data(dot)',
        'background-fit': 'none',
        'background-width': '100%',
        'background-height': '100%',
      },
    },
    {
      selector: 'node.card',
      style: {
        ...box,
        'text-halign': 'center',
        'text-valign': 'center',
        'text-wrap': 'wrap',
        'text-overflow-wrap': 'anywhere',
        'text-max-width': `${ATTRIBUTE_CARD.width - 24}px`,
      },
    },
    { selector: `node.card.${HTML_TEXT_CLASS}`, style: { 'text-opacity': 0 } },
    { selector: 'node.pill.hub, node.card.hub', style: { 'border-width': 3.5 } },
    { selector: 'node.pill.isolated, node.card.isolated', style: { 'border-style': 'dashed' } },
    // Zoomed out past readable text: a block of the domain's colour. Its own text is
    // hidden whatever the pixel ratio (the canvas would still draw it, small, on a
    // dense screen): the fixed-size names are the only names then.
    {
      selector: `node.pill.${FAR_CLASS}, node.card.${FAR_CLASS}`,
      style: { 'background-color': 'data(color)', 'background-opacity': 0.4, 'background-image-opacity': 0, 'border-width': 2, 'text-opacity': 0 },
    },
    { selector: `node.pill.${FAR_CLASS}.hub, node.card.${FAR_CLASS}.hub`, style: { 'background-opacity': 0.9, 'border-width': 6 } },
    { selector: `node.pill.${FAR_CLASS}.isolated, node.card.${FAR_CLASS}.isolated`, style: { 'background-opacity': 0.06, 'border-width': 4 } },
    { selector: 'node.concept:selected', style: { 'border-width': 3, 'border-color': p.text.primary, 'border-style': 'solid' } },
    {
      selector: 'edge.line',
      style: { 'curve-style': 'haystack', width: 0.8, 'line-color': p.text.disabled, opacity: 0.45, events: 'no', 'z-index': 1 },
    },
    { selector: 'edge.line.dim', style: { opacity: 0.16 } },
    // Hovering a concept: its links and neighbours stay, the rest fades.
    { selector: `node.concept.${FADED_CLASS}`, style: { opacity: FADED_OPACITY } },
    { selector: `edge.${FADED_CLASS}`, style: { opacity: 0.06 } },
    { selector: `edge.${HIGHLIGHTED_CLASS}`, style: { opacity: 0.95, width: 1.6, 'line-color': alpha(p.text.primary, 0.8) } },
  ] as StylesheetJson;
}

function overviewLegend(theme: Theme, show: OverviewShow): GraphLegendItem[] {
  const p = theme.palette;
  const colour = p.primary.main;
  const node = (borderWidth: number, dashed = false): GraphLegendItem['swatch'] => ({
    type: 'node',
    shape: show === 'names' ? 'pill' : 'round',
    borderColor: colour,
    borderWidth,
    fill: p.background.paper,
    dashed,
  });
  if (show === 'dots') {
    return [
      { key: 'dot', label: 'One dot per concept, coloured by domain; larger: more links', swatch: { type: 'dot', color: colour } },
      { key: 'hub', label: 'Outlined: the most connected of its domain', swatch: { type: 'node', shape: 'pill', borderColor: p.text.primary, borderWidth: 2.5, fill: colour } },
      { key: 'isolated', label: 'Dashed, hollow: not connected', swatch: { type: 'node', shape: 'pill', borderColor: colour, borderWidth: 1.5, fill: 'transparent', dashed: true } },
      { key: 'open', label: 'Click a concept to explore it', swatch: { type: 'edge', color: p.text.disabled } },
    ];
  }
  return [
    { key: 'concept', label: `One ${show === 'names' ? 'name' : 'card'} per concept, coloured by domain`, swatch: node(1.5) },
    { key: 'hub', label: 'Thick border: the most connected of its domain', swatch: node(3.5) },
    { key: 'isolated', label: 'Dashed border: not connected', swatch: node(1.5, true) },
    { key: 'open', label: 'Click a concept to explore it', swatch: { type: 'edge', color: p.text.disabled } },
  ];
}

/** Said once a picture is saved without the attributes it should have. */
export const ATTRIBUTES_FAILED_WARNING = 'Some attributes could not be loaded: those cards show names only.';

/** Font size of the smallest text of a concept, per detail; the names of dots have a size of their own. */
const SMALLEST_TEXT: Record<OverviewShow, number | null> = { dots: null, names: CANVAS_NAME_FONT, attributes: ATTRIBUTE_TEXT.type.size };

/** Positions come with the elements (computed in code), so there is nothing to lay out. */
const presetLayout = () => {};

/** The shape and width of the view at mount, for the layout and its first fit; 16:9 and no width where it has no size (tests). */
function measureFrame(el: HTMLElement | null): { aspect: number; width: number } {
  const width = el?.clientWidth ?? 0;
  const height = el?.clientHeight ?? 0;
  if (width <= 0 || height <= 0) return { aspect: 16 / 9, width: 0 };
  return { aspect: Math.min(2.6, Math.max(0.5, Math.round((width / height) * 10) / 10)), width };
}

/**
 * The zoom the automatic fits of a layout never go below, if any. A narrow
 * layout (one pill or card per row) opens on its width, never smaller than
 * readable text: the rest is reached by panning down. Few enough cards to show
 * every one's attributes start readable rather than whole.
 */
export function overviewMinFitZoom(layout: OverviewLayout | null, conceptCount: number, canvasWidth: number): number | undefined {
  if (!layout || layout.show === 'dots') return undefined;
  const readable = layout.show === 'attributes' ? CARD_MIN_ZOOM : NAME_MIN_ZOOM;
  if (layout.narrow === true && canvasWidth > 0) {
    const b = overviewBounds(layout);
    return Math.min(OVERVIEW_MAX_FIT_ZOOM, Math.max(readable, (canvasWidth - 2 * GRAPH_FIT_PADDING) / Math.max(b.x2 - b.x1, 1)));
  }
  return layout.show === 'attributes' && conceptCount <= MAX_CARDS_IN_VIEW ? CARD_MIN_ZOOM : undefined;
}

export interface OverviewViewProps {
  overview: BusinessOverview;
  onOpenConcept: (name: string) => void;
  toolbarProps: ScaleToolbarProps;
  /** The ontology, for the attributes of the cards (detail `attributes`). */
  ontologyId?: string;
  /** Controlled arrangement and detail (the panel keeps them in the URL); without them the view keeps its own. */
  arrange?: OverviewArrange;
  show?: OverviewShow;
  onArrangeChange?: (arrange: OverviewArrange) => void;
  onShowChange?: (show: OverviewShow) => void;
}

export function OverviewView({ overview, onOpenConcept, toolbarProps, ontologyId, arrange: arrangeProp, show: showProp, onArrangeChange, onShowChange }: OverviewViewProps) {
  const theme = useTheme();
  const [cy, setCy] = useState<Core | null>(null);
  const count = overview.names.length;
  const [ownArrange, setOwnArrange] = useState<OverviewArrange>(DEFAULT_ARRANGE);
  const [ownShow, setOwnShow] = useState<OverviewShow | null>(null);
  const arrange = arrangeProp ?? ownArrange;
  const show = showProp ?? ownShow ?? defaultShow(count);

  const frameRef = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<{ aspect: number; width: number } | null>(null);
  useLayoutEffect(() => setFrame(measureFrame(frameRef.current)), []);
  const { layout } = useOverviewLayout(frame === null ? null : overview, frame?.aspect, { arrange, show });
  const minFitZoom = useMemo(() => overviewMinFitZoom(layout, count, frame?.width ?? 0), [layout, count, frame]);

  const mode = theme.palette.mode;
  const elements = useMemo(() => (layout ? buildOverviewElements(overview, layout, mode) : []), [overview, layout, mode]);
  const stylesheet = useMemo(() => buildOverviewStylesheet(theme), [theme]);
  const legend = useMemo(() => overviewLegend(theme, layout?.show ?? show), [theme, layout, show]);
  const countText = `${new Intl.NumberFormat('en').format(count)} of ${new Intl.NumberFormat('en').format(count)} concepts`;

  /** Where every concept is now: the layout's positions, changed by drags. */
  const live = useMemo<ConceptBoxes & { x: number[]; y: number[] }>(
    () => ({ x: layout ? layout.x.slice() : [], y: layout ? layout.y.slice() : [], w: layout?.w ?? [], h: layout?.h ?? [] }),
    [layout],
  );
  /** Concepts away from their computed position. */
  const moved = useRef(new Set<number>());
  useEffect(() => {
    moved.current = new Set();
    if (!cy || !layout) return undefined;
    const onPosition = (evt: EventObject) => {
      const node = evt.target as { data: (key: string) => unknown; position?: () => { x: number; y: number } };
      const i = Number(node.data('i'));
      const pos = node.position?.();
      if (!pos || !Number.isInteger(i) || i < 0 || i >= live.x.length) return;
      live.x[i] = pos.x;
      live.y[i] = pos.y;
      if (pos.x === layout.x[i] && pos.y === layout.y[i]) moved.current.delete(i);
      else moved.current.add(i);
    };
    cy.on('position', 'node.concept', onPosition);
    return () => {
      cy.off?.('position', 'node.concept', onPosition);
    };
  }, [cy, layout, live]);

  const handleTap = useCallback(
    (data: Record<string, unknown>) => {
      if (CONCEPT_KINDS.has(String(data.kind))) onOpenConcept(String(data.name));
    },
    [onOpenConcept],
  );

  /** Every concept back to its computed position, and the whole in view (never past 100%). */
  const autoArrange = useCallback(() => {
    if (!cy || !layout) return;
    for (const i of moved.current) {
      const node = cy.getElementById(`o:${i}`) as unknown as {
        stop?: () => void;
        animate?: (props: unknown, options: unknown) => void;
      };
      node.stop?.();
      node.animate?.({ position: { x: layout.x[i], y: layout.y[i] } }, { duration: MOVE_MS, easing: 'ease-out' });
    }
    const b = overviewBounds(layout);
    const width = cy.width();
    const height = cy.height();
    const fit = Math.min((width - 2 * GRAPH_FIT_PADDING) / Math.max(b.x2 - b.x1, 1), (height - 2 * GRAPH_FIT_PADDING) / Math.max(b.y2 - b.y1, 1));
    // A narrow layout goes back to how it opened: its width in view, from the top.
    const zoom = Math.min(OVERVIEW_MAX_FIT_ZOOM, Math.max(GRAPH_MIN_ZOOM, layout.narrow === true ? (minFitZoom ?? 0) : 0, fit));
    // Centred where it fits; from its start (the top, the left) where it does not.
    const pan = (from: number, to: number, view: number) =>
      (to - from) * zoom <= view - 2 * GRAPH_FIT_PADDING + 1 ? view / 2 - ((from + to) / 2) * zoom : GRAPH_FIT_PADDING - from * zoom;
    cy.animate({ zoom, pan: { x: pan(b.x1, b.x2, width), y: pan(b.y1, b.y2, height) } } as never, { duration: MOVE_MS, easing: 'ease-out' } as never);
  }, [cy, layout, minFitZoom]);

  /** "Zoom in" of the attributes notice: toward the concept nearest the centre, until 60 or fewer are in view. */
  const zoomToCards = useCallback(() => {
    if (!cy) return;
    const ext = cy.extent();
    const centre = { x: (ext.x1 + ext.x2) / 2, y: (ext.y1 + ext.y2) / 2 };
    const nearest = nearestConcept(live, centre);
    const target = nearest >= 0 ? { x: live.x[nearest], y: live.y[nearest] } : centre;
    const width = cy.width();
    const height = cy.height();
    const zoom = zoomForCount(live, target, width, height, cy.zoom(), { maxZoom: GRAPH_MAX_ZOOM });
    cy.animate({ zoom, pan: { x: width / 2 - target.x * zoom, y: height / 2 - target.y * zoom } } as never, { duration: MOVE_MS, easing: 'ease-out' } as never);
  }, [cy, live]);

  /** Attributes loaded so far, shared by the cards on screen and the picture download. */
  const attributeCache = useMemo<AttributeCache>(() => new Map(), [overview]);
  /** Concepts in the area of a picture; null for the whole diagram. */
  const inPicture = (area: Extent | null) => (area ? conceptsInView(live, area) : overview.names.map((_, i) => i));
  const png = useGraphPng({
    cy,
    view: 'overview',
    viewLabel: `Overview \u00b7 ${ARRANGE_LABELS[layout?.arrange ?? arrange]}, ${SHOW_LABELS[layout?.show ?? show].toLowerCase()}`,
    stylesheet,
    // What a click does means nothing in a file.
    legend: legend.filter((item) => item.key !== 'open'),
    // Another arrangement or detail is being laid out: the drawing on screen is the last one.
    ready: !!layout && count > 0 && layout.arrange === arrange && layout.show === show,
    smallestText: layout ? SMALLEST_TEXT[layout.show] : null,
    notice: (area) => {
      if (layout?.show !== 'attributes') return null;
      const shown = inPicture(area).length;
      return shown > MAX_EXPORT_ATTRIBUTE_CARDS
        ? `Attributes are drawn for ${MAX_EXPORT_ATTRIBUTE_CARDS} concepts or fewer. This picture has ${new Intl.NumberFormat('en').format(shown)}, so its cards show names only.`
        : null;
    },
    prepare: async (area) => {
      if (!layout) throw new Error('The overview has no layout yet');
      const indices = layout.show === 'attributes' ? inPicture(area) : [];
      if (!ontologyId || indices.length === 0 || indices.length > MAX_EXPORT_ATTRIBUTE_CARDS) return { painter: overviewPainter(overview, layout, theme) };
      const { states, failed } = await loadAttributes(ontologyId, indices.map((i) => overview.names[i]), attributeCache);
      return { painter: overviewPainter(overview, layout, theme, states), warning: failed ? ATTRIBUTES_FAILED_WARNING : undefined };
    },
  });

  const choices: ToolbarChoice[] = [
    {
      key: 'arrange',
      label: 'Arrange',
      value: arrange,
      options: OVERVIEW_ARRANGES.map((value) => ({ value, label: ARRANGE_LABELS[value] })),
      onChange: (value) => {
        setOwnArrange(value as OverviewArrange);
        onArrangeChange?.(value as OverviewArrange);
      },
    },
    {
      key: 'show',
      label: 'Show',
      value: show,
      options: OVERVIEW_SHOWS.map((value) => ({ value, label: SHOW_LABELS[value] })),
      onChange: (value) => {
        setOwnShow(value as OverviewShow);
        onShowChange?.(value as OverviewShow);
      },
    },
  ];
  const autoArrangeAction: ToolbarAction = { key: 'auto-arrange', label: 'Auto arrange', Icon: ArrangeIcon, onClick: autoArrange, prominent: true, disabled: !layout };

  const toolbar = (
    <GraphToolbar
      {...toolbarProps}
      actions={[...(toolbarProps.actions ?? []), png.action, autoArrangeAction]}
      choices={choices}
      onFit={() => fitGraph(cy, { maxZoom: OVERVIEW_MAX_FIT_ZOOM })}
      onZoomIn={() => zoomBy(cy, ZOOM_STEP)}
      onZoomOut={() => zoomBy(cy, 1 / ZOOM_STEP)}
      countText={countText}
    />
  );

  return (
    <Box ref={frameRef} sx={{ width: '100%', height: '100%' }}>
      {!layout && count > 0 ? (
        <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
          {toolbar}
          <Box sx={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <CircularProgress aria-label="Arranging the concepts" />
          </Box>
        </Box>
      ) : (
        <GraphCanvas
          elements={elements}
          stylesheet={stylesheet}
          layout={presetLayout}
          legend={legend}
          legendPlacement="bottom-left"
          onNodeTap={handleTap}
          onCy={setCy}
          ariaLabel={overviewAriaLabel(countText, overview.domains.length, layout?.arrange ?? arrange, layout?.show ?? show)}
          toolbar={toolbar}
          overlay={layout ? <OverviewLayers cy={cy} overview={overview} layout={layout} live={live} ontologyId={ontologyId} attributeCache={attributeCache} onZoomToCards={zoomToCards} /> : null}
          maxFitZoom={OVERVIEW_MAX_FIT_ZOOM}
          minFitZoom={minFitZoom}
          fitKey={layout}
          emptyState={<EmptyState Icon={OverviewIcon} title="No concepts to show" />}
        />
      )}
      {png.dialog}
    </Box>
  );
}

export default OverviewView;
