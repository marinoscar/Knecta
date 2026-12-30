/**
 * The Physical view of the Graph tab: the dataset graph, its switches and the
 * inspector. Its data is loaded when the view opens (#698, `usePhysicalGraph`).
 *
 * Up to 150 datasets the whole graph is drawn. A larger ontology is drawn in
 * part, around one dataset or metric: the most connected dataset first, then
 * the one found by the search or centred by the user. A notice says how much
 * is drawn, and a dataset's fields and YAML are loaded when it is opened.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Button, CircularProgress, FormControlLabel, Switch, Typography } from '@mui/material';
import { useModelSources } from '../../hooks/useModelSources';
import type { PhysicalGraphState } from '../../hooks/usePhysicalGraph';
import type { GraphNode, OntologyGraphDataset, OntologyGraphSearchItem } from '../../types';
import { ErrorBanner } from '../../ui';
import { GraphSearchField } from './GraphSearchField';
import { NodeInspector } from './NodeInspector';
import { OntologyGraph } from './OntologyGraph';
import type { GraphScope, MetricGroupSelection } from './OntologyGraph';
import { datasetSources, hasSeveralSources } from './graph/graphModel';
import { datasetNodeId, drawnAround, drawnPartText, metricNodeId, mostConnectedDataset, overviewToGraph } from './graph/scopedGraph';
import type { GraphToolbarProps } from './business/GraphToolbar';

export interface PhysicalGraphViewProps {
  ontologyId: string;
  /** Names the connections of an ontology over several (#648). */
  semanticModelId?: string | null;
  physical: PhysicalGraphState;
  showFields: boolean;
  onShowFieldsChange: (value: boolean) => void;
  showMetrics: boolean;
  onShowMetricsChange: (value: boolean) => void;
  toolbarProps: Pick<GraphToolbarProps, 'view' | 'onViewChange' | 'views'>;
  /** Nodes and relationships of the whole data graph (#1508). */
  graphCounts?: { nodes: number; relationships: number };
}

type Inspected = { node: GraphNode; field?: string } | { group: MetricGroupSelection };

export function PhysicalGraphView({ ontologyId, semanticModelId, physical, showFields, onShowFieldsChange, showMetrics, onShowMetricsChange, toolbarProps, graphCounts }: PhysicalGraphViewProps) {
  const { overview, large, details, loadDataset, centreId, setCentreId, depth, setDepth, selectedId, setSelectedId } = physical;
  const [inspected, setInspected] = useState<Inspected | null>(null);

  // A large ontology: the overview with what was loaded, and the part of it that is drawn.
  const partial = useMemo(() => {
    if (!overview || !large) return null;
    const loaded = Object.values(details).flatMap((d): OntologyGraphDataset[] => (d.data ? [d.data] : []));
    return overviewToGraph(overview, loaded);
  }, [overview, large, details]);
  const part = useMemo(() => (partial && centreId ? drawnAround(partial, centreId, depth) : null), [partial, centreId, depth]);
  const graph = large ? partial : physical.graph;
  // The model is read only when the datasets are on several connections.
  const severalSources = useMemo(() => hasSeveralSources(datasetSources(graph)), [graph]);
  const { nameOf: connectionName } = useModelSources(semanticModelId, severalSources);

  /** The dataset whose details describe a node: itself, or the first one a metric uses. */
  const detailNameOf = useCallback(
    (nodeId: string): string | null => {
      if (!partial) return null;
      const datasetId = partial.edges.find((e) => e.type === 'USES' && e.source === nodeId)?.target ?? nodeId;
      return datasetId.startsWith('d:') ? datasetId.slice(2) : null;
    },
    [partial],
  );
  const load = useCallback(
    (nodeId: string) => {
      const name = detailNameOf(nodeId);
      if (name !== null) loadDataset(name);
    },
    [detailNameOf, loadDataset],
  );

  // A centre the overview does not hold (it was cut) is loaded first; with "Show Fields" its fields are listed.
  // By name: `load` changes with every dataset loaded, and would ask again after a failure, without end.
  const centreMissing = large && !!centreId && !part;
  const centreToLoad = large && centreId && (centreMissing || showFields) ? detailNameOf(centreId) : null;
  useEffect(() => {
    if (centreToLoad !== null) loadDataset(centreToLoad);
  }, [centreToLoad, loadDataset]);

  const inspect = (node: GraphNode, field?: string) => {
    if (large) load(node.id);
    setInspected({ node, field });
  };
  const selectAndInspect = (node: GraphNode) => {
    // A related dataset that is not drawn becomes the centre.
    if (large && !part?.visible.has(node.id)) setCentreId(node.id);
    setSelectedId(node.id);
    inspect(node);
  };
  const pick = (item: OntologyGraphSearchItem) => {
    const used = item.datasets ?? [];
    // A metric over one dataset is drawn at that dataset, among its other metrics; so is one the cut overview does not hold.
    const atDataset = used.length === 1 || (used.length > 0 && !partial?.nodes.some((n) => n.id === metricNodeId(item.name)));
    const at = item.type !== 'metric' ? datasetNodeId(item.dataset || item.name) : atDataset ? datasetNodeId(used[0]) : metricNodeId(item.name);
    setCentreId(at);
    setSelectedId(at);
    const id = item.type === 'metric' ? metricNodeId(item.name) : at;
    const name = item.type === 'field' ? (item.dataset ?? item.name) : item.name;
    const node = partial?.nodes.find((n) => n.id === id) ?? { id, label: item.type === 'metric' ? 'Metric' : 'Dataset', name, properties: item.type === 'field' ? {} : { label: item.label } };
    if (at.startsWith('d:')) loadDataset(at.slice(2));
    inspect(node as GraphNode, item.type === 'field' ? item.name : undefined);
  };

  const spinner = (
    <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', p: 2 }}>
      <CircularProgress aria-label="Loading graph" />
    </Box>
  );

  const centre = partial?.nodes.find((n) => n.id === centreId);
  const centreLabel = centre ? String(centre.properties.label || centre.name) : '';
  const total = overview ? Math.max(overview.totals.datasets, overview.datasets.length) : 0;
  const scope: GraphScope | undefined =
    part && centreId
      ? {
          visible: part.visible,
          centreId,
          centreLabel,
          depth,
          onDepthChange: setDepth,
          onCentre: setCentreId,
          search: <GraphSearchField ontologyId={ontologyId} onPick={pick} />,
        }
      : undefined;

  const centreDetail = centreId?.startsWith('d:') ? details[centreId.slice(2)]?.data : null;
  const missingDetail = centreMissing && centreId ? details[centreId.slice(2)] : undefined;
  const start = overview ? mostConnectedDataset(overview) : null;
  const renderGraph = () => {
    if (physical.error) {
      return (
        <Box sx={{ p: 2 }}>
          <ErrorBanner error={physical.error} onRetry={physical.retry} />
          {/* The view switch is on the graph's toolbar, which is not there. */}
          <Button onClick={() => toolbarProps.onViewChange?.('business')}>Show the Business view</Button>
        </Box>
      );
    }
    if (missingDetail?.error) {
      return (
        <Box sx={{ p: 2 }}>
          <ErrorBanner error={missingDetail.error} onRetry={() => centreId && load(centreId)} />
          {start !== null && <Button onClick={() => setCentreId(datasetNodeId(start))}>Start from {start}</Button>}
        </Box>
      );
    }
    if (!graph || (large && !scope)) return spinner;
    return (
      <OntologyGraph
        graph={graph}
        onNodeClick={(node) => inspect(node)}
        onMetricGroupClick={(group) => {
          if (large && group.dataset) load(group.dataset.id);
          setInspected({ group });
        }}
        showFields={showFields}
        showMetrics={showMetrics}
        toolbarProps={toolbarProps}
        selectedNodeId={selectedId}
        onSelectionChange={setSelectedId}
        scope={scope}
      />
    );
  };

  const node = inspected && 'node' in inspected ? inspected.node : null;
  const group = inspected && 'group' in inspected ? inspected.group : null;
  const describedBy = large ? detailNameOf(node?.id ?? group?.dataset?.id ?? '') : null;
  const described = describedBy !== null ? details[describedBy] : undefined;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <Box sx={{ flex: 'none', px: 1.5, pt: 0.5 }}>
        <FormControlLabel control={<Switch checked={showFields} onChange={(e) => onShowFieldsChange(e.target.checked)} />} label="Show Fields" />
        <FormControlLabel control={<Switch checked={showMetrics} onChange={(e) => onShowMetricsChange(e.target.checked)} />} label="Show Metrics" />
        {graphCounts && (
          <Typography component="span" variant="body2" color="text.secondary" data-testid="graph-counts" sx={{ display: 'inline-block', verticalAlign: 'middle' }}>
            Nodes: {graphCounts.nodes} · Relationships: {graphCounts.relationships}
          </Typography>
        )}
      </Box>
      {part && (
        <Box role="note" aria-label="What is drawn" sx={{ flex: 'none', px: 1.5, py: 0.75, borderTop: 1, borderBottom: 1, borderColor: 'divider', bgcolor: 'background.paper' }}>
          <Typography variant="body2" color="text.secondary">
            {drawnPartText(part, total, centreLabel)} Search for another table, field or metric to see what is around it.
            {centreDetail?.truncated && ` ${centreLabel} is very large: only a part of its fields and join columns was loaded.`}
            {showFields && ' Fields are listed for the tables you have opened.'}
          </Typography>
        </Box>
      )}
      <Box sx={{ flex: '1 1 0', minHeight: 0, position: 'relative' }}>{renderGraph()}</Box>
      <NodeInspector
        node={node}
        group={group}
        graph={graph}
        open={!!inspected}
        onClose={() => setInspected(null)}
        onSelectNode={selectAndInspect}
        connectionName={connectionName}
        fieldName={inspected && 'field' in inspected ? inspected.field : null}
        detail={
          described && describedBy !== null
            ? { loading: described.loading, error: described.error, onRetry: () => loadDataset(describedBy), truncated: !!described.data?.truncated }
            : undefined
        }
      />
    </Box>
  );
}

export default PhysicalGraphView;
