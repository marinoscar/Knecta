import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { render } from '../../utils/test-utils';
import { AgentInsightsPanel } from '../../../components/data-agent/AgentInsightsPanel';
import { PeriodCoverageSection } from '../../../components/data-agent/PeriodCoverageSection';
import type { DataChatMessage, PeriodCoverage } from '../../../types';

vi.mock('../../../hooks/useElapsedTimer', () => ({
  useElapsedTimer: vi.fn(() => '--'),
}));

const filter = (over: Partial<PeriodCoverage['filters'][number]> = {}): PeriodCoverage['filters'][number] => ({
  dataset: 'orders',
  field: 'order_date',
  requested: { from: '2026-07-01', to: '2026-09-30' },
  covered: { min: '2023-01-02', max: '2026-05-31' },
  overlap: 'none',
  ...over,
});

function renderPanel(periodCoverage?: PeriodCoverage) {
  const message: DataChatMessage = {
    id: 'msg-1',
    chatId: 'chat-1',
    role: 'assistant',
    content: 'Answer',
    status: 'complete',
    createdAt: new Date().toISOString(),
    metadata: { durationMs: 1000, ...(periodCoverage ? { periodCoverage } : {}) },
  };
  return render(<AgentInsightsPanel messages={[message]} streamEvents={[]} isStreaming={false} onClose={() => {}} />);
}

describe('PeriodCoverageSection (#855)', () => {
  it('is in the insights panel only when the answer has a period', () => {
    const { unmount } = renderPanel();
    expect(screen.queryByTestId('period-coverage-section')).not.toBeInTheDocument();
    unmount();
    renderPanel({ overlap: 'none', filters: [filter()] });
    const section = screen.getByTestId('period-coverage-section');
    expect(within(section).getByText('Requested 2026-07-01 to 2026-09-30, data covers 2023-01-02 to 2026-05-31')).toBeInTheDocument();
    expect(within(section).getByText('No data').closest('[data-status]')).toHaveAttribute('data-status', 'partial');
  });

  it('shows each outcome; one that could not be checked is never shown as covered', () => {
    render(
      <PeriodCoverageSection
        coverage={{
          overlap: 'partial',
          filters: [
            filter({ overlap: 'full', readOn: '2026-10-01' }),
            filter({ overlap: 'partial', requested: { from: '2026-01-01', to: null } }),
            filter({ overlap: 'inconclusive', reason: 'range_unknown', covered: { min: null, max: null } }),
          ],
        }}
      />,
    );
    const items = screen.getAllByTestId('period-coverage-item');
    expect(within(items[0]).getByText('Covered')).toBeInTheDocument();
    expect(within(items[0]).getByText('orders.order_date · dates read on 2026-10-01')).toBeInTheDocument();
    expect(within(items[1]).getByText('Partly covered')).toBeInTheDocument();
    expect(within(items[1]).getByText(/^Requested from 2026-01-01,/)).toBeInTheDocument();
    expect(within(items[2]).getByText('Could not check')).toBeInTheDocument();
    expect(within(items[2]).getByText(/data covers not known$/)).toBeInTheDocument();
  });

  it('says so when no date condition could be read', () => {
    render(<PeriodCoverageSection coverage={{ overlap: 'inconclusive', filters: [], reason: 'not_evaluated' }} />);
    expect(screen.getByText(/could not be read, so the period was not checked/)).toBeInTheDocument();
  });
});
