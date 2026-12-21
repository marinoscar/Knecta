// Accuracy by category as grouped horizontal bars (issue #253). Lazy-loaded
// with `@mui/x-charts`; animation off. The arm colours are the page's. The
// wrapper (`BenchmarkChartsSection`) gives it `role="img"` and the table.
import { useTheme } from '@mui/material';
import { BarChart } from '@mui/x-charts';

import type { ArmInfo } from './arms';
import type { CategoryRow } from './chartData';

export interface CategoryAccuracyChartProps {
  rows: CategoryRow[];
  arms: ArmInfo[];
}

export default function CategoryAccuracyChart({ rows, arms }: CategoryAccuracyChartProps) {
  const theme = useTheme();
  const height = 48 + rows.length * Math.max(28, arms.length * 9 + 12);
  return (
    <BarChart
      height={height}
      layout="horizontal"
      skipAnimation
      hideLegend
      margin={{ left: 8, right: 16, top: 8, bottom: 8 }}
      yAxis={[{ scaleType: 'band', data: rows.map((r) => r.category), width: 120 }]}
      xAxis={[{ min: 0, max: 100, valueFormatter: (v: number) => `${v}%`, height: 28 }]}
      series={arms.map((arm, i) => ({
        id: arm.ref,
        label: arm.label,
        color: arm.color,
        data: rows.map((r) => r.values[i]),
        valueFormatter: (v: number | null) => (v === null ? 'Not judged' : `${v.toFixed(1)}%`),
      }))}
      sx={{
        '.MuiChartsAxis-tickLabel': { fill: theme.palette.text.primary },
        '.MuiChartsAxis-line, .MuiChartsAxis-tick': { stroke: theme.palette.divider },
      }}
    />
  );
}
