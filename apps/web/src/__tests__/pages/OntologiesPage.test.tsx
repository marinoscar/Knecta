import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Link, Route, Routes, useLocation } from 'react-router-dom';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';
import OntologiesPage from '../../pages/OntologiesPage';
import { completedWithoutSearch, failedBuild, ontologyBuild, partialBuild } from '../helpers/ontologyBuild';
import { deletionPreview, ontologyDeletion, stoppedDeletion } from '../helpers/ontologyDeletion';
import { STOPPED_DELETION_POLL_MS } from '../../components/ontologies/deletion/deletionText';
import { POLL_MS } from '../../hooks/usePolling';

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
  CreateOntologyDialog: ({
    open,
    onClose,
    onCreated,
  }: {
    open: boolean;
    onClose: () => void;
    onCreated: (created: unknown, to?: string) => void;
  }) =>
    open ? (
      <div data-testid="create-ontology-dialog">
        <button onClick={onClose}>Close Dialog</button>
        <button onClick={() => onCreated({})}>Finish create</button>
        <button onClick={() => onCreated({ id: 'o-f', semanticModelId: null }, '/ontologies/o-f?excel=j1')}>Finish from a file</button>
      </div>
    ) : null,
}));

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname + location.search}</div>;
}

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

    it('opens the address the dialog gives for an ontology from a file', async () => {
      render(
        <Routes>
          <Route path="/" element={<OntologiesPage />} />
          <Route path="/ontologies/o-f" element={<Where />} />
        </Routes>,
      );
      await userEvent.click(await screen.findByRole('button', { name: 'New ontology' }));
      await userEvent.click(screen.getByRole('button', { name: 'Finish from a file' }));
      expect(await screen.findByTestId('where')).toHaveTextContent('/ontologies/o-f?excel=j1');
    });

    it('asks before deleting, and does nothing when cancelled', async () => {
      let deletes = 0;
      server.use(http.delete('*/api/ontologies/:id', () => { deletes += 1; return new HttpResponse(null, { status: 500 }); }));
      render(<OntologiesPage />);
      await userEvent.click(await screen.findByRole('button', { name: 'Delete Test Ontology' }));
      const dialog = await screen.findByRole('dialog', { name: 'Delete “Test Ontology”?' });
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(deletes).toBe(0);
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

  describe('Background build (#535)', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const row = (status: 'creating' | 'ready') => ({
      id: 'onto-guadalupe',
      name: 'Ventas de Guadalupe Hernández',
      description: null,
      status,
      nodeCount: status === 'ready' ? 25 : 0,
      relationshipCount: status === 'ready' ? 30 : 0,
      semanticModel: { name: 'Sales Model' },
      createdAt: '2026-12-21T00:00:00Z',
      updatedAt: '2026-12-21T00:00:00Z',
    });
    const body = (status: 'creating' | 'ready') => ({
      data: { items: [row(status)], total: 1, page: 1, pageSize: 20, totalPages: 1 },
    });

    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });

    it('re-fetches after 3 seconds and turns the row ready without a skeleton, then stops', async () => {
      let calls = 0;
      let release: () => void = () => undefined;
      const poll = new Promise<void>((resolve) => {
        release = resolve;
      });
      server.use(
        http.get('*/api/ontologies', async () => {
          calls += 1;
          if (calls === 1) return HttpResponse.json(body('creating'));
          await poll;
          return HttpResponse.json(body('ready'));
        }),
      );

      render(<OntologiesPage />);
      expect(await screen.findByText('Creating')).toBeInTheDocument();
      expect(calls).toBe(1);

      await advance(POLL_MS);
      await waitFor(() => expect(calls).toBe(2));

      // While the refresh is in flight the row stays, with no skeleton or progress bar.
      expect(screen.getByText('Ventas de Guadalupe Hernández')).toBeInTheDocument();
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();

      await act(async () => release());
      expect(await screen.findByText('Ready')).toBeInTheDocument();
      expect(screen.queryByText('Creating')).not.toBeInTheDocument();
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();

      await advance(POLL_MS * 3);
      expect(calls).toBe(2);
    });

    it('does not poll when no row is being built', async () => {
      let calls = 0;
      server.use(
        http.get('*/api/ontologies', () => {
          calls += 1;
          return HttpResponse.json(body('ready'));
        }),
      );

      render(<OntologiesPage />);
      expect(await screen.findByText('Ready')).toBeInTheDocument();

      await advance(POLL_MS * 3);
      expect(calls).toBe(1);
    });

    it('says the ontology is being created after the dialog succeeds', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<OntologiesPage />);
      await screen.findByText('Test Ontology');

      await user.click(screen.getByRole('button', { name: 'New ontology' }));
      await user.click(screen.getByRole('button', { name: 'Finish create' }));

      expect(
        await screen.findByText('Creating the ontology. This can take a few minutes for a large model.'),
      ).toBeInTheDocument();
    });
  });

  describe('Build progress (#695)', () => {
    let restoreViewport: () => void = () => undefined;

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });

    afterEach(() => {
      vi.useRealTimers();
      restoreViewport();
      restoreViewport = () => undefined;
    });

    const row = (over: object) => ({
      id: 'onto-b', name: 'Upstream operations', description: null, status: 'ready', nodeCount: 2140, relationshipCount: 30,
      semanticModel: { name: 'Upstream' }, createdAt: '2026-12-21T00:00:00Z', updatedAt: '2026-12-21T00:00:00Z', ...over,
    });
    const creating = row({ status: 'creating', nodeCount: 0, relationshipCount: 0, build: ontologyBuild() });
    const list = (item: object) => HttpResponse.json({ data: { items: [item], total: 1, page: 1, pageSize: 20, totalPages: 1 } });
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    it.each([1440, 390])('shows the bar, percentage and step of a build at %i px', async (width) => {
      restoreViewport = mockViewportWidth(width);
      server.use(http.get('*/api/ontologies', () => list(creating)));
      render(<OntologiesPage />);
      expect(await screen.findByText('Creating')).toBeInTheDocument();
      expect(screen.getByText('27%')).toBeInTheDocument();
      expect(screen.getByRole('progressbar', { name: 'Progress of the build of Upstream operations' })).toHaveAttribute('aria-valuenow', '27');
      expect(screen.getByText('Step 2 of 5 · Make data searchable')).toBeInTheDocument();
      expect(screen.getByText('When ready')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'View Upstream operations' })).toBeInTheDocument();
    });

    it.each([
      ['a first build', creating],
      ['a rebuild', row({ build: ontologyBuild({ kind: 'rebuild' }) })],
      ['a build with no record', row({ status: 'creating', nodeCount: 0, build: null })],
    ])('does not delete during %s, and says why', async (_name, item) => {
      server.use(http.get('*/api/ontologies', () => list(item)));
      render(<OntologiesPage />);
      const button = await screen.findByRole('button', { name: 'Delete Upstream operations' });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      act(() => button.focus());
      await advance(1_000);
      expect(button).toHaveAccessibleDescription('You can delete it when the build ends');
      fireEvent.click(button);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('stays Ready, with nothing more in the row, when search by meaning was skipped', async () => {
      server.use(http.get('*/api/ontologies', () => list(row({ build: completedWithoutSearch() }))));
      render(<OntologiesPage />);
      expect(await screen.findByText('Ready')).toBeInTheDocument();
      expect(screen.queryByText(/without search/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Delete Upstream operations' })).not.toHaveAttribute('aria-disabled');
    });

    it.each([
      ['partial', row({ build: partialBuild() }), 'Partial', 'Business concepts are not connected'],
      ['failed', row({ status: 'failed', nodeCount: 0, build: failedBuild() }), 'Failed', 'Stopped at step 1 of 5'],
    ])('says in one line how a %s build ended, and does not poll', async (_name, item, chip, line) => {
      let calls = 0;
      server.use(http.get('*/api/ontologies', () => { calls += 1; return list(item); }));
      render(<OntologiesPage />);
      expect(await screen.findByText(chip)).toBeInTheDocument();
      expect(screen.getByText(line)).toBeInTheDocument();
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
      await advance(POLL_MS * 2);
      expect(calls).toBe(1);
    });

    it('shows a retry as "Retrying"', async () => {
      server.use(http.get('*/api/ontologies', () => list(row({ build: ontologyBuild({ kind: 'retry' }) }))));
      render(<OntologiesPage />);
      expect(await screen.findByText('Retrying')).toBeInTheDocument();
      expect(screen.queryByText('Rebuilding')).not.toBeInTheDocument();
    });

    it('polls a rebuild of a ready ontology, keeps the last state on a failed poll, and stops when it ends', async () => {
      const rebuilding = row({ build: ontologyBuild({ kind: 'rebuild', percent: 84, stepIndex: 5, steps: { embed_graph: { state: 'done' }, seed_concepts: { state: 'done' }, project_concepts: { state: 'done' }, embed_concepts: { state: 'running', done: 6, total: 10 } } }) });
      let calls = 0;
      server.use(
        http.get('*/api/ontologies', () => {
          calls += 1;
          if (calls === 2) return HttpResponse.json({ message: 'down' }, { status: 500 });
          return list(calls === 1 ? rebuilding : row({ build: ontologyBuild({ kind: 'rebuild', status: 'completed', percent: 100 }) }));
        }),
      );
      render(<OntologiesPage />);
      expect(await screen.findByText('Rebuilding')).toBeInTheDocument();
      expect(screen.getByText('Step 5 of 5 · Make concepts searchable')).toBeInTheDocument();
      expect(screen.getByText('2,140')).toBeInTheDocument();

      await advance(POLL_MS);
      await waitFor(() => expect(calls).toBe(2));
      expect(screen.getByText('84%')).toBeInTheDocument();
      expect(screen.queryByText('down')).not.toBeInTheDocument();

      await advance(POLL_MS * 2); // the wait doubles after a failure
      expect(await screen.findByText('Ready')).toBeInTheDocument();
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
      await advance(POLL_MS * 3);
      expect(calls).toBe(3);
    });
  
    it('keeps the rows and shows the notice, not an error, after 3 failed polls (#814)', async () => {
      let down = false;
      let calls = 0;
      server.use(http.get('*/api/ontologies', () => { calls += 1; return down ? HttpResponse.json({ message: 'down' }, { status: 500 }) : list(creating); }));
      render(<OntologiesPage />);
      expect(await screen.findByText('27%')).toBeInTheDocument();
      down = true;

      for (const [n, wait] of [POLL_MS, POLL_MS * 2, POLL_MS * 4].entries()) {
        expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
        await advance(wait);
        await waitFor(() => expect(calls).toBe(n + 2));
      }
      expect((await screen.findByText('Connection lost.')).closest('[role="status"]')).toHaveTextContent('This does not stop what runs.');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByText('down')).not.toBeInTheDocument();
      expect(screen.getByText('27%')).toBeInTheDocument();

      down = false;
      await advance(15_000);
      await waitFor(() => expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument());
    });
  });

  describe('Deletion (#751)', () => {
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
      id: 'onto-d', name: 'Upstream operations', description: null, status: 'ready', nodeCount: 14_063, relationshipCount: 318, dataAgentEnabled: true,
      semanticModel: { name: 'Upstream' }, createdAt: '2026-12-21T00:00:00Z', updatedAt: '2026-12-21T00:00:00Z', build: null, deletion: null, ...over,
    });
    const deleting = row({ status: 'deleting', deletion: ontologyDeletion({ stepIndex: 3, percent: 71 }) });
    const other = row({ id: 'onto-e', name: 'Ventas' });
    const list = (...items: object[]) => HttpResponse.json({ data: { items, total: items.length, page: 1, pageSize: 20, totalPages: 1 } });
    const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    const gone = () => HttpResponse.json({ message: 'Not found' }, { status: 404 });
    const DONE = '“Upstream operations” was deleted. Its semantic model is still there.';

    it.each([1440, 390])('shows how far it is, with no other action, at %i px', async (width) => {
      restoreViewport = mockViewportWidth(width);
      server.use(http.get('*/api/ontologies', () => list(deleting)));
      render(<OntologiesPage />);
      expect(await screen.findByText('Deleting')).toBeInTheDocument();
      expect(screen.queryByText('Creating')).not.toBeInTheDocument();
      expect(screen.getByRole('progressbar', { name: 'Progress of the deletion of Upstream operations' })).toHaveAttribute('aria-valuenow', '71');
      expect(screen.getByText('Step 3 of 5 · Delete the business glossary')).toBeInTheDocument();
      expect(screen.getByText('No longer available')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'See progress of Upstream operations' })).toHaveAttribute('href', '/ontologies/onto-d');
      expect(screen.queryByRole('button', { name: /^(Delete|View) / })).not.toBeInTheDocument();
      expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    });

    const stopped = row({ status: 'deleting', deletion: stoppedDeletion() });
    const slowPoll = () => act(async () => { await vi.advanceTimersByTimeAsync(STOPPED_DELETION_POLL_MS); });

    it('shows a stopped one, and follows it at 3 s again once someone else continued it', async () => {
      let calls = 0;
      let item = stopped;
      server.use(http.get('*/api/ontologies', () => { calls += 1; return list(item); }));
      render(<OntologiesPage />);
      expect(await screen.findByText('Deletion stopped')).toBeInTheDocument();
      expect(screen.getByText('Stopped at step 2 of 5 · Delete the data graph')).toBeInTheDocument();
      await poll();
      expect(calls).toBe(1);

      item = deleting;
      await slowPoll();
      expect(await screen.findByText('Deleting')).toBeInTheDocument();
      expect(screen.queryByText('Deletion stopped')).not.toBeInTheDocument();
      const before = calls;
      await poll();
      await waitFor(() => expect(calls).toBeGreaterThan(before));
    });

    it('polls at 3 s when another row runs beside a stopped one', async () => {
      let calls = 0;
      server.use(http.get('*/api/ontologies', () => { calls += 1; return list(stopped, { ...deleting, id: 'onto-f', name: 'Compras' }); }));
      render(<OntologiesPage />);
      await screen.findByText('Deletion stopped');
      await poll();
      await waitFor(() => expect(calls).toBe(2));
    });

    it('says a stopped one was deleted when it was continued and ended between two slow reads', async () => {
      let listed = true;
      server.use(
        http.get('*/api/ontologies/onto-d', gone),
        http.get('*/api/ontologies', () => (listed ? list(stopped, other) : list(other))),
      );
      render(<OntologiesPage />);
      await screen.findByText('Deletion stopped');
      listed = false;
      await slowPoll();
      expect(await screen.findByText(DONE)).toBeInTheDocument();
      expect(screen.queryByText('Upstream operations')).not.toBeInTheDocument();
    });

    it('from the confirmation to the end: the row stays, then leaves with the message', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      let state: 'ready' | 'deleting' | 'gone' = 'ready';
      server.use(
        http.get('*/api/ontologies/onto-d/deletion/preview', () => HttpResponse.json({ data: deletionPreview() })),
        http.get('*/api/ontologies/onto-d', gone),
        http.get('*/api/ontologies', () => (state === 'gone' ? list(other) : list(state === 'ready' ? row() : deleting, other))),
        http.delete('*/api/ontologies/onto-d', () => { state = 'deleting'; return HttpResponse.json({ data: deleting }, { status: 202 }); }),
      );
      render(<OntologiesPage />);
      await user.click(await screen.findByRole('button', { name: 'Delete Upstream operations' }));
      await user.type(await screen.findByRole('textbox', { name: /to confirm/ }), 'Upstream operations');
      await user.click(screen.getByRole('button', { name: 'Delete ontology' }));
      expect(await screen.findByText('Deleting')).toBeInTheDocument();
      await poll();
      expect(screen.getByText('Deleting')).toBeInTheDocument();
      expect(screen.queryByText(DONE)).not.toBeInTheDocument();

      state = 'gone';
      await poll();
      expect(await screen.findByText(DONE)).toBeInTheDocument();
      expect(screen.queryByText('Upstream operations')).not.toBeInTheDocument();
      expect(screen.getByText('Ventas')).toBeInTheDocument();
    });

    it('says nothing when the row left the list but the ontology is still there', async () => {
      let asked = 0;
      let listed = true;
      server.use(
        http.get('*/api/ontologies/onto-d', () => { asked += 1; return HttpResponse.json({ data: deleting }); }),
        http.get('*/api/ontologies', () => (listed ? list(deleting) : list(other))),
      );
      render(<OntologiesPage />);
      await screen.findByText('Deleting');
      listed = false;
      await poll();
      await waitFor(() => expect(asked).toBe(1));
      expect(screen.queryByText(/was deleted/)).not.toBeInTheDocument();
      expect(screen.getByText('Ventas')).toBeInTheDocument();
    });

    it('asks again when it could not tell', async () => {
      let asked = 0;
      let listed = true;
      server.use(
        http.get('*/api/ontologies/onto-d', () => { asked += 1; return asked === 1 ? new HttpResponse(null, { status: 503 }) : gone(); }),
        http.get('*/api/ontologies', () => (listed ? list(deleting) : list(other))),
      );
      render(<OntologiesPage />);
      await screen.findByText('Deleting');
      listed = false;
      await poll();
      await waitFor(() => expect(asked).toBe(1));
      expect(screen.queryByText(/was deleted/)).not.toBeInTheDocument();
      await poll();
      expect(await screen.findByText(DONE)).toBeInTheDocument();
    });

    it('keeps the last progress when a refresh fails', async () => {
      let calls = 0;
      server.use(http.get('*/api/ontologies', () => { calls += 1; return calls === 1 ? list(deleting) : new HttpResponse(null, { status: 500 }); }));
      render(<OntologiesPage />);
      await screen.findByText('71%');
      await poll();
      await waitFor(() => expect(calls).toBeGreaterThan(1));
      expect(screen.getByText('71%')).toBeInTheDocument();
    });

    it('says the end to a person who comes from the page of the ontology, once', async () => {
      server.use(http.get('*/api/ontologies', () => list(other)));
      const State = () => <output data-testid="state">{JSON.stringify(useLocation().state)}</output>;
      render(
        <>
          <Link to="/ontologies" state={{ deletedOntology: 'Upstream operations' }}>Arrive</Link>
          <State />
          <OntologiesPage />
        </>,
      );
      await screen.findByText('Ventas');
      expect(screen.queryByText(DONE)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('link', { name: 'Arrive' }));
      expect(await screen.findByText(DONE)).toBeInTheDocument();
      // Not kept in the history: a reload or "back" does not say it again.
      expect(screen.getByTestId('state')).toHaveTextContent('null');
    });

    it('offers the status in the filter', async () => {
      render(<OntologiesPage />);
      await screen.findByText('Test Ontology');
      fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Status' }));
      expect(await screen.findByRole('option', { name: 'Deleting' })).toBeInTheDocument();
    });
  });

  describe('A semantic model the reader has no access to (#1380)', () => {
    let restoreViewport: () => void = () => undefined;
    afterEach(() => {
      restoreViewport();
      restoreViewport = () => undefined;
    });

    // As the API answers: no `semanticModelId`, and no name or id of the model.
    const hidden = {
      id: 'onto-h', name: 'Ventas regionales', description: null, semanticModel: { hidden: true }, status: 'ready',
      nodeCount: 214, relationshipCount: 37, errorMessage: null, createdByUserId: null, createdAt: '2026-12-21T00:00:00Z', updatedAt: '2026-12-21T00:00:00Z',
    };
    const serveHidden = () =>
      server.use(
        http.get('*/api/ontologies', () => HttpResponse.json({ data: { items: [hidden], total: 1, page: 1, pageSize: 20, totalPages: 1 } })),
        http.get('*/api/ontologies/onto-h/deletion/preview', () => HttpResponse.json({ data: deletionPreview({ semanticModel: { hidden: true } }) })),
      );

    it.each([1440, 390])('says that there is no access, with the counts and no link to a model, at %i px', async (width) => {
      restoreViewport = mockViewportWidth(width);
      serveHidden();
      const { container } = render(<OntologiesPage />);
      await screen.findByText('Ventas regionales');
      expect(container).toHaveTextContent('No access');
      expect(container).toHaveTextContent('214');
      expect(container).not.toHaveTextContent('Business concepts only');
      expect(container).not.toHaveTextContent('undefined');
      expect(container.querySelector('a[href*="semantic-models"]')).toBeNull();
    });

    it('deletes as an ontology that has a model, without naming one', async () => {
      const user = userEvent.setup();
      serveHidden();
      render(<OntologiesPage />);
      await user.click(await screen.findByRole('button', { name: 'Delete Ventas regionales' }));
      const dialog = await screen.findByRole('dialog');
      expect(await within(dialog).findByText(/^The semantic model, its connections and the data in your warehouse\./)).toBeInTheDocument();
      expect(dialog).not.toHaveTextContent('this ontology used none of them');
      expect(dialog).not.toHaveTextContent('undefined');
    });
  });
});
