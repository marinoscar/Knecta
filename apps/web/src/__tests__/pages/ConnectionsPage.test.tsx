import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render as baseRender } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';
import { ConfirmProvider } from '../../ui';
import ConnectionsPage from '../../pages/ConnectionsPage';

// The page asks through useConfirm(), so it needs a ConfirmProvider above it.
const render = (ui: React.ReactElement, route?: string) => baseRender(<ConfirmProvider>{ui}</ConfirmProvider>, route ? { wrapperOptions: { route } } : undefined);

/** Permissions a test adds to the connection ones. */
let extraPermissions: string[] = [];

// Mock usePermissions to control permissions
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (perm: string) => {
      // Give all permissions by default
      return ['connections:read', 'connections:write', 'connections:delete', 'connections:test', ...extraPermissions].includes(perm);
    },
    isAdmin: true,
    permissions: new Set(['connections:read', 'connections:write', 'connections:delete', 'connections:test']),
    roles: new Set(['admin']),
    hasRole: () => true,
    hasAnyPermission: () => true,
    hasAllPermissions: () => true,
    hasAnyRole: () => true,
  }),
}));

// Mock ConnectionDialog component
vi.mock('../../components/connections/ConnectionDialog', () => ({
  ConnectionDialog: ({ open, onClose, connection }: { open: boolean; onClose: () => void; connection?: { name: string } | null }) =>
    open ? (
      <div data-testid="connection-dialog">
        {connection?.name}
        <button onClick={onClose}>Close Dialog</button>
      </div>
    ) : null,
}));

describe('ConnectionsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    extraPermissions = [];
  });

  describe('Page Layout', () => {
    it('renders the page title', async () => {
      render(<ConnectionsPage />);
      expect(screen.getByText('Database Connections')).toBeInTheDocument();
    });

    it('renders the page description', async () => {
      render(<ConnectionsPage />);
      expect(screen.getByText('Where is the data? The databases and file stores Knecta may read.')).toBeInTheDocument();
    });

    it('shows a loading skeleton initially', () => {
      render(<ConnectionsPage />);
      expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    });
  });

  describe('Connections Table', () => {
    it('renders connections table after loading', async () => {
      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test PostgreSQL')).toBeInTheDocument();
      });

      // Check table headers
      expect(screen.getByText('Name')).toBeInTheDocument();
      expect(screen.getByText('Type')).toBeInTheDocument();
      expect(screen.getByText('Status')).toBeInTheDocument();
      expect(screen.getByText('Last Tested')).toBeInTheDocument();
      expect(screen.getByText('Owner', { selector: 'th' })).toBeInTheDocument();
      expect(screen.getByText('Access', { selector: 'th' })).toBeInTheDocument();
      expect(screen.getByText('Actions')).toBeInTheDocument();
    });

    it('displays connection data correctly', async () => {
      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test PostgreSQL')).toBeInTheDocument();
      });

      // Check connection details
      expect(screen.getByText('Test database')).toBeInTheDocument();
      expect(screen.getByText('PostgreSQL')).toBeInTheDocument();
      expect(screen.getByText(/localhost:5432/)).toBeInTheDocument();
      expect(screen.getByText(/testdb/)).toBeInTheDocument();
      expect(screen.getByText('Not tested')).toBeInTheDocument();
    });

    it('shows database type chip with correct color', async () => {
      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('PostgreSQL')).toBeInTheDocument();
      });

      const chip = screen.getByText('PostgreSQL').closest('.MuiChip-root');
      expect(chip).toHaveClass('MuiChip-colorPrimary');
    });

    it('displays "Not tested" for connections that have not been tested', async () => {
      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('Not tested')).toBeInTheDocument();
      });
    });
  });

  describe('Empty State', () => {
    it('shows empty state when no connections exist', async () => {
      server.use(
        http.get('*/api/connections', () => {
          return HttpResponse.json({
            data: {
              items: [],
              total: 0,
              page: 1,
              pageSize: 20,
              totalPages: 0,
              canCreate: true,
            },
          });
        }),
      );

      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('No connections found')).toBeInTheDocument();
      });
      // The header's and the empty state's
      const links = screen.getAllByRole('link', { name: 'New connection' });
      expect(links).toHaveLength(2);
      links.forEach((link) => expect(link).toHaveAttribute('href', '/connections/new'));
    });

    it('shows filtered empty state message', async () => {
      server.use(
        http.get('*/api/connections', () => {
          return HttpResponse.json({
            data: {
              items: [],
              total: 0,
              page: 1,
              pageSize: 20,
              totalPages: 0,
            },
          });
        }),
      );

      render(<ConnectionsPage />);

      // Type in search box
      const searchBox = screen.getByPlaceholderText('Search by name or description');
      await userEvent.type(searchBox, 'nonexistent');

      await waitFor(() => {
        expect(screen.getByText('No connections found matching your filters')).toBeInTheDocument();
      });
    });
  });

  describe('Permissions', () => {
    it('shows New connection button for users with write permission', async () => {
      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByRole('link', { name: 'New connection' })).toHaveAttribute('href', '/connections/new');
      });
    });

    it('offers no New connection when the API says this person cannot create one (ACC.8, #1382)', async () => {
      server.use(http.get('*/api/connections', () => HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 20, totalPages: 0, canCreate: false } })));
      render(<ConnectionsPage />);
      expect(await screen.findByText(/An administrator can add one or share one with you\./)).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'New connection' })).not.toBeInTheDocument();
    });

    // Note: Testing permission-based rendering would require unmocking and re-mocking
    // usePermissions per test, which is complex in Vitest. This test verifies the button
    // exists when permissions are granted. Permission denial is tested in integration tests.
  });

  describe('Search and Filters', () => {
    it('renders search input', () => {
      render(<ConnectionsPage />);

      expect(screen.getByPlaceholderText('Search by name or description')).toBeInTheDocument();
    });

    it('renders database type filter', async () => {
      render(<ConnectionsPage />);

      // Wait for page to load
      await waitFor(() => {
        expect(screen.getByText('Test PostgreSQL')).toBeInTheDocument();
      });

      // Check for the Select component - it appears multiple times so use getAllByText
      const dbTypeElements = screen.getAllByText('Database Type');
      expect(dbTypeElements.length).toBeGreaterThan(0);
    });

    it('allows typing in search box', async () => {
      render(<ConnectionsPage />);

      const searchBox = screen.getByPlaceholderText('Search by name or description');
      await userEvent.type(searchBox, 'test query');

      expect(searchBox).toHaveValue('test query');
    });
  });

  describe('Actions', () => {
    it('shows test, edit, and delete action buttons', async () => {
      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test PostgreSQL')).toBeInTheDocument();
      });

      // Find the table row
      const row = screen.getByText('Test PostgreSQL').closest('tr');
      expect(row).toBeInTheDocument();

      // Check for action buttons (they have tooltips)
      const actionButtons = within(row!).getAllByRole('button');
      expect(actionButtons.length).toBeGreaterThan(0);
    });

    it('goes to the New connection page, with no dialog', async () => {
      render(
        <Routes>
          <Route path="/" element={<ConnectionsPage />} />
          <Route path="/connections/new" element={<p>The New connection page</p>} />
        </Routes>,
      );
      await screen.findByText('Test PostgreSQL');

      await userEvent.click(screen.getByRole('link', { name: 'New connection' }));

      expect(screen.getByText('The New connection page')).toBeInTheDocument();
      expect(screen.queryByTestId('connection-dialog')).not.toBeInTheDocument();
    });

    it('edits a connection in the dialog', async () => {
      render(<ConnectionsPage />);

      await userEvent.click(await screen.findByRole('button', { name: 'Edit connection Test PostgreSQL' }));

      expect(screen.getByTestId('connection-dialog')).toHaveTextContent('Test PostgreSQL');
    });
  });

  describe('Delete confirmation', () => {
    it('asks through the confirm dialog and deletes on confirm', async () => {
      let deleted = false;
      server.use(
        http.delete('*/api/connections/:id', () => {
          deleted = true;
          return new HttpResponse(null, { status: 204 });
        }),
      );
      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test PostgreSQL')).toBeInTheDocument();
      });

      await userEvent.click(screen.getByRole('button', { name: 'Delete connection Test PostgreSQL' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Delete this connection?')).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

      await waitFor(() => expect(deleted).toBe(true));
    });

    it('does not delete when cancelled', async () => {
      let deleted = false;
      server.use(
        http.delete('*/api/connections/:id', () => {
          deleted = true;
          return new HttpResponse(null, { status: 204 });
        }),
      );
      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test PostgreSQL')).toBeInTheDocument();
      });

      await userEvent.click(screen.getByRole('button', { name: 'Delete connection Test PostgreSQL' }));
      const dialog = await screen.findByRole('dialog');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(deleted).toBe(false);
    });
  });

  describe('Deleting a connection in use (#637)', () => {
    const refuseDelete = () =>
      server.use(
        http.delete('*/api/connections/:id', () =>
          HttpResponse.json(
            {
              statusCode: 409,
              code: 'CONNECTION_IN_USE',
              message: 'Connection is used by semantic models',
              details: {
                semanticModels: [
                  { id: 'sm-1', name: 'Retail sales' },
                  { id: 'sm-2', name: 'Finance' },
                ],
              },
            },
            { status: 409 },
          ),
        ),
      );

    const deleteAndGetDialog = async () => {
      render(<ConnectionsPage />);
      await userEvent.click(await screen.findByRole('button', { name: 'Delete connection Test PostgreSQL' }));
      await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
      return screen.findByRole('dialog', { name: 'Connection not deleted' });
    };

    it('names the semantic models with links to them', async () => {
      extraPermissions = ['semantic_models:read'];
      refuseDelete();

      const dialog = await deleteAndGetDialog();

      expect(dialog).toHaveAccessibleDescription(
        '2 semantic models use “Test PostgreSQL”. Delete them first, then delete the connection.',
      );
      expect(within(dialog).getByRole('link', { name: 'Retail sales' })).toHaveAttribute('href', '/semantic-models/sm-1');
      expect(within(dialog).getByRole('link', { name: 'Finance' })).toHaveAttribute('href', '/semantic-models/sm-2');
    });

    it('names them in plain text without semantic_models:read', async () => {
      refuseDelete();

      const dialog = await deleteAndGetDialog();

      expect(within(dialog).getByText('Retail sales')).toBeInTheDocument();
      expect(within(dialog).getByText('Finance')).toBeInTheDocument();
      expect(within(dialog).queryByRole('link')).not.toBeInTheDocument();
    });

    it('says a model is being generated when only a live run uses the connection', async () => {
      extraPermissions = ['semantic_models:read'];
      server.use(
        http.delete('*/api/connections/:id', () =>
          HttpResponse.json(
            { code: 'CONNECTION_IN_USE', message: 'In use', details: { semanticModels: [], activeRuns: 1 } },
            { status: 409 },
          ),
        ),
      );

      const dialog = await deleteAndGetDialog();

      expect(dialog).toHaveAccessibleDescription(
        'A semantic model is being generated on “Test PostgreSQL”. Wait for the run to end, or cancel it from the Runs tab of Semantic models, then delete the connection.',
      );
      expect(within(dialog).getByRole('link', { name: 'Open Semantic models' })).toHaveAttribute('href', '/semantic-models');
    });

    it('shows no error banner or message, and keeps the connection listed', async () => {
      refuseDelete();

      const dialog = await deleteAndGetDialog();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByText('Connection is used by semantic models')).not.toBeInTheDocument();
      expect(screen.getByText('Test PostgreSQL')).toBeInTheDocument();
    });

    it('still reports any other refusal as an error, without the dialog', async () => {
      server.use(
        http.delete('*/api/connections/:id', () =>
          HttpResponse.json({ code: 'CONFLICT', message: 'Delete refused' }, { status: 409 }),
        ),
      );
      render(<ConnectionsPage />);
      await userEvent.click(await screen.findByRole('button', { name: 'Delete connection Test PostgreSQL' }));
      await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));

      expect((await screen.findAllByText('Delete refused')).length).toBeGreaterThan(0);
      expect(screen.queryByText('Connection not deleted')).not.toBeInTheDocument();
    });
  });

  describe('Phone layout', () => {
    it('renders connections as cards (no table) below md', async () => {
      const restore = mockViewportWidth(390);
      try {
        render(<ConnectionsPage />);

        await waitFor(() => {
          expect(screen.getByText('Test PostgreSQL')).toBeInTheDocument();
        });

        expect(screen.queryByRole('table')).not.toBeInTheDocument();
        const list = screen.getByRole('list', { name: 'Connections' });
        expect(within(list).getByText('localhost:5432 · testdb')).toBeInTheDocument();
        expect(within(list).getByRole('button', { name: 'Test connection Test PostgreSQL' })).toBeInTheDocument();
      } finally {
        restore();
      }
    });
  });

  describe('Error Handling', () => {
    it('displays error message when fetch fails', async () => {
      server.use(
        http.get('*/api/connections', () => {
          return HttpResponse.json(
            { error: 'Internal server error' },
            { status: 500 }
          );
        }),
      );

      render(<ConnectionsPage />);

      await waitFor(
        () => {
          const errorAlert = screen.queryByRole('alert');
          expect(errorAlert).toBeInTheDocument();
        },
        { timeout: 3000 }
      );
    });
  });

  describe('Pagination', () => {
    it('renders pagination controls', async () => {
      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test PostgreSQL')).toBeInTheDocument();
      });

      // Check for pagination text
      expect(screen.getByText(/1–1 of 1/i)).toBeInTheDocument();
    });

    it('shows correct rows per page options', async () => {
      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test PostgreSQL')).toBeInTheDocument();
      });

      // The TablePagination component should render with rowsPerPageOptions
      const pagination = screen.getByRole('combobox', { name: /rows per page/i });
      expect(pagination).toBeInTheDocument();
    });
  });

  describe('Cloud Storage Type Chips', () => {
    it('shows Amazon S3 chip with warning color for an S3 connection', async () => {
      server.use(
        http.get('*/api/connections', () => {
          return HttpResponse.json({
            data: {
              items: [
                {
                  id: 'conn-s3-1',
                  name: 'Test S3 Bucket',
                  description: 'S3 data lake',
                  dbType: 's3',
                  host: 'us-east-1',
                  port: 443,
                  databaseName: null,
                  username: 'AKIAIOSFODNN7EXAMPLE',
                  hasCredential: true,
                  useSsl: true,
                  options: { region: 'us-east-1', bucket: 'my-bucket', pathPrefix: '', endpointUrl: '' },
                  lastTestedAt: null,
                  lastTestResult: null,
                  lastTestMessage: null,
                  createdAt: '2024-01-01T00:00:00.000Z',
                  updatedAt: '2024-01-01T00:00:00.000Z',
                },
              ],
              total: 1,
              page: 1,
              pageSize: 20,
              totalPages: 1,
            },
          });
        }),
      );

      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('Amazon S3')).toBeInTheDocument();
      });

      const chip = screen.getByText('Amazon S3').closest('.MuiChip-root');
      expect(chip).toHaveClass('MuiChip-colorWarning');
    });

    it('shows Azure Blob chip with info color for an Azure Blob connection', async () => {
      server.use(
        http.get('*/api/connections', () => {
          return HttpResponse.json({
            data: {
              items: [
                {
                  id: 'conn-az-1',
                  name: 'Test Azure Blob',
                  description: 'Azure storage account',
                  dbType: 'azure_blob',
                  host: 'myaccount.blob.core.windows.net',
                  port: 443,
                  databaseName: null,
                  username: 'myaccount',
                  hasCredential: true,
                  useSsl: true,
                  options: { containerName: 'mycontainer', pathPrefix: '', authMethod: 'key' },
                  lastTestedAt: null,
                  lastTestResult: null,
                  lastTestMessage: null,
                  createdAt: '2024-01-01T00:00:00.000Z',
                  updatedAt: '2024-01-01T00:00:00.000Z',
                },
              ],
              total: 1,
              page: 1,
              pageSize: 20,
              totalPages: 1,
            },
          });
        }),
      );

      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('Azure Blob')).toBeInTheDocument();
      });

      const chip = screen.getByText('Azure Blob').closest('.MuiChip-root');
      expect(chip).toHaveClass('MuiChip-colorInfo');
    });
  });

  describe('Snowflake Connection', () => {
    it('shows Snowflake chip with info color for a Snowflake connection', async () => {
      server.use(
        http.get('*/api/connections', () => {
          return HttpResponse.json({
            data: {
              items: [
                {
                  id: 'conn-sf-1',
                  name: 'Test Snowflake',
                  description: 'Snowflake warehouse',
                  dbType: 'snowflake',
                  host: 'xy12345.us-east-1.snowflakecomputing.com',
                  port: 443,
                  databaseName: 'ANALYTICS',
                  username: 'svcuser',
                  hasCredential: true,
                  useSsl: true,
                  options: { account: 'xy12345.us-east-1', warehouse: 'COMPUTE_WH', role: 'ANALYST', schema: 'PUBLIC' },
                  lastTestedAt: null,
                  lastTestResult: null,
                  lastTestMessage: null,
                  createdAt: '2024-01-01T00:00:00.000Z',
                  updatedAt: '2024-01-01T00:00:00.000Z',
                },
              ],
              total: 1,
              page: 1,
              pageSize: 20,
              totalPages: 1,
            },
          });
        }),
      );

      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('Snowflake')).toBeInTheDocument();
      });

      const chip = screen.getByText('Snowflake').closest('.MuiChip-root');
      expect(chip).toHaveClass('MuiChip-colorInfo');
    });
  });

  describe('Connection Status', () => {
    it('displays "Connected" status for successful test', async () => {
      server.use(
        http.get('*/api/connections', () => {
          return HttpResponse.json({
            data: {
              items: [
                {
                  id: 'conn-1',
                  name: 'Test PostgreSQL',
                  description: 'Test database',
                  dbType: 'postgresql',
                  host: 'localhost',
                  port: 5432,
                  databaseName: 'testdb',
                  username: 'testuser',
                  hasCredential: true,
                  useSsl: false,
                  options: null,
                  lastTestedAt: '2024-01-01T12:00:00.000Z',
                  lastTestResult: true,
                  lastTestMessage: 'Connection successful',
                  createdAt: '2024-01-01T00:00:00.000Z',
                  updatedAt: '2024-01-01T00:00:00.000Z',
                },
              ],
              total: 1,
              page: 1,
              pageSize: 20,
              totalPages: 1,
            },
          });
        }),
      );

      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('Connected')).toBeInTheDocument();
      });
    });

    it('displays "Failed" status for failed test', async () => {
      server.use(
        http.get('*/api/connections', () => {
          return HttpResponse.json({
            data: {
              items: [
                {
                  id: 'conn-1',
                  name: 'Test PostgreSQL',
                  description: 'Test database',
                  dbType: 'postgresql',
                  host: 'localhost',
                  port: 5432,
                  databaseName: 'testdb',
                  username: 'testuser',
                  hasCredential: true,
                  useSsl: false,
                  options: null,
                  lastTestedAt: '2024-01-01T12:00:00.000Z',
                  lastTestResult: false,
                  lastTestMessage: 'Connection failed: timeout',
                  createdAt: '2024-01-01T00:00:00.000Z',
                  updatedAt: '2024-01-01T00:00:00.000Z',
                },
              ],
              total: 1,
              page: 1,
              pageSize: 20,
              totalPages: 1,
            },
          });
        }),
      );

      render(<ConnectionsPage />);

      await waitFor(() => {
        expect(screen.getByText('Failed')).toBeInTheDocument();
      });
    });
  });

  describe('A linked connection (#648)', () => {
    const row = (id: string, name: string) => ({
      id, name, description: null, dbType: 'postgresql', host: 'localhost', port: 5432, databaseName: 'db', username: 'u', hasCredential: true, useSsl: false,
      options: null, lastTestedAt: null, lastTestResult: null, lastTestMessage: null, createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z',
    });
    let reads: string[];
    beforeEach(() => {
      reads = [];
      const items = [row('c-1', 'Sales warehouse'), row('c-2', 'Support warehouse')];
      server.use(
        http.get(`*/api/connections`, () => HttpResponse.json({ data: { items, total: 30, page: 1, pageSize: 20, totalPages: 2 } })),
        http.get(`*/api/connections/:id`, ({ params }) => {
          reads.push(String(params.id));
          return HttpResponse.json({ data: row(String(params.id), 'Billing lake') });
        }),
      );
    });
    const names = () => screen.getAllByText(/^(Billing lake|Sales warehouse|Support warehouse)$/).map((e) => e.textContent);

    it('comes first, also from another page of the list', async () => {
      render(<ConnectionsPage />, '/connections?connection=c-29');
      expect(await screen.findByText('Billing lake')).toBeInTheDocument();
      expect(names()).toEqual(['Billing lake', 'Sales warehouse', 'Support warehouse']);
    });

    it('is not read without the address', async () => {
      render(<ConnectionsPage />, '/connections');
      await screen.findByText('Sales warehouse');
      expect(names()).toEqual(['Sales warehouse', 'Support warehouse']);
      expect(reads).toEqual([]);
    });
  });
});
