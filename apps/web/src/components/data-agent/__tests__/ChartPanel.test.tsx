import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { render } from '../../../__tests__/utils/test-utils';
import { ChartPanel } from '../ChartPanel';
import type { ChartSpec } from '../../../types';

vi.mock('@mui/x-charts', () => ({
  BarChart: () => (
    <div data-testid="bar-chart">
      <svg className="MuiChartsSurface-root" />
    </div>
  ),
  LineChart: () => <div data-testid="line-chart" />,
  PieChart: () => <div data-testid="pie-chart" />,
  ScatterChart: () => <div data-testid="scatter-chart" />,
}));

const svgToPngBlob = vi.fn().mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
vi.mock('../chartPng', () => ({ svgToPngBlob: (...args: unknown[]) => svgToPngBlob(...args) }));

const spec: ChartSpec = {
  type: 'bar',
  title: 'Overdue work orders by region',
  xAxisLabel: 'Region',
  yAxisLabel: 'Overdue orders',
  categories: ['Permian', 'Bakken'],
  series: [{ label: 'Overdue orders', data: [128, 64] }],
  alternatives: ['bar', 'line'],
};

describe('ChartPanel', () => {
  it('offers only the chart types valid for the data, plus Table', () => {
    render(<ChartPanel chartSpec={spec} />);
    const group = screen.getByRole('group', { name: 'Chart type' });
    expect(group).toHaveTextContent('BarLineTable');
    expect(screen.queryByRole('button', { name: 'Pie' })).not.toBeInTheDocument();
  });

  it('switches the chart type in the browser and shows the data as a table', () => {
    render(<ChartPanel chartSpec={spec} />);
    expect(screen.getByTestId('bar-chart')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Line' }));
    expect(screen.getByTestId('line-chart')).toBeInTheDocument();
    expect(screen.queryByTestId('bar-chart')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    expect(screen.getByTestId('chart-table-view')).toHaveTextContent('Permian');
    expect(screen.queryByRole('button', { name: 'Download PNG' })).not.toBeInTheDocument();
  });

  it('a spec from before alternatives offers its own type and Table only', () => {
    render(<ChartPanel chartSpec={{ ...spec, alternatives: undefined }} />);
    expect(screen.getByRole('group', { name: 'Chart type' })).toHaveTextContent('BarTable');
  });

  it('Download PNG draws the chart SVG and saves a file named after the title', async () => {
    const createObjectURL = vi.fn().mockReturnValue('blob:x');
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const download = vi.fn();
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = origCreate(tag);
      if (tag === 'a') Object.defineProperty(el, 'download', { set: download, get: () => '' });
      return el;
    }) as typeof document.createElement);

    render(<ChartPanel chartSpec={spec} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download PNG' }));

    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(svgToPngBlob).toHaveBeenCalledWith(expect.any(SVGSVGElement), expect.objectContaining({ title: spec.title }));
    expect(download).toHaveBeenCalledWith('overdue-work-orders-by-region.png');
    vi.restoreAllMocks();
  });
});
