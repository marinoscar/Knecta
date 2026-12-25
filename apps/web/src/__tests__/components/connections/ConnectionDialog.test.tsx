import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { ConnectionDialog } from '../../../components/connections/ConnectionDialog';
import type { DataConnection } from '../../../types';

const connection = {
  id: 'c-1', name: 'Ventas Monterrey', description: null, dbType: 'postgresql', host: 'db.ventas.example.com', port: 5432, databaseName: 'ventas',
  username: 'maria.lopez', hasCredential: true, useSsl: false, options: null, lastTestedAt: null, lastTestResult: null, lastTestMessage: null,
  createdByUserId: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
} as DataConnection;

// The fields and checks are in ConnectionForm.test.tsx
describe('ConnectionDialog', () => {
  const onClose = vi.fn();
  const onSave = vi.fn();
  const onTestNew = vi.fn();
  const user = userEvent.setup({ delay: null });
  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockResolvedValue(undefined);
    render(<ConnectionDialog open connection={connection} onClose={onClose} onSave={onSave} onTestNew={onTestNew} />);
  });

  it('edits a connection, without its password, and closes once it is saved', async () => {
    expect(screen.getByRole('dialog', { name: 'Edit Connection' })).toBeInTheDocument();
    expect(screen.getByLabelText(/^password/i)).toHaveValue('');
    await user.type(screen.getByLabelText(/connection name/i), ' 2');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ name: 'Ventas Monterrey 2', host: 'db.ventas.example.com' });
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('password');
  });

  it('stays open and says why when it was not saved', async () => {
    onSave.mockRejectedValue(new Error('The name is taken'));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('The name is taken')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('tests the values without saving them', async () => {
    onTestNew.mockResolvedValue({ success: true, message: 'Connection successful', latencyMs: 42 });
    await user.click(screen.getByRole('button', { name: 'Test Connection' }));
    expect(await screen.findByText('Connection successful (42ms)')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });
});
