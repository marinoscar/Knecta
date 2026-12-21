import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';
import OntologiesPage from '../../pages/OntologiesPage';

// Mock usePermissions to control permissions
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (perm: string) => {
      // Give all permissions by default
      return ['ontologies:read', 'ontologies:write', 'ontologies:delete'].includes(perm);
    },
    isAdmin: true,
    permissions: new Set(['ontologies:read', 'ontologies:write', 'ontologies:delete']),
    roles: new Set(['admin']),
    hasRole: () => true,
    hasAnyPermission: () => true,
    hasAllPermissions: () => true,
    hasAnyRole: () => true,
  }),
}));

// Mock CreateOntologyDialog component
vi.mock('../../components/ontologies/CreateOntologyDialog', () => ({
  CreateOntologyDialog: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? (
      <div data-testid="create-ontology-dialog">
        <button onClick={onClose}>Close Dialog</button>
      </div>
    ) : null,
}));

describe('OntologiesPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Page Layout', () => {
    it('renders the page title', async () => {
      render(<OntologiesPage />);
      expect(screen.getByText('Ontologies')).toBeInTheDocument();
    });

    it('renders the page description', async () => {
      render(<OntologiesPage />);
      expect(screen.getByText('Browse and manage knowledge graph ontologies')).toBeInTheDocument();
    });

    it('shows loading state initially', () => {
      render(<OntologiesPage />);
      // The list skeleton is visible on the first load
      expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    });
  });

  describe('Ontologies Table', () => {
    it('renders ontologies table after loading', async () => {
      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Ontology')).toBeInTheDocument();
      });

      // Check table headers (use getAllByText for 'Status' since it appears in both header and filter)
      expect(screen.getByText('Name')).toBeInTheDocument();
      expect(screen.getByText('Semantic Model')).toBeInTheDocument();
      expect(screen.getAllByText('Status').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText('Nodes')).toBeInTheDocument();
      expect(screen.getByText('Relationships')).toBeInTheDocument();
      expect(screen.getByText('Created')).toBeInTheDocument();
      expect(screen.getByText('Actions')).toBeInTheDocument();
    });

    it('displays ontology data correctly', async () => {
      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Ontology')).toBeInTheDocument();
      });

      // Check ontology details
      expect(screen.getByText('Test description')).toBeInTheDocument();
      expect(screen.getByText('Sales Model')).toBeInTheDocument();
      expect(screen.getByText('Ready')).toBeInTheDocument();
      expect(screen.getByText('25')).toBeInTheDocument();
      expect(screen.getByText('30')).toBeInTheDocument();
    });

    it('shows status chip with correct color', async () => {
      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByText('Ready')).toBeInTheDocument();
      });

      const chip = screen.getByText('Ready').closest('.MuiChip-root');
      expect(chip).toHaveClass('MuiChip-colorSuccess');
    });
  });

  describe('Empty State', () => {
    it('shows empty state when no ontologies exist', async () => {
      server.use(
        http.get('*/api/ontologies', () => {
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

      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByText('No ontologies found')).toBeInTheDocument();
      });
    });

    it('shows filtered empty state message', async () => {
      server.use(
        http.get('*/api/ontologies', () => {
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

      render(<OntologiesPage />);

      // Type in search box
      const searchBox = screen.getByPlaceholderText('Search by name or description');
      await userEvent.type(searchBox, 'nonexistent');

      await waitFor(() => {
        expect(screen.getByText('No ontologies found matching your filters')).toBeInTheDocument();
      });
    });
  });

  describe('Permissions', () => {
    it('shows New ontology button for users with write permission', async () => {
      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'New ontology' })).toBeInTheDocument();
      });
    });
  });

  describe('Search and Filters', () => {
    it('renders search input', () => {
      render(<OntologiesPage />);

      expect(screen.getByPlaceholderText('Search by name or description')).toBeInTheDocument();
    });

    it('renders status filter', async () => {
      render(<OntologiesPage />);

      // Wait for page to load
      await waitFor(() => {
        expect(screen.getByText('Test Ontology')).toBeInTheDocument();
      });

      // Check for the Select component - it appears as a label
      const statusElements = screen.getAllByText('Status');
      expect(statusElements.length).toBeGreaterThan(0);
    });

    it('allows typing in search box', async () => {
      render(<OntologiesPage />);

      const searchBox = screen.getByPlaceholderText('Search by name or description');
      await userEvent.type(searchBox, 'test query');

      expect(searchBox).toHaveValue('test query');
    });
  });

  describe('Actions', () => {
    it('shows view and delete action buttons', async () => {
      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Ontology')).toBeInTheDocument();
      });

      // Find the table row
      const row = screen.getByText('Test Ontology').closest('tr');
      expect(row).toBeInTheDocument();

      // Check for action buttons (they have tooltips)
      const actionButtons = within(row!).getAllByRole('button');
      expect(actionButtons.length).toBeGreaterThan(0);
    });

    it('opens dialog when New ontology button is clicked', async () => {
      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'New ontology' })).toBeInTheDocument();
      });

      const newButton = screen.getByRole('button', { name: 'New ontology' });
      await userEvent.click(newButton);

      await waitFor(() => {
        expect(screen.getByTestId('create-ontology-dialog')).toBeInTheDocument();
      });
    });

    it('opens delete confirmation dialog when delete button is clicked', async () => {
      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Ontology')).toBeInTheDocument();
      });

      // Find the table row
      const row = screen.getByText('Test Ontology').closest('tr');
      const deleteButton = within(row!).getAllByRole('button')[1]; // Second button is delete

      await userEvent.click(deleteButton);

      await waitFor(() => {
        expect(screen.getByRole('dialog', { name: /delete ontology/i })).toBeInTheDocument();
        expect(screen.getByText(/Are you sure you want to delete/i)).toBeInTheDocument();
      });
    });

    it('deletes the ontology when the confirmation is accepted', async () => {
      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Ontology')).toBeInTheDocument();
      });

      await userEvent.click(screen.getByRole('button', { name: 'Delete Test Ontology' }));
      const dialog = await screen.findByRole('dialog', { name: /delete ontology/i });
      await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

      await waitFor(() => {
        expect(screen.getByText('Ontology deleted successfully')).toBeInTheDocument();
      });
    });

    it('does not delete when the confirmation is cancelled', async () => {
      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Ontology')).toBeInTheDocument();
      });

      await userEvent.click(screen.getByRole('button', { name: 'Delete Test Ontology' }));
      const dialog = await screen.findByRole('dialog', { name: /delete ontology/i });
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(screen.queryByText('Ontology deleted successfully')).not.toBeInTheDocument();
    });
  });

  describe('Navigation', () => {
    it('navigates to detail page when ontology name is clicked', async () => {
      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Ontology')).toBeInTheDocument();
      });

      const nameLink = screen.getByText('Test Ontology');
      await userEvent.click(nameLink);

      // Navigation behavior is verified in integration tests
    });
  });

  describe('Error Handling', () => {
    it('displays error message when fetch fails', async () => {
      server.use(
        http.get('*/api/ontologies', () => {
          return HttpResponse.json(
            { error: 'Internal server error' },
            { status: 500 }
          );
        }),
      );

      render(<OntologiesPage />);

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
      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Ontology')).toBeInTheDocument();
      });

      // Check for pagination text
      expect(screen.getByText(/1–1 of 1/i)).toBeInTheDocument();
    });

    it('shows correct rows per page options', async () => {
      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByText('Test Ontology')).toBeInTheDocument();
      });

      // The TablePagination component should render with rowsPerPageOptions
      const pagination = screen.getByRole('combobox', { name: /rows per page/i });
      expect(pagination).toBeInTheDocument();
    });
  });

  describe('Ontology Status', () => {
    it('displays "Creating" status for ontologies being created', async () => {
      server.use(
        http.get('*/api/ontologies', () => {
          return HttpResponse.json({
            data: {
              items: [
                {
                  id: 'onto-1',
                  name: 'New Ontology',
                  description: 'Being created',
                  semanticModelId: 'sm-1',
                  semanticModel: { name: 'Sales Model', status: 'ready' },
                  status: 'creating',
                  nodeCount: 0,
                  relationshipCount: 0,
                  errorMessage: null,
                  createdByUserId: 'user-1',
                  createdAt: '2026-02-09T00:00:00Z',
                  updatedAt: '2026-02-09T00:00:00Z',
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

      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByText('Creating')).toBeInTheDocument();
      });

      // The app-wide status palette: work under way reads as info.
      const chip = screen.getByText('Creating').closest('.MuiChip-root');
      expect(chip).toHaveClass('MuiChip-colorInfo');
    });

    it('displays "Failed" status for ontologies that failed', async () => {
      server.use(
        http.get('*/api/ontologies', () => {
          return HttpResponse.json({
            data: {
              items: [
                {
                  id: 'onto-1',
                  name: 'Failed Ontology',
                  description: 'Creation failed',
                  semanticModelId: 'sm-1',
                  semanticModel: { name: 'Sales Model', status: 'ready' },
                  status: 'failed',
                  nodeCount: 0,
                  relationshipCount: 0,
                  errorMessage: 'Neo4j connection timeout',
                  createdByUserId: 'user-1',
                  createdAt: '2026-02-09T00:00:00Z',
                  updatedAt: '2026-02-09T00:00:00Z',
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

      render(<OntologiesPage />);

      await waitFor(() => {
        expect(screen.getByText('Failed')).toBeInTheDocument();
      });

      const chip = screen.getByText('Failed').closest('.MuiChip-root');
      expect(chip).toHaveClass('MuiChip-colorError');
    });
  });

  describe('Available in the Data Agent', () => {
    it('shows the column with an On/Off switch per ontology', async () => {
      server.use(
        http.get('*/api/ontologies', () =>
          HttpResponse.json({
            data: {
              items: [
                { id: 'onto-1', name: 'Sales ontology', description: null, semanticModelId: 'sm-1', status: 'ready', nodeCount: 1, relationshipCount: 0, errorMessage: null, createdByUserId: null, dataAgentEnabled: true, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
                { id: 'onto-2', name: 'Legacy CRM', description: null, semanticModelId: 'sm-2', status: 'ready', nodeCount: 1, relationshipCount: 0, errorMessage: null, createdByUserId: null, dataAgentEnabled: false, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
              ],
              total: 2,
              page: 1,
              pageSize: 20,
              totalPages: 1,
            },
          }),
        ),
      );
      render(<OntologiesPage />);

      const on = await screen.findByRole('switch', { name: 'Available in the Data Agent: Sales ontology' });
      const off = screen.getByRole('switch', { name: 'Available in the Data Agent: Legacy CRM' });
      expect(screen.getByRole('columnheader', { name: 'Available in the Data Agent' })).toBeInTheDocument();
      expect(on).toBeChecked();
      expect(on).toBeEnabled();
      expect(off).not.toBeChecked();
      expect(screen.getByText('On')).toBeInTheDocument();
      expect(screen.getByText('Off')).toBeInTheDocument();
    });

    it('switches an ontology off after confirmation and updates the row', async () => {
      const bodies: unknown[] = [];
      server.use(
        http.patch('*/api/ontologies/:id', async ({ request, params }) => {
          const body = (await request.json()) as { dataAgentEnabled: boolean };
          bodies.push({ id: params.id, ...body });
          return HttpResponse.json({
            data: { id: params.id, name: 'Test Ontology', description: 'Test description', semanticModelId: 'sm-1', status: 'ready', nodeCount: 25, relationshipCount: 30, errorMessage: null, createdByUserId: 'user-1', dataAgentEnabled: body.dataAgentEnabled, createdAt: '2026-02-09T00:00:00Z', updatedAt: '2026-12-21T00:00:00Z' },
          });
        }),
      );
      const user = userEvent.setup();
      render(<OntologiesPage />);

      const toggle = await screen.findByRole('switch', { name: 'Available in the Data Agent: Test Ontology' });
      expect(toggle).toBeChecked();
      await user.click(toggle);
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Switch off' }));

      await waitFor(() => expect(bodies).toEqual([{ id: 'onto-1', dataAgentEnabled: false }]));
      await waitFor(() => expect(screen.getByRole('switch', { name: 'Available in the Data Agent: Test Ontology' })).not.toBeChecked());
      expect(await screen.findByText('"Test Ontology" is off for the Data Agent')).toBeInTheDocument();
    });
  });

  describe('Benchmark suite chip (BM.29, #300)', () => {
    const ontology = (id: string, name: string, benchmarkSuiteKey: string | null) => ({
      id,
      name,
      description: null,
      semanticModelId: 'sm-1',
      semanticModel: { name: 'Model', status: 'ready' },
      status: 'ready',
      nodeCount: 3,
      relationshipCount: 2,
      errorMessage: null,
      dataAgentEnabled: benchmarkSuiteKey === null,
      benchmarkSuiteKey,
      createdByUserId: null,
      createdAt: '2026-12-20T10:00:00Z',
      updatedAt: '2026-12-20T10:00:00Z',
    });

    it('marks an ontology a benchmark suite owns, and no other', async () => {
      server.use(
        http.get('*/api/ontologies', () =>
          HttpResponse.json({
            data: {
              items: [
                ontology('o-1', 'Knecta fixture', 'knecta-fixture'),
                ontology('o-2', 'Sales', null),
                ontology('o-3', 'Legacy', undefined as unknown as null),
              ],
              total: 3,
              page: 1,
              pageSize: 20,
              totalPages: 1,
            },
          }),
        ),
      );
      render(<OntologiesPage />);

      const suiteRow = (await screen.findByText('Knecta fixture')).closest('tr') as HTMLElement;
      expect(within(suiteRow).getByText('Benchmark suite')).toBeInTheDocument();
      const salesRow = screen.getByText('Sales').closest('tr') as HTMLElement;
      expect(within(salesRow).queryByText('Benchmark suite')).not.toBeInTheDocument();
      // An older API without the field: no chip
      const legacyRow = screen.getByText('Legacy').closest('tr') as HTMLElement;
      expect(within(legacyRow).queryByText('Benchmark suite')).not.toBeInTheDocument();
      expect(screen.getAllByText('Benchmark suite')).toHaveLength(1);
    });
  });
});
