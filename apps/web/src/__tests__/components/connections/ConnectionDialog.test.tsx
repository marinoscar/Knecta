import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { ConnectionDialog } from '../../../components/connections/ConnectionDialog';
import { ApiError } from '../../../services/api';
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

describe('ConnectionDialog: refused settings', () => {
  const onClose = vi.fn();
  const onSave = vi.fn();
  const user = userEvent.setup({ delay: null });
  const show = (changes: Partial<DataConnection> = {}) =>
    render(<ConnectionDialog open connection={{ ...connection, ...changes }} onClose={onClose} onSave={onSave} onTestNew={vi.fn()} />);
  const save = () => user.click(screen.getByRole('button', { name: 'Save Changes' }));
  const needsPassword = new ApiError('The password is required.', 400, 'CONNECTION_PASSWORD_REQUIRED');
  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockReset();
    onSave.mockResolvedValue(undefined);
  });

  it('asks for the password at its field, keeps the values and saves with it', async () => {
    onSave.mockRejectedValueOnce(needsPassword);
    show();
    await user.clear(screen.getByLabelText(/^host/i));
    await user.type(screen.getByLabelText(/^host/i), 'db2.ventas.example.com');
    await save();

    const password = screen.getByLabelText(/^password/i);
    await waitFor(() => expect(password).toHaveFocus());
    expect(password).toBeInvalid();
    expect(password).toHaveAccessibleDescription('Enter the password again to change where or how Knecta connects.');
    expect(screen.queryByText('The password is required.')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^host/i)).toHaveValue('db2.ventas.example.com');
    expect(onClose).not.toHaveBeenCalled();

    await user.type(password, 'sample-password');
    expect(password).toBeValid();
    await save();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[1][0]).toMatchObject({ host: 'db2.ventas.example.com', password: 'sample-password' });
  });

  it('moves the focus to the password again when it is still missing', async () => {
    onSave.mockRejectedValue(needsPassword);
    show();
    await save();
    await waitFor(() => expect(screen.getByLabelText(/^password/i)).toHaveFocus());
    await save();
    await waitFor(() => expect(screen.getByLabelText(/^password/i)).toHaveFocus());
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  it.each<[string, Partial<DataConnection>]>([
    ['Secret Access Key', { dbType: 's3', options: { region: 'us-east-1' } }],
    ['Account Key', { dbType: 'azure_blob' }],
    ['SAS Token', { dbType: 'azure_blob', options: { authMethod: 'sas' } }],
    ['Access Token', { dbType: 'databricks', options: { httpPath: '/sql/1' } }],
    ['Client Secret', { dbType: 'databricks', options: { httpPath: '/sql/1', authMethod: 'oauth_m2m', oauthClientId: 'cliente-1' } }],
    ['Private Key', { dbType: 'snowflake', options: { authMethod: 'key_pair', account: 'ventas-mx' } }],
  ])('names the %s of the connection', async (label, changes) => {
    onSave.mockRejectedValue(needsPassword);
    show(changes);
    await save();
    const field = await screen.findByLabelText(label === 'Private Key' ? /^private key \(pem\)/i : label);
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAccessibleDescription(`Enter the ${label} again to change where or how Knecta connects.`);
  });

  it('says that only an administrator can change the settings', async () => {
    onSave.mockRejectedValue(new ApiError('Forbidden', 403, 'CONNECTION_CREATION_RESTRICTED'));
    show();
    await save();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Only an administrator can change where or how this connection signs in. You can change its name and description.',
    );
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('ConnectionDialog: who may not change the settings (#1383)', () => {
  const onSave = vi.fn();
  const user = userEvent.setup({ delay: null });
  const show = (changes: Partial<DataConnection>, settingsReadOnly = false) =>
    render(<ConnectionDialog open connection={{ ...connection, ...changes }} settingsReadOnly={settingsReadOnly} onClose={vi.fn()} onSave={onSave} onTestNew={vi.fn()} />);
  const rename = async () => {
    await user.type(screen.getByLabelText(/connection name/i), ' 2');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  };
  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockReset();
    onSave.mockResolvedValue(undefined);
  });

  it('shows the settings to an owner without a way to change them, and sends only name and description', async () => {
    show({}, true);
    expect(screen.getByLabelText(/^host/i)).toHaveValue('db.ventas.example.com');
    expect(screen.getByLabelText(/^host/i)).toBeDisabled();
    expect(screen.queryByLabelText(/^password/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Test Connection' })).not.toBeInTheDocument();
    await rename();
    expect(onSave).toHaveBeenCalledWith({ name: 'Ventas Monterrey 2', description: null });
  });

  it('shows no invented settings when the answer has none, and sends none', async () => {
    show({ host: undefined, port: undefined, username: undefined, useSsl: undefined, options: undefined, hasCredential: undefined });
    expect(screen.queryByLabelText(/^(host|port)/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/5432/)).not.toBeInTheDocument();
    await rename();
    expect(onSave).toHaveBeenCalledWith({ name: 'Ventas Monterrey 2', description: null });
  });
});
