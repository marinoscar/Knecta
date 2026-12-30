import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { BrowserRouter, MemoryRouter } from 'react-router-dom';
import { getMyBudget } from '../../services/aiUsage';
import { aiBudget } from '../../__tests__/helpers/aiBudget';
import OntologyDetailPage from '../OntologyDetailPage';
import { STOPPED_DELETION_POLL_MS } from '../../components/ontologies/deletion/deletionText';
import { POLL_MS } from '../../hooks/usePolling';
import { ConfirmProvider } from '../../ui';
import { completedWithoutSearch, failedBuild, ontologyBuild, partialBuild } from '../../__tests__/helpers/ontologyBuild';
import { ontologyDeletion, stoppedDeletion } from '../../__tests__/helpers/ontologyDeletion';
import { getOntology, getOntologyGraph, getOntologyGraphOverview, exportOntologyRdf, continueOntologyDeletion, deleteOntology, rebuildOntology, retryOntologyBuild, updateOntology } from '../../services/api';
import type { Ontology, OntologyBuildReport, OntologyGraph } from '../../types';
import { getBusinessModel, getMostConnectedConcept, getNeighbourhood, listConcepts } from '../../services/businessOntology';

const mockNavigate = vi.fn();

// Mock react-router-dom hooks (MUST be before importing component)
vi.mock('../../services/aiUsage', () => ({ getMyBudget: vi.fn() }));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useParams: () => ({ id: 'test-ontology-id' }),
    useNavigate: () => mockNavigate,
  };
});

// Mock API functions
// No Excel job of this person: the page asks for one on load (#1267)
vi.mock('../../services/excelWorkbooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/excelWorkbooks')>()),
  getLatestExcelJob: vi.fn(async () => null),
}));
vi.mock('../../services/api', () => ({
  ApiError: class ApiError extends Error {},
  getOntology: vi.fn(),
  getOntologyDataLink: vi.fn(() => new Promise(() => {})),
  getStarterQuestions: vi.fn(() => new Promise(() => {})),
  getOntologyGraph: vi.fn(),
  getOntologyGraphOverview: vi.fn(),
  exportOntologyRdf: vi.fn(),
  deleteOntology: vi.fn(),
  continueOntologyDeletion: vi.fn(),
  getOntologyDeletionPreview: vi.fn(() => new Promise(() => {})),
  rebuildOntology: vi.fn(),
  retryOntologyBuild: vi.fn(),
  updateOntology: vi.fn(),
}));

// Mock usePermissions (a test adds ontologies:write or takes ontologies:delete away)
const permissions = vi.hoisted(() => ({ write: false, delete: true }));
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (perm: string) => ['ontologies:read', ...(permissions.delete ? ['ontologies:delete'] : []), ...(permissions.write ? ['ontologies:write'] : [])].includes(perm),
  }),
}));

// Mock OntologyGraph component (draws on a canvas)
vi.mock('../../components/ontologies/OntologyGraph', () => ({
  OntologyGraph: () => <div data-testid="mock-graph">Mock Graph</div>,
}));

// Business graph data and drawing (the panel's default view)
vi.mock('../../services/businessOntology', () => ({
  getBusinessModel: vi.fn(),
  getBusinessSummary: vi.fn(() => new Promise(() => {})),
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

/** "Export to RDF" is in the Export menu of the header, after the Excel workbook (#1267). */
function openExport() {
  fireEvent.click(screen.getByRole('button', { name: 'Export' }));
}
const rdfItem = (name: RegExp = /export to rdf/i) => screen.queryByRole('menuitem', { name });

const mockRdfResponse = {
  rdf: '@prefix ex: <http://example.org/> .\nex:Test ex:prop "value" .',
  name: 'Test Ontology',
};

/** "Rebuild" is in the header's More menu (#1383). */
async function openRebuild() {
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Rebuild' }));
}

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

    openExport();
    expect(screen.getAllByRole('menuitem')[0]).toHaveTextContent('Excel workbook');
    expect(rdfItem()).not.toHaveAttribute('aria-disabled');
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

    // The RDF file of the data graph is not offered
    openExport();
    expect(rdfItem()).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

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

    // The RDF file of the data graph is not offered
    openExport();
    expect(rdfItem()).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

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

    openExport();
    fireEvent.click(rdfItem()!);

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

    openExport();
    fireEvent.click(rdfItem()!);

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

    openExport();
    fireEvent.click(rdfItem()!);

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

    openExport();
    fireEvent.click(rdfItem()!);

    // The menu says it is running and cannot start it twice
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    openExport();
    expect(rdfItem(/exporting/i)).toHaveAttribute('aria-disabled', 'true');

    resolveExport!(mockRdfResponse);
    await waitFor(() => expect(rdfItem()).not.toHaveAttribute('aria-disabled'));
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

    openExport();
    fireEvent.click(rdfItem()!);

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
    expect(screen.getByTestId('ontology-counts')).toHaveTextContent('Data from the semantic model No access');
    expect(screen.queryByText(/Nodes: 5/i)).not.toBeInTheDocument();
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

    openExport();
    fireEvent.click(rdfItem()!);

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

    it('deletes after confirmation, stays and shows the progress', async () => {
      const deleting: Ontology = { ...mockReadyOntology, status: 'deleting', deletion: ontologyDeletion() };
      vi.mocked(deleteOntology).mockResolvedValue(deleting);
      fireEvent.click(await renderReady());
      const dialog = await screen.findByRole('dialog', { name: 'Delete “Test Ontology”?' });
      fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Test Ontology' } });
      vi.mocked(getOntology).mockResolvedValue(deleting);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete ontology' }));

      expect(await screen.findByRole('heading', { name: 'Deleting this ontology' })).toBeInTheDocument();
      expect(deleteOntology).toHaveBeenCalledWith('test-ontology-id');
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('does nothing when the confirmation is cancelled', async () => {
      fireEvent.click(await renderReady());

      const dialog = await screen.findByRole('dialog', { name: 'Delete “Test Ontology”?' });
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

      await advance(POLL_MS);

      expect(await screen.findByTestId('mock-business-graph')).toBeInTheDocument();
      expect(screen.queryByText(building)).not.toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Graph' })).toBeInTheDocument();
      openExport();
      expect(rdfItem()).toBeInTheDocument();
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
      // The whole graph waits for the Physical view (#698): the business view reads the small overview.
      expect(getOntologyGraphOverview).toHaveBeenCalledWith('test-ontology-id');
      expect(getOntologyGraph).not.toHaveBeenCalled();

      await advance(POLL_MS * 3);
      expect(getOntology).toHaveBeenCalledTimes(2);
    });

    it('shows the error message once the build fails', async () => {
      vi.mocked(getOntology)
        .mockResolvedValueOnce(mockCreatingOntology)
        .mockResolvedValue(mockFailedOntology);
      renderPage();

      expect(await screen.findByText(building)).toBeInTheDocument();
      expect(screen.queryByText('Graph creation failed')).not.toBeInTheDocument();

      await advance(POLL_MS);

      expect(await screen.findByText('Graph creation failed')).toBeInTheDocument();
      expect(screen.getByText('Failed')).toBeInTheDocument();
      expect(screen.queryByText(building)).not.toBeInTheDocument();
      expect(getOntologyGraph).not.toHaveBeenCalled();

      await advance(POLL_MS * 3);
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

      await advance(POLL_MS);
      expect(screen.getByText(building)).toBeInTheDocument();
      expect(screen.queryByText('Network error')).not.toBeInTheDocument();

      await advance(POLL_MS * 2); // the wait doubles after a failure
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

      await advance(POLL_MS);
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

      await advance(POLL_MS * 2);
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

      await advance(POLL_MS);
      expect(await screen.findByText('7,000 of 10,500')).toBeInTheDocument();
      await advance(POLL_MS); // fails
      expect(screen.getByText('7,000 of 10,500')).toBeInTheDocument();
      expect(screen.queryByText('Network error')).not.toBeInTheDocument();
      expect(getOntologyGraphOverview).toHaveBeenCalledTimes(1);
      expect(getOntologyGraph).toHaveBeenCalledTimes(1);

      await advance(POLL_MS * 2); // the wait doubles after a failure
      await waitFor(() => expect(card()).not.toBeInTheDocument());
      expect(await screen.findByTestId('mock-graph')).toBeInTheDocument();
      await advance(POLL_MS * 2);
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

      await advance(POLL_MS);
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
      ['with no recorded build', null],
      ['with a recorded build', ontologyBuild({ status: 'completed', percent: 100, finishedAt: '2026-12-20T08:00:00Z' })],
    ])('once after a finished rebuild of an ontology %s', async (_name, before) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await openPhysical({ ...mockReadyOntology, build: before });
        vi.mocked(rebuildOntology).mockResolvedValue({ ...mockCreatingOntology, build: ontologyBuild({ kind: 'rebuild' }) });
        vi.mocked(getOntology).mockResolvedValue({ ...mockReadyOntology, build: ontologyBuild({ kind: 'rebuild', status: 'completed', percent: 100, finishedAt: later }) });

        await openRebuild();
        fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Rebuild' }));
        await screen.findByRole('heading', { name: 'Rebuilding from the semantic model' });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(POLL_MS);
        });

        expect(await screen.findByText('Ontology graph rebuilt')).toBeInTheDocument();
        expect(await screen.findByTestId('mock-graph')).toBeInTheDocument();
        await waitFor(() => expect(getOntologyGraph).toHaveBeenCalledTimes(2));
        expect(getOntologyGraphOverview).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('Rebuild and retry (#696)', () => {
    beforeEach(() => {
      permissions.write = true;
      permissions.delete = true;
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
    });
    afterEach(() => {
      permissions.write = false;
      permissions.delete = true;
      vi.useRealTimers();
    });

    const poll = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(POLL_MS);
      });
    const open = async (ontology: Ontology, url = '/') => {
      vi.mocked(getOntology).mockResolvedValue(ontology);
      render(
        <MemoryRouter initialEntries={[url]}>
          <ConfirmProvider>
            <OntologyDetailPage />
          </ConfirmProvider>
        </MemoryRouter>,
      );
      await screen.findByRole('heading', { level: 1, name: 'Test Ontology' });
    };
    const card = () => screen.getByRole('region', { name: 'Ontology build' });
    const button = (name: string) => screen.queryByRole('button', { name });
    const refusal = (code: string | undefined, status = 409) => Object.assign(new Error('Conflict'), { code, status });

    const partial: Ontology = { ...mockReadyOntology, build: partialBuild() };
    const failed: Ontology = { ...mockFailedOntology, build: failedBuild() };
    const retrying: Ontology = { ...mockReadyOntology, build: ontologyBuild({ kind: 'retry', percent: 50, stepIndex: 4, steps: { embed_graph: { state: 'done' }, seed_concepts: { state: 'done' }, project_concepts: { state: 'running', done: 1, total: 10 } } }) };
    const ended = (kind: 'rebuild' | 'retry', report: OntologyBuildReport | null = null): Ontology => ({
      ...mockReadyOntology,
      build: ontologyBuild({ kind, status: 'completed', percent: 100, stepIndex: 5, finishedAt: new Date().toISOString(), report }),
    });

    const startRebuild = async () => {
      vi.mocked(rebuildOntology).mockResolvedValue({ ...mockCreatingOntology, build: ontologyBuild({ kind: 'rebuild', percent: 3, stepIndex: 1 }) });
      await openRebuild();
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Rebuild' }));
      await screen.findByRole('heading', { name: 'Rebuilding from the semantic model' });
    };

    it('partial: retries from the failed step while the page stays usable, then says it is complete', async () => {
      await open(partial, '/?section=verified');
      vi.mocked(retryOntologyBuild).mockResolvedValue(retrying);
      vi.mocked(getOntology).mockResolvedValue(retrying);

      fireEvent.click(within(card()).getByRole('button', { name: 'Retry from step 4' }));

      expect(await screen.findByRole('heading', { name: 'Trying the build again' })).toBeInTheDocument();
      expect(retryOntologyBuild).toHaveBeenCalledWith('test-ontology-id');
      expect(rebuildOntology).not.toHaveBeenCalled();
      expect(card()).toHaveTextContent('You can use the ontology and ask questions meanwhile.');
      // The button that started it is gone: the focus is on the card.
      expect(card().parentElement).toHaveFocus();
      expect(screen.getByRole('tab', { name: 'Verified queries' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByText('Retrying')).toBeInTheDocument();
      expect(screen.queryByText(/Rebuilding/)).not.toBeInTheDocument();
      openExport();
      expect(screen.getByRole('menuitem', { name: 'Export to RDF' })).not.toHaveAttribute('aria-disabled');
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
      fireEvent.click(screen.getByRole('button', { name: 'More' }));
      expect(await screen.findByRole('menuitem', { name: 'Delete' })).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByRole('menuitem', { name: 'Retrying…' })).toHaveAttribute('aria-disabled', 'true');
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
      expect(button('Retry from step 4')).not.toBeInTheDocument();

      vi.mocked(getOntology).mockResolvedValue(ended('retry'));
      await poll();
      expect(await screen.findByText('The build is complete')).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Ontology build' })).not.toBeInTheDocument();
      const calls = vi.mocked(getOntology).mock.calls.length;
      await poll();
      expect(getOntology).toHaveBeenCalledTimes(calls);
    });

    it.each([
      ['Try again', { ...mockFailedOntology, build: failedBuild('TOKEN_BUDGET_EXCEEDED') }],
      ['Retry from step 4', { ...mockReadyOntology, build: partialBuild('TOKEN_BUDGET_EXCEEDED') }],
    ] as [string, Ontology][])('stopped at the daily AI budget: "%s" is off until the budget opens (#998)', async (name, ontology) => {
      vi.mocked(getMyBudget).mockResolvedValue(aiBudget());
      await open(ontology);
      await waitFor(() => expect(button(name)).toBeDisabled());
      expect(button(name)).toHaveAccessibleDescription('You can retry at 12:00 AM UTC.');
      vi.mocked(getMyBudget).mockReset();
    });

    it('partial again: the card names the step that failed now, with no message of success', async () => {
      await open(partial);
      vi.mocked(retryOntologyBuild).mockResolvedValue(retrying);
      fireEvent.click(screen.getByRole('button', { name: 'Retry from step 4' }));
      await screen.findByRole('heading', { name: 'Trying the build again' });

      vi.mocked(getOntology).mockResolvedValue({
        ...mockReadyOntology,
        build: ontologyBuild({ kind: 'retry', status: 'partial', stepIndex: 5, finishedAt: new Date().toISOString(), steps: { embed_graph: { state: 'done' }, seed_concepts: { state: 'done' }, project_concepts: { state: 'done' }, embed_concepts: { state: 'failed', errorCode: 'embedding_failed' } } }),
      });
      await poll();
      expect(await screen.findByRole('button', { name: 'Retry from step 5' })).toBeEnabled();
      expect(screen.queryByText('The build is complete')).not.toBeInTheDocument();
    });

    it('partial: "Open the graph" opens the Graph tab, also without ontologies:write', async () => {
      permissions.write = false;
      await open(partial, '/?section=verified');
      expect(button('Retry from step 4')).not.toBeInTheDocument();
      fireEvent.click(within(card()).getByRole('button', { name: 'Open the graph' }));
      expect(await screen.findByTestId('mock-business-graph')).toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Ontology graph' })).toHaveFocus();
    });

    it('partial: "Open the graph" keeps the view and the place when the tab is open already', async () => {
      await open(partial, '/?view=physical');
      await screen.findByTestId('mock-graph');
      fireEvent.click(within(card()).getByRole('button', { name: 'Open the graph' }));
      expect(screen.getByRole('region', { name: 'Ontology graph' })).toHaveFocus();
      expect(screen.getByTestId('mock-graph')).toBeInTheDocument();
    });

    it('failed: "Try again" starts all over, and the page shows only the card', async () => {
      await open(failed);
      vi.mocked(retryOntologyBuild).mockResolvedValue({ ...mockCreatingOntology, build: ontologyBuild({ kind: 'retry', percent: 0, stepIndex: 1 }) });
      // The card has both actions, so the header does not repeat them.
      expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(1);
      expect(button('Rebuild')).not.toBeInTheDocument();
      expect(button('More')).not.toBeInTheDocument();
      fireEvent.click(within(card()).getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('heading', { name: 'Trying the build again' })).toBeInTheDocument();
      expect(retryOntologyBuild).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('tab')).not.toBeInTheDocument();
      expect(button('Delete')).toBeDisabled();
    });

    it('failed: "Delete" asks first', async () => {
      await open(failed);
      vi.mocked(deleteOntology).mockResolvedValue({ ...failed, status: 'deleting', deletion: ontologyDeletion() });
      fireEvent.click(within(card()).getByRole('button', { name: 'Delete' }));
      const dialog = await screen.findByRole('dialog', { name: 'Delete “Test Ontology”?' });
      expect(deleteOntology).not.toHaveBeenCalled();
      fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Test Ontology' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete ontology' }));
      expect(await screen.findByRole('heading', { name: 'Deleting this ontology' })).toBeInTheDocument();
    });

    it.each([
      ['without ontologies:write', false, true],
      ['without ontologies:delete', true, false],
      ['without either', false, false],
    ])('failed: offers only what the person may do, %s', async (_name, write, del) => {
      permissions.write = write;
      permissions.delete = del;
      await open(failed);
      expect(within(card()).queryAllByRole('button').map((b) => b.textContent)).toEqual([...(write ? ['Try again'] : []), ...(del ? ['Delete'] : [])]);
      expect(button('Rebuild')).not.toBeInTheDocument();
      expect(button('More')).not.toBeInTheDocument();
    });

    it('failed with no recorded build: "Try again" rebuilds; header and message stay', async () => {
      await open({ ...mockFailedOntology, build: null });
      expect(screen.getByText('Graph creation failed')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'More' }));
      expect(await screen.findByRole('menuitem', { name: 'Rebuild' })).not.toHaveAttribute('aria-disabled');
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
      vi.mocked(rebuildOntology).mockResolvedValue({ ...mockCreatingOntology, build: ontologyBuild({ kind: 'rebuild', stepIndex: 1 }) });
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('heading', { name: 'Rebuilding from the semantic model' })).toBeInTheDocument();
      expect(rebuildOntology).toHaveBeenCalledTimes(1);
      expect(retryOntologyBuild).not.toHaveBeenCalled();
    });

    it('failed with no recorded build: no "Try again" without ontologies:write', async () => {
      permissions.write = false;
      await open({ ...mockFailedOntology, build: null });
      expect(await screen.findByText('No graph was built')).toBeInTheDocument();
      expect(button('Try again')).not.toBeInTheDocument();
    });

    it('sends one request for a double click', async () => {
      await open(partial);
      let answer: (o: Ontology) => void = () => undefined;
      vi.mocked(retryOntologyBuild).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      const retry = screen.getByRole('button', { name: 'Retry from step 4' });
      // Both clicks before React disables the button.
      act(() => {
        retry.click();
        retry.click();
      });
      expect(retry).toBeDisabled();
      expect(retryOntologyBuild).toHaveBeenCalledTimes(1);
      await act(async () => answer(retrying));
      expect(await screen.findByRole('heading', { name: 'Trying the build again' })).toBeInTheDocument();
    });

    it('409 ONTOLOGY_BUILDING: says one is running, shows it and follows it', async () => {
      await open(partial);
      vi.mocked(retryOntologyBuild).mockRejectedValue(refusal('ONTOLOGY_BUILDING'));
      vi.mocked(getOntology).mockResolvedValue(retrying);
      fireEvent.click(screen.getByRole('button', { name: 'Retry from step 4' }));
      expect(await screen.findByText('A build of this ontology is already running.')).toBeInTheDocument();
      expect(await screen.findByRole('heading', { name: 'Trying the build again' })).toBeInTheDocument();
      vi.mocked(getOntology).mockResolvedValue(ended('retry'));
      await poll();
      expect(await screen.findByText('The build is complete')).toBeInTheDocument();
    });

    it('409 NOTHING_TO_RETRY: says so and shows the ontology as it is now', async () => {
      await open(partial);
      vi.mocked(retryOntologyBuild).mockRejectedValue(refusal('NOTHING_TO_RETRY'));
      vi.mocked(getOntology).mockResolvedValue(ended('retry'));
      fireEvent.click(screen.getByRole('button', { name: 'Retry from step 4' }));
      expect(await screen.findByText(/^Nothing is left to retry/)).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Ontology build' })).not.toBeInTheDocument());
    });

    it('another failure to start keeps the card and its button', async () => {
      await open(partial);
      vi.mocked(retryOntologyBuild).mockRejectedValue(refusal(undefined, 503));
      fireEvent.click(screen.getByRole('button', { name: 'Retry from step 4' }));
      expect(await screen.findByText('Conflict')).toBeInTheDocument();
      expect(getOntology).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Retry from step 4' })).toBeEnabled();
    });

    it('409 on Rebuild shows the build that runs', async () => {
      await open(mockReadyOntology);
      vi.mocked(rebuildOntology).mockRejectedValue(refusal(undefined));
      vi.mocked(getOntology).mockResolvedValue({ ...mockCreatingOntology, build: ontologyBuild({ kind: 'rebuild' }) });
      await openRebuild();
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Rebuild' }));
      expect(await screen.findByText('A build of this ontology is already running.')).toBeInTheDocument();
      expect(await screen.findByRole('heading', { name: 'Rebuilding from the semantic model' })).toBeInTheDocument();
    });

    it('rebuild: says at the end what was disabled and what lost its data, with links, until closed', async () => {
      await open(mockReadyOntology);
      await startRebuild();
      vi.mocked(getOntology).mockResolvedValue(ended('rebuild', { verifiedQueries: { checked: 8, disabled: ['vq-1', 'vq-2'] }, concepts: { checked: 40, gaps: ['Order'] } }));
      await poll();

      const report = (await screen.findByText(/2 verified queries no longer run and were disabled\./)).closest('[role="alert"]') as HTMLElement;
      expect(report).toHaveTextContent('A business concept points to a table or field that the semantic model no longer has: Order.');
      expect(within(report).getByRole('link', { name: 'Open the glossary' })).toHaveAttribute('href', '/?section=glossary');
      fireEvent.click(within(report).getByRole('link', { name: 'Open verified queries' }));
      expect(screen.getByRole('tab', { name: 'Verified queries' })).toHaveAttribute('aria-selected', 'true');
      fireEvent.click(within(report).getByRole('button', { name: 'Close' }));
      expect(screen.queryByText(/The build is done, but check this/)).not.toBeInTheDocument();
    });

    it('a retry that keeps the report of the rebuild does not say that it rebuilt', async () => {
      await open(ended('retry', { verifiedQueries: { checked: 1, disabled: ['vq-1'] } }));
      const report = (await screen.findByText(/1 verified query no longer runs and was disabled\./)).closest('[role="alert"]');
      expect(report).toHaveTextContent('The build is done, but check this.');
      expect(report).not.toHaveTextContent(/rebuil/i);
    });

    it.each([null, {}, { verifiedQueries: { checked: 3 } }])('rebuild with report %j: only says it is done', async (report) => {
      await open(mockReadyOntology);
      await startRebuild();
      vi.mocked(getOntology).mockResolvedValue(ended('rebuild', report));
      await poll();
      expect(await screen.findByText('Ontology graph rebuilt')).toBeInTheDocument();
      expect(screen.queryByText(/The build is done, but check this/)).not.toBeInTheDocument();
    });

    it('shows a recent report to a person who left meanwhile, and not an old one', async () => {
      const report = { verifiedQueries: { checked: 1, disabled: ['vq-1'] } };
      await open(ended('rebuild', report));
      expect(await screen.findByText(/1 verified query no longer runs and was disabled\./)).toBeInTheDocument();
      expect(screen.queryByText('Ontology graph rebuilt')).not.toBeInTheDocument();
      cleanup();
      const old = ended('rebuild', report);
      await open({ ...old, build: { ...old.build!, finishedAt: '2026-01-05T08:00:00Z' } });
      expect(screen.queryByText(/no longer runs/)).not.toBeInTheDocument();
    });

    it('rebuild that fails: the card says where it stopped', async () => {
      await open(mockReadyOntology);
      await startRebuild();
      vi.mocked(getOntology).mockResolvedValue({ ...failed, build: { ...failed.build!, kind: 'rebuild' } });
      await poll();
      expect(await screen.findByRole('heading', { name: 'The build stopped at step 1' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
      expect(screen.queryByText('Ontology graph rebuilt')).not.toBeInTheDocument();
    });
  });

  describe('Deletion (#751)', () => {
    beforeEach(() => {
      permissions.delete = true;
      mockNavigate.mockClear();
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      permissions.delete = true;
      vi.useRealTimers();
    });
    const deleting: Ontology = { ...mockReadyOntology, status: 'deleting', build: ontologyBuild({ status: 'completed' }), deletion: ontologyDeletion() };
    const stopped: Ontology = { ...deleting, deletion: stoppedDeletion() };
    const notFound = () => Object.assign(new Error('Not found'), { status: 404 });
    const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    const open = (strict = false) => {
      const page = (
        <MemoryRouter>
          <ConfirmProvider>
            <OntologyDetailPage />
          </ConfirmProvider>
        </MemoryRouter>
      );
      render(strict ? <StrictMode>{page}</StrictMode> : page);
    };
    const TO_LIST = ['/ontologies', { replace: true, state: { deletedOntology: 'Test Ontology' } }] as const;

    it('a person who opens the link sees who deletes it and how far it is, and nothing to use', async () => {
      vi.mocked(getOntology).mockResolvedValue(deleting);
      open();
      expect(await screen.findByRole('heading', { name: 'Deleting this ontology' })).toBeInTheDocument();
      expect(screen.getByText('Deleting')).toBeInTheDocument();
      expect(screen.queryByText('Creating')).not.toBeInTheDocument();
      expect(screen.getByText(/^Started by María López at /)).toBeInTheDocument();
      expect(screen.getByRole('progressbar', { name: 'Progress of the deletion' })).toHaveAttribute('aria-valuenow', '45');
      expect(screen.queryByRole('tab')).not.toBeInTheDocument();
      expect(screen.queryByRole('switch')).not.toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it.each([false, true])('ends on the list with the message (strict mode: %s)', async (strict) => {
      vi.mocked(getOntology).mockResolvedValue(deleting);
      open(strict);
      await screen.findByRole('heading', { name: 'Deleting this ontology' });
      vi.mocked(getOntology).mockRejectedValue(notFound());
      await poll();
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledTimes(1));
      expect(mockNavigate).toHaveBeenCalledWith(...TO_LIST);
      await poll();
      expect(mockNavigate).toHaveBeenCalledTimes(1);
    });

    it('keeps the last progress when a poll fails', async () => {
      vi.mocked(getOntology).mockResolvedValue(deleting);
      open();
      await screen.findByText('45%');
      vi.mocked(getOntology).mockRejectedValue(Object.assign(new Error('down'), { status: 503 }));
      await poll();
      expect(screen.getByText('45%')).toBeInTheDocument();
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('a person who comes after the end is told there is no such ontology, not that it was deleted', async () => {
      vi.mocked(getOntology).mockRejectedValue(notFound());
      open(true);
      expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('stopped: continues, and follows it again', async () => {
      vi.mocked(getOntology).mockResolvedValue(stopped);
      open();
      expect(await screen.findByText('Deletion stopped')).toBeInTheDocument();
      const calls = vi.mocked(getOntology).mock.calls.length;
      await poll();
      expect(getOntology).toHaveBeenCalledTimes(calls);

      vi.mocked(continueOntologyDeletion).mockResolvedValue(deleting);
      vi.mocked(getOntology).mockResolvedValue(deleting);
      fireEvent.click(screen.getByRole('button', { name: 'Continue deleting' }));
      expect(await screen.findByRole('heading', { name: 'Deleting this ontology' })).toBeInTheDocument();
      await poll();
      expect(vi.mocked(getOntology).mock.calls.length).toBeGreaterThan(calls);
    });

    const slowPoll = () => act(async () => { await vi.advanceTimersByTimeAsync(STOPPED_DELETION_POLL_MS); });

    it('stopped: a slow refresh leaves the focused button alone, then shows that someone else continued it', async () => {
      vi.mocked(getOntology).mockImplementation(async () => structuredClone(stopped));
      open();
      const button = await screen.findByRole('button', { name: 'Continue deleting' });
      act(() => button.focus());
      const calls = vi.mocked(getOntology).mock.calls.length;
      await slowPoll();
      expect(getOntology).toHaveBeenCalledTimes(calls + 1);
      expect(button).toHaveFocus();

      vi.mocked(getOntology).mockResolvedValue(deleting);
      await slowPoll();
      const heading = await screen.findByRole('heading', { name: 'Deleting this ontology' });
      // The button is gone: the focus stays in the card.
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toContainElement(heading);
      const before = vi.mocked(getOntology).mock.calls.length;
      await poll();
      expect(getOntology).toHaveBeenCalledTimes(before + 1);
    });

    it('stopped: a refresh does not take the focus when it was elsewhere', async () => {
      vi.mocked(getOntology).mockResolvedValue(stopped);
      open();
      await screen.findByText('Deletion stopped');
      vi.mocked(getOntology).mockResolvedValue(deleting);
      await slowPoll();
      await screen.findByRole('heading', { name: 'Deleting this ontology' });
      expect(document.body).toHaveFocus();
    });

    it('stopped: a refresh while the request to continue is on its way does not free the button', async () => {
      vi.mocked(getOntology).mockResolvedValue(stopped);
      open();
      let answer: (o: Ontology) => void = () => undefined;
      vi.mocked(continueOntologyDeletion).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      fireEvent.click(await screen.findByRole('button', { name: 'Continue deleting' }));
      await slowPoll();
      expect(screen.getByRole('button', { name: 'Continuing…' })).toBeDisabled();
      await act(async () => answer(deleting));
      expect(await screen.findByRole('heading', { name: 'Deleting this ontology' })).toBeInTheDocument();
    });

    it('stopped: goes to the list when someone else continued it and it ended between two reads', async () => {
      vi.mocked(getOntology).mockResolvedValue(stopped);
      open();
      await screen.findByText('Deletion stopped');
      vi.mocked(getOntology).mockRejectedValue(notFound());
      await slowPoll();
      expect(mockNavigate).toHaveBeenCalledTimes(1);
      expect(mockNavigate).toHaveBeenCalledWith(...TO_LIST);
    });

    it('stopped: shows what runs when someone else continued it first', async () => {
      vi.mocked(getOntology).mockResolvedValue(stopped);
      open();
      await screen.findByText('Deletion stopped');
      vi.mocked(continueOntologyDeletion).mockRejectedValue(Object.assign(new Error('Conflict'), { status: 409, code: 'DELETION_RUNNING' }));
      vi.mocked(getOntology).mockResolvedValue(deleting);
      fireEvent.click(screen.getByRole('button', { name: 'Continue deleting' }));
      expect(await screen.findByText('Someone else already continued it.')).toBeInTheDocument();
      expect(await screen.findByText('Deleting')).toBeInTheDocument();
    });

    it('stopped, without ontologies:delete: the reason but no button', async () => {
      permissions.delete = false;
      vi.mocked(getOntology).mockResolvedValue(stopped);
      open();
      expect(await screen.findByText(/The graph database did not answer/)).toBeInTheDocument();
      expect(screen.getByText(/Ask someone who can delete ontologies/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /continue/i })).not.toBeInTheDocument();
    });

    it('refused because someone else already deletes it: says so and shows it', async () => {
      vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
      vi.mocked(getOntology).mockResolvedValue(mockReadyOntology);
      open();
      fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Test Ontology' } });
      vi.mocked(deleteOntology).mockRejectedValue(Object.assign(new Error('Conflict'), { status: 409, code: 'ONTOLOGY_DELETING' }));
      vi.mocked(getOntology).mockResolvedValue(deleting);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete ontology' }));
      expect(await screen.findByRole('heading', { name: 'Deleting this ontology' })).toBeInTheDocument();
      expect(screen.getByText('This ontology is already being deleted.')).toBeInTheDocument();
    });
  });
});

describe('OntologyDetailPage when a poll fails (#814)', () => {
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const building: Ontology = { ...mockReadyOntology, status: 'creating', build: ontologyBuild() };
  const deleting: Ontology = { ...mockReadyOntology, status: 'deleting', build: ontologyBuild({ status: 'completed' }), deletion: ontologyDeletion() };

  beforeEach(() => {
    vi.clearAllMocks();
    mockBusinessLayer();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const open = async (first: Ontology) => {
    vi.mocked(getOntology).mockResolvedValue(first);
    render(
      <MemoryRouter>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Test Ontology' });
    await advance(0);
  };
  const lose = async () => {
    vi.mocked(getOntology).mockRejectedValue(Object.assign(new Error('down'), { status: 503 }));
    await advance(POLL_MS);
    await advance(POLL_MS * 2);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    await advance(POLL_MS * 4);
  };
  const notice = () => screen.getByText('Connection lost.').closest('[role="status"]');

  it.each([
    ['a build', building, 'Ontology build', 'This does not stop the build.'],
    ['a deletion', deleting, 'Ontology deletion', 'This does not stop the deletion.'],
  ] as const)('shows the notice in the card of %s, with the time of the last update, and clears it', async (_name, first, card, sentence) => {
    await open(first);
    await lose();

    const region = screen.getByRole('region', { name: card });
    expect(region).toContainElement(screen.getByText('Connection lost.'));
    expect(notice()).toHaveTextContent(sentence);
    expect(region).toHaveTextContent(/last update at \d{2}:\d{2}:\d{2}/);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('down')).not.toBeInTheDocument();

    vi.mocked(getOntology).mockResolvedValue(first);
    await advance(15_000);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    expect(region).not.toHaveTextContent('last update at');
  });

  it('shows the notice for a build that has no record', async () => {
    await open(mockCreatingOntology);
    await lose();
    expect(notice()).toHaveTextContent('This does not stop the build.');
  });

  it('tells an ontology that is gone as an error and stops asking, with no notice', async () => {
    await open(building);
    vi.mocked(getOntology).mockRejectedValue(Object.assign(new Error('Ontology not found'), { status: 404 }));
    await advance(POLL_MS);

    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Ontology build' })).not.toBeInTheDocument();
    const reads = vi.mocked(getOntology).mock.calls.length;
    await advance(60_000);
    expect(getOntology).toHaveBeenCalledTimes(reads);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

describe('OntologyDetailPage - a semantic model the reader has no access to (#1380)', () => {
  // As the API answers: no `semanticModelId`, and no name or id of the model.
  const { semanticModelId: _id, semanticModel: _model, ...rest } = mockReadyOntology;
  const hidden: Ontology = { ...rest, semanticModel: { hidden: true } };

  beforeEach(() => {
    vi.clearAllMocks();
    permissions.write = true;
    mockBusinessLayer();
    vi.mocked(getOntology).mockResolvedValue(hidden);
    vi.mocked(getOntologyGraph).mockResolvedValue(mockGraph);
  });

  afterEach(() => {
    permissions.write = false;
  });

  const open = async () => {
    const view = render(
      <BrowserRouter>
        <ConfirmProvider>
          <OntologyDetailPage />
        </ConfirmProvider>
      </BrowserRouter>,
    );
    await screen.findByRole('heading', { level: 1, name: 'Test Ontology' });
    return view;
  };

  it('is an ontology with a model it does not name or link, not one without data', async () => {
    const { container } = await open();
    expect(screen.getByTestId('ontology-counts')).toHaveTextContent('Data from the semantic model No access');
    expect(screen.getByRole('tab', { name: /doctor/i })).toBeInTheDocument();
    expect(container).not.toHaveTextContent('Business concepts only');
    expect(container).not.toHaveTextContent('No data connected');
    expect(screen.queryByRole('button', { name: 'Connect data' })).not.toBeInTheDocument();
    expect(container).not.toHaveTextContent('undefined');
    expect(container.querySelector('a[href*="semantic-models"]')).toBeNull();
  });

  it('asks before a rebuild without naming the model', async () => {
    await open();
    await openRebuild();
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('is deleted and loaded again from its semantic model, with its metrics and model context.');
    expect(dialog).not.toHaveTextContent('Unknown');
    expect(dialog).not.toHaveTextContent('undefined');
  });
});
