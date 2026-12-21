/**
 * Overview (BO.12): the whole ontology zoomed out. Every entity concept is a
 * dot coloured by its domain, the dots of a domain in one cluster with the
 * domain's name above it (twelve colours cannot be told apart reliably), and
 * names only on the most connected concepts. The cluster layout runs in a web
 * worker (`overviewLayout.worker.ts`). A click on a dot opens Explore on it.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, CircularProgress, useTheme } from '@mui/material';
import type { Theme } from '@mui/material';
import { ScatterPlotOutlined as OverviewIcon } from '@mui/icons-material';
import type { Core, ElementDefinition, StylesheetJson } from 'cytoscape';
import type { BusinessOverview } from '../../../services/businessOntology';
import { domainColour } from '../../../theme/brand';
import { EmptyState } from '../../../ui';
import { GraphCanvas } from '../graph/GraphCanvas';
import type { GraphLegendItem } from '../graph/GraphCanvas';
import { fitGraph, zoomBy, ZOOM_STEP } from '../graph/graphCamera';
import { graphFontFamily } from '../graph/graphStyle';
import { GraphToolbar } from './GraphToolbar';
import type { ScaleToolbarProps } from './DomainsView';
import { computeOverviewLayout } from './overviewLayout';
import type { OverviewLayout } from './overviewLayout';

/** Lines drawn at most (pairs beyond are left out; the dots stay). */
export const OVERVIEW_MAX_LINES = 5000;

/**
 * The layout of an overview, computed in a web worker where there is one and
 * on the page otherwise (tests, old browsers). `ms` is how long it took.
 */
export function useOverviewLayout(overview: BusinessOverview | null, aspect = 16 / 9): { layout: OverviewLayout | null; ms: number | null } {
  const [state, setState] = useState<{ layout: OverviewLayout | null; ms: number | null }>({ layout: null, ms: null });
  useEffect(() => {
    if (!overview) return undefined;
    let cancelled = false;
    const started = performance.now();
    const done = (layout: OverviewLayout) => {
      if (!cancelled) setState({ layout, ms: Math.round(performance.now() - started) });
    };
    let worker: Worker | null = null;
    if (typeof Worker !== 'undefined') {
      try {
        worker = new Worker(new URL('./overviewLayout.worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (e: MessageEvent<OverviewLayout>) => done(e.data);
        worker.onerror = () => done(computeOverviewLayout(overview, aspect));
        worker.postMessage({ overview, aspect });
      } catch {
        worker = null;
      }
    }
    if (!worker) {
      const timer = setTimeout(() => done(computeOverviewLayout(overview, aspect)), 0);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }
    return () => {
      cancelled = true;
      worker?.terminate();
    };
  }, [overview, aspect]);
  return state;
}

/** Canvas elements of an overview and its layout. Colours come from the domain palette of the theme. */
export function buildOverviewElements(overview: BusinessOverview, layout: OverviewLayout, mode: 'light' | 'dark'): ElementDefinition[] {
  const labelled = new Set(layout.labelled);
  const nodes: ElementDefinition[] = overview.names.map((name, i) => ({
    group: 'nodes',
    data: {
      id: `o:${i}`,
      kind: 'dot',
      name,
      label: labelled.has(i) ? name : '',
      size: layout.size[i],
      color: domainColour(mode, overview.domain[i] ?? 0),
    },
    position: { x: layout.x[i], y: layout.y[i] },
    classes: labelled.has(i) ? 'dot named' : 'dot',
  }));
  const titles: ElementDefinition[] = layout.clusters.map((c) => ({
    group: 'nodes',
    data: { id: `ol:${c.domain}`, kind: 'clusterLabel', label: c.name.toUpperCase(), color: domainColour(mode, c.domain) },
    position: { x: c.x, y: c.y - c.radius - 18 },
    classes: 'clusterLabel',
  }));
  const edges: ElementDefinition[] = [];
  const n = overview.names.length;
  for (let k = 0; k + 1 < overview.links.length && edges.length < OVERVIEW_MAX_LINES; k += 2) {
    const a = overview.links[k];
    const b = overview.links[k + 1];
    if (a === b || a < 0 || b < 0 || a >= n || b >= n) continue;
    edges.push({ group: 'edges', data: { id: `ox:${a}:${b}:${k}`, source: `o:${a}`, target: `o:${b}` }, classes: 'line' });
  }
  return [...nodes, ...titles, ...edges];
}

export function buildOverviewStylesheet(theme: Theme): StylesheetJson {
  const p = theme.palette;
  const font = graphFontFamily(theme);
  return [
    {
      selector: 'node.dot',
      style: {
        shape: 'ellipse',
        width: 'data(size)',
        height: 'data(size)',
        'background-color': 'data(color)',
        'border-width': 0,
        label: 'data(label)',
        'font-family': font,
        'font-size': 13,
        'font-weight': 600,
        color: p.text.primary,
        'text-valign': 'center',
        'text-halign': 'right',
        'text-margin-x': 6,
        'text-background-color': p.background.default,
        'text-background-opacity': 0.7,
        'text-background-padding': '2px',
        'min-zoomed-font-size': 8,
        'overlay-opacity': 0,
      },
    },
    { selector: 'node.dot:selected', style: { 'border-width': 3, 'border-color': p.text.primary } },
    {
      selector: 'node.clusterLabel',
      style: {
        width: 1,
        height: 1,
        'background-opacity': 0,
        label: 'data(label)',
        'font-family': font,
        'font-size': 15,
        'font-weight': 700,
        color: 'data(color)',
        'text-valign': 'center',
        'text-halign': 'center',
        'min-zoomed-font-size': 5,
        events: 'no',
      },
    },
    {
      selector: 'edge.line',
      style: { 'curve-style': 'haystack', width: 0.8, 'line-color': p.text.disabled, opacity: 0.45, events: 'no' },
    },
  ] as StylesheetJson;
}

function overviewLegend(theme: Theme): GraphLegendItem[] {
  const p = theme.palette;
  return [
    { key: 'dot', label: 'One dot per concept, coloured by domain', swatch: { type: 'dot', color: p.primary.main } },
    { key: 'named', label: 'Large dots and names: the most connected concepts', swatch: { type: 'dot', color: p.text.primary } },
    { key: 'open', label: 'Click a dot to explore it', swatch: { type: 'edge', color: p.text.disabled } },
  ];
}

/** Positions come with the elements (computed in code), so there is nothing to lay out. */
const presetLayout = () => {};

export interface OverviewViewProps {
  overview: BusinessOverview;
  onOpenConcept: (name: string) => void;
  toolbarProps: ScaleToolbarProps;
}

export function OverviewView({ overview, onOpenConcept, toolbarProps }: OverviewViewProps) {
  const theme = useTheme();
  const [cy, setCy] = useState<Core | null>(null);
  const { layout } = useOverviewLayout(overview);
  const mode = theme.palette.mode;
  const elements = useMemo(() => (layout ? buildOverviewElements(overview, layout, mode) : []), [overview, layout, mode]);
  const stylesheet = useMemo(() => buildOverviewStylesheet(theme), [theme]);
  const legend = useMemo(() => overviewLegend(theme), [theme]);
  const count = overview.names.length;
  const countText = `${new Intl.NumberFormat('en').format(count)} of ${new Intl.NumberFormat('en').format(count)} concepts`;

  const handleTap = useCallback(
    (data: Record<string, unknown>) => {
      if (data.kind === 'dot') onOpenConcept(String(data.name));
    },
    [onOpenConcept],
  );

  const toolbar = (
    <GraphToolbar
      {...toolbarProps}
      onFit={() => fitGraph(cy)}
      onZoomIn={() => zoomBy(cy, ZOOM_STEP)}
      onZoomOut={() => zoomBy(cy, 1 / ZOOM_STEP)}
      countText={countText}
    />
  );

  if (!layout && count > 0) {
    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        {toolbar}
        <Box sx={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <CircularProgress aria-label="Arranging the concepts" />
        </Box>
      </Box>
    );
  }

  return (
    <GraphCanvas
      elements={elements}
      stylesheet={stylesheet}
      layout={presetLayout}
      legend={legend}
      legendPlacement="bottom-left"
      onNodeTap={handleTap}
      onCy={setCy}
      ariaLabel={`Every concept of the ontology as a dot: ${countText}, in ${overview.domains.length} domains`}
      toolbar={toolbar}
      emptyState={<EmptyState Icon={OverviewIcon} title="No concepts to show" />}
    />
  );
}

export default OverviewView;
