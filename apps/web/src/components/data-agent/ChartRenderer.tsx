import { Paper, Typography, useTheme } from '@mui/material';
import { BarChart, LineChart, PieChart, ScatterChart } from '@mui/x-charts';
import type { ChartSpec } from '../../types';

interface ChartRendererProps {
  chartSpec: ChartSpec;
}

export function ChartRenderer({ chartSpec }: ChartRendererProps) {
  const theme = useTheme();
  const chartHeight = 350;

  const chartSx = {
    '.MuiChartsAxis-tickLabel': {
      fill: theme.palette.text.primary,
    },
    '.MuiChartsAxis-label': {
      fill: theme.palette.text.primary,
    },
    '.MuiChartsAxis-line': {
      stroke: theme.palette.text.secondary,
    },
    '.MuiChartsAxis-tick': {
      stroke: theme.palette.text.secondary,
    },
  };

  const containerSx = {
    p: 2,
    my: 2,
    bgcolor: theme.palette.background.paper,
    borderRadius: 1,
  };

  const titleSx = {
    fontWeight: 600,
    color: theme.palette.text.primary,
    mb: 1,
  };

  switch (chartSpec.type) {
    case 'bar': {
      const isHorizontal = chartSpec.layout === 'horizontal';
      // The spec's xAxisLabel names the categories and yAxisLabel the values,
      // whichever way the bars run (build-chart-spec.ts).
      const longest = Math.max(0, ...(chartSpec.categories || []).map((c) => c.length));
      const bandAxisConfig = {
        data: chartSpec.categories || [],
        scaleType: 'band' as const,
        label: chartSpec.xAxisLabel ?? undefined,
        // Horizontal bars: room for the category names instead of "Per..."
        ...(isHorizontal ? { width: Math.min(180, Math.max(60, longest * 7 + 36)) } : {}),
      };
      const valueAxisConfig = {
        label: chartSpec.yAxisLabel ?? undefined,
      };
      return (
        <Paper sx={containerSx} elevation={0} variant="outlined">
          <Typography variant="subtitle2" component="h4" sx={titleSx}>
            {chartSpec.title}
          </Typography>
          <BarChart
            height={chartHeight}
            series={(chartSpec.series || []).map((s) => ({
              data: s.data,
              label: s.label,
            }))}
            xAxis={[isHorizontal ? valueAxisConfig : bandAxisConfig]}
            yAxis={[isHorizontal ? bandAxisConfig : valueAxisConfig]}
            layout={chartSpec.layout ?? undefined}
            slotProps={{
              legend: {
                direction: 'horizontal',
              },
            }}
            sx={chartSx}
          />
        </Paper>
      );
    }

    case 'line': {
      return (
        <Paper sx={containerSx} elevation={0} variant="outlined">
          <Typography variant="subtitle2" component="h4" sx={titleSx}>
            {chartSpec.title}
          </Typography>
          <LineChart
            height={chartHeight}
            series={(chartSpec.series || []).map((s) => ({
              data: s.data,
              label: s.label,
              showMark: true,
            }))}
            xAxis={[
              {
                data: chartSpec.categories || [],
                scaleType: 'band' as const,
                label: chartSpec.xAxisLabel ?? undefined,
              },
            ]}
            yAxis={[{ label: chartSpec.yAxisLabel ?? undefined }]}
            slotProps={{
              legend: {
                direction: 'horizontal',
              },
            }}
            sx={chartSx}
          />
        </Paper>
      );
    }

    case 'pie': {
      return (
        <Paper sx={containerSx} elevation={0} variant="outlined">
          <Typography variant="subtitle2" component="h4" sx={titleSx}>
            {chartSpec.title}
          </Typography>
          <PieChart
            height={chartHeight}
            series={[
              {
                data: (chartSpec.slices || []).map((s, i) => ({
                  id: i,
                  value: s.value,
                  label: s.label,
                })),
                highlightScope: { fade: 'global', highlight: 'item' },
                faded: { innerRadius: 30, additionalRadius: -30, color: 'gray' },
              },
            ]}
            slotProps={{
              legend: {
                direction: 'vertical',
              },
            }}
            sx={chartSx}
          />
        </Paper>
      );
    }

    case 'scatter': {
      return (
        <Paper sx={containerSx} elevation={0} variant="outlined">
          <Typography variant="subtitle2" component="h4" sx={titleSx}>
            {chartSpec.title}
          </Typography>
          <ScatterChart
            height={chartHeight}
            series={[
              {
                data: (chartSpec.points || []).map((p) => ({
                  x: p.x,
                  y: p.y,
                  id: p.label || `${p.x},${p.y}`,
                })),
              },
            ]}
            xAxis={[{ label: chartSpec.xAxisLabel ?? undefined }]}
            yAxis={[{ label: chartSpec.yAxisLabel ?? undefined }]}
            sx={chartSx}
          />
        </Paper>
      );
    }

    default:
      return null;
  }
}
