// The level and format menu of a diagnostics download (DIAG.6, #520).
import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { render } from '../../utils/test-utils';
import { DiagnosticsDownloadMenu, FULL_LEVEL_WARNING } from '../../../components/diagnostics/DiagnosticsDownloadMenu';
import { signalLabel } from '../../../components/diagnostics/signals';

const onDownload = vi.fn();

function Harness() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <button onClick={(e) => setAnchor(e.currentTarget)}>Open</button>
      <DiagnosticsDownloadMenu
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={() => setAnchor(null)}
        formats={['json', 'md'] as const}
        onDownload={onDownload}
      />
    </>
  );
}

async function open() {
  const user = userEvent.setup();
  onDownload.mockReset();
  render(<Harness />);
  await user.click(screen.getByRole('button', { name: 'Open' }));
  await screen.findByRole('menu');
  return user;
}

const safe = () => screen.getByRole('menuitemradio', { name: /Safe to share/ });
const full = () => screen.getByRole('menuitemradio', { name: /Full/ });
const closed = () => waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

describe('DiagnosticsDownloadMenu', () => {
  it('offers the two levels as radios, "Safe to share" checked, then the formats', async () => {
    await open();
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(2);
    expect(safe()).toHaveAttribute('aria-checked', 'true');
    expect(full()).toHaveAttribute('aria-checked', 'false');
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['JSON', 'Markdown']);
    expect(screen.queryByTestId('diagnostics-full-warning')).not.toBeInTheDocument();
  });

  it('warns about "Full" and stays open', async () => {
    const user = await open();
    await user.click(full());
    expect(full()).toHaveAttribute('aria-checked', 'true');
    expect(safe()).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('diagnostics-full-warning')).toHaveTextContent(FULL_LEVEL_WARNING);
    expect(onDownload).not.toHaveBeenCalled();
    await user.click(safe());
    expect(screen.queryByTestId('diagnostics-full-warning')).not.toBeInTheDocument();
  });

  it.each([
    ['JSON', 'json'],
    ['Markdown', 'md'],
  ])('downloads %s at the safe level by default and closes', async (label, format) => {
    const user = await open();
    await user.click(screen.getByRole('menuitem', { name: label }));
    expect(onDownload).toHaveBeenCalledExactlyOnceWith(format, 'shareable');
    await closed();
  });

  it('downloads at the full level when chosen, and starts safe again on the next opening', async () => {
    const user = await open();
    await user.click(full());
    await user.click(screen.getByRole('menuitem', { name: 'Markdown' }));
    expect(onDownload).toHaveBeenCalledWith('md', 'full');
    await closed();
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(safe()).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByTestId('diagnostics-full-warning')).not.toBeInTheDocument();
  });

  it('starts safe again after being dismissed with Escape', async () => {
    const user = await open();
    await user.click(full());
    await user.keyboard('{Escape}');
    await closed();
    expect(onDownload).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(safe()).toHaveAttribute('aria-checked', 'true');
  });

  it('works from the keyboard: arrows move over the items, Enter chooses', async () => {
    const user = await open();
    await waitFor(() => expect(safe()).toHaveFocus());
    await user.keyboard('{ArrowDown}');
    expect(full()).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(full()).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'JSON' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onDownload).toHaveBeenCalledWith('json', 'full');
    await closed();
  });
});

describe('signalLabel', () => {
  it('words a known code, and reads an unknown one as words', () => {
    expect(signalLabel('llm_timeout')).toBe('Model call timed out');
    expect(signalLabel('degenerate_output')).toBe('Model stopped making progress');
    expect(signalLabel('new_thing_happened')).toBe('New thing happened');
  });
});
