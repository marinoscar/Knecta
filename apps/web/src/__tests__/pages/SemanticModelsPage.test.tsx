import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Link } from 'react-router-dom';
import { server } from '../mocks/server';
import { render as baseRender } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';
import { ConfirmProvider } from '../../ui';
import SemanticModelsPage from '../../pages/SemanticModelsPage';
import { STOPPED_DELETION_POLL_MS } from '../../components/ontologies/deletion/deletionText';
import { POLL_MS } from '../../hooks/usePolling';
import { modelDeletion, stoppedModelDeletion } from '../helpers/modelDeletion';
import { liveRun } from '../../components/semantic-models/runs/__tests__/fixtures';

// The page asks through useConfirm(), so it needs a ConfirmProvider above it.
const render = (ui: React.ReactElement) => baseRender(<ConfirmProvider>{ui}</ConfirmProvider>);

// Mock useNavigate
const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

// Mock usePermissions to control permissions. `connections:read` is on in the tests that name connections.
const access = vi.hoisted(() => ({ connections: false, ontologies: false, write: false }));
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (perm: string) => {
      // Give all permissions by default
      if (perm === 'connections:read') return access.connections;
      if (perm === 'ontologies:read') return access.ontologies;
      if (perm === 'semantic_models:write') return access.write;
      return ['semantic_models:read', 'semantic_models:generate', 'semantic_models:delete'].includes(perm);
    },
    isAdmin: true,
    permissions: new Set(['semantic_models:read', 'semantic_models:generate', 'semantic_models:delete']),
    roles: new Set(['admin']),
    hasRole: () => true,
    hasAnyPermission: () => true,
    hasAllPermissions: () => true,
    hasAnyRole: () => true,
  }),
}));

describe('SemanticModelsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Default mock handler for semantic models
    server.use(
      http.get('*/api/semantic-models', () => {
        return HttpResponse.json({
          data: {
            items: [
              {
                id: 'model-1',
                name: 'Test Model',
                description: 'Test description',
                connectionId: 'conn-1',
                databaseName: 'testdb',
                status: 'ready',
                model: { tables: [], metrics: [] },
                modelVersion: 1,
                tableCount: 5,
                fieldCount: 20,
                relationshipCount: 3,
                metricCount: 10,
                createdByUserId: 'user-1',
                createdAt: '2024-01-01T00:00:00Z',
                updatedAt: '2024-01-15T10:30:00Z',
                connection: { name: 'Test Connection', dbType: 'postgresql' },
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
  });

  describe('Page Layout', () => {
    it('renders the page title', async () => {
      render(<SemanticModelsPage />);
      expect(screen.getByText('Semantic Models')).toBeInTheDocument();
    });

    it('renders the page description', async () => {
      render(<SemanticModelsPage />);
      expect(screen.getByText('Generate and manage semantic models for natural language queries')).toBeInTheDocument();
    });

    it('shows a loading skeleton initially', () => {
      render(<SemanticModelsPage />);
      expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    });
  });

  describe('From a file (#958)', () => {
    afterEach(() => {
      access.connections = false;
      access.write = false;
    });

    it.each([
      ['semantic_models:write', { connections: true, write: false }],
      ['connections:read', { connections: false, write: true }],
    ])('is hidden without %s', async (_, permissions) => {
      Object.assign(access, permissions);
      render(<SemanticModelsPage />);
      await screen.findByText('Test Model');
      expect(screen.queryByRole('button', { name: 'From a file' })).not.toBeInTheDocument();
    });

    it('opens the dialog, and goes to the model it created', async () => {
      Object.assign(access, { connections: true, write: true });
      const answer = {
        dryRun: true, valid: true, problems: [], warnings: [], fixedIssues: [], counts: { dataset: 1, field: 0, relationship: 0, metric: 0 },
        sources: { status: 'checked', checked: 1, missing: [], unchecked: [] }, modelSources: [], sourceMapping: [], databasesChanged: [], specVersion: '0.1.1', lossy: [], suggestedName: 'Ventas', semanticModel: null,
      };
      server.use(
        http.get('*/api/catalog/connections', () => HttpResponse.json({ data: [] })),
        http.post('*/api/semantic-models/import', async ({ request }) => {
          const { dryRun } = (await request.json()) as { dryRun: boolean };
          return HttpResponse.json({ data: dryRun ? answer : { ...answer, dryRun: false, semanticModel: { id: 'm-9', name: 'Ventas', modelVersion: 1 } } });
        }),
      );
      const user = userEvent.setup();
      render(<SemanticModelsPage />);
      await user.click(screen.getByRole('button', { name: 'From a file' }));
      // #1266: the kind of file comes first, an Excel workbook unless the person says otherwise
      await user.click(within(screen.getByRole('dialog', { name: 'New semantic model from a file' })).getByRole('button', { name: 'YAML or JSON' }));
      const dialog = await screen.findByRole('dialog', { name: 'New semantic model from a file' });
      await user.click(await within(dialog).findByRole('button', { name: 'Paste text' }));
      fireEvent.change(within(dialog).getByRole('textbox', { name: 'Ossie document text' }), { target: { value: 'semantic_model: [{ name: Ventas }]' } });
      await user.click(within(dialog).getByRole('button', { name: 'Dry run' }));
      await within(dialog).findByTestId('new-model-preview');
      await user.click(within(dialog).getByRole('button', { name: 'Create model' }));
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/m-9'));
    });

    it('is in the empty state too, and in the More menu on a phone', async () => {
      Object.assign(access, { connections: true, write: true });
      server.use(http.get('*/api/semantic-models', () => HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 20, totalPages: 0 } })));
      const restore = mockViewportWidth(390);
      const user = userEvent.setup();
      render(<SemanticModelsPage />);
      // The header keeps its main action in sight; the other one is in its menu
      expect(await screen.findByText('No semantic models found')).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'From a file' })).toHaveLength(1);
      await user.click(screen.getByRole('button', { name: 'More' }));
      expect(screen.getByRole('menuitem', { name: 'From a file' })).toBeInTheDocument();
      restore();
    });
  });

  describe('Connections of a model', () => {
    const ventas = { key: 'ventas', connectionId: 'c-1', connectionName: 'Ventas Warehouse', dbType: 'snowflake', databaseName: 'ANALYTICS' };
    const ops = { key: 'ops', connectionId: 'c-2', connectionName: 'Operaciones', dbType: 'postgresql', databaseName: 'erp' };
    const finanzas = { key: 'fin', connectionId: 'c-3', connectionName: 'Finanzas', dbType: 'sqlserver', databaseName: 'gl' };
    const lake = { key: 'lake', connectionId: 'c-4', connectionName: 'Archivo', dbType: 's3', databaseName: null };

    const serve = (sources: unknown[] | undefined, over: object = {}) =>
      server.use(
        http.get('*/api/semantic-models', () =>
          HttpResponse.json({
            data: {
              items: [
                {
                  id: 'model-1', name: 'Ventas y operaciones', description: null, connectionId: 'c-1', databaseName: 'ANALYTICS', status: 'ready', model: null, modelVersion: 1,
                  tableCount: 11, fieldCount: 60, relationshipCount: 9, metricCount: 4, createdByUserId: 'user-1', createdAt: '2024-01-01T00:00:00Z', updatedAt: '2024-01-15T10:30:00Z',
                  connection: { name: 'Ventas Warehouse', dbType: 'snowflake' }, sources, ...over,
                },
              ],
              total: 1, page: 1, pageSize: 20, totalPages: 1,
            },
          }),
        ),
      );
    /** The text of a column's cell in the only row. */
    const cell = async (header: string) => {
      await screen.findByText('Ventas y operaciones');
      const index = screen.getAllByRole('columnheader').findIndex((h) => h.textContent === header);
      return screen.getAllByRole('cell')[index];
    };

    it.each([['with its source', [ventas]], ['from an API without sources', undefined]])('shows one connection and its database as before, %s', async (_, sources) => {
      serve(sources);
      render(<SemanticModelsPage />);
      expect(await cell('Connection')).toHaveTextContent(/^Ventas Warehouse$/);
      expect(await cell('Database')).toHaveTextContent(/^ANALYTICS$/);
    });

    it('shows a dash when the one connection was deleted', async () => {
      serve([], { connection: null, databaseName: '' });
      render(<SemanticModelsPage />);
      expect(await cell('Connection')).toHaveTextContent(/^-$/);
      expect(await cell('Database')).toHaveTextContent(/^-$/);
    });

    it('names both connections of a model over two', async () => {
      serve([ventas, ops]);
      render(<SemanticModelsPage />);
      expect(await cell('Connection')).toHaveTextContent(/^Ventas Warehouse, Operaciones$/);
      expect(await cell('Database')).toHaveTextContent(/^ANALYTICS, erp$/);
    });

    it('shortens a long list, with every name in the tooltip and for assistive technology', async () => {
      serve([ventas, ops, finanzas, lake]);
      const user = userEvent.setup();
      render(<SemanticModelsPage />);
      const connections = await cell('Connection');
      const more = within(connections).getByText('+2 more');
      expect(more.closest('[aria-hidden]')).not.toBeNull();
      expect(within(connections).getByText('Ventas Warehouse, Operaciones')).toHaveAttribute('aria-hidden');
      expect(within(connections).getByText('Ventas Warehouse, Operaciones, Finanzas, Archivo').closest('[aria-hidden]')).toBeNull();
      expect(within(await cell('Database')).getByText('ANALYTICS, erp, gl, All databases')).toBeInTheDocument();
      await user.hover(more);
      expect(await screen.findByRole('tooltip')).toHaveTextContent('Ventas Warehouse, Operaciones, Finanzas, Archivo');
    });

    it('tells two databases of one connection apart', async () => {
      serve([ventas, { ...ventas, key: 'ventas_2', databaseName: 'RAW' }]);
      render(<SemanticModelsPage />);
      expect(await cell('Connection')).toHaveTextContent(/^Ventas Warehouse · ANALYTICS, Ventas Warehouse · RAW$/);
    });

    it('names the connections on the phone card', async () => {
      const restore = mockViewportWidth(390);
      try {
        serve([ventas, ops]);
        render(<SemanticModelsPage />);
        expect(await screen.findByText('Ventas Warehouse, Operaciones')).toBeInTheDocument();
        expect(screen.queryByText(/ANALYTICS/)).not.toBeInTheDocument();
        expect(screen.queryByRole('table')).not.toBeInTheDocument();
      } finally {
        restore();
      }
    });
  });

  describe('Semantic Models Table', () => {
    it('renders table after loading', async () => {
      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Model')).toBeInTheDocument();
      });

      // Check table headers - use getAllByText for Status and getByRole for table
      const table = screen.getByRole('table');
      expect(within(table).getByText('Name')).toBeInTheDocument();
      expect(within(table).getByText('Connection')).toBeInTheDocument();
      expect(within(table).getByText('Database')).toBeInTheDocument();
      expect(within(table).getByText('Status')).toBeInTheDocument();
      expect(within(table).getByText('Tables')).toBeInTheDocument();
      expect(within(table).getByText('Fields')).toBeInTheDocument();
      expect(within(table).getByText('Updated')).toBeInTheDocument();
      expect(within(table).getByText('Actions')).toBeInTheDocument();
    });

    it('displays model data correctly', async () => {
      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Model')).toBeInTheDocument();
      });

      // Check model details
      expect(screen.getByText('Test description')).toBeInTheDocument();
      expect(screen.getByText('Test Connection')).toBeInTheDocument();
      expect(screen.getByText('testdb')).toBeInTheDocument();
      expect(screen.getByText('Ready')).toBeInTheDocument();

      // Find the table and verify counts within it
      const table = screen.getByRole('table');
      const tableBody = within(table).getAllByRole('rowgroup')[1]; // Second rowgroup is tbody
      expect(within(tableBody).getByText('5')).toBeInTheDocument(); // tableCount
      expect(within(tableBody).getAllByText('20')[0]).toBeInTheDocument(); // fieldCount (first occurrence)
    });

    it('shows status chip with correct color for ready status', async () => {
      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Ready')).toBeInTheDocument();
      });

      const chip = screen.getByText('Ready').closest('.MuiChip-root');
      expect(chip).toHaveClass('MuiChip-colorSuccess');
    });

    it('shows status chip with correct color for draft status', async () => {
      server.use(
        http.get('*/api/semantic-models', () => {
          return HttpResponse.json({
            data: {
              items: [
                {
                  id: 'model-1',
                  name: 'Draft Model',
                  description: null,
                  connectionId: 'conn-1',
                  databaseName: 'testdb',
                  status: 'draft',
                  model: null,
                  modelVersion: 1,
                  tableCount: 0,
                  fieldCount: 0,
                  relationshipCount: 0,
                  metricCount: 0,
                  createdByUserId: 'user-1',
                  createdAt: '2024-01-01T00:00:00Z',
                  updatedAt: '2024-01-01T00:00:00Z',
                  connection: { name: 'Test Connection', dbType: 'postgresql' },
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

      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Draft')).toBeInTheDocument();
      });

      const chip = screen.getByText('Draft').closest('.MuiChip-root');
      expect(chip).toHaveClass('MuiChip-colorDefault');
    });

    it('shows status chip with correct color for generating status', async () => {
      server.use(
        http.get('*/api/semantic-models', () => {
          return HttpResponse.json({
            data: {
              items: [
                {
                  id: 'model-1',
                  name: 'Generating Model',
                  description: null,
                  connectionId: 'conn-1',
                  databaseName: 'testdb',
                  status: 'generating',
                  model: null,
                  modelVersion: 1,
                  tableCount: 0,
                  fieldCount: 0,
                  relationshipCount: 0,
                  metricCount: 0,
                  createdByUserId: 'user-1',
                  createdAt: '2024-01-01T00:00:00Z',
                  updatedAt: '2024-01-01T00:00:00Z',
                  connection: { name: 'Test Connection', dbType: 'postgresql' },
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

      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Generating')).toBeInTheDocument();
      });

      // The shared StatusChip shows work under way as info (live), with an icon.
      const chip = screen.getByText('Generating').closest('.MuiChip-root');
      expect(chip).toHaveClass('MuiChip-colorInfo');
    });

    it('shows status chip with correct color for failed status', async () => {
      server.use(
        http.get('*/api/semantic-models', () => {
          return HttpResponse.json({
            data: {
              items: [
                {
                  id: 'model-1',
                  name: 'Failed Model',
                  description: null,
                  connectionId: 'conn-1',
                  databaseName: 'testdb',
                  status: 'failed',
                  model: null,
                  modelVersion: 1,
                  tableCount: 0,
                  fieldCount: 0,
                  relationshipCount: 0,
                  metricCount: 0,
                  createdByUserId: 'user-1',
                  createdAt: '2024-01-01T00:00:00Z',
                  updatedAt: '2024-01-01T00:00:00Z',
                  connection: { name: 'Test Connection', dbType: 'postgresql' },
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

      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Failed')).toBeInTheDocument();
      });

      const chip = screen.getByText('Failed').closest('.MuiChip-root');
      expect(chip).toHaveClass('MuiChip-colorError');
    });
  });

  describe('Empty State', () => {
    it('shows empty state when no models exist', async () => {
      server.use(
        http.get('*/api/semantic-models', () => {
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

      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('No semantic models found')).toBeInTheDocument();
      });
    });

    it('shows filtered empty state message', async () => {
      server.use(
        http.get('*/api/semantic-models', () => {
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

      render(<SemanticModelsPage />);

      // Type in search box
      const searchBox = screen.getByPlaceholderText('Search by name or description');
      await userEvent.type(searchBox, 'nonexistent');

      await waitFor(() => {
        expect(screen.getByText('No semantic models found matching your filters')).toBeInTheDocument();
      });
    });
  });

  describe('Permissions', () => {
    it('shows New semantic model button for users with generate permission', async () => {
      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'New semantic model' })).toBeInTheDocument();
      });
    });

    // Note: Testing permission denial would require re-mocking usePermissions per test,
    // which is complex in Vitest. Permission denial is tested in integration tests.
    // This test verifies the button exists when permissions are granted.
  });

  describe('Search and Filters', () => {
    it('renders search input', () => {
      render(<SemanticModelsPage />);

      expect(screen.getByPlaceholderText('Search by name or description')).toBeInTheDocument();
    });

    it('renders status filter dropdown', async () => {
      render(<SemanticModelsPage />);

      // Wait for page to load
      await waitFor(() => {
        expect(screen.getByText('Test Model')).toBeInTheDocument();
      });

      // Check for the Select component - find it by role combobox
      const comboboxes = screen.getAllByRole('combobox');
      const statusSelect = comboboxes.find(cb =>
        cb.closest('.MuiFormControl-root')?.querySelector('[class*="MuiInputLabel"]')?.textContent === 'Status'
      );
      expect(statusSelect).toBeTruthy();
    });

    it('allows typing in search box', async () => {
      render(<SemanticModelsPage />);

      const searchBox = screen.getByPlaceholderText('Search by name or description');
      await userEvent.type(searchBox, 'test query');

      expect(searchBox).toHaveValue('test query');
    });

    it('allows selecting status filter', async () => {
      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Model')).toBeInTheDocument();
      });

      // Find the status select by its role (it's a combobox)
      const statusSelects = screen.getAllByRole('combobox');
      const statusSelect = statusSelects.find(select =>
        select.closest('.MuiFormControl-root')?.querySelector('[class*="MuiInputLabel"]')?.textContent === 'Status'
      );
      expect(statusSelect).toBeTruthy();

      await userEvent.click(statusSelect!);

      // Check for status options in dropdown
      await waitFor(() => {
        expect(screen.getByRole('option', { name: 'Draft' })).toBeInTheDocument();
        expect(screen.getByRole('option', { name: 'Generating' })).toBeInTheDocument();
        expect(screen.getByRole('option', { name: 'Ready' })).toBeInTheDocument();
        expect(screen.getByRole('option', { name: 'Failed' })).toBeInTheDocument();
      });
    });
  });

  describe('Actions', () => {
    it('shows view and delete action buttons', async () => {
      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Model')).toBeInTheDocument();
      });

      // Find the table row
      const row = screen.getByText('Test Model').closest('tr');
      expect(row).toBeInTheDocument();

      // Check for action buttons (they have tooltips)
      const actionButtons = within(row!).getAllByRole('button');
      expect(actionButtons.length).toBeGreaterThan(0);
    });

    it('shows export button only for ready models', async () => {
      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Model')).toBeInTheDocument();
      });

      // Find the export button (Download icon)
      const exportButtons = screen.getAllByRole('button').filter(
        button => button.querySelector('[data-testid="DownloadIcon"]')
      );
      expect(exportButtons.length).toBeGreaterThan(0);
    });

    it('hides export button for non-ready models', async () => {
      server.use(
        http.get('*/api/semantic-models', () => {
          return HttpResponse.json({
            data: {
              items: [
                {
                  id: 'model-1',
                  name: 'Draft Model',
                  description: null,
                  connectionId: 'conn-1',
                  databaseName: 'testdb',
                  status: 'draft',
                  model: null,
                  modelVersion: 1,
                  tableCount: 0,
                  fieldCount: 0,
                  relationshipCount: 0,
                  metricCount: 0,
                  createdByUserId: 'user-1',
                  createdAt: '2024-01-01T00:00:00Z',
                  updatedAt: '2024-01-01T00:00:00Z',
                  connection: { name: 'Test Connection', dbType: 'postgresql' },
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

      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Draft Model')).toBeInTheDocument();
      });

      // Export button should not exist
      const exportButtons = screen.getAllByRole('button').filter(
        button => button.querySelector('[data-testid="DownloadIcon"]')
      );
      expect(exportButtons.length).toBe(0);
    });

    it('navigates to detail page on view click', async () => {
      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Model')).toBeInTheDocument();
      });

      // Find the table row
      const row = screen.getByText('Test Model').closest('tr');
      const viewButton = within(row!).getAllByRole('button')[0]; // First button is view
      await userEvent.click(viewButton);

      expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/model-1');
    });

    it('navigates to new model page on New semantic model click', async () => {
      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Model')).toBeInTheDocument();
      });

      const newModelButton = screen.getByRole('button', { name: 'New semantic model' });
      await userEvent.click(newModelButton);

      expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/new');
    });

    it('opens delete dialog on delete click', async () => {
      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Model')).toBeInTheDocument();
      });

      // Find the table row
      const row = screen.getByText('Test Model').closest('tr');
      const deleteButton = within(row!).getAllByRole('button').find(
        button => button.querySelector('[data-testid="DeleteIcon"]')
      );

      await userEvent.click(deleteButton!);

      await waitFor(() => {
        expect(screen.getByText('Delete this semantic model?')).toBeInTheDocument();
        expect(screen.getByText(/“Test Model” will be deleted/)).toBeInTheDocument();
      });
    });

    it.each([true, false])('in use: names the ontologies, as links with ontologies:read (%s); the list shows no error', async (canOpen) => {
      access.ontologies = canOpen;
      server.use(
        http.delete('*/api/semantic-models/:id', () =>
          HttpResponse.json({ code: 'SEMANTIC_MODEL_IN_USE', message: 'In use', details: { ontologies: [{ id: 'o-1', name: 'Ventas' }] } }, { status: 409 }),
        ),
      );
      render(<SemanticModelsPage />);
      const row = (await screen.findByText('Test Model')).closest('tr')!;
      await userEvent.click(within(row).getAllByRole('button').find((b) => b.querySelector('[data-testid="DeleteIcon"]'))!);
      const question = await screen.findByRole('dialog');
      expect(question).toHaveTextContent('review state');
      expect(question).toHaveTextContent('generation context');
      await userEvent.click(within(question).getByRole('button', { name: 'Delete' }));
      const dialog = await screen.findByRole('dialog', { name: '“Test Model” was not deleted' });
      expect(dialog).toHaveTextContent('This semantic model is used by 1 ontology. Delete it first.');
      expect(within(dialog).getByText('Ventas')).toBeInTheDocument();
      const link = within(dialog).queryByRole('link', { name: 'Ventas' });
      if (canOpen) expect(link).toHaveAttribute('href', '/ontologies/o-1');
      else expect(link).toBeNull();
      access.ontologies = false;
      await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByText('Test Model')).toBeInTheDocument();
    });

    it('deletes model on confirmation', async () => {
      let deleteEndpointCalled = false;
      server.use(
        http.delete('*/api/semantic-models/:id', () => {
          deleteEndpointCalled = true;
          return HttpResponse.json({ data: { id: 'model-1', name: 'Test Model', status: 'deleting', deletion: modelDeletion() } }, { status: 202 });
        }),
      );

      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Model')).toBeInTheDocument();
      });

      // Find the table row and click delete
      const row = screen.getByText('Test Model').closest('tr');
      const deleteButton = within(row!).getAllByRole('button').find(
        button => button.querySelector('[data-testid="DeleteIcon"]')
      );

      await userEvent.click(deleteButton!);

      // Confirm deletion
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Delete this semantic model?')).toBeInTheDocument();

      const confirmButton = within(dialog).getByRole('button', { name: 'Delete' });
      await userEvent.click(confirmButton);

      await waitFor(() => {
        expect(deleteEndpointCalled).toBe(true);
      });
      expect(await screen.findByText('Deleting “Test Model”. You can leave this page.')).toBeInTheDocument();
    });

    it('exports YAML on export click', async () => {
      const mockYaml = 'version: 1\ntables:\n  - name: test\n';
      let exportEndpointCalled = false;
      server.use(
        http.get('*/api/semantic-models/:id/yaml', () => {
          exportEndpointCalled = true;
          return HttpResponse.json({ data: mockYaml });
        }),
      );

      // Mock download functions without interfering with DOM
      const createObjectURLSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-url');
      const revokeObjectURLSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Model')).toBeInTheDocument();
      });

      // Find the table row and click export
      const row = screen.getByText('Test Model').closest('tr');
      const exportButton = within(row!).getAllByRole('button').find(
        button => button.querySelector('[data-testid="DownloadIcon"]')
      );

      await userEvent.click(exportButton!);

      // Just verify the API was called
      await waitFor(() => {
        expect(exportEndpointCalled).toBe(true);
      }, { timeout: 5000 });

      // Verify the download functions were called
      await waitFor(() => {
        expect(createObjectURLSpy).toHaveBeenCalled();
      });

      // Restore mocks
      createObjectURLSpy.mockRestore();
      revokeObjectURLSpy.mockRestore();
    });
  });

  describe('Deletion (#826)', () => {
    let restoreViewport: () => void = () => undefined;
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
      restoreViewport();
      restoreViewport = () => undefined;
    });

    const row = (over: object = {}) => ({
      id: 'model-d', name: 'Upstream operations', description: null, connectionId: 'c-1', databaseName: 'erp', status: 'ready', model: null, modelVersion: 1,
      tableCount: 120, fieldCount: 1842, relationshipCount: 3, metricCount: 1, createdByUserId: 'u-1', createdAt: '2026-12-21T00:00:00Z', updatedAt: '2026-12-21T00:00:00Z',
      connection: { name: 'Operaciones', dbType: 'postgresql' }, deletion: null, ...over,
    });
    const deleting = row({ status: 'deleting', deletion: modelDeletion() });
    const stopped = row({ status: 'deleting', deletion: stoppedModelDeletion() });
    const other = row({ id: 'model-e', name: 'Ventas' });
    const list = (...items: object[]) => HttpResponse.json({ data: { items, total: items.length, page: 1, pageSize: 20, totalPages: 1 } });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const gone = () => HttpResponse.json({ message: 'Not found' }, { status: 404 });
    const DONE = '“Upstream operations” was deleted.';

    it.each([1440, 390])('shows how far it is, with no other action, at %i px', async (width) => {
      restoreViewport = mockViewportWidth(width);
      server.use(http.get('*/api/semantic-models', () => list(deleting)));
      render(<SemanticModelsPage />);
      expect(await screen.findByText('Deleting')).toBeInTheDocument();
      expect(screen.getByRole('progressbar', { name: 'Progress of the deletion of Upstream operations' })).toHaveAttribute('aria-valuenow', '58');
      expect(screen.getByText('Step 2 of 4 · Delete the review history')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'See progress of Upstream operations' })).toHaveAttribute('href', '/semantic-models/model-d');
      expect(screen.queryByRole('button', { name: /^(Delete|View|Export) / })).not.toBeInTheDocument();
    });

    it('from the confirmation to the end: the row stays, then leaves with the message', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      let state: 'ready' | 'deleting' | 'gone' = 'ready';
      server.use(
        http.get('*/api/semantic-models/model-d', gone),
        http.get('*/api/semantic-models', () => (state === 'gone' ? list(other) : list(state === 'ready' ? row() : deleting, other))),
        http.delete('*/api/semantic-models/model-d', () => { state = 'deleting'; return HttpResponse.json({ data: deleting }, { status: 202 }); }),
      );
      render(<SemanticModelsPage />);
      await user.click(await screen.findByRole('button', { name: 'Delete Upstream operations' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
      expect(await screen.findByText('Deleting')).toBeInTheDocument();
      await wait(POLL_MS);
      expect(screen.getByText('Deleting')).toBeInTheDocument();
      expect(screen.queryByText(DONE)).not.toBeInTheDocument();
      state = 'gone';
      await wait(POLL_MS);
      expect(await screen.findByText(DONE)).toBeInTheDocument();
      expect(screen.queryByText('Upstream operations')).not.toBeInTheDocument();
      expect(screen.getByText('Ventas')).toBeInTheDocument();
    });

    it('a refusal shows one message, and the list stays', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      server.use(
        http.get('*/api/semantic-models', () => list(row())),
        http.delete('*/api/semantic-models/model-d', () => HttpResponse.json({ code: 'RUN_IN_PROGRESS', message: 'x', details: { runId: 'r-1' } }, { status: 409 })),
      );
      render(<SemanticModelsPage />);
      await user.click(await screen.findByRole('button', { name: 'Delete Upstream operations' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
      expect(await screen.findByText('A run of this semantic model is in progress. You can delete it when the run ends.')).toBeInTheDocument();
      // The page is hidden from assistive technology until the question has closed.
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(screen.getByText('Upstream operations')).toBeInTheDocument();
    });

    it('asks slowly about a stopped one, and at 3 s again once someone else continued it', async () => {
      let calls = 0;
      let item = stopped;
      server.use(http.get('*/api/semantic-models', () => { calls += 1; return list(item); }));
      render(<SemanticModelsPage />);
      expect(await screen.findByText('Deletion stopped')).toBeInTheDocument();
      expect(screen.getByText('Stopped at step 2 of 4 · Delete the review history')).toBeInTheDocument();
      await wait(POLL_MS);
      expect(calls).toBe(1);
      item = deleting;
      await wait(STOPPED_DELETION_POLL_MS);
      expect(await screen.findByText('Deleting')).toBeInTheDocument();
      const before = calls;
      await wait(POLL_MS);
      await waitFor(() => expect(calls).toBeGreaterThan(before));
    });

    it('says nothing when the row left the list but the model is still there', async () => {
      let asked = 0;
      let listed = true;
      server.use(
        http.get('*/api/semantic-models/model-d', () => { asked += 1; return HttpResponse.json({ data: deleting }); }),
        http.get('*/api/semantic-models', () => (listed ? list(deleting) : list(other))),
      );
      render(<SemanticModelsPage />);
      await screen.findByText('Deleting');
      listed = false;
      await wait(POLL_MS);
      await waitFor(() => expect(asked).toBe(1));
      expect(screen.queryByText(DONE)).not.toBeInTheDocument();
    });

    it('keeps the last progress when refreshes fail, and says that the connection is lost', async () => {
      let calls = 0;
      server.use(http.get('*/api/semantic-models', () => { calls += 1; return calls === 1 ? list(deleting) : new HttpResponse(null, { status: 503 }); }));
      render(<SemanticModelsPage />);
      await screen.findByText('58%');
      for (const failed of [2, 3, 4]) {
        await wait(POLL_MS * 4);
        await waitFor(() => expect(calls).toBeGreaterThanOrEqual(failed));
      }
      expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
      expect(screen.getByText('58%')).toBeInTheDocument();
    });

    it('says the end to a person who comes from the page of the model, once', async () => {
      server.use(http.get('*/api/semantic-models', () => list(other)));
      render(
        <>
          <Link to="/semantic-models" state={{ deletedSemanticModel: 'Upstream operations' }}>Arrive</Link>
          <SemanticModelsPage />
        </>,
      );
      await screen.findByText('Ventas');
      fireEvent.click(screen.getByRole('link', { name: 'Arrive' }));
      expect(await screen.findByText(DONE)).toBeInTheDocument();
      // Not kept in the history: a reload or "back" does not say it again.
      expect(mockNavigate).toHaveBeenCalledWith('/semantic-models', { replace: true, state: null });
    });

    it('filters by the status', async () => {
      const asked: (string | null)[] = [];
      server.use(http.get('*/api/semantic-models', ({ request }) => { asked.push(new URL(request.url).searchParams.get('status')); return list(row()); }));
      render(<SemanticModelsPage />);
      await screen.findByText('Upstream operations');
      fireEvent.mouseDown(screen.getAllByRole('combobox')[0]);
      fireEvent.click(await screen.findByRole('option', { name: 'Deleting' }));
      await waitFor(() => expect(asked).toContain('deleting'));
    });

    describe('beside the generation runs (#822)', () => {
      const starting = liveRun({}, { id: 'r-new', name: 'Compras' });
      const ofDeleted = liveRun({}, { id: 'r-old', name: 'Upstream operations', semanticModelId: 'model-d' });
      let live: object[];
      let runsDown: boolean;
      beforeEach(() => {
        live = [starting, ofDeleted];
        runsDown = false;
        server.use(
          http.get('*/api/semantic-models/runs', () => (runsDown ? new HttpResponse(null, { status: 503 }) : HttpResponse.json({ data: { items: live, total: live.length, page: 1, pageSize: 50, totalPages: 1 } }))),
        );
      });

      it.each([1440, 390])('a run has its row; a model being deleted shows the deletion, never a run, at %i px', async (width) => {
        restoreViewport = mockViewportWidth(width);
        server.use(http.get('*/api/semantic-models', () => list(deleting, other)));
        render(<SemanticModelsPage />);
        expect(await screen.findByRole('button', { name: 'See progress of Compras' })).toBeInTheDocument();
        expect(screen.getByText('Step 2 of 6 · Describe tables and fields')).toBeInTheDocument();
        expect(screen.getByText('Step 2 of 4 · Delete the review history')).toBeInTheDocument();
        expect(screen.getAllByRole('progressbar')).toHaveLength(2);
        expect(screen.getByRole('link', { name: 'See progress of Upstream operations' })).toHaveAttribute('href', '/semantic-models/model-d');
        expect(screen.queryByRole('button', { name: 'See progress of Upstream operations' })).not.toBeInTheDocument();
        expect(screen.getAllByText('Upstream operations')).toHaveLength(1);
        // The progress beside it does not squeeze a name to a few letters
        expect(screen.getByText('Compras').parentElement).toHaveStyle({ 'min-width': '170px' });
      });

      it('says once that the connection is lost when neither can be read, and keeps both rows', async () => {
        let down = false;
        server.use(http.get('*/api/semantic-models', () => (down ? new HttpResponse(null, { status: 503 }) : list(deleting))));
        render(<SemanticModelsPage />);
        await screen.findByRole('button', { name: 'See progress of Compras' });
        await screen.findByText('58%');
        down = runsDown = true;
        for (let i = 0; i < 4; i += 1) await wait(POLL_MS * 3);
        expect(await screen.findAllByText('Connection lost.')).toHaveLength(1);
        expect(screen.getByText('Compras')).toBeInTheDocument();
        expect(screen.getByText('Upstream operations')).toBeInTheDocument();
      });

      it('with only the row of a run, it stays on the first page and asks for no other', async () => {
        const pages: (string | null)[] = [];
        live = [starting];
        server.use(
          http.get('*/api/semantic-models', ({ request }) => {
            pages.push(new URL(request.url).searchParams.get('page'));
            return list();
          }),
        );
        render(<SemanticModelsPage />);
        expect(await screen.findByText('Compras')).toBeInTheDocument();
        await wait(POLL_MS * 3);
        expect(new Set(pages)).toEqual(new Set(['1']));
        expect(screen.queryByText('No semantic models found')).not.toBeInTheDocument();
      });

      it('reads the models again until it can, once a run has ended, and keeps the rows meanwhile', async () => {
        let down = false;
        let items: object[] = [other];
        live = [starting];
        server.use(http.get('*/api/semantic-models', () => (down ? new HttpResponse(null, { status: 503 }) : list(...items))));
        render(<SemanticModelsPage />);
        await screen.findByRole('button', { name: 'See progress of Compras' });
        live = [];
        down = true;
        await wait(POLL_MS);
        await waitFor(() => expect(screen.queryByText('Compras')).not.toBeInTheDocument());
        expect(screen.getByText('Ventas')).toBeInTheDocument();
        down = false;
        items = [row({ id: 'model-n', name: 'Compras' }), other];
        await wait(POLL_MS * 3);
        expect(await screen.findByText('Compras')).toBeInTheDocument();
      });
    });
  });

  describe('Phone layout', () => {
    it('renders models as cards (no table) below md', async () => {
      const restore = mockViewportWidth(390);
      try {
        render(<SemanticModelsPage />);

        await waitFor(() => {
          expect(screen.getByText('Test Model')).toBeInTheDocument();
        });

        expect(screen.queryByRole('table')).not.toBeInTheDocument();
        const list = screen.getByRole('list', { name: 'Semantic models' });
        expect(within(list).getByText('Test Connection · testdb')).toBeInTheDocument();
        await userEvent.click(within(list).getByRole('button', { name: 'View Test Model' }));
        expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/model-1');
      } finally {
        restore();
      }
    });
  });

  describe('Error Handling', () => {
    it('displays error message when fetch fails', async () => {
      server.use(
        http.get('*/api/semantic-models', () => {
          return HttpResponse.json(
            { error: 'Internal server error' },
            { status: 500 }
          );
        }),
      );

      render(<SemanticModelsPage />);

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
      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Model')).toBeInTheDocument();
      });

      // Check for pagination text
      expect(screen.getByText(/1–1 of 1/i)).toBeInTheDocument();
    });

    it('shows correct rows per page options', async () => {
      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Model')).toBeInTheDocument();
      });

      // The TablePagination component should render with rowsPerPageOptions
      const pagination = screen.getByRole('combobox', { name: /rows per page/i });
      expect(pagination).toBeInTheDocument();
    });

    it('handles page change', async () => {
      server.use(
        http.get('*/api/semantic-models', ({ request }) => {
          const url = new URL(request.url);
          const page = url.searchParams.get('page');

          return HttpResponse.json({
            data: {
              items: [
                {
                  id: `model-${page}`,
                  name: `Model Page ${page}`,
                  description: null,
                  connectionId: 'conn-1',
                  databaseName: 'testdb',
                  status: 'ready',
                  model: { tables: [] },
                  modelVersion: 1,
                  tableCount: 2,
                  fieldCount: 10,
                  relationshipCount: 1,
                  metricCount: 5,
                  createdByUserId: 'user-1',
                  createdAt: '2024-01-01T00:00:00Z',
                  updatedAt: '2024-01-01T00:00:00Z',
                  connection: { name: 'Test Connection', dbType: 'postgresql' },
                },
              ],
              total: 25,
              page: parseInt(page || '1'),
              pageSize: 20,
              totalPages: 2,
            },
          });
        }),
      );

      render(<SemanticModelsPage />);

      await waitFor(() => {
        expect(screen.getByText('Model Page 1')).toBeInTheDocument();
      });

      // Click next page button
      const nextButton = screen.getByRole('button', { name: /next page/i });
      await userEvent.click(nextButton);

      await waitFor(() => {
        expect(screen.getByText('Model Page 2')).toBeInTheDocument();
      });
    });
  });

  describe('Runs (SMQ.14)', () => {
    const baseRun = {
      semanticModelId: null,
      connectionId: 'conn-1',
      databaseName: 'retail',
      selectedSchemas: ['public'],
      selectedTables: ['public.orders'],
      name: 'Retail sales',
      instructions: 'Amounts are in cents.',
      plan: null,
      progress: null,
      errorMessage: null,
      startedAt: '2026-12-21T09:00:00Z',
      completedAt: null,
      createdAt: '2026-12-21T09:00:00Z',
      updatedAt: '2026-12-21T09:00:00Z',
    };

    beforeEach(() => {
      server.use(
        http.get('*/api/semantic-models/runs', () =>
          HttpResponse.json({
            data: {
              items: [
                { ...baseRun, id: 'run-live', status: 'executing' },
                { ...baseRun, id: 'run-done', status: 'completed', semanticModelId: 'model-1', completedAt: '2026-12-21T09:05:00Z' },
                { ...baseRun, id: 'run-failed', status: 'failed', errorMessage: 'boom' },
              ],
              total: 3,
              page: 1,
              pageSize: 20,
              totalPages: 1,
            },
          }),
        ),
      );
    });

    async function openRunsTab() {
      const user = userEvent.setup();
      render(<SemanticModelsPage />);
      await user.click(screen.getByRole('tab', { name: 'Runs' }));
      await screen.findByRole('button', { name: 'See progress of Retail sales' });
      return user;
    }

    it('opens a running run to follow its progress and a completed run on its model report', async () => {
      const user = await openRunsTab();
      await user.click(screen.getByRole('button', { name: 'See progress of Retail sales' }));
      expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/runs/run-live');
      const reports = screen.getAllByRole('button', { name: 'Open the run report' });
      await user.click(reports[0]);
      expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/model-1/run-report?run=run-done');
      await user.click(reports[1]);
      expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/runs/run-failed');
    });

    const failedRun = { ...baseRun, id: 'run-failed', status: 'failed', errorMessage: 'boom' };

    /** `GET runs/:runId`; `hold` keeps every answer back until `release()`. */
    function serveRun(answer: () => Response = () => HttpResponse.json({ data: failedRun }), hold = false) {
      const asked: string[] = [];
      let release = () => {};
      const gate = hold ? new Promise<void>((resolve) => (release = resolve)) : Promise.resolve();
      let answered = 0;
      server.use(
        http.get('*/api/semantic-models/runs/:runId', async ({ params }) => {
          asked.push(String(params.runId));
          await gate;
          answered += 1;
          return answer();
        }),
      );
      return { asked, release: () => release(), answered: () => answered };
    }

    const retryButton = () => screen.getByRole('button', { name: 'Retry run' });

    it('retries a run with its name and instructions', async () => {
      const read = serveRun();
      const user = await openRunsTab();
      await user.click(retryButton());
      await waitFor(() =>
        expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/new', {
          state: { retryRun: expect.objectContaining({ name: 'Retail sales', instructions: 'Amounts are in cents.', selectedTables: ['public.orders'] }) },
        }),
      );
      expect(read.asked).toEqual(['run-failed']);
    });

    it('reads the run by id, so that the parts the list row lacks reach the wizard', async () => {
      const contextParts = [
        { kind: 'text', title: '', text: 'Amounts are in cents.' },
        { kind: 'file', title: 'glossary.md', text: '# Glossary' },
      ];
      serveRun(() => HttpResponse.json({ data: { ...failedRun, contextParts } }));
      const user = await openRunsTab();
      await user.click(retryButton());
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledTimes(1));
      expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/new', { state: { retryRun: expect.objectContaining({ contextParts }) } });
    });

    describe('over several connections (#646)', () => {
      const selection = [
        { connectionId: 'conn-1', database: 'retail', schema: 'public', table: 'orders' },
        { connectionId: 'conn-2', database: 'crm', schema: 'public', table: 'accounts' },
      ];
      const several = { ...baseRun, id: 'run-failed', status: 'failed', selection };

      beforeEach(() => {
        access.connections = true;
        server.use(
          http.get('*/api/catalog/connections', () => HttpResponse.json({ data: [{ id: 'conn-1', name: 'Sales warehouse' }, { id: 'conn-2', name: 'CRM lake' }] })),
          http.get('*/api/semantic-models/runs', () => HttpResponse.json({ data: { items: [several, { ...baseRun, id: 'run-old', status: 'cancelled' }], total: 2, page: 1, pageSize: 20, totalPages: 1 } })),
          http.get('*/api/semantic-models/runs/:runId', () => HttpResponse.json({ data: several })),
        );
      });

      afterEach(() => {
        access.connections = false;
      });

      it('names the connections of a run, and one connection with its database', async () => {
        const user = userEvent.setup();
        render(<SemanticModelsPage />);
        await user.click(screen.getByRole('tab', { name: 'Runs' }));
        expect(await screen.findByText('Sales warehouse, CRM lake')).toBeInTheDocument();
        expect(screen.getByText('Sales warehouse · retail')).toBeInTheDocument();
        expect(screen.getByRole('columnheader', { name: 'Connections' })).toBeInTheDocument();
      });

      it('names the databases when the connections may not be read', async () => {
        access.connections = false;
        const user = userEvent.setup();
        render(<SemanticModelsPage />);
        await user.click(screen.getByRole('tab', { name: 'Runs' }));
        expect(await screen.findByText('retail, crm')).toBeInTheDocument();
      });

      it('takes the names from the runs without reading the connections, when the runs give them', async () => {
        const sources = [
          { key: 'a', connectionId: 'conn-1', connectionName: 'Ventas', dbType: 'postgresql', databaseName: 'retail' },
          { key: 'b', connectionId: 'conn-2', connectionName: 'Operaciones', dbType: 'snowflake', databaseName: 'crm' },
        ];
        let read = 0;
        server.use(
          http.get('*/api/catalog/connections', () => {
            read += 1;
            return HttpResponse.json({ data: [] });
          }),
          http.get('*/api/semantic-models/runs', () => HttpResponse.json({ data: { items: [{ ...several, sources }], total: 1, page: 1, pageSize: 20, totalPages: 1 } })),
        );
        const user = userEvent.setup();
        render(<SemanticModelsPage />);
        await user.click(screen.getByRole('tab', { name: 'Runs' }));
        expect(await screen.findByText('Ventas, Operaciones')).toBeInTheDocument();
        expect(read).toBe(0);
      });

      it('retries with the tables of every connection', async () => {
        const user = userEvent.setup();
        render(<SemanticModelsPage />);
        await user.click(screen.getByRole('tab', { name: 'Runs' }));
        await user.click((await screen.findAllByRole('button', { name: 'Retry run' }))[0]);
        await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/new', { state: { retryRun: expect.objectContaining({ selection }) } }));
      });
    });

    it('while reading says it is busy, ignores every other press and does not open the row', async () => {
      server.use(
        http.get('*/api/semantic-models/runs', () =>
          HttpResponse.json({
            data: { items: [{ ...baseRun, id: 'run-live', status: 'executing' }, failedRun, { ...baseRun, id: 'run-cancelled', status: 'cancelled' }], total: 3, page: 1, pageSize: 20, totalPages: 1 },
          }),
        ),
      );
      const read = serveRun(undefined, true);
      const user = await openRunsTab();
      const [first, second] = screen.getAllByRole('button', { name: 'Retry run' });
      await user.click(first);
      expect(first).toHaveAttribute('aria-busy', 'true');
      expect(first).toHaveAttribute('aria-disabled', 'true');
      // Not `disabled`: that would let the click through to the row, and lose focus
      expect(first).not.toBeDisabled();
      expect(second).toHaveAttribute('aria-busy', 'false');
      expect(second).toHaveAttribute('aria-disabled', 'true');

      await user.click(first);
      await user.click(second);
      expect(read.asked).toEqual(['run-failed']);
      expect(mockNavigate).not.toHaveBeenCalled();

      read.release();
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledTimes(1));
      expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/new', expect.anything());
      expect(read.asked).toEqual(['run-failed']);
    });

    it.each([
      [404, 'Run not found'],
      [500, 'The server failed'],
    ])('shows the error of a %s, stays, and can retry again', async (status, message) => {
      serveRun(() => HttpResponse.json({ statusCode: status, message }, { status }));
      const user = await openRunsTab();
      await user.click(retryButton());
      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(mockNavigate).not.toHaveBeenCalled();
      await waitFor(() => expect(retryButton()).toHaveAttribute('aria-disabled', 'false'));
      expect(retryButton()).toHaveAttribute('aria-busy', 'false');

      const read = serveRun();
      await user.click(retryButton());
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/new', expect.anything()));
      expect(read.asked).toEqual(['run-failed']);
    });

    it('does not navigate when the page is left while the run is read', async () => {
      const read = serveRun(undefined, true);
      const user = userEvent.setup();
      const view = render(<SemanticModelsPage />);
      await user.click(screen.getByRole('tab', { name: 'Runs' }));
      await user.click(await screen.findByRole('button', { name: 'Retry run' }));
      await waitFor(() => expect(read.asked).toHaveLength(1));
      view.unmount();
      read.release();
      await waitFor(() => expect(read.answered()).toBe(1));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(mockNavigate).not.toHaveBeenCalled();
    });
  });
});
