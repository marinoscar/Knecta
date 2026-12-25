import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { AuthContext } from '../../contexts/AuthContext';
import { createContextDraft } from '../../components/semantic-models/context/contextDraft';
import { tableKey } from '../../components/semantic-models/wizard/useTableSelection';
import { clearWizardDraft, FROM_WIZARD, readWizardDraft, writeWizardDraft } from '../../components/semantic-models/wizard/wizardDraft';
import NewConnectionPage from '../../pages/NewConnectionPage';
import { server } from '../mocks/server';
import { mockAdminUser } from '../utils/test-utils';

const ALL = ['connections:read', 'connections:write', 'connections:test'];

/** The page at its address, with stubs that show where the person was taken. */
function open({ fromWizard = false, permissions = ALL }: { fromWizard?: boolean; permissions?: string[] } = {}) {
  function Elsewhere() {
    const { pathname, search, state } = useLocation();
    return <p data-testid="elsewhere">{JSON.stringify({ at: pathname + search, state })}</p>;
  }
  const router = createMemoryRouter(
    [
      { path: '/connections/new', element: <NewConnectionPage /> },
      { path: '*', element: <Elsewhere /> },
    ],
    { initialEntries: ['/before', { pathname: '/connections/new', state: fromWizard ? FROM_WIZARD : null }] },
  );
  render(
    <AuthContext.Provider value={{ user: { ...mockAdminUser, permissions } } as never}>
      <RouterProvider router={router} />
    </AuthContext.Provider>,
  );
  return router;
}
const landed = async () => JSON.parse((await screen.findByTestId('elsewhere')).textContent ?? '');

function keepSelection(tables: [connectionId: string, database: string, table: string][]) {
  const selection = new Map(tables.map(([connectionId, database, table]) => {
    const t = { connectionId, database, schema: 'public', table };
    return [tableKey(t), t] as const;
  }));
  const draft = { selection, place: { screen: 'sources' as const }, step: 0, name: 'Ventas y clientes', description: 'Pedidos', context: createContextDraft() };
  writeWizardDraft(draft);
  return draft;
}

const user = userEvent.setup({ delay: null });
const field = (name: RegExp) => screen.getByLabelText(name);
async function fill() {
  await user.type(field(/connection name/i), 'Ventas Monterrey');
  await user.type(field(/^host/i), 'db.ventas.example.com');
}
async function chooseType(name: string) {
  await user.click(screen.getAllByRole('combobox')[0]);
  await user.click(await screen.findByRole('option', { name }));
}
const answerTest = (body: object, status = 200) => server.use(http.post('*/api/connections/test', () => HttpResponse.json(body, { status })));

describe('NewConnectionPage', () => {
  let created: Record<string, unknown>[];
  beforeEach(() => {
    created = [];
    server.use(
      http.post('*/api/connections', async ({ request }) => {
        created.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ data: { id: 'conn-new' } }, { status: 201 });
      }),
    );
  });
  afterEach(clearWizardDraft);

  describe('opened directly', () => {
    it('is a page, not a dialog, that leads back to the connections', async () => {
      keepSelection([['c-1', 'ventas', 'orders']]);
      open();

      expect(screen.getByRole('heading', { level: 1, name: 'New connection' })).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: /Connections/ })).toHaveAttribute('href', '/connections');
      expect(screen.queryByText(/Your selection is kept/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(await landed()).toEqual({ at: '/connections', state: null });
    });

    it('saves, then shows the connection on the Connections page', async () => {
      const router = open();
      await fill();
      await user.type(field(/^password/i), 'sample-secret');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(await landed()).toEqual({ at: '/connections?connection=conn-new', state: null });
      expect(created).toEqual([
        expect.objectContaining({ name: 'Ventas Monterrey', dbType: 'postgresql', host: 'db.ventas.example.com', port: 5432, password: 'sample-secret' }),
      ]);
      // The browser's Back leaves the saved form behind
      await router.navigate(-1);
      expect(router.state.location.pathname).toBe('/before');
    });

    it('starts empty, with a password the browser does not fill in', () => {
      open();
      expect(field(/connection name/i)).toHaveValue('');
      expect(field(/^password/i)).toHaveValue('');
      expect(field(/^password/i)).toHaveAttribute('autocomplete', 'new-password');
      expect(field(/^port/i)).toHaveValue(5432);
    });

    it.each([
      ['MySQL', 3306],
      ['SQL Server', 1433],
      ['Databricks', 443],
    ])('gives %s its own port', async (type, port) => {
      open();
      await chooseType(type);
      expect(field(/^port/i)).toHaveValue(port);
    });

    it('shows the fields of the type', async () => {
      open();
      await chooseType('Snowflake');
      expect(field(/account identifier/i)).toBeInTheDocument();
      expect(field(/^warehouse/i)).toBeInTheDocument();
      expect(screen.queryByLabelText(/^host/i)).not.toBeInTheDocument();
      await chooseType('Amazon S3');
      expect(field(/^region/i)).toBeInTheDocument();
      expect(screen.queryByLabelText(/^port/i)).not.toBeInTheDocument();
    });

    it('says what is missing and stays', async () => {
      open();
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(screen.getByRole('alert')).toHaveTextContent('Name is required');
      expect(created).toEqual([]);
    });

    it('shows a refused save and keeps what was typed', async () => {
      server.use(http.post('*/api/connections', () => HttpResponse.json({ message: 'The name is taken' }, { status: 409 })));
      open();
      await fill();
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByText('The name is taken')).toBeInTheDocument();
      expect(field(/^host/i)).toHaveValue('db.ventas.example.com');
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });
  });

  describe('from the New semantic model wizard', () => {
    it('leads back to the wizard and says that the selection is kept', async () => {
      const draft = keepSelection([
        ['c-1', 'ventas', 'orders'],
        ['c-1', 'ventas', 'customers'],
        ['c-1', 'inventario', 'stock'],
      ]);
      open({ fromWizard: true });

      expect(screen.getByRole('link', { name: /Back to New semantic model/ })).toHaveAttribute('href', '/semantic-models/new');
      expect(screen.getByRole('status')).toHaveTextContent('Your selection is kept while you are here: 3 tables from 2 sources.');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(await landed()).toEqual({ at: '/semantic-models/new', state: null });
      expect(readWizardDraft()).toBe(draft);
    });

    it('counts one table from one source in the singular', () => {
      keepSelection([['c-1', 'ventas', 'orders']]);
      open({ fromWizard: true });
      expect(screen.getByRole('status')).toHaveTextContent('here: 1 table from 1 source.');
    });

    it('has no selection line without a table, or without a draft', () => {
      keepSelection([]);
      open({ fromWizard: true });
      expect(screen.queryByText(/Your selection is kept/)).not.toBeInTheDocument();
    });

    const save = async () => {
      await user.click(screen.getByRole('button', { name: 'Save and choose tables' }));
      return landed();
    };
    const test = () => user.click(screen.getByRole('button', { name: 'Test connection' }));

    it('returns with the connection after a test that passed, the draft intact', async () => {
      const draft = keepSelection([['c-1', 'ventas', 'orders']]);
      answerTest({ data: { success: true, message: 'Connection successful', latencyMs: 42 } });
      open({ fromWizard: true });
      await fill();
      await test();
      expect(await screen.findByText('Connection successful (42ms)')).toBeInTheDocument();
      expect(created).toEqual([]);

      expect(await save()).toEqual({ at: '/semantic-models/new', state: { addedConnection: 'conn-new', test: 'passed' } });
      expect(readWizardDraft()).toBe(draft);
    });

    it('says that the test failed', async () => {
      answerTest({ data: { success: false, message: 'Login refused', latencyMs: 0 } });
      open({ fromWizard: true });
      await fill();
      await test();
      expect(await screen.findByText('Login refused')).toBeInTheDocument();
      expect((await save()).state).toEqual({ addedConnection: 'conn-new', test: 'failed' });
    });

    it('does not take a test of other values, or one that did not run, for a test', async () => {
      answerTest({ data: { success: true, message: 'Connection successful', latencyMs: 42 } });
      open({ fromWizard: true });
      await fill();
      await test();
      await screen.findByText('Connection successful (42ms)');
      await user.type(field(/^username/i), 'maria.lopez');
      expect((await save()).state.test).toBe('not_run');
    });

    it('counts a test the API refused as not run', async () => {
      answerTest({ message: 'Service unavailable' }, 503);
      open({ fromWizard: true });
      await fill();
      await test();
      expect(await screen.findByText('Service unavailable')).toBeInTheDocument();
      expect((await save()).state.test).toBe('not_run');
    });
  });

  it('refuses a person without connections:write', () => {
    open({ permissions: ['connections:read', 'connections:test'] });
    expect(screen.getByRole('alert')).toHaveTextContent('You do not have permission to add connections.');
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
  });

  it('has no test for a person without connections:test, who can still save', async () => {
    open({ fromWizard: true, permissions: ['connections:read', 'connections:write'] });
    expect(screen.queryByRole('button', { name: 'Test connection' })).not.toBeInTheDocument();
    await fill();
    await user.click(screen.getByRole('button', { name: 'Save and choose tables' }));
    await waitFor(async () => expect((await landed()).state).toEqual({ addedConnection: 'conn-new', test: 'not_run' }));
  });
});
