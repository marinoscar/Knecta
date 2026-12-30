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
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import { DownloadOutlined as DownloadIcon } from '@mui/icons-material';
import type { ChartSpec } from '../../types';
import { ChartRenderer } from './ChartRenderer';
import { exactValueOf, formatNumberCell } from '../../ui/numberFormat';
import { CHART_TYPE_LABEL, alignsRight, chartTable, chartTypesOf, convertChartSpec, downloadBlob, fileNameFrom, type ChartType } from './answerCard';
import { svgToPngBlob } from './chartPng';
import { exactCellSx, useExactCells } from './useExactCells';

type View = ChartType | 'table';

interface ChartPanelProps {
  chartSpec: ChartSpec;
}

const tabular = { fontVariantNumeric: 'tabular-nums' } as const;

/**
 * The chart's data as a table: the Table view of the chart switch. Numbers are
 * written as the result table writes them, with the exact value on hover.
 */
function ChartDataTable({ spec }: { spec: ChartSpec }) {
  const { header, rows, formats } = chartTable(spec);
  const exactOf = (value: string | number | null, column: number) => {
    const format = formats[column];
    return format && value !== null ? exactValueOf(value, format) : null;
  };
  const exactCellProps = useExactCells(rows.flatMap((row, r) => row.flatMap((value, c) => (exactOf(value, c) === null ? [] : [`${r}:${c}`]))));
  const align = (column: number) => (formats[column] && alignsRight({ type: 'number' }, formats[column]) ? 'right' : 'left');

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
                <TableCell key={i} align={align(i)} sx={{ fontWeight: 600 }}>
                  {h}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((row, r) => (
              <TableRow key={r}>
                {row.map((value, c) => {
                  const format = formats[c];
                  const text = value === null ? '' : format ? formatNumberCell(value, format) : String(value);
                  const exact = exactOf(value, c);
                  const cell = (
                    <TableCell
                      key={c}
                      align={align(c)}
                      {...(exact !== null ? exactCellProps(`${r}:${c}`, text, exact) : {})}
                      sx={{ ...(format ? tabular : {}), ...(exact !== null ? exactCellSx : {}) }}
                    >
                      {text}
                    </TableCell>
                  );
                  return exact === null ? (
                    cell
                  ) : (
                    <Tooltip key={c} title={exact} placement="top">
                      {cell}
                    </Tooltip>
                  );
                })}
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
