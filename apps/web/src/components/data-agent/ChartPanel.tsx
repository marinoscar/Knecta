import { useMemo, useRef, useState } from 'react';
import {
  Box,
  Button,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  useTheme,
} from '@mui/material';
import { DownloadOutlined as DownloadIcon } from '@mui/icons-material';
import type { ChartSpec } from '../../types';
import { ChartRenderer } from './ChartRenderer';
import { CHART_TYPE_LABEL, chartTable, chartTypesOf, convertChartSpec, downloadBlob, fileNameFrom, type ChartType } from './answerCard';
import { svgToPngBlob } from './chartPng';

type View = ChartType | 'table';

interface ChartPanelProps {
  chartSpec: ChartSpec;
}

const tabular = { fontVariantNumeric: 'tabular-nums' } as const;

/** The chart's data as a table: the Table view of the chart switch. */
function ChartDataTable({ spec }: { spec: ChartSpec }) {
  const { header, rows } = chartTable(spec);
  return (
    <Box sx={{ my: 2, border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }} data-testid="chart-table-view">
      <Typography variant="subtitle2" component="h4" sx={{ px: 2, pt: 1.5, pb: 1, fontWeight: 600 }}>
        {spec.title}
      </Typography>
      <TableContainer sx={{ maxHeight: 350, overflow: 'auto' }}>
        <Table size="small" stickyHeader aria-label={`${spec.title} as a table`}>
          <TableHead>
            <TableRow>
              {header.map((h, i) => (
                <TableCell key={i} align={i === 0 ? 'left' : 'right'} sx={{ fontWeight: 600 }}>
                  {h}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((row, r) => (
              <TableRow key={r}>
                {row.map((cell, c) => (
                  <TableCell key={c} align={typeof cell === 'number' ? 'right' : 'left'} sx={typeof cell === 'number' ? tabular : undefined}>
                    {typeof cell === 'number' ? cell.toLocaleString() : cell}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  );
}

/**
 * The chart of a step in the answer card (DA4.21, #355): the chart built in
 * code by the API, a switch between the types the same spec supports
 * (`alternatives`) and a Table view, and Download PNG. Switching happens in
 * the browser; nothing is sent to the server.
 */
export function ChartPanel({ chartSpec }: ChartPanelProps) {
  const theme = useTheme();
  const [view, setView] = useState<View>(chartSpec.type);
  const [pngError, setPngError] = useState<string | null>(null);
  const chartRef = useRef<HTMLDivElement>(null);
  const types = chartTypesOf(chartSpec);
  const shown = useMemo(() => (view === 'table' ? chartSpec : convertChartSpec(chartSpec, view)), [chartSpec, view]);

  const handleDownload = async () => {
    setPngError(null);
    const root = chartRef.current;
    const svg =
      root?.querySelector<SVGSVGElement>('svg.MuiChartsSurface-root') ??
      [...(root?.querySelectorAll<SVGSVGElement>('svg') ?? [])].sort(
        (a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height,
      )[0];
    if (!svg) {
      setPngError('The chart could not be saved.');
      return;
    }
    try {
      const blob = await svgToPngBlob(svg, {
        background: theme.palette.background.paper,
        title: chartSpec.title,
        textColor: theme.palette.text.primary,
        fontFamily: String(theme.typography.fontFamily ?? 'sans-serif'),
      });
      downloadBlob(blob, `${fileNameFrom(chartSpec.title, 'chart')}.png`);
    } catch {
      setPngError('The chart could not be saved.');
    }
  };

  return (
    <Box component="section" aria-label="Chart" data-testid="answer-chart">
      {view === 'table' ? (
        <ChartDataTable spec={chartSpec} />
      ) : (
        <Box ref={chartRef}>
          <ChartRenderer chartSpec={shown} />
        </Box>
      )}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={view}
          onChange={(_, next: View | null) => next && setView(next)}
          aria-label="Chart type"
        >
          {types.map((t) => (
            <ToggleButton key={t} value={t} sx={{ minHeight: 44, minWidth: 56, px: 2, textTransform: 'none' }}>
              {CHART_TYPE_LABEL[t]}
            </ToggleButton>
          ))}
          <ToggleButton value="table" sx={{ minHeight: 44, minWidth: 56, px: 2, textTransform: 'none' }}>
            Table
          </ToggleButton>
        </ToggleButtonGroup>
        {view !== 'table' && (
          <Button variant="outlined" size="small" startIcon={<DownloadIcon />} onClick={handleDownload} sx={{ minHeight: 44 }}>
            Download PNG
          </Button>
        )}
        {pngError && (
          <Typography variant="caption" color="error" role="alert">
            {pngError}
          </Typography>
        )}
      </Box>
    </Box>
  );
}
