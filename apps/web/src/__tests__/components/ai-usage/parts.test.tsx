// The parts the administrator's pages and a person's own page share (#996).
import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { createTheme, ThemeProvider } from '@mui/material';
import { BRAND_SERIES } from '../../../theme/brand';
import { render } from '../../utils/test-utils';
import { BudgetMeter } from '../../../components/ai-usage/BudgetMeter';
import { addDays, lastDays, periodDays, periodError, periodFromParams, periodSearch } from '../../../components/ai-usage/period';
import { TokensPerDayChart } from '../../../components/ai-usage/TokensPerDayChart';
import { TokenTypeTiles } from '../../../components/ai-usage/TokenTypeTiles';
import { UsageBreakdownBars } from '../../../components/ai-usage/UsageBreakdownBars';
import { featureLabel, featureRows, modelRows } from '../../../components/ai-usage/usageLabels';
import { changeText } from '../../../components/ai-usage/UsageTiles';
import { summaryOf, totalsOf } from './fixtures';

vi.mock('@mui/x-charts', () => ({
  BarChart: ({ series, children }: { series: Array<{ label: string; color: string }>; children?: React.ReactNode }) => (
    <div data-testid="bars" data-colors={JSON.stringify(series.map((s) => [s.label, s.color]))}>
      {series.map((s) => s.label).join(', ')}
      {children}
    </div>
  ),
  ChartsReferenceLine: ({ label }: { label: string }) => <div data-testid="cap-line">{label}</div>,
  ChartsTooltipContainer: () => null,
  useAxesTooltip: () => null,
}));

import { DayTooltip } from '../../../components/ai-usage/TokensPerDayBars';
import { formatPeriod } from '../../../components/ai-usage/period';
import { useFixedZone } from '../../utils/zone';

describe('the period', () => {
  const now = new Date('2026-12-25T23:59:00Z');

  it('is the last 30 UTC days, today included, unless the address says otherwise', () => {
    expect(lastDays(30, now)).toEqual({ from: '2026-11-26', to: '2026-12-25' });
    expect(periodFromParams(new URLSearchParams(), now)).toEqual({ from: '2026-11-26', to: '2026-12-25' });
    expect(periodFromParams(new URLSearchParams('from=2026-12-01&to=2026-12-10'), now)).toEqual({ from: '2026-12-01', to: '2026-12-10' });
    expect(periodFromParams(new URLSearchParams('from=soon&to=2026-13-45'), now)).toEqual({ from: '2026-11-26', to: '2026-12-25' });
  });

  it('counts both ends, and refuses what the API refuses', () => {
    expect(periodDays({ from: '2026-12-25', to: '2026-12-25' })).toBe(1);
    expect(periodError({ from: '2026-12-26', to: '2026-12-25' })).toBe('On or after the first day');
    expect(periodError({ from: addDays('2026-12-25', -365), to: '2026-12-25' })).toBeNull();
    expect(periodError({ from: addDays('2026-12-25', -366), to: '2026-12-25' })).toBe('At most 366 days');
  });

  it('is carried without the other filters', () => {
    expect(periodSearch(new URLSearchParams('from=2026-12-01&to=2026-12-10&feature=benchmarks&page=2'))).toBe('?from=2026-12-01&to=2026-12-10');
    expect(periodSearch(new URLSearchParams('feature=benchmarks'))).toBe('');
  });
});

describe('changeText', () => {
  const month = { from: '2026-11-26', to: '2026-12-25' };
  it('compares with the days before, and says nothing without them', () => {
    expect(changeText(112, 100, month)).toBe('12% more than the 30 days before');
    expect(changeText(90, 100, month)).toBe('10% less than the 30 days before');
    expect(changeText(100, 100, { from: '2026-12-25', to: '2026-12-25' })).toBe('About the same as the day before');
    expect(changeText(100, 0, month)).toBeNull();
  });
});

describe('TokenTypeTiles', () => {
  it('shows the five types in their order, with the share and the full number', () => {
    render(<TokenTypeTiles totals={totalsOf(448_000, 309_000, 131_000, 64_000, 48_000, 1)} />);
    const tiles = within(screen.getByRole('list', { name: 'Token types' })).getAllByRole('listitem');
    expect(tiles.map((t) => t.textContent)).toEqual([
      'Input448.0K44.8% of all tokens',
      'Cached input309.0K30.9% of all tokens',
      'Output131.0K13.1% of all tokens',
      'Reasoning64.0K6.4% of all tokens',
      'Embeddings48.0K4.8% of all tokens',
    ]);
    expect(screen.getByRole('img', { name: '448,000' })).toHaveAttribute('title', '448,000');
  });

  it('does not divide by zero', () => {
    render(<TokenTypeTiles totals={totalsOf(0, 0, 0, 0, 0, 0)} />);
    expect(screen.getAllByText('0.0% of all tokens')).toHaveLength(5);
  });
});

describe('TokensPerDayChart', () => {
  const { byDay } = summaryOf();

  it('draws one series per type with a legend, and the same days as a table', async () => {
    render(<TokensPerDayChart days={byDay} />);
    expect(await screen.findByTestId('bars')).toHaveTextContent('Input, Cached input, Output, Reasoning, Embeddings');
    expect(within(screen.getByRole('list', { name: 'Legend' })).getAllByRole('listitem')).toHaveLength(5);
    expect(screen.queryByTestId('cap-line')).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Tokens per day as a table' }));
    expect(screen.getByRole('row', { name: 'Dec 25, 2026 3,000,000 2,000,000 1,000,000 250,000 250,000 6,500,000' })).toBeInTheDocument();
  });

  it('draws the daily cap when there is one', async () => {
    render(<TokensPerDayChart days={byDay} cap={2_000_000} />);
    expect(await screen.findByTestId('cap-line')).toHaveTextContent('Daily cap · 2.0M');
    expect(screen.getByRole('img', { name: 'Tokens per day by token type, with the daily cap of 2,000,000 tokens' })).toBeInTheDocument();
  });

  it('names the day, each type and the total in full numbers in the tooltip', () => {
    render(<DayTooltip day={byDay[0]} />);
    expect(screen.getByText('Dec 24, 2026')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: 'Cached input 1,000,000' })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: 'Total 3,500,000' })).toBeInTheDocument();
  });
});

describe('the colour of each token type', () => {
  const TYPES = ['Input', 'Cached input', 'Output', 'Reasoning', 'Embeddings'];
  /** The square beside a type's name. */
  const swatchOf = (item: HTMLElement) => item.querySelector('[aria-hidden]') as HTMLElement;

  it.each(['light', 'dark'] as const)('is the same in the tiles, the legend and the bars (%s)', async (mode) => {
    render(
      <ThemeProvider theme={createTheme({ palette: { mode } })}>
        <TokenTypeTiles totals={totalsOf(5, 4, 3, 2, 1, 1)} />
        <TokensPerDayChart days={summaryOf().byDay} />
      </ThemeProvider>,
    );
    const bars = await screen.findByTestId('bars');
    const expected = TYPES.map((label, i) => [label, BRAND_SERIES[mode].series[i]]);
    expect(JSON.parse(bars.getAttribute('data-colors')!)).toEqual(expected);
    for (const name of ['Token types', 'Legend']) {
      const items = within(screen.getByRole('list', { name })).getAllByRole('listitem');
      items.forEach((item, i) => expect(swatchOf(item)).toHaveStyle({ backgroundColor: expected[i][1] }));
    }
  });
});

describe('the breakdowns', () => {
  it('label the features and models and say what counts toward no cap', () => {
    const { byFeature, byModel } = summaryOf();
    render(
      <>
        <UsageBreakdownBars aria-label="Tokens by feature" rows={featureRows(byFeature)} />
        <UsageBreakdownBars aria-label="Tokens by model" rows={modelRows(byModel)} footnote="A note" />
      </>
    );
    expect(within(screen.getByRole('list', { name: 'Tokens by feature' })).getAllByRole('listitem').map((i) => i.textContent)).toEqual([
      'Data Agent8.0M',
      'Benchmarks · not counted toward caps2.0M',
    ]);
    expect(within(screen.getByRole('list', { name: 'Tokens by model' })).getAllByRole('listitem').map((i) => i.textContent)).toEqual([
      'claude-sonnet-5-6 · Anthropic9.5M',
      'text-embedding-3-large · OpenAI500.0K',
    ]);
    expect(screen.getByText('A note')).toBeInTheDocument();
  });

  it('show a registered model by its display name, and two models never the same (#1395)', () => {
    const row = { provider: 'openai_compatible', model: 'house-70b', kind: 'chat' as const, calls: 1, totalTokens: 10 };
    const text = (rows: Parameters<typeof modelRows>[0]) => modelRows(rows).map((r) => `${r.label} · ${r.note}`);
    const large = { ...row, displayName: 'House large', providerName: 'In-house models' };
    expect(text([large, { ...row, model: 'house-8b', displayName: null, providerName: null }])).toEqual(['House large · In-house models', 'house-8b · OpenAI-compatible']);
    // Two registered models with one display name, on one provider name.
    expect(text([large, { ...large, model: 'house-72b' }])).toEqual(['House large · In-house models · house-70b', 'House large · In-house models · house-72b']);
    expect(text([large, { ...large, provider: 'databricks' }])).toEqual(['House large · In-house models · OpenAI-compatible', 'House large · In-house models · Databricks']);
    // One name used for answers and for embeddings.
    expect(text([row, { ...row, kind: 'embedding' }])).toEqual(['house-70b · OpenAI-compatible', 'house-70b · OpenAI-compatible · embeddings']);
    // A display name that is another model's recorded name.
    const rows = text([{ ...row, providerName: 'OpenAI-compatible', displayName: 'house-8b' }, { ...row, model: 'house-8b' }]);
    expect(new Set(rows).size).toBe(2);
  });

  it('show the words of a feature code they do not know', () => {
    expect(featureLabel('unattributed')).toBe('Other');
    expect(featureLabel('brand_new_feature')).toBe('brand new feature');
  });
});

describe('BudgetMeter', () => {
  it('shows used, limit and a bar that never passes 100', () => {
    render(<BudgetMeter used={2_400_000} limit={2_000_000} state="reached" suffix="tokens today" />);
    expect(screen.getByText(/tokens today/)).toHaveTextContent('2.4M of 2.0M tokens today');
    const bar = screen.getByRole('progressbar', { name: 'Share of the daily cap used today' });
    expect(bar).toHaveAttribute('aria-valuenow', '100');
    expect(bar).toHaveAttribute('aria-valuetext', '2,400,000 of 2,000,000 tokens');
  });

  it('shows the used number and "No limit" without a cap', () => {
    render(<BudgetMeter used={410_000} limit={null} state="none" />);
    expect(screen.getByText('410.0K')).toBeInTheDocument();
    expect(screen.getByText('No limit')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });
});

describe('usage days, west of UTC', () => {
  useFixedZone();

  it('are UTC days, never converted', () => {
    expect(formatPeriod({ from: '2026-12-24', to: '2026-12-25' })).toBe('Dec 24, 2026 to Dec 25, 2026');
    render(<DayTooltip day={summaryOf().byDay[0]} />);
    expect(screen.getByText('Dec 24, 2026')).toBeInTheDocument();
  });
});
