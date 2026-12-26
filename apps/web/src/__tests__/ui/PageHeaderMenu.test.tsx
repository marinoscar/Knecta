// PageHeader actions with a menu of choices (issue #253: Export → JSON, CSV; Compare with…).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';
import { Menu, MenuItem } from '@mui/material';
import { PageHeader, type PageAction } from '../../ui';

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

const json = vi.fn();
const csv = vi.fn();
const actions: PageAction[] = [
  { key: 'export', label: 'Export', menu: [{ key: 'json', label: 'JSON', onClick: json }, { key: 'csv', label: 'CSV', onClick: csv }] },
  { key: 'compare', label: 'Compare with…', menu: [] },
];

describe('PageHeader action menus', () => {
  it('from sm up: a button opens the choices; an empty menu disables the action', async () => {
    restore = mockViewportWidth(1024);
    const user = userEvent.setup();
    render(<PageHeader title="Benchmark" actions={actions} />);
    expect(screen.getByRole('button', { name: 'Compare with…' })).toBeDisabled();
    const button = screen.getByRole('button', { name: 'Export' });
    expect(button).toHaveAttribute('aria-haspopup', 'menu');
    await user.click(button);
    await user.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    expect(csv).toHaveBeenCalledTimes(1);
    expect(json).not.toHaveBeenCalled();
  });

  it('on a phone: each choice joins the More menu as "<action> · <choice>"', async () => {
    restore = mockViewportWidth(390);
    const user = userEvent.setup();
    render(<PageHeader title="Benchmark" actions={actions} />);
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Export · JSON' }));
    expect(json).toHaveBeenCalledTimes(1);
  });
});

describe('PageHeader action with a menu of its own (#996)', () => {
  const own: PageAction[] = [
    {
      key: 'export',
      label: 'Export',
      renderMenu: ({ id, anchorEl, open, onClose }) => (
        <Menu id={id} anchorEl={anchorEl} open={open} onClose={onClose}>
          <MenuItem onClick={onClose}>Every model call</MenuItem>
        </Menu>
      ),
    },
  ];

  it('opens it at the button, and closes it', async () => {
    restore = mockViewportWidth(1024);
    const user = userEvent.setup();
    render(<PageHeader title="AI usage" actions={own} />);
    const button = screen.getByRole('button', { name: 'Export' });
    expect(button).toHaveAttribute('aria-haspopup', 'menu');
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await user.click(await screen.findByRole('menuitem', { name: 'Every model call' }));
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  });

  it('on a phone, opens it from the More menu', async () => {
    restore = mockViewportWidth(390);
    const user = userEvent.setup();
    render(<PageHeader title="AI usage" actions={own} />);
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Export' }));
    expect(await screen.findByRole('menuitem', { name: 'Every model call' })).toBeInTheDocument();
  });
});
