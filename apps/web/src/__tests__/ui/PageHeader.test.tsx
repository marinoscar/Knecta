import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AddIcon from '@mui/icons-material/Add';
import { render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';
import { PageHeader } from '../../ui';

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

const actions = [
  { key: 'export', label: 'Export', onClick: vi.fn() },
  { key: 'delete', label: 'Delete', color: 'error' as const, onClick: vi.fn() },
  { key: 'secret', label: 'Hidden one', hidden: true },
];

describe('PageHeader', () => {
  it('renders the title as the page heading and the primary action', () => {
    restore = mockViewportWidth(1440);
    const onCreate = vi.fn();
    render(<PageHeader title="Connections" subtitle="Your databases" primary={{ key: 'new', label: 'New connection', Icon: AddIcon, onClick: onCreate }} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Connections' })).toBeInTheDocument();
    expect(screen.getByText('Your databases')).toBeInTheDocument();
    screen.getByRole('button', { name: 'New connection' }).click();
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('shows secondary actions as buttons from sm up and skips hidden ones', () => {
    restore = mockViewportWidth(1024);
    render(<PageHeader title="Models" actions={actions} />);
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    expect(screen.queryByText('Hidden one')).toBeNull();
  });

  it('collapses secondary actions into a More menu on a phone', async () => {
    restore = mockViewportWidth(390);
    const user = userEvent.setup();
    render(<PageHeader title="Models" actions={actions} primary={{ key: 'new', label: 'New', Icon: AddIcon }} />);
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    // A short primary with an icon stays visible as an icon button.
    expect(screen.getByRole('button', { name: 'New' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'More' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Export' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Hidden one' })).toBeNull();
    await user.click(within(menu).getByRole('menuitem', { name: 'Delete' }));
    expect(actions[1].onClick).toHaveBeenCalledTimes(1);
  });

  it('keeps the lesser actions in "More" from sm up, and one alone as a button', async () => {
    restore = mockViewportWidth(1440);
    const user = userEvent.setup();
    const onImport = vi.fn();
    const list = [
      { key: 'connect', label: 'Connect', onClick: vi.fn() },
      { key: 'export', label: 'Export', lesser: true, onClick: vi.fn() },
      { key: 'import', label: 'Import', lesser: true, onClick: onImport },
      { key: 'secret', label: 'Hidden one', lesser: true, hidden: true },
    ];
    const { rerender } = render(<PageHeader title="Sales" actions={list} />);
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Connect', 'More']);
    await user.click(screen.getByRole('button', { name: 'More' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Export', 'Import']);
    await user.click(within(menu).getByRole('menuitem', { name: 'Import' }));
    expect(onImport).toHaveBeenCalledTimes(1);

    rerender(<PageHeader title="Sales" actions={list.slice(0, 2)} />);
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
  });

  it('renders a back link', () => {
    restore = mockViewportWidth(1440);
    render(<PageHeader title="Detail" back={{ to: '/ontologies', label: 'Ontologies' }} />);
    expect(screen.getByRole('link', { name: /Ontologies/ })).toHaveAttribute('href', '/ontologies');
  });
});
