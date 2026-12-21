import { useCallback, useMemo } from 'react';
import { useTheme } from '@mui/material';
import { AccountTreeOutlined as GraphIcon } from '@mui/icons-material';
import type { OntologyGraph as OntologyGraphData, GraphNode } from '../../types';
import { EmptyState } from '../../ui';
import { buildElements, countElements, legendEntries } from './graph/graphModel';
import { GraphCanvas } from './graph/GraphCanvas';
import { buildGraphLegend, buildGraphStylesheet, graphFontFamily, toCardElements } from './graph/graphStyle';
import { runSchemaLayout } from './graph/graphLayout';

interface OntologyGraphProps {
  graph: OntologyGraphData;
  onNodeClick?: (node: GraphNode) => void;
  showFields?: boolean; // Default: false (datasets-only by default)
  showMetrics?: boolean; // Default: true (metrics are part of the model)
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * The dataset (physical) graph: datasets and metrics as labelled cards in a
 * layered layout. A thin view over the view-agnostic `GraphCanvas`.
 */
export function OntologyGraph({ graph, onNodeClick, showFields = false, showMetrics = true }: OntologyGraphProps) {
  const theme = useTheme();
  const fontFamily = graphFontFamily(theme);

  const model = useMemo(() => buildElements(graph, { showFields, showMetrics }), [graph, showFields, showMetrics]);
  const elements = useMemo(() => toCardElements(model, fontFamily), [model, fontFamily]);
  const stylesheet = useMemo(() => buildGraphStylesheet(theme), [theme]);
  const legend = useMemo(() => buildGraphLegend(legendEntries(model), theme), [model, theme]);

  const counts = countElements(model);
  const ariaLabel = `Ontology graph: ${plural(counts.datasets, 'dataset')}, ${plural(counts.metrics, 'metric')}, ${plural(counts.joins, 'join')}`;

  const handleNodeTap = useCallback(
    (data: Record<string, unknown>) => {
      const node = data.graphNode as GraphNode | undefined;
      if (node) onNodeClick?.(node);
    },
    [onNodeClick],
  );

  return (
    <GraphCanvas
      elements={elements}
      stylesheet={stylesheet}
      layout={runSchemaLayout}
      legend={legend}
      onNodeTap={handleNodeTap}
      ariaLabel={ariaLabel}
      emptyState={<EmptyState Icon={GraphIcon} title="Nothing to draw" body="This graph has no datasets to show." />}
    />
  );
}
