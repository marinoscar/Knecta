import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material';
import type { ChartSpec, NumberFormat } from '../../../types';
import { ChartPanel } from '../../../components/data-agent/ChartPanel';
import { ChartRenderer } from '../../../components/data-agent/ChartRenderer';
import { chartFormats, chartTable, convertChartSpec } from '../../../components/data-agent/answerCard';
import { axisValueFormatter, axisWidth, roughTicks } from '../../../components/data-agent/chartAxis';
import { compactNumber, formatNumberCell, tickLabeller } from '../../../ui/numberFormat';

const drawn = vi.hoisted(() => ({ props: {} as Record<string, any> }));
vi.mock('@mui/x-charts', () => {
  const capture = (name: string) => (props: unknown) => {
    drawn.props[name] = props;
    return <div />;
  };
  return { BarChart: capture('bar'), LineChart: capture('line'), PieChart: capture('pie'), ScatterChart: capture('scatter') };
});

const amount: NumberFormat = { kind: 'amount', decimals: 2, source: 'sql' };
const share: NumberFormat = { kind: 'percent', decimals: 1, percentScale: 'fraction', source: 'sql' };
const bar: ChartSpec = {
  type: 'bar',
  title: 'Sales by year',
  xAxisLabel: 'Year',
  yAxisLabel: 'Sales',
  categories: ['2023', '2024'],
  series: [
    { label: 'Sales', data: [12480350.75, 15906120.4] },
    { label: 'Share', data: [0.0342, 0.0518], format: share },
  ],
  layout: 'vertical',
  alternatives: ['bar', 'line', 'pie'],
  valueFormat: amount,
};
const oneSeries: ChartSpec = { ...bar, series: [bar.series![0]] };

const show = (ui: React.ReactElement) => render(<ThemeProvider theme={createTheme()}>{ui}</ThemeProvider>);
const tick = (ticks: number[]) => ({ location: 'tick', scale: { ticks: () => ticks }, tickNumber: ticks.length }) as never;

describe('compactNumber', () => {
  it('writes short from 10,000 up and the column format below, without forced zeros', () => {
    expect(compactNumber(12480350.75, amount, 'en-US')).toBe('12.48M');
    expect(compactNumber(12500, amount, 'en-US')).toBe('12.5K');
    expect(compactNumber(14000000, amount, 'en-US')).toBe('14M');
    expect(compactNumber(2500, amount, 'en-US')).toBe('2,500');
    expect(compactNumber(0.0342, share, 'en-US')).toBe('3.4%');
    expect(compactNumber(12480000, { ...amount, currency: 'USD' }, 'en-US')).toBe('$12.48M');
    expect(compactNumber(40.5, { kind: 'unit', unit: 'kg', decimals: 1, source: 'name' }, 'en-US')).toBe('40.5');
    expect(compactNumber(20260, { kind: 'year', source: 'name' }, 'en-US')).toBe('20260');
    expect(compactNumber(104520, { kind: 'code', source: 'name' }, 'en-US')).toBe('104520');
  });

  it('adds digits when two ticks would read the same', () => {
    const label = tickLabeller([12480000, 12485000, 12490000], amount, 'en-US');
    expect([12480000, 12485000, 12490000].map(label)).toEqual(['12.48M', '12.485M', '12.49M']);
    expect([0.034, 0.035].map(tickLabeller([0.034, 0.035], share, 'en-US'))).toEqual(['3.4%', '3.5%']);
    // Past 4 digits the full value is the only way to tell them apart
    const close = [1000000001, 1000000002];
    expect(new Set(close.map(tickLabeller(close, amount, 'en-US'))).size).toBe(2);
  });
});

describe('chart axes', () => {
  it('labels ticks short and tooltips in full', () => {
    const format = axisValueFormatter(amount);
    expect(format(14000000, tick([12000000, 14000000]))).toBe(compactNumber(14000000, amount));
    expect(format(12480350.75, { location: 'tooltip' } as never)).toBe(formatNumberCell(12480350.75, amount));
  });

  it('works out a width between 45 and 120 from the longest label', () => {
    expect(axisWidth([1, 2], amount, false)).toBeGreaterThanOrEqual(45);
    expect(axisWidth([12480350.75, 15906120.4], amount, true)).toBeGreaterThan(45);
    expect(axisWidth([1000000001, 1000000002], amount, true)).toBe(120);
    expect(roughTicks(0, 950)).toEqual([0, 200, 400, 600, 800, 1000]);
  });

  it('gives bars the full value of each series in its own format', () => {
    show(<ChartRenderer chartSpec={bar} />);
    const props = drawn.props.bar;
    expect(props.series[0].valueFormatter(12480350.75)).toBe(formatNumberCell(12480350.75, amount));
    expect(props.series[1].valueFormatter(0.0342)).toBe(formatNumberCell(0.0342, share));
    expect(props.series[0].valueFormatter(null)).toBe('');
    expect(props.yAxis[0].width).toBeGreaterThanOrEqual(45);
    expect(props.xAxis[0].valueFormatter).toBeUndefined();
  });

  it('formats both axes of a scatter, each in its own format', () => {
    const scatter: ChartSpec = { type: 'scatter', title: 'S', xAxisLabel: 'Share', yAxisLabel: 'Sales', points: [{ x: 0.0342, y: 12480350.75 }], xFormat: share, valueFormat: amount };
    show(<ChartRenderer chartSpec={scatter} />);
    const props = drawn.props.scatter;
    expect(props.series[0].valueFormatter({ x: 0.0342, y: 12480350.75 })).toBe(
      `Share: ${formatNumberCell(0.0342, share)} · Sales: ${formatNumberCell(12480350.75, amount)}`,
    );
    expect(props.xAxis[0].valueFormatter(0.0342, { location: 'tooltip' })).toBe(formatNumberCell(0.0342, share));
    expect(props.xAxis[0].width).toBeUndefined();
  });

  it('draws a chart stored without formats, with a format taken from its values', () => {
    const old: ChartSpec = { ...oneSeries, valueFormat: undefined };
    expect(chartFormats(old).value).toEqual({ kind: 'number', decimals: 2, source: 'default' });
    show(<ChartRenderer chartSpec={old} />);
    expect(drawn.props.bar.series[0].valueFormatter(15906120.4)).toBe(formatNumberCell(15906120.4, chartFormats(old).value));
  });
});

describe('convertChartSpec keeps the formats', () => {
  it('between bar and line', () => {
    const line = convertChartSpec(bar, 'line');
    expect(line.valueFormat).toEqual(amount);
    expect(line.series![1].format).toEqual(share);
    expect(convertChartSpec(line, 'bar').valueFormat).toEqual(amount);
  });

  it('to a pie and back', () => {
    const pie = convertChartSpec(oneSeries, 'pie');
    expect(pie.valueFormat).toEqual(amount);
    expect(convertChartSpec(pie, 'bar').valueFormat).toEqual(amount);
  });

  it('takes the one series own format to the pie', () => {
    expect(convertChartSpec({ ...bar, series: [bar.series![1]] }, 'pie').valueFormat).toEqual(share);
  });
});

describe('the Table view', () => {
  it('knows the format of each column; categories are text', () => {
    expect(chartTable(bar).formats).toEqual([undefined, amount, share]);
    expect(chartTable(convertChartSpec(oneSeries, 'pie')).formats).toEqual([undefined, amount]);
  });

  it('writes numbers as the result table does, with the exact value on hover', () => {
    show(<ChartPanel chartSpec={bar} />);
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    expect(screen.getByRole('cell', { name: '2023' })).toBeInTheDocument();
    expect(screen.getByText(formatNumberCell(12480350.75, amount))).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: `${formatNumberCell(0.0342, share)}, exact value 0.0342` })).toHaveAttribute('tabindex', '0');
  });
});
