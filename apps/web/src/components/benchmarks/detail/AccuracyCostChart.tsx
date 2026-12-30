// Accuracy against cost per correct answer (issue #253): one point per arm,
// a whisker for its 95% interval and its label beside it (direct labels, so no
// colour has to be matched). Lazy-loaded with `@mui/x-charts`; animation off.
import { useTheme } from '@mui/material';
import { ChartContainer, ChartsGrid, ChartsXAxis, ChartsYAxis, ScatterPlot, useXScale, useYScale } from '@mui/x-charts';

import type { CostPoint } from './chartData';

type Plotted = CostPoint & { costPerCorrect: number; accuracy: number };

/** The interval whiskers and the direct labels, drawn on the chart's scales. */
function WhiskersAndLabels({ points }: { points: Plotted[] }) {
  const theme = useTheme();
  const x = useXScale<'linear'>();
  const y = useYScale<'linear'>();
  return (
    <g>
      {points.map((p) => {
        const cx = x(p.costPerCorrect) ?? 0;
        return (
          <g key={p.arm.ref}>
            {p.low !== null && p.high !== null && <line x1={cx} x2={cx} y1={y(p.low)} y2={y(p.high)} stroke={p.arm.color} strokeWidth={3} strokeLinecap="round" />}
            {/* The letter only: a label with its model does not fit; the legend and the table name it. */}
            <text x={cx + 10} y={(y(p.accuracy) ?? 0) + 4} fill={theme.palette.text.primary} fontSize={13}>
              {p.arm.letter}
            </text>
          </g>
        );
      })}
    </g>
  );
}

export interface AccuracyCostChartProps {
  points: Plotted[];
}

export default function AccuracyCostChart({ points }: AccuracyCostChartProps) {
  const theme = useTheme();
  const costs = points.map((p) => p.costPerCorrect);
  const maxCost = Math.max(...costs);
  const minCost = Math.min(...costs);
  const pad = Math.max((maxCost - minCost) * 0.35, maxCost * 0.2, 0.001);
  const lows = points.map((p) => p.low ?? p.accuracy);
  const highs = points.map((p) => p.high ?? p.accuracy);
  const yMin = Math.max(0, Math.floor((Math.min(...lows) - 5) / 10) * 10);
  const yMax = Math.min(100, Math.ceil((Math.max(...highs) + 5) / 10) * 10);
  return (
    <ChartContainer
      height={320}
      skipAnimation
      margin={{ left: 8, right: 24, top: 16, bottom: 8 }}
      series={points.map((p) => ({
        type: 'scatter' as const,
        id: p.arm.ref,
        label: p.arm.label,
        color: p.arm.color,
        markerSize: 7,
        data: [{ id: p.arm.ref, x: p.costPerCorrect, y: p.accuracy }],
      }))}
      xAxis={[
        {
          id: 'cost',
          min: Math.max(0, minCost - pad),
          max: maxCost + pad * 2.5,
          label: 'Cost per correct answer',
          valueFormatter: (v: number) => `$${v.toFixed(3)}`,
          height: 48,
        },
      ]}
      yAxis={[{ id: 'accuracy', min: yMin, max: yMax, valueFormatter: (v: number) => `${v}%`, width: 48 }]}
      sx={{
        '.MuiChartsAxis-tickLabel, .MuiChartsAxis-label': { fill: theme.palette.text.secondary },
        '.MuiChartsAxis-line, .MuiChartsAxis-tick, .MuiChartsGrid-line': { stroke: theme.palette.divider },
      }}
    >
      <ChartsGrid horizontal />
      <WhiskersAndLabels points={points} />
      <ScatterPlot />
      <ChartsXAxis axisId="cost" />
      <ChartsYAxis axisId="accuracy" />
    </ChartContainer>
  );
}
