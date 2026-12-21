import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';

const breakpoint = vi.hoisted(() => ({ isPhone: false }));
vi.mock('../../../ui', async () => {
  const actual = await vi.importActual<typeof import('../../../ui')>('../../../ui');
  return { ...actual, useBreakpoint: () => ({ isPhone: breakpoint.isPhone, isTablet: false, isDesktop: !breakpoint.isPhone }) };
});

import { render } from '../../utils/test-utils';
import { GraphToolbar } from '../../../components/ontologies/business/GraphToolbar';
import { Autorenew } from '@mui/icons-material';

const handlers = () => ({ onFit: vi.fn(), onZoomIn: vi.fn(), onZoomOut: vi.fn(), onRelayout: vi.fn() });

describe('GraphToolbar', () => {
  it('shows the entry switch with only Explore built, the inert search, the views and the count', () => {
    breakpoint.isPhone = false;
    const h = handlers();
    const onViewChange = vi.fn();
    render(<GraphToolbar view="business" onViewChange={onViewChange} entry="explore" countText="7 concepts" {...h} />);
    expect(screen.getByRole('button', { name: 'Explore' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Domains' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Browse' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Find a concept or KPI' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Mapping' }));
    expect(onViewChange).toHaveBeenCalledWith('mapping');
    fireEvent.click(screen.getByRole('button', { name: 'Fit to screen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(h.onFit).toHaveBeenCalled();
    expect(h.onZoomIn).toHaveBeenCalled();
    expect(h.onZoomOut).toHaveBeenCalled();
    expect(screen.getByText('7 concepts')).toBeInTheDocument();
  });

  it('collapses to views, search, Fit and an overflow menu on a phone', () => {
    breakpoint.isPhone = true;
    const h = handlers();
    render(
      <GraphToolbar
        view="physical"
        {...h}
        actions={[{ key: 'relayout', label: 'Re-arrange', Icon: Autorenew, onClick: h.onRelayout }]}
      />,
    );
    expect(screen.getByRole('button', { name: 'Fit to screen' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Zoom in' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'More graph tools' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Re-arrange' }));
    expect(h.onRelayout).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'More graph tools' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Zoom in' }));
    expect(h.onZoomIn).toHaveBeenCalled();
  });
});
