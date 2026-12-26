// The stacked bars of `TokensPerDayChart`. Lazy-loaded with `@mui/x-charts`;
// animation off. The wrapper gives it `role="img"`, the legend and the table.
import { Paper, Table, TableBody, TableCell, TableRow, Typography, useTheme } from '@mui/material';
import { BarChart, ChartsReferenceLine, ChartsTooltipContainer, useAxesTooltip } from '@mui/x-charts';

import type { UsageDay } from '../../types/aiUsage';
import { useBreakpoint } from '../../ui';
import { formatTokens, formatTokensAxis } from '../../utils/formatTokens';
import { formatCalendarDay } from '../../ui';
import { TokenTypeSwatch } from './TokenTypeTiles';
import { TOKEN_TYPES, useTokenTypeColor } from './tokenTypes';

/** The day, each token type and the total, in full numbers. */
export function DayTooltip({ day }: { day: UsageDay }) {
  const colorOf = useTokenTypeColor();
  return (
    <Paper variant="outlined" sx={{ p: 1.5 }}>
      <Typography variant="subtitle2">{formatCalendarDay(day.date)}</Typography>
      <Table size="small" sx={{ '& td, & th': { border: 0, py: 0.25, px: 0 }, '& td': { pl: 3 } }}>
        <TableBody>
          {TOKEN_TYPES.map((type) => (
            <TableRow key={type.key}>
              <TableCell component="th" scope="row">
                <TokenTypeSwatch color={colorOf(type)} /> {type.label}
              </TableCell>
              <TableCell align="right">{day[type.key].toLocaleString()}</TableCell>
            </TableRow>
          ))}
          <TableRow sx={{ '& td, & th': { fontWeight: 600 } }}>
            <TableCell component="th" scope="row">
              Total
            </TableCell>
            <TableCell align="right">{day.totalTokens.toLocaleString()}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </Paper>
  );
}

function HoveredDay({ days }: { days: readonly UsageDay[] }) {
  const index = useAxesTooltip()?.[0]?.dataIndex;
  const day = index === undefined ? undefined : days[index];
  return day ? <DayTooltip day={day} /> : null;
}

export interface TokensPerDayBarsProps {
  days: readonly UsageDay[];
  /** The daily cap, drawn as a dashed line; null without one. */
  cap: number | null;
}

export default function TokensPerDayBars({ days, cap }: TokensPerDayBarsProps) {
  const theme = useTheme();
  const { isPhone } = useBreakpoint();
  const colorOf = useTokenTypeColor();
  const step = Math.max(1, Math.ceil(days.length / (isPhone ? 4 : 6)));
  const highest = Math.max(0, ...days.map((day) => day.totalTokens));
  return (
    <BarChart
      height={280}
      skipAnimation
      hideLegend
      grid={{ horizontal: true }}
      margin={{ left: 0, right: 8, top: 24, bottom: 0 }}
      xAxis={[
        {
          scaleType: 'band',
          data: days.map((day) => day.date),
          valueFormatter: (day: string) => formatCalendarDay(day, { year: false }),
          tickLabelInterval: (_: string, index: number) => index % step === 0,
          disableTicks: true,
          categoryGapRatio: days.length > 60 ? 0.1 : 0.2,
          height: 28,
        },
      ]}
      // The line of a cap above every bar needs room, its label included.
      yAxis={[{ min: 0, max: cap !== null && cap >= highest ? cap * 1.15 : undefined, valueFormatter: formatTokensAxis, tickNumber: 4, width: 48 }]}
      series={TOKEN_TYPES.map((type) => ({
        id: type.key,
        label: type.label,
        color: colorOf(type),
        stack: 'tokens',
        data: days.map((day) => day[type.key]),
      }))}
      slots={{
        tooltip: () => (
          <ChartsTooltipContainer trigger="axis">
            <HoveredDay days={days} />
          </ChartsTooltipContainer>
        ),
      }}
      sx={{
        '& .MuiChartsAxis-root .MuiChartsAxis-tickLabel': { fill: theme.palette.text.secondary },
        '& .MuiChartsAxis-root .MuiChartsAxis-line, & .MuiChartsAxis-root .MuiChartsAxis-tick, & .MuiChartsGrid-line': { stroke: theme.palette.divider },
        // A hairline of the panel's colour between the parts of a bar, while the bars are wide enough.
        '& .MuiBarElement-root': days.length <= 60 ? { stroke: theme.palette.background.paper, strokeWidth: 1 } : {},
      }}
    >
      {cap !== null && (
        <ChartsReferenceLine
          y={cap}
          label={`Daily cap · ${formatTokens(cap)}`}
          labelAlign="end"
          lineStyle={{ stroke: theme.palette.warning.main, strokeWidth: 2, strokeDasharray: '6 4' }}
          // A rim of the panel's colour keeps the label readable over a bar that passes the cap.
          labelStyle={{ fill: theme.palette.warning.main, fontSize: 12, stroke: theme.palette.background.paper, strokeWidth: 4, paintOrder: 'stroke' }}
        />
      )}
    </BarChart>
  );
}
