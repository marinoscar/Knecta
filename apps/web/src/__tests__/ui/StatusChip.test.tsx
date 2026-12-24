import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from '../utils/test-utils';
import { StatusChip, isLive, isTerminal, statusLabel } from '../../ui';

describe('StatusChip', () => {
  it('renders a known status with its colour, an icon and humanised words', () => {
    const { container } = render(<StatusChip status="in_progress" />);
    expect(screen.getByText('In progress')).toBeInTheDocument();
    expect(screen.getByTestId('status-icon-in_progress')).toBeInTheDocument();
    expect(container.querySelector('.MuiChip-colorInfo')).not.toBeNull();
  });

  it.each([
    ['ready', 'MuiChip-colorSuccess'],
    ['completed', 'MuiChip-colorSuccess'],
    ['failed', 'MuiChip-colorError'],
    ['partial', 'MuiChip-colorWarning'],
    ['rebuilding', 'MuiChip-colorInfo'],
    ['retrying', 'MuiChip-colorInfo'],
    ['importing', 'MuiChip-colorInfo'],
    ['active', 'MuiChip-colorSuccess'],
    ['expired', 'MuiChip-colorDefault'],
    ['revoked', 'MuiChip-colorError'],
  ])('maps %s to %s', (status, cls) => {
    const { container } = render(<StatusChip status={status} />);
    expect(container.querySelector(`.${cls}`)).not.toBeNull();
    expect(screen.getByTestId(`status-icon-${status}`)).toBeInTheDocument();
  });

  it('renders an unknown status as a default chip with its raw text and no icon', () => {
    const { container } = render(<StatusChip status="frobnicating_now" />);
    expect(screen.getByText('frobnicating_now')).toBeInTheDocument();
    expect(container.querySelector('.MuiChip-colorDefault')).not.toBeNull();
    expect(container.querySelector('[data-testid^="status-icon-"]')).toBeNull();
    expect(container.querySelector('[data-status="frobnicating_now"]')).not.toBeNull();
  });

  it('classifies live and terminal statuses', () => {
    expect(isLive('pending')).toBe(true);
    expect(isLive('generating')).toBe(true);
    expect(isLive('ready')).toBe(false);
    expect(isTerminal('cancelled')).toBe(true);
    expect(isTerminal('draft')).toBe(false);
    expect(isTerminal('unknown')).toBe(false);
    expect(statusLabel('clarification_needed')).toBe('Clarification needed');
  });
});

describe('StatusChip: Doctor results (OD.11)', () => {
  it.each([
    ['healthy', 'Healthy', 'MuiChip-colorSuccess'],
    ['needs_attention', 'Needs attention', 'MuiChip-colorWarning'],
    ['needs_treatment', 'Needs treatment', 'MuiChip-colorError'],
  ])('shows %s with its word, colour and icon', (status, word, cls) => {
    const { container } = render(<StatusChip status={status} />);
    expect(screen.getByText(word)).toBeInTheDocument();
    expect(container.querySelector(`.${cls}`)).not.toBeNull();
    expect(screen.getByTestId(`status-icon-${status}`)).toBeInTheDocument();
    expect(isLive(status)).toBe(false);
  });
});
