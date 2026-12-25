import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from '../utils/test-utils';
import { JobStatusCompact } from '../../ui';

const LINE = 'Step 2 of 5 · Delete the data graph';

describe('JobStatusCompact', () => {
  it('shows only the chip without a line', () => {
    render(<JobStatusCompact status="ready" percent={50} percentLabel="Progress" />);
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByText('50%')).not.toBeInTheDocument();
  });

  it("takes the chip's word from the caller", () => {
    render(<JobStatusCompact status="retrying" statusLabel="Trying again" />);
    expect(screen.getByText('Trying again')).toBeInTheDocument();
  });

  it('shows the percentage, a determinate bar with its name, and the line', () => {
    render(<JobStatusCompact status="creating" line={LINE} percent={27} percentLabel="Progress of the build of Ventas" />);
    expect(screen.getByText('27%')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Progress of the build of Ventas' })).toHaveAttribute('aria-valuenow', '27');
    expect(screen.getByText(LINE)).toBeInTheDocument();
  });

  it('shows 0% as a number', () => {
    render(<JobStatusCompact status="creating" line={LINE} percent={0} percentLabel="Progress" />);
    expect(screen.getByText('0%')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
  });

  it('draws an indeterminate bar and no number for a null percentage', () => {
    render(<JobStatusCompact status="creating" line={LINE} percent={null} percentLabel="Progress" />);
    const bar = screen.getByRole('progressbar', { name: 'Progress' });
    expect(bar).not.toHaveAttribute('aria-valuenow');
    expect(bar).toHaveClass('MuiLinearProgress-indeterminate');
    expect(screen.queryByText(/%$/)).not.toBeInTheDocument();
  });

  it('draws no bar when the percentage is left out', () => {
    render(<JobStatusCompact status="partial" line="Business concepts are not connected" />);
    expect(screen.getByText('Business concepts are not connected')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByText(/%$/)).not.toBeInTheDocument();
  });

  it.each([
    [undefined, 'Primary'],
    [null, 'Primary'],
    ['error', 'Error'],
    ['warning', 'Warning'],
  ] as const)('colours the bar for tone %s', (tone, color) => {
    render(<JobStatusCompact status="creating" line={LINE} percent={40} percentLabel="Progress" tone={tone} />);
    expect(screen.getByRole('progressbar').className).toContain(`color${color}`);
  });
});
