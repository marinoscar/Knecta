/** #1349: the query history settings in the dialog that edits a connection. */
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { ConnectionDialog } from '../../../components/connections/ConnectionDialog';
import { daysError, loginsError } from '../../../components/connections/useQueryHistoryForm';
import type { ConnectionQueryHistory } from '../../../services/connectionQueryHistory';
import type { DataConnection } from '../../../types';

const connection = {
  id: 'c-1', name: 'Ventas Monterrey', description: null, dbType: 'snowflake', host: 'ventas.example.com', port: 443, databaseName: 'VENTAS',
  username: 'maria.lopez', hasCredential: true, useSsl: true, options: { account: 'acme' }, lastTestedAt: null, lastTestResult: null, lastTestMessage: null,
  createdByUserId: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
} as unknown as DataConnection;

const stored: ConnectionQueryHistory = {
  supported: true, access: 'yes', windowDays: 365, available: true, enabled: false, days: 90, excludeLogins: ['ETL_NOCHE'], grantSql: null, summary: null,
};

describe('daysError and loginsError', () => {
  it('take the range and the limits of the API', () => {
    for (const ok of ['7', '90', '365']) expect(daysError(ok)).toBeNull();
    for (const bad of ['6', '366', '', ' ', '7.5', 'x']) expect(daysError(bad)).toBe('A whole number from 7 to 365');
    const logins = (n: number) => Array.from({ length: n }, (_, i) => `login_${i}`).join('\n');
    expect(loginsError(`${logins(100)}\n\n${logins(100)}`)).toBeNull();
    expect(loginsError(logins(101))).toBe('At most 100 logins');
    expect(loginsError('x'.repeat(256))).toBeNull();
    expect(loginsError('x'.repeat(257))).toBe('A login has at most 256 characters');
  });
});

describe('ConnectionDialog query history', () => {
  const user = userEvent.setup({ delay: null });

  function show(over: Partial<ConnectionQueryHistory> | (() => Response) = {}, put?: () => Response, settingsReadOnly = false) {
    const saved: unknown[] = [];
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    let reads = 0;
    server.use(
      http.get('*/api/connections/c-1/query-history', () => {
        reads += 1;
        return typeof over === 'function' ? over() : HttpResponse.json({ data: { ...stored, ...over } });
      }),
      http.put('*/api/connections/c-1/query-history', async ({ request }) => {
        saved.push(await request.json());
        return put ? put() : HttpResponse.json({ data: stored });
      }),
    );
    render(<ConnectionDialog open connection={connection} settingsReadOnly={settingsReadOnly} onClose={onClose} onSave={onSave} onTestNew={vi.fn()} />);
    return { saved, onSave, onClose, reads: () => reads };
  }
  const save = () => user.click(screen.getByRole('button', { name: 'Save Changes' }));
  const section = () => screen.findByRole('region', { name: 'Query history' });
  const toggle = () => screen.getByLabelText('Learn from query history');
  const days = () => screen.getByLabelText('Days to look back');
  const logins = () => screen.getByLabelText('Logins to leave out');

  it('shows what is stored, and sends no PUT when nothing of it changed', async () => {
    const { saved, onSave, onClose } = show();
    await section();
    expect(toggle()).not.toBeChecked();
    expect(days()).toHaveValue(90);
    expect(logins()).toHaveValue('ETL_NOCHE');

    // An empty line and a repeat are no change
    await user.type(logins(), '{Enter}ETL_NOCHE{Enter}');
    await save();

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(saved).toEqual([]);
  });

  it('saves the connection, then all three settings', async () => {
    const { saved, onSave, onClose } = show();
    await section();

    await user.click(toggle());
    await user.clear(days());
    await user.type(days(), '30');
    await user.type(logins(), '{Enter}  CARGA_DIARIA {Enter}');
    await save();

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(saved).toEqual([{ enabled: true, days: 30, excludeLogins: ['ETL_NOCHE', 'CARGA_DIARIA'] }]);
  });

  it('stays open to the owner whose connection settings are read only (#1383)', async () => {
    const { saved, onClose } = show({}, undefined, true);
    await section();
    expect(screen.queryByLabelText(/^password/i)).not.toBeInTheDocument();

    await user.click(toggle());
    await save();

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(saved).toEqual([{ enabled: true, days: 90, excludeLogins: ['ETL_NOCHE'] }]);
  });

  it.each([
    ['days out of range', async () => { await user.clear(days()); await user.type(days(), '3'); }, 'A whole number from 7 to 365'],
    ['a login that is too long', async () => { await user.clear(logins()); await user.click(logins()); await user.paste('x'.repeat(257)); }, 'A login has at most 256 characters'],
  ])('saves nothing with %s', async (_, change, message) => {
    const { saved, onSave, onClose } = show();
    await section();

    await change();
    expect(screen.getByText(message)).toBeInTheDocument();
    await save();

    expect(await screen.findByText('Correct the query history settings, then save again.')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('stays open with words when the second save fails, and saves again on the next try', async () => {
    let tries = 0;
    const { saved, onSave, onClose } = show({}, () =>
      tries++ === 0 ? HttpResponse.json({ code: 'QUERY_HISTORY_DISABLED', message: 'no' }, { status: 409 }) : HttpResponse.json({ data: stored }),
    );
    await section();

    await user.click(toggle());
    await save();

    expect(await screen.findByText('An administrator switched query history off for all connections.')).toBeInTheDocument();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(toggle()).toBeChecked();
    await save();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(saved).toHaveLength(2);
  });

  it.each([
    ['the system switch is off', { available: false, access: 'unknown' as const }],
    ['the type is not supported', { supported: false, access: 'not_supported' as const }],
    ['the API has no query history', () => HttpResponse.json({}, { status: 404 })],
  ])('shows no section when %s, and saves the connection alone', async (_, answer) => {
    const { saved, onClose, reads } = show(answer as never);
    await waitFor(() => expect(reads()).toBe(1));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Query history' })).not.toBeInTheDocument());

    await save();

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(saved).toEqual([]);
  });

  it('offers to read the settings again when they could not be read', async () => {
    let tries = 0;
    show(() => (tries++ === 0 ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json({ data: stored })));

    expect(await screen.findByText('The query history settings could not be read.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Days to look back')).toHaveValue(90);
  });

  it('shows the permission that is missing, the window of the login and a source that did not answer', async () => {
    show({ access: 'needs_permission', grantSql: 'GRANT X;' });
    await section();
    await user.click(screen.getByRole('button', { name: 'Show what to ask for: Ventas Monterrey' }));
    expect(await screen.findByText('GRANT X;')).toBeInTheDocument();
  });

  it.each([
    [{ windowDays: 7 }, 'This login can look back 7 days only.'],
    [{ access: 'unknown' as const, windowDays: null }, /The data source did not answer/],
  ])('says %o', async (over, text) => {
    show(over);
    await section();
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});
