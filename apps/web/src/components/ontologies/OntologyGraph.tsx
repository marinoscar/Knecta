import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Autocomplete, Box, Chip, Paper, TextField, ToggleButton, ToggleButtonGroup, Typography, alpha, useTheme } from '@mui/material';
import {
  AccountTreeOutlined as GraphIcon,
  Autorenew as RelayoutIcon,
  CenterFocusStrong as FocusIcon,
  LabelOutlined as JoinLabelIcon,
} from '@mui/icons-material';
import type { Core, EventObject } from 'cytoscape';
import type { OntologyGraph as OntologyGraphData, GraphNode } from '../../types';
import { EmptyState } from '../../ui';
import { buildElements, countElements, countText, legendEntries } from './graph/graphModel';
import type { GraphFocus } from './graph/graphModel';
import { GraphCanvas } from './graph/GraphCanvas';
import { buildGraphLegend, buildGraphStylesheet, graphFontFamily, smallestCardText, toCardElements } from './graph/graphStyle';
import { runSchemaLayout, runScopedLayout } from './graph/graphLayout';
import { centreOnNode, fitGraph, zoomBy, ZOOM_STEP } from './graph/graphCamera';
import { useGraphPng } from './graph/useGraphPng';
import { GraphToolbar } from './business/GraphToolbar';
import type { GraphToolbarProps } from './business/GraphToolbar';

/** A collapsed group of metrics that use one dataset (tap opens the list). */
export interface MetricGroupSelection {
  title: string;
  dataset: GraphNode | null;
  metrics: GraphNode[];
}

/** A large ontology (#698): only the part around one node is drawn. */
export interface GraphScope {
  /** Ids of the nodes drawn. */
  visible: ReadonlySet<string>;
  centreId: string;
  centreLabel: string;
  depth: 1 | 2;
  onDepthChange: (depth: 1 | 2) => void;
  /** Draw the part around this node instead. */
  onCentre: (id: string) => void;
  /** Replaces the search over the nodes drawn. */
  search: ReactNode;
}

interface OntologyGraphProps {
  graph: OntologyGraphData;
  onNodeClick?: (node: GraphNode) => void;
  /** Tap on an `N metrics` group. */
  onMetricGroupClick?: (group: MetricGroupSelection) => void;
  showFields?: boolean; // Default: false (datasets-only by default)
  showMetrics?: boolean; // Default: true (metrics are part of the model)
  /** The toolbar over the canvas (search, fit, zoom, re-layout, join labels, counts). Default true. */
  toolbar?: boolean;
  /** Extra toolbar settings, such as the view switch of the ontology page. */
  toolbarProps?: Partial<Pick<GraphToolbarProps, 'view' | 'onViewChange' | 'views' | 'entry' | 'onEntryChange' | 'availableEntries'>>;
  /** Offer "Download PNG" in the toolbar. Default true. */
  downloadable?: boolean;
  /**
   * Select (and centre) this node from outside, such as "Related datasets"
   * in the inspector. Undefined leaves the selection to taps.
   */
  selectedNodeId?: string | null;
  /** The selected node changed (tap, search, background tap, `Esc`). */
  onSelectionChange?: (id: string | null) => void;
  /** Draw a part of `graph`; focus mode is off, and "Centre" takes its place. */
  scope?: GraphScope;
}

/** Below this many datasets the graph fits on screen: no Focus control. */
export const FOCUS_MIN_DATASETS = 6;

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

interface SearchOption {
  id: string;
  label: string;
  name: string;
  kind: string;
  node: GraphNode;
}

interface JoinHover {
  x: number;
  y: number;
  name: string;
  fromColumns: string[];
  toColumns: string[];
  crossSource: boolean;
}

function toggle(set: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/**
 * The dataset (physical) graph: datasets and metrics as labelled cards in a
 * layered layout, join columns on the lines, fields listed inside cards and
 * large sets of single-dataset metrics grouped. A thin view over the
 * view-agnostic `GraphCanvas`, with the shared graph toolbar.
 */
export function OntologyGraph({
  graph,
  onNodeClick,
  onMetricGroupClick,
  showFields = false,
  showMetrics = true,
  toolbar = true,
  toolbarProps,
  downloadable = true,
  selectedNodeId,
  onSelectionChange,
  scope,
}: OntologyGraphProps) {
  const theme = useTheme();
  const fontFamily = graphFontFamily(theme);
  const [cy, setCy] = useState<Core | null>(null);
  const [showJoinLabels, setShowJoinLabels] = useState(true);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [hover, setHover] = useState<JoinHover | null>(null);
  const [selected, setSelected] = useState<string | null>(selectedNodeId ?? null);
  const [focus, setFocus] = useState<GraphFocus | null>(null);

  // The selection as last set here, so an echo of it from the page does not move the camera.
  const selectedRef = useRef(selected);
  const select = useCallback(
    (id: string | null) => {
      selectedRef.current = id;
      setSelected(id);
      onSelectionChange?.(id);
    },
    [onSelectionChange],
  );

  // Focus is internal: a new graph starts unfocused.
  const graphRef = useRef(graph);
  useEffect(() => {
    if (graphRef.current === graph) return;
    graphRef.current = graph;
    setFocus(null);
  }, [graph]);

  // Selecting another node while focused moves the focus to it.
  useEffect(() => {
    if (focus && selected && selected !== focus.nodeId) setFocus({ ...focus, nodeId: selected });
  }, [focus, selected]);

  const model = useMemo(
    () => buildElements(graph, { showFields, showMetrics, showJoinLabels, expanded, expandedGroups, focus, visible: scope?.visible }),
    [graph, showFields, showMetrics, showJoinLabels, expanded, expandedGroups, focus, scope?.visible],
  );
  const scoped = !!scope;
  const elements = useMemo(() => toCardElements(model, fontFamily), [model, fontFamily]);
  // In a part of a large ontology a card can change size after it was drawn ("Show Fields", or its fields arrive
  // later), which re-arranges the same nodes: fit again. Join labels and a selection change no size and keep the view.
  const fitKey = useMemo(
    () => (scoped ? elements.filter((el) => el.group === 'nodes').map(({ data }) => `${data.id}:${data.cardWidth}x${data.cardHeight}`).join('|') : undefined),
    [scoped, elements],
  );
  const stylesheet = useMemo(() => buildGraphStylesheet(theme), [theme]);
  const legend = useMemo(() => buildGraphLegend(legendEntries(model), theme), [model, theme]);

  const png = useGraphPng({
    cy,
    view: 'physical',
    viewLabel: 'Physical view',
    stylesheet,
    legend,
    ready: elements.some((el) => el.group === 'nodes'),
    smallestText: smallestCardText(elements),
  });

  const counts = countElements(model);
  const ariaLabel = `Ontology graph: ${plural(counts.datasets, 'dataset')}, ${plural(counts.metrics, 'metric')}, ${plural(counts.joins, 'join')}`;

  const options = useMemo<SearchOption[]>(
    () =>
      model
        .filter((el) => el.group === 'nodes' && (el.data.kind === 'dataset' || el.data.kind === 'metric'))
        .map((el) => ({
          id: String(el.data.id),
          label: String(el.data.displayLabel ?? el.data.name),
          name: String(el.data.name),
          kind: el.data.kind === 'metric' ? 'Metric' : 'Dataset',
          node: el.data.graphNode as GraphNode,
        })),
    [model],
  );

  const handleCy = useCallback((instance: Core | null) => {
    setCy(instance);
    if (!instance) return;
    const show = (evt: EventObject) => {
      const data = evt.target.data() as Record<string, unknown>;
      const pos = evt.renderedPosition ?? { x: 0, y: 0 };
      setHover({
        x: pos.x,
        y: pos.y,
        name: String(data.name ?? ''),
        fromColumns: (data.fromColumns as string[] | undefined) ?? [],
        toColumns: (data.toColumns as string[] | undefined) ?? [],
        crossSource: data.crossSource === true,
      });
    };
    instance.on('mouseover select', 'edge.relates', show);
    instance.on('mouseout unselect', 'edge.relates', () => setHover(null));
    instance.on('viewport', () => setHover(null));
  }, []);

  const handleNodeTap = useCallback(
    (data: Record<string, unknown>) => {
      select(String(data.id));
      if (data.kind === 'metricGroup') {
        const dataset = graph.nodes.find((n) => n.id === data.datasetId) ?? null;
        onMetricGroupClick?.({ title: String(data.label ?? ''), dataset, metrics: (data.metrics as GraphNode[]) ?? [] });
        return;
      }
      const node = data.graphNode as GraphNode | undefined;
      if (node) onNodeClick?.(node);
    },
    [graph, onNodeClick, onMetricGroupClick, select],
  );

  // Entering, moving or leaving focus re-runs the layout (new elements) and fits.
  const focusKey = scope ? `${scope.centreId}:${scope.depth}` : focus ? `${focus.nodeId}:${focus.depth}` : '';
  const focusKeyRef = useRef(focusKey);
  useEffect(() => {
    if (focusKeyRef.current === focusKey) return;
    focusKeyRef.current = focusKey;
    fitGraph(cy);
  }, [focusKey, cy]);

  // Selection from outside: select and centre the node.
  useEffect(() => {
    if (selectedNodeId === undefined || selectedNodeId === selectedRef.current) return;
    selectedRef.current = selectedNodeId;
    setSelected(selectedNodeId);
    // The new centre of a large ontology is shown with what is around it, clear of the chip over the canvas.
    if (selectedNodeId && selectedNodeId === scope?.centreId) fitGraph(cy);
    else if (selectedNodeId) centreOnNode(cy, selectedNodeId);
    // Centre only when the requested node changes, not when the instance is replaced.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedNodeId]);

  const datasetTotal = useMemo(() => (graph.nodes ?? []).filter((n) => n.label === 'Dataset').length, [graph]);
  const focusAvailable = !scope && datasetTotal >= FOCUS_MIN_DATASETS;
  // A metric group is drawn at its dataset: that is what it centres on.
  const centreTarget = scope && selected ? selected.replace(/^mg:/, '') : null;
  const focusLabel = focus
    ? String(model.find((el) => el.data.id === focus.nodeId)?.data.displayLabel ?? graph.nodes.find((n) => n.id === focus.nodeId)?.name ?? focus.nodeId)
    : '';

  const handleDoubleTap = useCallback((data: Record<string, unknown>) => {
    if (data.kind === 'dataset') setExpanded((prev) => toggle(prev, String(data.id)));
    else if (data.kind === 'metricGroup') setExpandedGroups((prev) => new Set(prev).add(String(data.datasetId)));
  }, []);

  const layoutCentre = scope?.centreId;
  const layout = useCallback(
    (instance: Core, aspect: number) => (layoutCentre ? runScopedLayout(instance, aspect, layoutCentre) : runSchemaLayout(instance, aspect)),
    [layoutCentre],
  );
  const relayout = useCallback(() => {
    if (!cy) return;
    layout(cy, cy.width() / Math.max(cy.height(), 1));
    fitGraph(cy);
  }, [cy, layout]);

  const search = (
    <Autocomplete<SearchOption>
      size="small"
      options={options}
      getOptionLabel={(o) => o.label}
      groupBy={(o) => o.kind}
      isOptionEqualToValue={(a, b) => a.id === b.id}
      filterOptions={(opts, state) => {
        const q = state.inputValue.trim().toLowerCase();
        return q ? opts.filter((o) => o.label.toLowerCase().includes(q) || o.name.toLowerCase().includes(q)) : opts;
      }}
      renderOption={(props, o) => (
        <li {...props} key={o.id}>
          <Box>
            <Typography variant="body2">{o.label}</Typography>
            {o.name !== o.label && (
              <Typography variant="caption" color="text.secondary">
                {o.name}
              </Typography>
            )}
          </Box>
        </li>
      )}
      onChange={(_e, option) => {
        if (!option) return;
        centreOnNode(cy, option.id);
        select(option.id);
        onNodeClick?.(option.node);
      }}
      renderInput={(params) => (
        <TextField {...params} placeholder="Find a dataset or metric" inputProps={{ ...params.inputProps, 'aria-label': 'Find a dataset or metric' }} />
      )}
      sx={{ minWidth: { xs: 0, sm: 220 }, flex: { xs: '1 1 auto', md: '0 1 280px' } }}
    />
  );

  return (
    <>
      <GraphCanvas
        elements={elements}
        stylesheet={stylesheet}
        layout={layout}
        fitKey={fitKey}
        legend={legend}
        legendPlacement={toolbar ? 'bottom-left' : 'top-right'}
        onNodeTap={handleNodeTap}
        onBackgroundTap={() => select(null)}
        selectedId={selected}
        onNodeDoubleTap={handleDoubleTap}
        onCy={handleCy}
        ariaLabel={ariaLabel}
        toolbar={
          toolbar ? (
            <GraphToolbar
              view="physical"
              views={['physical']}
              {...toolbarProps}
              search={scope ? scope.search : search}
              onFit={() => fitGraph(cy)}
              onZoomIn={() => zoomBy(cy, ZOOM_STEP)}
              onZoomOut={() => zoomBy(cy, 1 / ZOOM_STEP)}
              actions={[
                ...(focusAvailable
                  ? [
                      {
                        key: 'focus',
                        label: focus ? 'Leave focus' : selected ? 'Focus on the selection' : 'Focus (select a node first)',
                        Icon: FocusIcon,
                        pressed: !!focus,
                        disabled: !focus && !selected,
                        onClick: () => setFocus(focus ? null : selected ? { nodeId: selected, depth: 1 } : null),
                      },
                    ]
                  : []),
                ...(scope
                  ? [
                      {
                        key: 'centre',
                        label: centreTarget && centreTarget !== scope.centreId ? 'Centre on the selection' : 'Centre (select another node first)',
                        Icon: FocusIcon,
                        disabled: !centreTarget || centreTarget === scope.centreId,
                        onClick: () => centreTarget && scope.onCentre(centreTarget),
                      },
                    ]
                  : []),
                { key: 'relayout', label: 'Re-arrange', Icon: RelayoutIcon, onClick: relayout },
                {
                  key: 'join-labels',
                  label: 'Join labels',
                  Icon: JoinLabelIcon,
                  pressed: showJoinLabels,
                  onClick: () => setShowJoinLabels((v) => !v),
                },
                ...(downloadable ? [png.action] : []),
              ]}
              countText={countText(counts, { showMetrics })}
            />
          ) : undefined
        }
        overlay={
          <>
            {scope && (
              <Box sx={{ position: 'absolute', top: 8, left: 8, display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', zIndex: 1, maxWidth: 'calc(100% - 16px)' }}>
                <Chip
                  size="small"
                  icon={<FocusIcon aria-hidden />}
                  label={`Centred on ${scope.centreLabel}`}
                  sx={{ bgcolor: alpha(theme.palette.background.paper, 0.92), border: 1, borderColor: 'divider', maxWidth: 320 }}
                />
                <ToggleButtonGroup
                  size="small"
                  exclusive
                  value={scope.depth}
                  onChange={(_e, next: 1 | 2 | null) => next && scope.onDepthChange(next)}
                  aria-label="Hops around the centre"
                  sx={{ bgcolor: alpha(theme.palette.background.paper, 0.92) }}
                >
                  {([1, 2] as const).map((hops) => (
                    <ToggleButton key={hops} value={hops} aria-label={hops === 1 ? '1 hop' : '2 hops'} sx={{ py: 0.25, px: 1, minWidth: { xs: 44, sm: 32 }, minHeight: { xs: 44, sm: 'auto' } }}>
                      {hops}
                    </ToggleButton>
                  ))}
                </ToggleButtonGroup>
              </Box>
            )}
            {focus && (
              <Box sx={{ position: 'absolute', top: 8, left: 8, display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', zIndex: 1, maxWidth: 'calc(100% - 16px)' }}>
                <Chip
                  size="small"
                  icon={<FocusIcon aria-hidden />}
                  label={`Focused on ${focusLabel}`}
                  onDelete={() => setFocus(null)}
                  sx={{ bgcolor: alpha(theme.palette.background.paper, 0.92), border: 1, borderColor: 'divider', maxWidth: 320 }}
                />
                <ToggleButtonGroup
                  size="small"
                  exclusive
                  value={focus.depth}
                  onChange={(_e, next: 1 | 2 | null) => next && setFocus({ ...focus, depth: next })}
                  aria-label="Hops around the focused node"
                  sx={{ bgcolor: alpha(theme.palette.background.paper, 0.92) }}
                >
                  <ToggleButton value={1} aria-label="1 hop" sx={{ py: 0.25, px: 1, minWidth: 32 }}>
                    1
                  </ToggleButton>
                  <ToggleButton value={2} aria-label="2 hops" sx={{ py: 0.25, px: 1, minWidth: 32 }}>
                    2
                  </ToggleButton>
                </ToggleButtonGroup>
              </Box>
            )}
            {hover ? (
            <Paper role="tooltip" elevation={6} sx={{ position: 'absolute', left: hover.x + 14, top: hover.y + 14, p: 1.25, maxWidth: 320, pointerEvents: 'none', zIndex: 2 }}>
              {hover.name && <Typography variant="subtitle2">{hover.name}</Typography>}
              {(hover.fromColumns.length > 0 || hover.toColumns.length > 0) && (
                <Typography variant="body2" sx={{ fontFamily: 'monospace', wordBreak: 'break-word' }}>
                  {hover.fromColumns.map((c, i) => `${c} = ${hover.toColumns[i] ?? '?'}`).join(', ') || hover.toColumns.join(', ')}
                </Typography>
              )}
              {hover.crossSource && (
                <Typography variant="body2" color="text.secondary">
                  Links two connections
                </Typography>
              )}
            </Paper>
            ) : null}
          </>
        }
        emptyState={<EmptyState Icon={GraphIcon} title="Nothing to draw" body="This graph has no datasets to show." />}
      />
      {png.dialog}
    </>
  );
}
