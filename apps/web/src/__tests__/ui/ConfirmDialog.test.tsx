import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { screen, waitFor, renderHook } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../utils/test-utils';
import { ConfirmProvider, useConfirm } from '../../ui';

function Asker() {
  const confirm = useConfirm();
  const [answer, setAnswer] = useState<string>('none');
  return (
    <>
      <button
        onClick={async () => {
          const ok = await confirm({ title: 'Delete this model?', body: 'It cannot be undone.', confirmLabel: 'Delete', destructive: true });
          setAnswer(String(ok));
        }}
      >
        Ask
      </button>
      <output>{answer}</output>
    </>
  );
}

function renderAsker() {
  return render(
    <ConfirmProvider>
      <Asker />
    </ConfirmProvider>,
  );
}

describe('useConfirm', () => {
  it('resolves true on confirm', async () => {
    const user = userEvent.setup();
    renderAsker();
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByRole('dialog', { name: 'Delete this model?' })).toBeInTheDocument();
    expect(screen.getByText('It cannot be undone.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('true'));
  });

  it('resolves false on cancel', async () => {
    const user = userEvent.setup();
    renderAsker();
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('false'));
  });

  it('resolves false on Escape', async () => {
    const user = userEvent.setup();
    renderAsker();
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('false'));
  });

  it('throws outside a ConfirmProvider', () => {
    // React and jsdom report the thrown error; it is the expected outcome here.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => renderHook(() => useConfirm())).toThrow(/ConfirmProvider/);
    quiet.mockRestore();
  });
});
