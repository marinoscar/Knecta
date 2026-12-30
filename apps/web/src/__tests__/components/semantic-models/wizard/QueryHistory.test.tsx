/** #1349: what a card of the step "Connections" says of query history, the switch, and adding SQL files there. */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { server } from '../../../mocks/server';
import type { ConnectionQueryHistory } from '../../../../services/connectionQueryHistory';
import { ALL_PERMISSIONS, LAKE, WAREHOUSE, fail, fileRead, findStep, last, ok, renderWizard, serveCatalog, type FakeConnection, type SeededDraft } from './fixtures';

const SNOW: FakeConnection = { ...WAREHOUSE, dbType: 'snowflake' };
const history = (over: Partial<ConnectionQueryHistory> = {}): ConnectionQueryHistory => ({
  supported: true,
  access: 'yes',
  windowDays: 365,
  available: true,
  enabled: true,
  days: 90,
  excludeLogins: ['ETL_NOCHE'],
  grantSql: null,
  summary: { queries: 48200, people: 37, days: 90 },
  ...over,
});
const OFF = { enabled: false, summary: null } as const;
const AT: SeededDraft = { step: 'connections', connectionIds: ['wh'] };
const SWITCH = 'Learn from query history: Warehouse';

interface Served {
  connections?: FakeConnection[];
  answer?: ConnectionQueryHistory | (() => Response | Promise<Response>);
  draft?: SeededDraft;
  permissions?: string[];
  /** What the list of connections says; by default the person may add one. */
  canCreate?: boolean;
}

async function show({ connections = [SNOW], answer = history(), draft = AT, permissions, canCreate = true }: Served = {}) {
  const log = serveCatalog({ connections });
  const asked: string[] = [];
  const saved: unknown[] = [];
  server.use(
    http.get('*/api/connections', () => ok({ items: [], canCreate })),
    http.get('*/api/connections/:id/query-history', ({ params }) => {
      asked.push(String(params.id));
      return typeof answer === 'function' ? answer() : ok(answer);
    }),
    http.put('*/api/connections/:id/query-history', async ({ request }) => {
      saved.push(await request.json());
      return ok(history({ summary: { queries: 5, people: 2, days: 90 } }));
    }),
  );
  renderWizard({ draft, permissions });
  await findStep('Connections');
  const list = await screen.findByRole('list', { name: 'Connections' });
  return { log, asked, saved, list };
}

const card = () => within(screen.getByRole('list', { name: 'Connections' }));
const next = () => screen.getByRole('button', { name: 'Next: tables' });
const pick = (label: string, ...files: File[]) => fireEvent.change(screen.getByLabelText(label), { target: { files } });

describe('the query history of a connection card', () => {
  it('shows the counts and a switch that is on by the connection’s own setting; a choice goes to the draft with its connections', async () => {
    const { log, saved } = await show();

    const toggle = await screen.findByRole('checkbox', { name: SWITCH });
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription('48,200 queries by 37 people in the last 90 days');
    expect(screen.getByRole('heading', { name: 'About query history' })).toBeInTheDocument();
    fireEvent.click(toggle);

    expect(toggle).not.toBeChecked();
    await waitFor(() => expect(last(log.saved)).toMatchObject({ queryHistory: { wh: false }, connectionIds: ['wh'], selection: [] }));
    // The connection itself is not changed
    expect(saved).toEqual([]);
  });

  it('keeps the choice of the draft, and leaves out one of a connection that is taken out', async () => {
    const second: FakeConnection = { ...SNOW, id: 'wh2', name: 'Bodega' };
    const { log } = await show({ connections: [SNOW, second], draft: { step: 'connections', connectionIds: ['wh', 'wh2'], queryHistory: { wh: false, wh2: false } } });

    expect(await screen.findByRole('checkbox', { name: SWITCH })).not.toBeChecked();
    fireEvent.click(card().getByRole('checkbox', { name: /^Bodega/ }));

    await waitFor(() => expect(last(log.saved)).toMatchObject({ connectionIds: ['wh'], queryHistory: { wh: false } }));
  });

  it('switches it on for the connection, keeping its days and logins, and shows the counts that come back', async () => {
    const { log, saved } = await show({ answer: history(OFF) });

    const toggle = await screen.findByRole('checkbox', { name: SWITCH });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/switches it on for every model that uses the connection/);
    fireEvent.click(toggle);

    await waitFor(() => expect(toggle).toBeChecked());
    expect(saved).toEqual([{ enabled: true, days: 90, excludeLogins: ['ETL_NOCHE'] }]);
    expect(toggle).toHaveAccessibleDescription('5 queries by 2 people in the last 90 days');
    await waitFor(() => expect(last(log.saved)).toMatchObject({ queryHistory: { wh: true } }));
  });

  it.each([
    [409, 'QUERY_HISTORY_DISABLED', 'An administrator switched query history off for all connections.'],
    [422, 'QUERY_HISTORY_NOT_SUPPORTED', 'Query history is not available for this type of connection yet.'],
    [500, undefined, 'Request failed'],
  ])('says why it could not be switched on (%i), stays off and lets the person go on', async (status, code, text) => {
    const { log } = await show({ answer: history(OFF) });
    server.use(http.put('*/api/connections/:id/query-history', () => fail(status, code)));

    fireEvent.click(await screen.findByRole('checkbox', { name: SWITCH }));

    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.getByRole('checkbox', { name: SWITCH })).not.toBeChecked();
    expect(log.saved.filter((body) => 'queryHistory' in body && Object.keys(body.queryHistory as object).length > 0)).toEqual([]);
    expect(next()).toBeEnabled();
  });

  it('is read only without connections:write, and says who can', async () => {
    const { saved } = await show({ answer: history({ ...OFF, excludeLogins: null }), permissions: ALL_PERMISSIONS.filter((p) => p !== 'connections:write') });

    const toggle = await screen.findByRole('checkbox', { name: SWITCH });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAccessibleDescription('It is off for this connection. Someone who may edit connections can switch it on.');
    expect(saved).toEqual([]);
  });

  it('can be switched on by the owner of the connection who may not add connections (#1383)', async () => {
    const { saved } = await show({ answer: history(OFF), canCreate: false });

    const toggle = await screen.findByRole('checkbox', { name: SWITCH });
    expect(screen.queryByRole('link', { name: 'New connection' })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    await waitFor(() => expect(saved).toHaveLength(1));
  });

  it('is off limits at level use, although the role may write connections (#1383)', async () => {
    await show({ answer: history({ ...OFF, excludeLogins: null }) });

    expect(await screen.findByRole('checkbox', { name: SWITCH })).toBeDisabled();
  });

  it('can still be left out of a model by a person without connections:write when it is on', async () => {
    const { log } = await show({ answer: history({ excludeLogins: null }), permissions: ALL_PERMISSIONS.filter((p) => p !== 'connections:write') });

    const toggle = await screen.findByRole('checkbox', { name: SWITCH });
    expect(toggle).toBeEnabled();
    fireEvent.click(toggle);
    await waitFor(() => expect(last(log.saved)).toMatchObject({ queryHistory: { wh: false } }));
  });

  it('says how far a login can look, and when nothing was run', async () => {
    await show({ answer: history({ windowDays: 7, summary: { queries: 0, people: 0, days: 7 } }) });

    expect(await screen.findByText('No queries in the last 7 days')).toBeInTheDocument();
    expect(screen.getByText('This login can look back 7 days only, not 90.')).toBeInTheDocument();
  });

  it('only tells the counts of a connection that is not ticked, without a switch', async () => {
    await show({ draft: { step: 'connections', connectionIds: [] } });

    expect(await screen.findByText('48,200 queries by 37 people in the last 90 days')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: SWITCH })).not.toBeInTheDocument();
  });

  it('shows the permission to ask for, never running it', async () => {
    await show({ answer: history({ access: 'needs_permission', windowDays: null, summary: null, grantSql: 'GRANT DATABASE ROLE SNOWFLAKE.GOVERNANCE_VIEWER TO ROLE LECTOR;' }) });

    expect(await screen.findByText('Query history needs one permission from your administrator.')).toBeInTheDocument();
    expect(screen.queryByText(/GOVERNANCE_VIEWER/)).not.toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Show what to ask for: Warehouse' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(button);
    expect(await screen.findByText(/GOVERNANCE_VIEWER/)).toBeInTheDocument();
    expect(screen.getByText(/Knecta never runs it/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide what to ask for: Warehouse' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('checkbox', { name: SWITCH })).not.toBeInTheDocument();
  });

  it('offers SQL files for a type that has no history', async () => {
    await show({ connections: [WAREHOUSE], answer: history({ supported: false, access: 'not_supported', enabled: false, summary: null }) });

    expect(await screen.findByText(/Query history is not available for this type yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add SQL files: Warehouse' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: SWITCH })).not.toBeInTheDocument();
  });

  it('with the system switch off says nothing of history and offers SQL files only', async () => {
    await show({ answer: history({ available: false, access: 'unknown', enabled: false, summary: null }) });

    expect(await screen.findByText('You can add SQL files your team uses. The agent learns from them.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add SQL files: Warehouse' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'About query history' })).not.toBeInTheDocument();
    expect(screen.queryByText(/query history/i)).not.toBeInTheDocument();
  });

  it('says that files keep no history', async () => {
    await show({ connections: [LAKE], draft: { step: 'connections', connectionIds: ['lake'] }, answer: history({ supported: false, access: 'not_supported', enabled: false, summary: null }) });

    expect(await screen.findByText('Files keep no query history. Nothing to set.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add SQL files: Lake' })).not.toBeInTheDocument();
  });

  it.each([
    ['the data source did not answer', () => ok(history({ access: 'unknown', windowDays: null, summary: null })), /The data source did not answer/],
    ['Knecta did not answer', () => HttpResponse.json({}, { status: 500 }), /Knecta could not check the query history/],
  ])('offers to check again when %s', async (_, first, text) => {
    let answered = 0;
    const { asked } = await show({ answer: () => (answered++ === 0 ? first() : ok(history())) });

    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(next()).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Check again: Warehouse' }));

    expect(await screen.findByRole('checkbox', { name: SWITCH })).toBeChecked();
    expect(asked).toEqual(['wh', 'wh']);
  });

  const NO_HISTORY = { supported: false, access: 'not_supported', enabled: false, summary: null } as const;
  it.each<[string, Served, RegExp]>([
    ['needs one permission', { answer: history({ access: 'needs_permission', windowDays: null, summary: null }) }, /needs one permission/],
    ['is not available for the type', { connections: [WAREHOUSE], answer: history(NO_HISTORY) }, /not available for this type yet/],
    ['is switched off for all', { answer: history({ available: false, access: 'unknown', enabled: false, summary: null }) }, /You can add SQL files your team uses/],
    ['files keep none', { connections: [LAKE], draft: { step: 'connections', connectionIds: ['lake'] }, answer: history(NO_HISTORY) }, /Files keep no query history/],
    ['could not be asked', { answer: () => HttpResponse.json({}, { status: 500 }) }, /Knecta could not check the query history/],
  ])('keeps Next enabled when the card says query history %s', async (_, served, text) => {
    await show(served);

    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(next()).toBeEnabled();
  });

  it('says nothing for an API without query history', async () => {
    const { asked } = await show({ answer: () => fail(404) });

    await waitFor(() => expect(asked).toEqual(['wh']));
    await waitFor(() => expect(screen.queryByText(/query history/i)).not.toBeInTheDocument());
    expect(next()).toBeEnabled();
  });

  it('lets the person go on while the question is not answered', async () => {
    const { asked } = await show({
      answer: async () => {
        await delay('infinite');
        return ok(history());
      },
    });

    await waitFor(() => expect(asked).toEqual(['wh']));
    fireEvent.click(next());
    await findStep('Tables');
  });
});

describe('adding SQL files on a card', () => {
  const OFF_FOR_ALL = history({ available: false, access: 'unknown', enabled: false, summary: null });
  const INPUT = 'SQL files to add: Warehouse';

  it('uploads them to the context of the draft, follows their reading and removes them there', async () => {
    const { log } = await show({ answer: OFF_FOR_ALL });
    server.use(http.get('*/api/semantic-models/drafts/:id/context/files/:fileId', ({ params }) => ok(fileRead(String(params.fileId), { fileName: 'ventas.sql' }))));
    await screen.findByRole('button', { name: 'Add SQL files: Warehouse' });

    pick(INPUT, new File(['select 1'], 'ventas.sql'));

    const added = await screen.findByRole('list', { name: 'SQL files added: Warehouse' });
    await waitFor(() => expect(added).toHaveTextContent('ventas.sql · Read'), { timeout: 5000 });
    expect(log.uploads).toEqual(['file-1']);
    fireEvent.click(within(added).getByRole('button', { name: 'Remove ventas.sql' }));
    await waitFor(() => expect(log.removedFiles).toEqual(['file-1']));
    expect(screen.queryByRole('list', { name: 'SQL files added: Warehouse' })).not.toBeInTheDocument();
  });

  it('refuses other types, empty files and a name that is there already', async () => {
    const { log } = await show({
      answer: OFF_FOR_ALL,
      draft: { ...AT, parts: [{ id: 'f-9', kind: 'file', title: 'compras.sql', text: '', fileName: 'compras.sql', readStatus: 'read' }] },
    });
    await screen.findByRole('button', { name: 'Add SQL files: Warehouse' });
    expect(screen.getByText('1 SQL file is in the context already.')).toBeInTheDocument();

    pick(INPUT, new File(['x'], 'notas.txt'), new File([''], 'vacio.sql'), new File(['select 2'], 'compras.sql'));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('notas.txt was not added: choose a .sql file.');
    expect(alert).toHaveTextContent('vacio.sql was not added: it is empty.');
    expect(alert).toHaveTextContent('compras.sql was not added: a file with this name is already there.');
    expect(log.uploads).toEqual([]);
    fireEvent.click(within(alert).getByRole('button'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps a file that did not arrive, with a way to send it again', async () => {
    const { log } = await show({ answer: OFF_FOR_ALL });
    let sent = 0;
    server.use(
      http.post('*/api/semantic-models/drafts/:id/context/files', () => {
        if (sent++ === 0) return HttpResponse.error();
        log.uploads.push('file-2');
        return ok({ fileId: 'file-2', jobId: 'job-2', progress: null }, 202);
      }),
    );
    await screen.findByRole('button', { name: 'Add SQL files: Warehouse' });

    pick(INPUT, new File(['select 3'], 'pagos.sql'));

    const added = await screen.findByRole('list', { name: 'SQL files added: Warehouse' });
    await waitFor(() => expect(added).toHaveTextContent('Not uploaded'), { timeout: 5000 });
    fireEvent.click(within(added).getByRole('button', { name: 'Upload pagos.sql again' }));
    await waitFor(() => expect(log.uploads).toEqual(['file-2']), { timeout: 5000 });
  });
});
