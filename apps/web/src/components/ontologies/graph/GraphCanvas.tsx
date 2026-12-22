/**
 * A Cytoscape canvas that knows nothing about what it draws.
 *
 * It owns the Cytoscape instance (create once, destroy on unmount), replaces
 * the elements in a batch when they change, runs the layout it is given,
 * fits the view on first render and when new nodes appear, restyles on theme
 * change, follows container resizes and draws a legend overlay. Views (the
 * physical graph, the business graph) supply elements, stylesheet, layout
 * and legend.
 *
 * Neighbour highlight (BO.17) lives here so every view gets it: the
 * selected node (or, with nothing selected, the hovered one) keeps its
 * closed neighbourhood and everything else fades. A tap on the empty canvas
 * or `Esc` clears the selection. It is applied with classes on the
 * instance, never by rebuilding the elements.
 *
 * In full screen (#467) the legend can be folded to one line, and it fades
 * with the other tools when they fold away.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Box, IconButton, Paper, Tooltip, Typography, alpha, useMediaQuery, useTheme } from '@mui/material';
import { ExpandLess as UnfoldIcon, ExpandMore as FoldIcon } from '@mui/icons-material';
import { useGraphFullscreenContext } from '../business/graphFullscreen';
import cytoscape from 'cytoscape';
import type { Core, ElementDefinition, EventObject, StylesheetJson } from 'cytoscape';
import { applyHighlight } from './graphHighlight';

export const GRAPH_MIN_ZOOM = 0.08;
export const GRAPH_MAX_ZOOM = 3;
export const GRAPH_WHEEL_SENSITIVITY = 0.25;
/** Space kept around the drawing when fitting it to the view. */
export const GRAPH_FIT_PADDING = 52;

/** How a legend entry draws its swatch; colours come from the theme. */
export type LegendSwatch =
  | { type: 'node'; shape: 'round' | 'cut' | 'pill'; borderColor: string; borderWidth: number; fill: string; dashed?: boolean }
  | { type: 'edge'; color: string; dashed?: boolean; dotted?: boolean; arrow?: boolean }
  /** A status dot; hollow for "No data yet". */
  | { type: 'dot'; color: string; hollow?: boolean };

export interface GraphLegendItem {
  key: string;
  label: string;
  swatch: LegendSwatch;
  /** What the entry means, when its label needs it: a tooltip and its description. */
  help?: string;
}

export interface GraphCanvasProps {
  elements: ElementDefinition[];
  stylesheet: StylesheetJson;
  /** Positions the elements; `aspect` is the canvas width / height. Must not fit the view. */
  layout: (cy: Core, aspect: number) => void;
  /** Entries for what is on screen; nothing is drawn when empty. */
  legend: GraphLegendItem[];
  onNodeTap?: (data: Record<string, unknown>) => void;
  /** Tap on the empty canvas, or `Esc` while a node is selected: clear the selection. */
  onBackgroundTap?: () => void;
  /**
   * When given, the canvas selects this node (or nothing for null) and the
   * highlight follows it. Without it, the highlight follows the last tapped node.
   */
  selectedId?: string | null;
  /** Shown instead of the drawing when there are no nodes. */
  emptyState: ReactNode;
  /** Accessible name of the drawing. */
  ariaLabel?: string;
  /** Double tap (or double click) on a node. */
  onNodeDoubleTap?: (data: Record<string, unknown>) => void;
  /** Receives the instance after creation, and null before it is destroyed (toolbars, overlays). */
  onCy?: (cy: Core | null) => void;
  /** Where the legend sits; bottom-left keeps it clear of a toolbar. Default top-right. */
  legendPlacement?: 'top-right' | 'bottom-left';
  /** Drawn above the canvas, inside the frame (a toolbar). */
  toolbar?: ReactNode;
  /** Drawn over the canvas, in its coordinate box (HTML labels, tooltips). */
  overlay?: ReactNode;
  /**
   * The automatic fits (first render, new nodes, a resize while fitted) never
   * zoom in past this level: a small drawing stays at its real size instead of
   * filling the canvas. Without it a fit fills the canvas.
   */
  maxFitZoom?: number;
  /**
   * The automatic fits never zoom out past this level: when the drawing does
   * not fit at it, the view starts at the drawing's top-left corner instead
   * (the rest is reached by panning, or with Fit).
   */
  minFitZoom?: number;
  /** When it changes the view is fitted again (the same nodes were re-arranged). */
  fitKey?: unknown;
}

/**
 * Fit the drawing to the view with the standard padding; with `maxZoom`, a
 * fit that would zoom in further stops there, centred.
 */
export function fitView(cy: Core, maxZoom?: number, minZoom?: number): void {
  cy.fit(undefined, GRAPH_FIT_PADDING);
  if (maxZoom !== undefined && cy.zoom() > maxZoom) {
    cy.zoom(maxZoom);
    cy.center();
  } else if (minZoom !== undefined && cy.zoom() < minZoom) {
    const box = cy.elements().boundingBox();
    const span = (size: number, view: number, start: number) =>
      size * minZoom <= view - 2 * GRAPH_FIT_PADDING ? (view - size * minZoom) / 2 - start * minZoom : GRAPH_FIT_PADDING - start * minZoom;
    cy.viewport({ zoom: minZoom, pan: { x: span(box.w, cy.width(), box.x1), y: span(box.h, cy.height(), box.y1) } });
  }
}

function Swatch({ swatch }: { swatch: LegendSwatch }) {
  if (swatch.type === 'dot') {
    return (
      <svg width={12} height={12} viewBox="0 0 12 12" aria-hidden focusable="false">
        <circle cx={6} cy={6} r={4.5} fill={swatch.hollow ? 'none' : swatch.color} stroke={swatch.color} strokeWidth={1.5} />
      </svg>
    );
  }
  if (swatch.type === 'edge') {
    return (
      <svg width={26} height={12} viewBox="0 0 26 12" aria-hidden focusable="false">
        <line
          x1={1}
          y1={6}
          x2={swatch.arrow ? 19 : 25}
          y2={6}
          stroke={swatch.color}
          strokeWidth={2}
          strokeDasharray={swatch.dashed ? '4 3' : swatch.dotted ? '1.5 2.5' : undefined}
        />
        {swatch.arrow && <polygon points="18,2 25,6 18,10" fill={swatch.color} />}
      </svg>
    );
  }
  const inset = swatch.borderWidth / 2;
  const w = 26 - swatch.borderWidth;
  const h = 14 - swatch.borderWidth;
  const cut = 4;
  return (
    <svg width={26} height={14} viewBox="0 0 26 14" aria-hidden focusable="false">
      {swatch.shape === 'round' || swatch.shape === 'pill' ? (
        <rect
          x={inset}
          y={inset}
          width={w}
          height={h}
          rx={swatch.shape === 'pill' ? h / 2 : 3}
          fill={swatch.fill}
          stroke={swatch.borderColor}
          strokeWidth={swatch.borderWidth}
          strokeDasharray={swatch.dashed ? '3 2' : undefined}
        />
      ) : (
        <polygon
          points={[
            [inset + cut, inset],
            [inset + w - cut, inset],
            [inset + w, inset + cut],
            [inset + w, inset + h - cut],
            [inset + w - cut, inset + h],
            [inset + cut, inset + h],
            [inset, inset + h - cut],
            [inset, inset + cut],
          ]
            .map((p) => p.join(','))
            .join(' ')}
          fill={swatch.fill}
          stroke={swatch.borderColor}
          strokeWidth={swatch.borderWidth}
          strokeDasharray={swatch.dashed ? '3 2' : undefined}
        />
      )}
    </svg>
  );
}

function containerAspect(el: HTMLElement | null): number {
  const width = el?.clientWidth ?? 0;
  const height = el?.clientHeight ?? 0;
  return width > 0 && height > 0 ? width / height : 16 / 9;
}

function hasSize(el: HTMLElement | null): boolean {
  return !!el && el.clientWidth > 0 && el.clientHeight > 0;
}

export function GraphCanvas({
  elements,
  stylesheet,
  layout,
  legend,
  onNodeTap,
  onBackgroundTap,
  selectedId,
  emptyState,
  ariaLabel,
  onNodeDoubleTap,
  onCy,
  legendPlacement = 'top-right',
  toolbar,
  overlay,
  maxFitZoom,
  minFitZoom,
  fitKey,
}: GraphCanvasProps) {
  const theme = useTheme();
  const fullscreen = useGraphFullscreenContext();
  const fullscreenActive = !!fullscreen?.active;
  const phone = useMediaQuery(theme.breakpoints.down('sm'));
  // Folded by default on a phone in full screen, where the strip would take rows of the drawing.
  const [legendFoldChoice, setLegendFolded] = useState<boolean | null>(null);
  const legendFolded = legendFoldChoice ?? (fullscreenActive && phone);
  const containerRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<Core | null>(null);
  const nodeIdsRef = useRef<Set<string> | null>(null);
  /**
   * True while the view shows an automatic fit the user has not changed: a
   * resize then fits again (the canvas got its size late, the window or the
   * legend strip changed it). Any pan or zoom by the user clears it.
   */
  const autoFitRef = useRef(false);
  const maxFitZoomRef = useRef(maxFitZoom);
  maxFitZoomRef.current = maxFitZoom;
  const minFitZoomRef = useRef(minFitZoom);
  minFitZoomRef.current = minFitZoom;
  const fitKeyRef = useRef(fitKey);
  const handlersRef = useRef({ onNodeTap, onBackgroundTap, onNodeDoubleTap, onCy });
  handlersRef.current = { onNodeTap, onBackgroundTap, onNodeDoubleTap, onCy };
  const frameRef = useRef<HTMLDivElement>(null);
  /** The controlled selection, mirrored for the instance's handlers. */
  const selectedIdRef = useRef<string | null | undefined>(selectedId);
  selectedIdRef.current = selectedId;
  /** The last tapped node, when the selection is not controlled. */
  const tappedRef = useRef<string | null>(null);
  /** The node under the pointer (pointer devices only). */
  const hoverRef = useRef<string | null>(null);

  /** The selected node: the controlled one, else the last tapped one. */
  const currentSelection = useCallback(
    (): string | null => (selectedIdRef.current !== undefined ? selectedIdRef.current : tappedRef.current),
    [],
  );

  /** Re-apply the highlight: the selection wins; the hovered node only while nothing is selected. */
  const refreshHighlight = useCallback(() => {
    const cy = cyRef.current;
    if (!cy) return;
    applyHighlight(cy, currentSelection() ?? hoverRef.current);
  }, [currentSelection]);

  // Create the instance once per mount; destroy it on unmount.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const cy = cytoscape({
      container,
      elements: [],
      style: stylesheet,
      minZoom: GRAPH_MIN_ZOOM,
      maxZoom: GRAPH_MAX_ZOOM,
      wheelSensitivity: GRAPH_WHEEL_SENSITIVITY,
      boxSelectionEnabled: false,
      autoungrabify: false,
    });
    cy.on('tap', 'node', (evt: EventObject) => {
      tappedRef.current = String(evt.target.id());
      handlersRef.current.onNodeTap?.(evt.target.data());
      refreshHighlight();
    });
    cy.on('tap', (evt: EventObject) => {
      if (evt.target !== cy) return;
      tappedRef.current = null;
      hoverRef.current = null;
      handlersRef.current.onBackgroundTap?.();
      refreshHighlight();
    });
    // Hover previews the highlight while nothing is selected (mouse only: touch has no hover).
    cy.on('mouseover', 'node', (evt: EventObject) => {
      hoverRef.current = String(evt.target.id());
      if (!currentSelection()) refreshHighlight();
    });
    cy.on('mouseout', 'node', () => {
      hoverRef.current = null;
      if (!currentSelection()) refreshHighlight();
    });
    cy.on('dbltap', 'node', (evt: EventObject) => {
      handlersRef.current.onNodeDoubleTap?.(evt.target.data());
    });
    cy.on('dragpan scrollzoom pinchzoom', () => {
      autoFitRef.current = false;
    });
    cyRef.current = cy;
    handlersRef.current.onCy?.(cy);

    const observer = new ResizeObserver(() => {
      cy.resize();
      if (autoFitRef.current && hasSize(container)) fitView(cy, maxFitZoomRef.current, minFitZoomRef.current);
    });
    observer.observe(container);

    return () => {
      observer.disconnect();
      handlersRef.current.onCy?.(null);
      cy.destroy();
      cyRef.current = null;
      nodeIdsRef.current = null;
    };
    // The stylesheet at mount is applied here; later changes go through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Replace the elements, lay them out, and fit when new nodes appeared.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    const nextIds = new Set<string>();
    for (const el of elements) {
      if (el.group === 'nodes' && el.data.id) nextIds.add(String(el.data.id));
    }
    const previous = nodeIdsRef.current;
    const firstRender = previous === null;
    let added = false;
    for (const id of nextIds) {
      if (!previous?.has(id)) {
        added = true;
        break;
      }
    }

    cy.batch(() => {
      cy.elements().remove();
      cy.add(elements);
    });
    layout(cy, containerAspect(containerRef.current));
    nodeIdsRef.current = nextIds;
    // New elements carry no highlight classes: apply the current one again.
    hoverRef.current = null;
    if (tappedRef.current && !nextIds.has(tappedRef.current)) tappedRef.current = null;
    refreshHighlight();

    const rearranged = fitKeyRef.current !== fitKey;
    fitKeyRef.current = fitKey;
    if ((firstRender || added || rearranged) && nextIds.size > 0) {
      fitView(cy, maxFitZoomRef.current, minFitZoomRef.current);
      autoFitRef.current = true;
    }
  }, [elements, layout, refreshHighlight, fitKey]);

  // Restyle when the stylesheet (theme) changes.
  useEffect(() => {
    cyRef.current?.style(stylesheet);
  }, [stylesheet]);

  // Controlled selection, when the view asks for it.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || selectedId === undefined) return;
    cy.elements(':selected').unselect();
    if (selectedId) cy.getElementById(selectedId).select();
    refreshHighlight();
  }, [selectedId, elements, refreshHighlight]);

  // Esc clears the selection (and the highlight) when the graph has the keyboard:
  // focus inside the frame, or on nothing in particular (after a tap on the canvas).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (!currentSelection()) return;
      const target = event.target as Node | null;
      const inFrame = !!target && !!frameRef.current?.contains(target);
      if (!inFrame && target !== document.body && target !== document.documentElement) return;
      tappedRef.current = null;
      cyRef.current?.elements(':selected').unselect();
      handlersRef.current.onBackgroundTap?.();
      refreshHighlight();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [currentSelection, refreshHighlight]);

  const isEmpty = !elements.some((el) => el.group === 'nodes');

  return (
    <Box
      ref={frameRef}
      sx={{ position: 'relative', width: '100%', height: '100%', display: 'flex', flexDirection: 'column', bgcolor: 'background.default' }}
    >
      {toolbar}
      <Box sx={{ position: 'relative', flex: '1 1 0', minHeight: 0, overflow: 'hidden' }}>
        <div
          ref={containerRef}
          role="img"
          aria-label={ariaLabel ?? 'Graph'}
          data-testid="graph-canvas"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', visibility: isEmpty ? 'hidden' : 'visible' }}
        />

        {!isEmpty && overlay}

        {isEmpty && (
          <Box sx={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {emptyState}
          </Box>
        )}
      </Box>

      {!isEmpty && legend.length > 0 && (
        <Paper
          variant="outlined"
          aria-label="Legend"
          sx={{
            // Phone: a strip below the drawing, so it never hides a node.
            // Wider: a small card over the top right corner.
            flex: 'none',
            position: { xs: 'static', sm: 'absolute' },
            ...(legendPlacement === 'bottom-left'
              ? { bottom: { sm: 12 }, left: { sm: 12 } }
              : { top: { sm: 12 }, right: { sm: 12 } }),
            border: { xs: 0, sm: 1 },
            borderTop: 1,
            borderColor: { xs: 'divider', sm: 'divider' },
            borderRadius: { xs: 0, sm: 1 },
            px: 1.5,
            py: { xs: 0.75, sm: 1 },
            bgcolor: alpha(theme.palette.background.paper, 0.92),
            pointerEvents: fullscreenActive ? 'auto' : 'none',
            maxWidth: { sm: legendPlacement === 'bottom-left' ? (fullscreenActive ? 'calc(100% - 96px)' : 'calc(100% - 24px)') : 200 },
            ...(fullscreenActive ? { display: 'flex', alignItems: 'center', gap: 1, opacity: fullscreen?.folded ? 0.4 : 1 } : {}),
          }}
        >
          {fullscreenActive && (
            <Tooltip title={legendFolded ? 'Show the legend' : 'Fold the legend'}>
              <IconButton
                size="small"
                aria-label={legendFolded ? 'Show the legend' : 'Fold the legend'}
                aria-expanded={!legendFolded}
                onClick={() => setLegendFolded(!legendFolded)}
                sx={{ order: 2, flex: 'none', minWidth: { xs: 44, sm: 'auto' }, minHeight: { xs: 44, sm: 'auto' } }}
              >
                {legendFolded ? <UnfoldIcon fontSize="small" /> : <FoldIcon fontSize="small" />}
              </IconButton>
            </Tooltip>
          )}
          {fullscreenActive && legendFolded ? (
            <Typography variant="caption" color="text.secondary">
              Legend
            </Typography>
          ) : (
          <>
          <Typography
            variant="overline"
            component="p"
            color="text.secondary"
            sx={{ lineHeight: 1.6, display: { xs: 'none', sm: legendPlacement === 'bottom-left' ? 'none' : 'block' } }}
          >
            Legend
          </Typography>
          <Box
            component="ul"
            sx={{
              listStyle: 'none',
              m: 0,
              p: 0,
              display: 'flex',
              flexDirection: { xs: 'row', sm: legendPlacement === 'bottom-left' ? 'row' : 'column' },
              flexWrap: 'wrap',
              columnGap: 1.5,
              rowGap: 0.5,
            }}
          >
            {legend.map((item) => {
              const entry = (
                <Box
                  component="li"
                  key={item.key}
                  data-legend={item.key}
                  tabIndex={item.help ? 0 : undefined}
                  // The legend lets the pointer through to the graph; an entry with help takes it, for its tooltip.
                  sx={{ display: 'flex', alignItems: 'center', gap: 1, pointerEvents: item.help ? 'auto' : undefined }}
                >
                  <Swatch swatch={item.swatch} />
                  <Typography variant="caption" color="text.primary">
                    {item.label}
                  </Typography>
                </Box>
              );
              return item.help ? (
                <Tooltip key={item.key} title={item.help} describeChild enterTouchDelay={0}>
                  {entry}
                </Tooltip>
              ) : (
                entry
              );
            })}
          </Box>
          </>
          )}
        </Paper>
      )}
    </Box>
  );
}
