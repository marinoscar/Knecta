import { useCallback, useMemo, useState } from 'react';
import { Autocomplete, Box, Paper, TextField, Typography, useTheme } from '@mui/material';
import {
  AccountTreeOutlined as GraphIcon,
  Autorenew as RelayoutIcon,
  LabelOutlined as JoinLabelIcon,
} from '@mui/icons-material';
import type { Core, EventObject } from 'cytoscape';
import type { OntologyGraph as OntologyGraphData, GraphNode } from '../../types';
import { EmptyState } from '../../ui';
import { buildElements, countElements, countText, legendEntries } from './graph/graphModel';
import { GraphCanvas } from './graph/GraphCanvas';
import { buildGraphLegend, buildGraphStylesheet, graphFontFamily, toCardElements } from './graph/graphStyle';
import { runSchemaLayout } from './graph/graphLayout';
import { centreOnNode, fitGraph, zoomBy, ZOOM_STEP } from './graph/graphCamera';
import { GraphToolbar } from './business/GraphToolbar';
import type { GraphToolbarProps } from './business/GraphToolbar';

/** A collapsed group of metrics that use one dataset (tap opens the list). */
export interface MetricGroupSelection {
  title: string;
  dataset: GraphNode | null;
  metrics: GraphNode[];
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
}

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
}: OntologyGraphProps) {
  const theme = useTheme();
  const fontFamily = graphFontFamily(theme);
  const [cy, setCy] = useState<Core | null>(null);
  const [showJoinLabels, setShowJoinLabels] = useState(true);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [hover, setHover] = useState<JoinHover | null>(null);

  const model = useMemo(
    () => buildElements(graph, { showFields, showMetrics, showJoinLabels, expanded, expandedGroups }),
    [graph, showFields, showMetrics, showJoinLabels, expanded, expandedGroups],
  );
  const elements = useMemo(() => toCardElements(model, fontFamily), [model, fontFamily]);
  const stylesheet = useMemo(() => buildGraphStylesheet(theme), [theme]);
  const legend = useMemo(() => buildGraphLegend(legendEntries(model), theme), [model, theme]);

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
      });
    };
    instance.on('mouseover select', 'edge.relates', show);
    instance.on('mouseout unselect', 'edge.relates', () => setHover(null));
    instance.on('viewport', () => setHover(null));
  }, []);

  const handleNodeTap = useCallback(
    (data: Record<string, unknown>) => {
      if (data.kind === 'metricGroup') {
        const dataset = graph.nodes.find((n) => n.id === data.datasetId) ?? null;
        onMetricGroupClick?.({ title: String(data.label ?? ''), dataset, metrics: (data.metrics as GraphNode[]) ?? [] });
        return;
      }
      const node = data.graphNode as GraphNode | undefined;
      if (node) onNodeClick?.(node);
    },
    [graph, onNodeClick, onMetricGroupClick],
  );

  const handleDoubleTap = useCallback((data: Record<string, unknown>) => {
    if (data.kind === 'dataset') setExpanded((prev) => toggle(prev, String(data.id)));
    else if (data.kind === 'metricGroup') setExpandedGroups((prev) => new Set(prev).add(String(data.datasetId)));
  }, []);

  const relayout = useCallback(() => {
    if (!cy) return;
    runSchemaLayout(cy, cy.width() / Math.max(cy.height(), 1));
    fitGraph(cy);
  }, [cy]);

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
        onNodeClick?.(option.node);
      }}
      renderInput={(params) => (
        <TextField {...params} placeholder="Find a dataset or metric" inputProps={{ ...params.inputProps, 'aria-label': 'Find a dataset or metric' }} />
      )}
      sx={{ minWidth: { xs: 0, sm: 220 }, flex: { xs: '1 1 auto', md: '0 1 280px' } }}
    />
  );

  return (
    <GraphCanvas
      elements={elements}
      stylesheet={stylesheet}
      layout={runSchemaLayout}
      legend={legend}
      legendPlacement={toolbar ? 'bottom-left' : 'top-right'}
      onNodeTap={handleNodeTap}
      onNodeDoubleTap={handleDoubleTap}
      onCy={handleCy}
      ariaLabel={ariaLabel}
      toolbar={
        toolbar ? (
          <GraphToolbar
            view="physical"
            views={['physical']}
            {...toolbarProps}
            search={search}
            onFit={() => fitGraph(cy)}
            onZoomIn={() => zoomBy(cy, ZOOM_STEP)}
            onZoomOut={() => zoomBy(cy, 1 / ZOOM_STEP)}
            actions={[
              { key: 'relayout', label: 'Re-arrange', Icon: RelayoutIcon, onClick: relayout },
              {
                key: 'join-labels',
                label: 'Join labels',
                Icon: JoinLabelIcon,
                pressed: showJoinLabels,
                onClick: () => setShowJoinLabels((v) => !v),
              },
            ]}
            countText={countText(counts, { showMetrics })}
          />
        ) : undefined
      }
      overlay={
        hover ? (
          <Paper role="tooltip" elevation={6} sx={{ position: 'absolute', left: hover.x + 14, top: hover.y + 14, p: 1.25, maxWidth: 320, pointerEvents: 'none', zIndex: 2 }}>
            {hover.name && <Typography variant="subtitle2">{hover.name}</Typography>}
            {(hover.fromColumns.length > 0 || hover.toColumns.length > 0) && (
              <Typography variant="body2" sx={{ fontFamily: 'monospace', wordBreak: 'break-word' }}>
                {hover.fromColumns.map((c, i) => `${c} = ${hover.toColumns[i] ?? '?'}`).join(', ') || hover.toColumns.join(', ')}
              </Typography>
            )}
          </Paper>
        ) : undefined
      }
      emptyState={<EmptyState Icon={GraphIcon} title="Nothing to draw" body="This graph has no datasets to show." />}
    />
  );
}
