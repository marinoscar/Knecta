// Rated answers per week as stacked columns (ANS.8, #979). Lazy-loaded with
// `@mui/x-charts`; animation off. `InsightsTab` gives it `role="img"`, the
// legend and the table of the same numbers.
import { useTheme } from '@mui/material';
import { BarChart, useXScale, useYScale } from '@mui/x-charts';

import type { InsightsWeek } from '../../types/answers';
import { weekText } from './insightsView';

export interface RatingsPerWeekChartProps {
  weeks: readonly InsightsWeek[];
  height: number;
  colors: { helpful: string; notRight: string };
}

/** The total above each column; left out where the columns are too narrow for the number. */
function ColumnTotals({ weeks }: { weeks: readonly InsightsWeek[] }) {
  const theme = useTheme();
  const x = useXScale<'band'>();
  const y = useYScale<'linear'>();
  const widest = Math.max(...weeks.map((w) => String(w.helpful + w.notRight).length));
  if (x.step() < widest * 7 + 4) return null;
  return (
    <g>
      {weeks.map((w) => {
        const total = w.helpful + w.notRight;
        return total === 0 ? null : (
          <text key={w.weekStart} x={(x(w.weekStart) ?? 0) + x.bandwidth() / 2} y={(y(total) ?? 0) - 6} textAnchor="middle" fontSize={12} fill={theme.palette.text.secondary} stroke={theme.palette.background.paper} strokeWidth={4} paintOrder="stroke">
            {total}
          </text>
        );
      })}
    </g>
  );
}

export default function RatingsPerWeekChart({ weeks, height, colors }: RatingsPerWeekChartProps) {
  const theme = useTheme();
  const most = Math.max(...weeks.map((w) => w.helpful + w.notRight));
  return (
    <BarChart
      height={height}
      skipAnimation
      hideLegend
      borderRadius={4}
      margin={{ left: 0, right: 8, top: 24, bottom: 0 }}
      grid={{ horizontal: true }}
      xAxis={[
        {
          scaleType: 'band',
          data: weeks.map((w) => w.weekStart),
          valueFormatter: (week: string, { location }: { location: string }) => (location === 'tooltip' ? `Week of ${weekText(week)}` : weekText(week)),
          categoryGapRatio: 0.45,
          height: 28,
          disableTicks: true,
        },
      ]}
      yAxis={[{ width: 8 + String(most).length * 9, tickMinStep: 1, tickNumber: 4, disableLine: true, disableTicks: true }]}
      series={[
        { id: 'helpful', label: 'Helpful', color: colors.helpful, stack: 'rated', data: weeks.map((w) => w.helpful) },
        { id: 'notRight', label: 'Not right', color: colors.notRight, stack: 'rated', data: weeks.map((w) => w.notRight) },
      ]}
      sx={{
        '& .MuiChartsAxis-root .MuiChartsAxis-tickLabel': { fill: theme.palette.text.secondary },
        '& .MuiChartsAxis-root .MuiChartsAxis-line': { stroke: theme.palette.divider },
        '.MuiChartsGrid-line': { stroke: theme.palette.divider },
        // A line of the surface between the two parts of a column
        '.MuiBarElement-root': weeks.length <= 26 ? { stroke: theme.palette.background.paper, strokeWidth: 1.5 } : {},
      }}
    >
      <ColumnTotals weeks={weeks} />
    </BarChart>
  );
}
