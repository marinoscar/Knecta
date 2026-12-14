// The one-time reveal of a new access token (issue #153).
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { PatTokenRevealDialog } from '../../../components/pat/PatTokenRevealDialog';

const RAW = `pat_${'b'.repeat(64)}`;

describe('PatTokenRevealDialog', () => {
  it('is closed without a token', () => {
    render(<PatTokenRevealDialog token={null} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows the warning and the token in a read-only field', () => {
    render(<PatTokenRevealDialog token={RAW} onClose={vi.fn()} />);
    expect(screen.getByText("Copy your token now. You won't be able to see it again.")).toBeInTheDocument();
    const field = screen.getByDisplayValue(RAW);
    expect(field).toHaveAttribute('readonly');
  });

  it('copies the token and says so', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    render(<PatTokenRevealDialog token={RAW} onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Copy token' }));
    expect(writeText).toHaveBeenCalledWith(RAW);
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('calls onClose on Done', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<PatTokenRevealDialog token={RAW} onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalled();
  });
});
