import { useMemo, useRef, useEffect, useState } from 'react';
import { Box, Paper, Typography, useTheme } from '@mui/material';
import ForceGraph2D from 'react-force-graph-2d';
import type { OntologyGraph, GraphNode, GraphEdge } from '../../types';
import { buildElements } from './graph/graphModel';

interface OntologyGraphProps {
  graph: OntologyGraph;
  onNodeClick?: (node: GraphNode) => void;
  showFields?: boolean; // Default: false (datasets-only by default)
  showMetrics?: boolean; // Default: true (metrics are part of the model)
}

/** Radius of a node's mark on the canvas, by label. */
function nodeRadius(label: string): number {
  if (label === 'Dataset') return 8;
  if (label === 'Metric') return 6;
  return 3;
}

/** Trace a node's mark: datasets and fields are circles, metrics are diamonds. */
function traceNodeShape(ctx: CanvasRenderingContext2D, node: any) {
  const r = nodeRadius(node.label);
  ctx.beginPath();
  if (node.label === 'Metric') {
    ctx.moveTo(node.x, node.y - r);
    ctx.lineTo(node.x + r, node.y);
    ctx.lineTo(node.x, node.y + r);
    ctx.lineTo(node.x - r, node.y);
    ctx.closePath();
  } else {
    ctx.arc(node.x, node.y, r, 0, 2 * Math.PI);
  }
}

export function OntologyGraph({ graph, onNodeClick, showFields = false, showMetrics = true }: OntologyGraphProps) {
  const theme = useTheme();
  const containerRef = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState({ width: 800, height: 600 });

  // Update dimensions when container size changes
  useEffect(() => {
    if (!containerRef.current) return;

    const updateDimensions = () => {
      if (containerRef.current) {
        const { width, height } = containerRef.current.getBoundingClientRect();
        setDimensions({ width: width || 800, height: height || 600 });
      }
    };

    updateDimensions();

    const observer = new ResizeObserver(updateDimensions);
    observer.observe(containerRef.current);

    return () => observer.disconnect();
  }, []);

  // Transform graph data to react-force-graph-2d format
  const graphData = useMemo(() => {
    const elements = buildElements(graph, { showFields, showMetrics });
    const filteredNodes = elements
      .filter(el => el.group === 'nodes')
      .map(el => ({ node: el.data.graphNode as GraphNode, displayLabel: el.data.displayLabel as string }));
    const filteredEdges = elements.filter(el => el.group === 'edges').map(el => el.data.graphEdge as GraphEdge);

    return {
      nodes: filteredNodes.map(({ node: n, displayLabel }) => ({
        id: n.id,
        name: n.name,
        displayLabel,
        label: n.label,
        color:
          n.label === 'Dataset'
            ? theme.palette.primary.main
            : n.label === 'Metric'
              ? theme.palette.info.main
              : theme.palette.success.main,
        val: n.label === 'Dataset' ? 10 : n.label === 'Metric' ? 6 : 3,
        graphNode: n,
        ...n.properties,
      })),
      links: filteredEdges.map(e => ({
        source: e.source,
        target: e.target,
        type: e.type,
        color:
          e.type === 'RELATES_TO'
            ? theme.palette.warning.main
            : e.type === 'USES'
              ? theme.palette.info.main
              : theme.palette.grey[500],
        ...e.properties,
      })),
    };
  }, [graph, showFields, showMetrics, theme]);

  const handleNodeClick = (node: any) => {
    if (onNodeClick && node.graphNode) {
      onNodeClick(node.graphNode);
    }
  };

  // Custom node rendering with readable labels
  const nodeCanvasObject = (node: any, ctx: CanvasRenderingContext2D, globalScale: number) => {
    const label = node.displayLabel || node.name;
    const isDataset = node.label === 'Dataset';
    const isMetric = node.label === 'Metric';
    const radius = nodeRadius(node.label);

    // Draw node mark (circle, or diamond for metrics)
    traceNodeShape(ctx, node);
    ctx.fillStyle = node.color;
    ctx.fill();

    // Draw label for Dataset and Metric nodes with contrast halo
    if (isDataset || isMetric) {
      const fontSize = Math.max((isDataset ? 12 : 10) / globalScale, 4);
      ctx.font = `${isDataset ? 'bold ' : ''}${fontSize}px Sans-Serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const labelY = node.y + radius + fontSize;

      // Stroke halo for contrast against any background
      ctx.strokeStyle = theme.palette.background.default;
      ctx.lineWidth = 3 / globalScale;
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.strokeText(label, node.x, labelY);

      // Text fill on top of halo
      ctx.fillStyle = theme.palette.text.primary;
      ctx.fillText(label, node.x, labelY);
    }
  };

  // Hit area for click/hover detection (circle only, not label)
  const nodePointerAreaPaint = (node: any, color: string, ctx: CanvasRenderingContext2D) => {
    traceNodeShape(ctx, node);
    ctx.fillStyle = color;
    ctx.fill();
  };

  return (
    <Box ref={containerRef} sx={{ width: '100%', height: '100%', position: 'relative' }}>
      <ForceGraph2D
        graphData={graphData}
        width={dimensions.width}
        height={dimensions.height}
        nodeLabel={(node: any) => {
          const dl = node.displayLabel;
          return dl && dl !== node.name ? `${dl} (${node.name})` : node.name;
        }}
        nodeColor={(node: any) => node.color}
        nodeVal={(node: any) => node.val}
        nodeCanvasObject={nodeCanvasObject}
        nodePointerAreaPaint={nodePointerAreaPaint}
        linkLabel={(link: any) => link.type}
        linkColor={(link: any) => link.color}
        linkDirectionalArrowLength={6}
        linkDirectionalArrowRelPos={1}
        onNodeClick={handleNodeClick}
        cooldownTicks={100}
        backgroundColor={theme.palette.background.default}
      />

      {/* Legend */}
      <Paper
        sx={{
          position: 'absolute',
          top: 16,
          right: 16,
          p: 2,
          bgcolor: theme.palette.mode === 'dark' ? 'rgba(30, 30, 30, 0.9)' : 'rgba(255, 255, 255, 0.9)',
        }}
      >
        <Typography variant="subtitle2" gutterBottom>
          Legend
        </Typography>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Box
              sx={{
                width: 16,
                height: 16,
                borderRadius: '50%',
                bgcolor: theme.palette.primary.main,
              }}
            />
            <Typography variant="body2">Dataset</Typography>
          </Box>
          {showFields && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Box
                sx={{
                  width: 12,
                  height: 12,
                  borderRadius: '50%',
                  bgcolor: theme.palette.success.main,
                }}
              />
              <Typography variant="body2">Field</Typography>
            </Box>
          )}
          {showMetrics && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Box
                aria-hidden
                sx={{
                  width: 11,
                  height: 11,
                  mx: '2.5px',
                  transform: 'rotate(45deg)',
                  bgcolor: theme.palette.info.main,
                }}
              />
              <Typography variant="body2">Metric</Typography>
            </Box>
          )}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Box
              sx={{
                width: 24,
                height: 2,
                bgcolor: theme.palette.warning.main,
              }}
            />
            <Typography variant="body2">RELATES_TO</Typography>
          </Box>
          {showMetrics && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Box
                sx={{
                  width: 24,
                  height: 2,
                  bgcolor: theme.palette.info.main,
                }}
              />
              <Typography variant="body2">USES</Typography>
            </Box>
          )}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Box
              sx={{
                width: 24,
                height: 2,
                bgcolor: theme.palette.grey[500],
              }}
            />
            <Typography variant="body2">HAS_FIELD</Typography>
          </Box>
        </Box>
      </Paper>
    </Box>
  );
}
