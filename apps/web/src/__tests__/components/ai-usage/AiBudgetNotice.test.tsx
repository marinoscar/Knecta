import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { render } from '../../utils/test-utils';
import { AiBudgetNotice } from '../../../components/ai-usage/AiBudgetNotice';
import { aiBudget, nearBudget } from '../../helpers/aiBudget';

const RESET = '2026-12-26T00:00:00.000Z';

describe('AiBudgetNotice', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers({ now: new Date('2026-12-25T21:46:00Z') });
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    ['not known', null],
    ['none', aiBudget({ state: 'none', limit: null })],
    ['ok', aiBudget({ state: 'ok', used: 10 })],
  ])('shows nothing: %s', (_name, budget) => {
    render(<div data-testid="slot"><AiBudgetNotice budget={budget} /></div>);
    expect(screen.getByTestId('slot')).toBeEmptyDOMElement();
  });

  it('warning: says the share, and links to my usage', () => {
    render(<AiBudgetNotice budget={nearBudget({ resetsAt: RESET })} />);
    expect(screen.getByRole('status')).toHaveTextContent("You used 86% of today's AI budget. It starts again at 12:00 AM UTC. See my usage");
    const link = screen.getByRole('link', { name: 'See my usage' });
    expect(link).toHaveAttribute('href', '/settings/ai-usage');
    link.focus();
    expect(link).toHaveFocus();
  });

  it('warning: stays closed after a reload on the same UTC day, and is back the next one', () => {
    const { unmount } = render(<AiBudgetNotice budget={nearBudget()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    unmount();

    const again = render(<AiBudgetNotice budget={nearBudget()} />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    again.unmount();

    vi.setSystemTime(new Date('2026-12-26T00:01:00Z'));
    render(<AiBudgetNotice budget={nearBudget()} />);
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('reached: shows also after the warning was closed, with the time left and no close button', () => {
    const { rerender } = render(<AiBudgetNotice budget={nearBudget()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    rerender(<AiBudgetNotice budget={aiBudget({ resetsAt: RESET })} />);
    expect(screen.getByRole('status')).toHaveTextContent(
      "You reached today's AI budget. You can ask again at 12:00 AM UTC, in 2 h 14 min, or when an administrator raises your cap. See my usage",
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByRole('status')).toHaveTextContent('in 2 h 13 min');
  });
});
