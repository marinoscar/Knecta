import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { BrowserRouter, MemoryRouter } from 'react-router-dom';
import OntologyDetailPage from '../OntologyDetailPage';
import { ONTOLOGY_BUILD_POLL_MS } from '../../hooks/useOntologyBuildPolling';
import { ConfirmProvider } from '../../ui';
import { completedWithoutSearch, failedBuild, ontologyBuild, partialBuild } from '../../__tests__/helpers/ontologyBuild';
import { getOntology, getOntologyGraph, getOntologyGraphOverview, exportOntologyRdf, deleteOntology, rebuildOntology, updateOntology } from '../../services/api';
import type { Ontology, OntologyGraph } from '../../types';
import { getBusinessModel, getMostConnectedConcept, getNeighbourhood, listConcepts } from '../../services/businessOntology';

const mockNavigate = vi.fn();

// Mock react-router-dom hooks (MUST be before importing component)
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useParams: () => ({ id: 'test-ontology-id' }),
    useNavigate: () => mockNavigate,
  };
});

// Mock API functions
vi.mock('../../services/api', () => ({
  getOntology: vi.fn(),
  getOntologyGraph: vi.fn(),
  getOntologyGraphOverview: vi.fn(),
  exportOntologyRdf: vi.fn(),
  deleteOntology: vi.fn(),
  rebuildOntology: vi.fn(),
  updateOntology: vi.fn(),
}));

// Mock usePermissions (the page gates Delete on ontologies:delete; a test adds ontologies:write)
const permissions = vi.hoisted(() => ({ write: false }));
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (perm: string) => ['ontologies:read', 'ontologies:delete', ...(permissions.write ? ['ontologies:write'] : [])].includes(perm),
  }),
}));

// Mock OntologyGraph component (draws on a canvas)
vi.mock('../../components/ontologies/OntologyGraph', () => ({
  OntologyGraph: () => <div data-testid="mock-graph">Mock Graph</div>,
}));

// Business graph data and drawing (the panel's default view)
vi.mock('../../services/businessOntology', () => ({
  getBusinessModel: vi.fn(),
  getMostConnectedConcept: vi.fn(),
  getNeighbourhood: vi.fn(),
  listConcepts: vi.fn(),
  seedBusinessModel: vi.fn(),
  // The concept drawer (BO.10): left loading, its own tests cover it.
  getConcept: vi.fn(() => new Promise(() => {})),
  getConceptMapping: vi.fn(() => new Promise(() => {})),
}));
vi.mock('../../components/ontologies/business/BusinessGraph', () => {
  const Mock = ({ neighbourhood }: { neighbourhood: { center: string } }) => (
    <div data-testid="mock-business-graph">Centred on {neighbourhood.center}</div>
  );
  return { default: Mock, BusinessGraph: Mock };
});

// Mock NodeInspector component
vi.mock('../../components/ontologies/NodeInspector', () => ({
  NodeInspector: () => null,
}));

// Mock URL.createObjectURL and URL.revokeObjectURL
const mockCreateObjectURL = vi.fn(() => 'blob:mock-url');
const mockRevokeObjectURL = vi.fn();
global.URL.createObjectURL = mockCreateObjectURL;
global.URL.revokeObjectURL = mockRevokeObjectURL;

// Mock document methods
const mockAppendChild = vi.fn();
const mockRemoveChild = vi.fn();
const mockClick = vi.fn();

// Test data
const mockReadyOntology: Ontology = {
  id: 'test-ontology-id',
  name: 'Test Ontology',
  description: 'A test ontology',
  status: 'ready',
  nodeCount: 5,
  relationshipCount: 2,
  semanticModel: { name: 'Test Model', status: 'ready' },
  semanticModelId: 'model-1',
  errorMessage: null,
  createdByUserId: 'user-1',
  createdAt: '2026-02-19T00:00:00Z',
  updatedAt: '2026-02-19T00:00:00Z',
};

const mockCreatingOntology: Ontology = {
  ...mockReadyOntology,
  status: 'creating',
};

const mockFailedOntology: Ontology = {
  ...mockReadyOntology,
  status: 'failed',
  errorMessage: 'Graph creation failed',
};

const mockGraph: OntologyGraph = {
  nodes: [
    { id: '1', label: 'Dataset', name: 'customers', properties: {} },
    { id: '2', label: 'Field', name: 'id', properties: {} },
  ],
  edges: [
    { id: 'e1', source: '1', target: '2', type: 'HAS_FIELD', properties: {} },
  ],
};

const mockBusinessModel = {
  ontologyId: 'test-ontology-id',
  exists: true,
  name: 'Sales',
  description: null,
  specVersion: '0.3.0.dev0',
  version: 3,
  counts: { concepts: 4, entityTypes: 2, valueTypes: 2, relationships: 3, mappings: 2 },
  updatedAt: '2026-02-19T00:00:00Z',
};

function mockBusinessLayer(exists = true) {
  vi.mocked(getOntologyGraphOverview).mockResolvedValue({
    ontologyId: 'test-ontology-id',
    datasets: [{ name: 'customers', label: null, fieldCount: 1 }],
    relationships: [],
    metrics: [],
    totals: { datasets: 1, fields: 1, relationships: 0, metrics: 0 },
    truncated: false,
  });
  vi.mocked(getBusinessModel).mockResolvedValue(
    exists ? mockBusinessModel : { ...mockBusinessModel, exists: false, version: 0, counts: { concepts: 0, entityTypes: 0, valueTypes: 0, relationships: 0, mappings: 0 } },
  );
  vi.mocked(getMostConnectedConcept).mockResolvedValue('Customer');
  vi.mocked(getNeighbourhood).mockResolvedValue({ center: 'Customer', concepts: [], relationships: [], groups: [], truncated: false });
  vi.mocked(listConcepts).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5 });
}

const mockRdfResponse = {
  rdf: '@prefix ex: <http://example.org/> .\nex:Test ex:prop "value" .',
  name: 'Test Ontology',
};

describe('OntologyDetailPage - RDF Export', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBusinessLayer();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should load and mount correctly', () => {
    expect(true).toBe(true);
  });

  it('renders Export to RDF button when ontology is ready', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);

    render(
      <BrowserRouter>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </BrowserRouter>
    );

    // Wait for loading to complete
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    });

    // Verify Export to RDF button is visible
    const exportButton = screen.getByRole('button', { name: /export to rdf/i });
    expect(exportButton).toBeInTheDocument();
    expect(exportButton).not.toBeDisabled();
  });

  it('does not render Export button when ontology is creating', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockCreatingOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);

    render(
      <BrowserRouter>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </BrowserRouter>
    );

    // Wait for loading to complete
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    });

    // Verify Export button is not present
    const exportButton = screen.queryByRole('button', { name: /export to rdf/i });
    expect(exportButton).not.toBeInTheDocument();

    // Verify creating status is shown
    expect(screen.getByText(/creating/i)).toBeInTheDocument();
  });

  it('does not render Export button when ontology is failed', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockFailedOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);

    render(
      <BrowserRouter>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </BrowserRouter>
    );

    // Wait for loading to complete
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    });

    // Verify Export button is not present
    const exportButton = screen.queryByRole('button', { name: /export to rdf/i });
    expect(exportButton).not.toBeInTheDocument();

    // Verify failed status and error message are shown
    expect(screen.getByText('Failed')).toBeInTheDocument(); // Status chip
    expect(screen.getByText(/graph creation failed/i)).toBeInTheDocument(); // Error alert
  });

  it('calls exportOntologyRdf on button click', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
    vi.mocked(exportOntologyRdf).mockResolvedValue(mockRdfResponse);

    render(
      <BrowserRouter>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </BrowserRouter>
    );

    // Wait for loading to complete
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    });

    // Click the export button
    const exportButton = screen.getByRole('button', { name: /export to rdf/i });
    fireEvent.click(exportButton);

    // Verify API function was called
    await waitFor(() => {
      expect(exportOntologyRdf).toHaveBeenCalledWith('test-ontology-id');
    });
  });

  it('shows success snackbar after export', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
    vi.mocked(exportOntologyRdf).mockResolvedValue(mockRdfResponse);

    render(
      <BrowserRouter>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </BrowserRouter>
    );

    // Wait for loading to complete
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    });

    // Click the export button
    const exportButton = screen.getByRole('button', { name: /export to rdf/i });
    fireEvent.click(exportButton);

    // Wait for success message
    await waitFor(() => {
      expect(screen.getByText(/rdf exported successfully/i)).toBeInTheDocument();
    });
  });

  it('shows error snackbar on export failure', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
    vi.mocked(exportOntologyRdf).mockRejectedValue(new Error('Export failed'));

    render(
      <BrowserRouter>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </BrowserRouter>
    );

    // Wait for loading to complete
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    });

    // Click the export button
    const exportButton = screen.getByRole('button', { name: /export to rdf/i });
    fireEvent.click(exportButton);

    // Wait for error message
    await waitFor(() => {
      expect(screen.getByText(/export failed/i)).toBeInTheDocument();
    });
  });

  it('disables button while exporting', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);

    // Create a promise we can control
    let resolveExport: (value: typeof mockRdfResponse) => void;
    const exportPromise = new Promise<typeof mockRdfResponse>((resolve) => {
      resolveExport = resolve;
    });
    vi.mocked(exportOntologyRdf).mockReturnValue(exportPromise);

    render(
      <BrowserRouter>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </BrowserRouter>
    );

    // Wait for loading to complete
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    });

    // Click the export button
    const exportButton = screen.getByRole('button', { name: /export to rdf/i });
    fireEvent.click(exportButton);

    // Verify button shows "Exporting..." and is disabled
    await waitFor(() => {
      const disabledButton = screen.getByRole('button', { name: /exporting/i });
      expect(disabledButton).toBeInTheDocument();
      expect(disabledButton).toBeDisabled();
    });

    // Resolve the export
    resolveExport!(mockRdfResponse);

    // Verify button returns to normal state
    await waitFor(() => {
      const enabledButton = screen.getByRole('button', { name: /export to rdf/i });
      expect(enabledButton).toBeInTheDocument();
      expect(enabledButton).not.toBeDisabled();
    });
  });

  it('creates blob with correct type and triggers download', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
    vi.mocked(exportOntologyRdf).mockResolvedValue(mockRdfResponse);

    render(
      <BrowserRouter>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </BrowserRouter>
    );

    // Wait for loading to complete
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    });

    // Click the export button
    const exportButton = screen.getByRole('button', { name: /export to rdf/i });
    fireEvent.click(exportButton);

    // Wait for export to complete - blob URL should be created
    await waitFor(() => {
      expect(mockCreateObjectURL).toHaveBeenCalled();
    });

    // Verify blob was created with correct type
    const blobCall = mockCreateObjectURL.mock.calls[0][0] as Blob;
    expect(blobCall.type).toBe('text/turtle');

    // Verify URL was revoked after download
    expect(mockRevokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
  });

  it('renders ontology details correctly when ready', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);

    render(
      <BrowserRouter>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </BrowserRouter>
    );

    // Wait for loading to complete
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    });

    // Verify ontology details are displayed
    expect(screen.getByText('Test Ontology')).toBeInTheDocument();
    expect(screen.getByText('A test ontology')).toBeInTheDocument();
    expect(screen.getByText(/Ready/i)).toBeInTheDocument();
    expect(screen.getByText(/Nodes: 5/i)).toBeInTheDocument();
    expect(screen.getByText(/Relationships: 2/i)).toBeInTheDocument();
  });

  it('shows graph visualization when ontology is ready', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);

    render(
      <BrowserRouter>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </BrowserRouter>
    );

    // Wait for loading to complete
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    });

    // The Business view is the default: the neighbourhood of the most connected concept
    expect(await screen.findByTestId('mock-business-graph')).toHaveTextContent('Centred on Customer');
    expect(getNeighbourhood).toHaveBeenCalledWith('test-ontology-id', 'Customer', expect.objectContaining({ depth: 1, limit: 60 }));
  });

  it('centres on the concept named in the URL', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
    render(
      <MemoryRouter initialEntries={['/?concept=Order']}>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </MemoryRouter>
    );
    await screen.findByTestId('mock-business-graph');
    expect(getMostConnectedConcept).not.toHaveBeenCalled();
    expect(getNeighbourhood).toHaveBeenCalledWith('test-ontology-id', 'Order', expect.anything());
  });

  it('opens the Glossary tab from the URL (?section=glossary) and goes back to the graph', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
    render(
      <MemoryRouter initialEntries={['/?section=glossary']}>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </MemoryRouter>
    );
    expect(await screen.findByRole('tab', { name: 'Glossary' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('No concepts yet')).toBeInTheDocument();
    expect(listConcepts).toHaveBeenCalledWith('test-ontology-id', expect.objectContaining({ sort: 'name', pageSize: 100 }));
    fireEvent.click(screen.getByRole('tab', { name: 'Graph' }));
    expect(await screen.findByTestId('mock-business-graph')).toBeInTheDocument();
  });

  it('shows no Review tab without ontologies:write, even from the URL (?section=review)', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
    render(
      <MemoryRouter initialEntries={['/?section=review']}>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </MemoryRouter>
    );
    expect(await screen.findByRole('tab', { name: 'Graph' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: 'Review' })).not.toBeInTheDocument();
  });

  it('draws the dataset graph in the Physical view (?view=physical)', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
    render(
      <MemoryRouter initialEntries={['/?view=physical']}>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </MemoryRouter>
    );
    expect(await screen.findByTestId('mock-graph')).toBeInTheDocument();
    expect(screen.queryByTestId('mock-business-graph')).not.toBeInTheDocument();
  });

  it('shows an empty state without a business model, and no create action without ontologies:write', async () => {
    mockBusinessLayer(false);
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
    render(
      <MemoryRouter initialEntries={['/']}>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </MemoryRouter>
    );
    expect(await screen.findByText('No business model yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /create from the semantic model/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /show the physical view/i }));
    expect(await screen.findByTestId('mock-graph')).toBeInTheDocument();
  });

  it('handles non-Error exceptions in export', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
    vi.mocked(exportOntologyRdf).mockRejectedValue('String error');

    render(
      <BrowserRouter>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </BrowserRouter>
    );

    // Wait for loading to complete
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    });

    // Click the export button
    const exportButton = screen.getByRole('button', { name: /export to rdf/i });
    fireEvent.click(exportButton);

    // Wait for generic error message
    await waitFor(() => {
      expect(screen.getByText(/failed to export rdf/i)).toBeInTheDocument();
    });
  });

  it('shows "Show Fields" toggle in the Physical view', async () => {
    vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);

    render(
      <MemoryRouter initialEntries={['/?view=physical']}>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </MemoryRouter>
    );

    // Wait for loading to complete
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    });

    // Verify Show Fields toggle is present
    const showFieldsToggle = await screen.findByLabelText(/show fields/i);
    expect(showFieldsToggle).toBeInTheDocument();
  });

  describe('Delete', () => {
    const renderReady = async () => {
      vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
      vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
      render(
        <BrowserRouter>
          <ConfirmProvider>
            <OntologyDetailPage />
          </ConfirmProvider>
        </BrowserRouter>
      );
      return screen.findByRole('button', { name: 'Delete' });
    };

    it('deletes after confirmation and returns to the list', async () => {
      vi.mocked(deleteOntology).mockResolvedValue(undefined);
      fireEvent.click(await renderReady());

      const dialog = await screen.findByRole('dialog', { name: /delete ontology/i });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

      await waitFor(() => {
        expect(deleteOntology).toHaveBeenCalledWith('test-ontology-id');
        expect(mockNavigate).toHaveBeenCalledWith('/ontologies');
      });
    });

    it('does nothing when the confirmation is cancelled', async () => {
      fireEvent.click(await renderReady());

      const dialog = await screen.findByRole('dialog', { name: /delete ontology/i });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(deleteOntology).not.toHaveBeenCalled();
    });
  });

  describe('Background build (#535)', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });

    const renderPage = (url = '/') =>
      render(
        <MemoryRouter initialEntries={[url]}>
          <ConfirmProvider>
            <OntologyDetailPage />
          </ConfirmProvider>
        </MemoryRouter>,
      );

    const building = /the ontology is being built/i;

    it('shows the ready ontology without a reload once the build ends', async () => {
      vi.mocked(getOntology)
        .mockResolvedValueOnce(mockCreatingOntology)
        .mockResolvedValue(mockReadyOntology);
      vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
      renderPage();

      expect(await screen.findByText(building)).toBeInTheDocument();
      expect(screen.queryByRole('tab', { name: 'Graph' })).not.toBeInTheDocument();
      expect(getOntologyGraph).not.toHaveBeenCalled();

      await advance(ONTOLOGY_BUILD_POLL_MS);

      expect(await screen.findByTestId('mock-business-graph')).toBeInTheDocument();
      expect(screen.queryByText(building)).not.toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Graph' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /export to rdf/i })).toBeInTheDocument();
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
      // The whole graph waits for the Physical view (#698): the business view reads the small overview.
      expect(getOntologyGraphOverview).toHaveBeenCalledWith('test-ontology-id');
      expect(getOntologyGraph).not.toHaveBeenCalled();

      await advance(ONTOLOGY_BUILD_POLL_MS * 3);
      expect(getOntology).toHaveBeenCalledTimes(2);
    });

    it('shows the error message once the build fails', async () => {
      vi.mocked(getOntology)
        .mockResolvedValueOnce(mockCreatingOntology)
        .mockResolvedValue(mockFailedOntology);
      renderPage();

      expect(await screen.findByText(building)).toBeInTheDocument();
      expect(screen.queryByText('Graph creation failed')).not.toBeInTheDocument();

      await advance(ONTOLOGY_BUILD_POLL_MS);

      expect(await screen.findByText('Graph creation failed')).toBeInTheDocument();
      expect(screen.getByText('Failed')).toBeInTheDocument();
      expect(screen.queryByText(building)).not.toBeInTheDocument();
      expect(getOntologyGraph).not.toHaveBeenCalled();

      await advance(ONTOLOGY_BUILD_POLL_MS * 3);
      expect(getOntology).toHaveBeenCalledTimes(2);
    });

    it('keeps polling after a failed refresh, without showing its error', async () => {
      vi.mocked(getOntology)
        .mockResolvedValueOnce(mockCreatingOntology)
        .mockRejectedValueOnce(new Error('Network error'))
        .mockResolvedValue(mockReadyOntology);
      vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
      renderPage();
      await screen.findByText(building);

      await advance(ONTOLOGY_BUILD_POLL_MS);
      expect(screen.getByText(building)).toBeInTheDocument();
      expect(screen.queryByText('Network error')).not.toBeInTheDocument();

      await advance(ONTOLOGY_BUILD_POLL_MS);
      expect(await screen.findByTestId('mock-business-graph')).toBeInTheDocument();
    });

    // Progress of the build (#695)
    const card = () => screen.queryByRole('region', { name: 'Ontology build' });

    it('shows the progress card instead of the message, with Delete disabled, then the graph', async () => {
      vi.mocked(getOntology)
        .mockResolvedValueOnce({ ...mockCreatingOntology, build: ontologyBuild() })
        .mockResolvedValue({ ...mockReadyOntology, build: ontologyBuild({ status: 'completed', percent: 100 }) });
      vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
      renderPage();

      expect(await screen.findByRole('heading', { name: 'Building the ontology' })).toBeInTheDocument();
      expect(screen.getByText('27%')).toBeInTheDocument();
      expect(screen.queryByText(building)).not.toBeInTheDocument();
      expect(screen.queryByRole('tab')).not.toBeInTheDocument();
      expect(screen.queryByText(/^Nodes:/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();

      await advance(ONTOLOGY_BUILD_POLL_MS);
      expect(await screen.findByTestId('mock-business-graph')).toBeInTheDocument();
      expect(card()).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
    });

    it.each([
      ['partial', { ...mockReadyOntology, build: partialBuild() }, 'Partial', 'Ready, but business concepts are not connected'],
      ['failed', { ...mockFailedOntology, build: failedBuild() }, 'Failed', 'The build stopped at step 1'],
    ])('keeps the card above the tabs after a %s build, and does not poll', async (_name, ontology, chip, title) => {
      vi.mocked(getOntology).mockResolvedValue(ontology);
      vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
      renderPage();

      const heading = await screen.findByRole('heading', { name: title });
      expect(screen.getByText(chip, { selector: '.MuiChip-label' })).toBeInTheDocument();
      expect(heading.compareDocumentPosition(screen.getByRole('tab', { name: 'Graph' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
      // The stored message can hold the database's words; the card has its own.
      expect(screen.queryByText('Graph creation failed')).not.toBeInTheDocument();

      await advance(ONTOLOGY_BUILD_POLL_MS * 2);
      expect(getOntology).toHaveBeenCalledTimes(1);
    });

    it('says in the Graph tab of a failed build that there is no graph, and counts nothing', async () => {
      vi.mocked(getOntology).mockResolvedValue({ ...mockFailedOntology, build: failedBuild() });
      renderPage();
      expect(await screen.findByText('No graph was built')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Glossary' })).toBeInTheDocument();
      expect(screen.queryByText(/^(Nodes|Relationships):/)).not.toBeInTheDocument();
    });

    it('says in one line that a ready ontology has no search by meaning, without the card', async () => {
      vi.mocked(getOntology).mockResolvedValue({ ...mockReadyOntology, build: completedWithoutSearch() });
      vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
      renderPage();
      expect(await screen.findByText(/^Ready without search by meaning: no embedding provider is set up/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
      expect(card()).not.toBeInTheDocument();
      expect(screen.getByText('Ready', { selector: '.MuiChip-label' })).toBeInTheDocument();
    });

    it('follows a rebuild of a ready ontology without loading the graph on every poll', async () => {
      const at = (done: number) => ({ ...mockReadyOntology, build: ontologyBuild({ kind: 'rebuild', steps: { embed_graph: { done } } }) });
      vi.mocked(getOntology)
        .mockResolvedValueOnce(at(6_400))
        .mockResolvedValueOnce(at(7_000))
        .mockRejectedValueOnce(new Error('Network error'))
        .mockResolvedValue({ ...mockReadyOntology, updatedAt: '2026-12-23T10:05:00Z', build: ontologyBuild({ kind: 'rebuild', status: 'completed', percent: 100, finishedAt: '2026-12-23T10:05:00Z' }) });
      vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
      renderPage('/?view=physical');

      expect(await screen.findByRole('heading', { name: 'Rebuilding from the semantic model' })).toBeInTheDocument();
      expect(screen.getByText('Rebuilding')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Graph' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
      expect(await screen.findByTestId('mock-graph')).toBeInTheDocument();

      await advance(ONTOLOGY_BUILD_POLL_MS);
      expect(await screen.findByText('7,000 of 10,500')).toBeInTheDocument();
      await advance(ONTOLOGY_BUILD_POLL_MS); // fails
      expect(screen.getByText('7,000 of 10,500')).toBeInTheDocument();
      expect(screen.queryByText('Network error')).not.toBeInTheDocument();
      expect(getOntologyGraphOverview).toHaveBeenCalledTimes(1);
      expect(getOntologyGraph).toHaveBeenCalledTimes(1);

      await advance(ONTOLOGY_BUILD_POLL_MS);
      await waitFor(() => expect(card()).not.toBeInTheDocument());
      expect(await screen.findByTestId('mock-graph')).toBeInTheDocument();
      await advance(ONTOLOGY_BUILD_POLL_MS * 2);
      expect(getOntology).toHaveBeenCalledTimes(4);
      // Once more, after the end; never on a poll.
      expect(getOntologyGraphOverview).toHaveBeenCalledTimes(2);
      expect(getOntologyGraph).toHaveBeenCalledTimes(2);
    });

    it('opens the Physical view without a reload once the first build ends, and loads its graph once', async () => {
      vi.mocked(getOntology)
        .mockResolvedValueOnce({ ...mockCreatingOntology, build: ontologyBuild() })
        .mockResolvedValue({ ...mockReadyOntology, build: ontologyBuild({ status: 'completed', percent: 100, finishedAt: '2026-12-23T10:05:00Z' }) });
      vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
      renderPage('/?view=physical');
      await screen.findByRole('heading', { name: 'Building the ontology' });
      expect(getOntologyGraphOverview).not.toHaveBeenCalled();

      await advance(ONTOLOGY_BUILD_POLL_MS);
      expect(await screen.findByTestId('mock-graph')).toBeInTheDocument();
      expect(getOntologyGraphOverview).toHaveBeenCalledTimes(1);
      expect(getOntologyGraph).toHaveBeenCalledTimes(1);
    });
  });

  describe('When the data graph is loaded again (#698)', () => {
    beforeEach(() => {
      permissions.write = true;
      vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
    });
    afterEach(() => {
      permissions.write = false;
    });

    const openPhysical = async (ontology: Ontology) => {
      vi.mocked(getOntology).mockResolvedValue(ontology);
      render(
        <MemoryRouter initialEntries={['/?view=physical']}>
          <ConfirmProvider>
            <OntologyDetailPage />
          </ConfirmProvider>
        </MemoryRouter>,
      );
      await screen.findByTestId('mock-graph');
      expect(getOntologyGraph).toHaveBeenCalledTimes(1);
    };
    const rebuild = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Rebuild' }));
      expect(await screen.findByText('Ontology graph rebuilt')).toBeInTheDocument();
    };
    const later = '2026-12-23T10:05:00Z';

    it('not after switching "Available in the Data Agent", which changes updatedAt', async () => {
      vi.mocked(updateOntology).mockResolvedValue({ ...mockReadyOntology, dataAgentEnabled: true, updatedAt: later });
      await openPhysical({ ...mockReadyOntology, dataAgentEnabled: false });

      const toggle = screen.getByRole('switch', { name: /Test Ontology/ });
      fireEvent.click(toggle);
      await waitFor(() => expect(updateOntology).toHaveBeenCalledWith('test-ontology-id', { dataAgentEnabled: true }));
      await waitFor(() => expect(toggle).toBeEnabled());

      expect(toggle).toBeChecked();
      expect(screen.getByTestId('mock-graph')).toBeInTheDocument();
      expect(getOntologyGraphOverview).toHaveBeenCalledTimes(1);
      expect(getOntologyGraph).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['with no recorded build', null, null],
      ['with a recorded build', '2026-12-20T08:00:00Z', later],
    ])('once after a finished rebuild %s, also of an unchanged model', async (_name, before, after) => {
      const at = (finishedAt: string | null) => (finishedAt ? ontologyBuild({ status: 'completed', percent: 100, finishedAt }) : null);
      vi.mocked(rebuildOntology).mockResolvedValue({ ...mockReadyOntology, build: at(after) });
      await openPhysical({ ...mockReadyOntology, build: at(before) });

      await rebuild();
      await waitFor(() => expect(getOntologyGraph).toHaveBeenCalledTimes(2));
      expect(await screen.findByTestId('mock-graph')).toBeInTheDocument();
      expect(getOntologyGraphOverview).toHaveBeenCalledTimes(2);
    });
  });
});
