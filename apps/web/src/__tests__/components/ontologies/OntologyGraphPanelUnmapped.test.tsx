/**
 * The unmapped-concepts notice on the ontology's business views (#508): who
 * sees it, where, and what reloads after a run.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('../../../services/businessOntology', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/businessOntology')>()),
  getBusinessModel: vi.fn(),
  getBusinessSummary: vi.fn(),
  getConcept: vi.fn(),
  getConceptMapping: vi.fn(),
  getMostConnectedConcept: vi.fn(),
  getNeighbourhood: vi.fn(),
  listConcepts: vi.fn(),
  mapUnmappedConcepts: vi.fn(),
}));

import { render } from '../../utils/test-utils';
import { OntologyGraphPanel } from '../../../components/ontologies/business/OntologyGraphPanel';
import * as service from '../../../services/businessOntology';
import type { BusinessModelSummary, BusinessSummary } from '../../../services/businessOntology';
import { resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { salesNeighbourhood } from '../../fixtures/businessNeighbourhood';

const mocked = vi.mocked(service);

const model: BusinessModelSummary = {
  ontologyId: 'o1',
  exists: true,
  name: 'Sales',
  description: null,
  specVersion: '0.3.0.dev0',
  version: 3,
  counts: { concepts: 8, entityTypes: 8, valueTypes: 0, relationships: 6, mappings: 6 },
  updatedAt: null,
};

const summary = (none: number): BusinessSummary => ({
  domains: [],
  links: [],
  status: { mapped: 8 - none, partial: 0, conflicting: 0, none },
  notConnected: 0,
  calculated: 0,
  totalConcepts: 8,
});

const NOTICE = 'unmapped-concepts-notice';

function renderPanel(canWrite: boolean, route = '/?entry=explore') {
  return render(<OntologyGraphPanel ontologyId="o1" canWrite={canWrite} graph={null} />, { wrapperOptions: { route } });
}

describe('OntologyGraphPanel: unmapped concepts (#508)', () => {
  beforeEach(() => {
    resetCytoscapeMock();
    window.localStorage.clear();
    vi.clearAllMocks();
    mocked.getBusinessModel.mockResolvedValue(model);
    mocked.getBusinessSummary.mockResolvedValue(summary(2));
    mocked.getMostConnectedConcept.mockResolvedValue('Order');
    mocked.getNeighbourhood.mockResolvedValue(salesNeighbourhood);
    mocked.listConcepts.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5 } as never);
    mocked.getConcept.mockReturnValue(new Promise(() => {}) as never);
    mocked.getConceptMapping.mockReturnValue(new Promise(() => {}) as never);
  });

  it('shows the notice to a user who can write while concepts are unmapped', async () => {
    renderPanel(true);
    expect(await screen.findByTestId(NOTICE)).toHaveTextContent('2 concepts are not mapped to data');
    expect(mocked.getBusinessSummary).toHaveBeenCalledWith('o1');
  });

  it('shows no notice when every concept is mapped', async () => {
    mocked.getBusinessSummary.mockResolvedValue(summary(0));
    renderPanel(true);
    await screen.findByText(/Centred on/);
    await waitFor(() => expect(mocked.getBusinessSummary).toHaveBeenCalled());
    expect(screen.queryByTestId(NOTICE)).not.toBeInTheDocument();
  });

  it('shows no notice to a read-only user, who does not read the summary on Explore', async () => {
    renderPanel(false);
    await screen.findByText(/Centred on/);
    expect(screen.queryByTestId(NOTICE)).not.toBeInTheDocument();
    expect(mocked.getBusinessSummary).not.toHaveBeenCalled();
  });

  it('shows no notice to a read-only user on Browse, where the summary is read', async () => {
    renderPanel(false, '/?entry=browse');
    await waitFor(() => expect(mocked.getBusinessSummary).toHaveBeenCalled());
    await waitFor(() => expect(mocked.listConcepts).toHaveBeenCalled());
    expect(screen.queryByTestId(NOTICE)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Map from the semantic model' })).not.toBeInTheDocument();
  });

  it('hides the notice in full screen and brings it back after', async () => {
    renderPanel(true);
    await screen.findByTestId(NOTICE);
    await screen.findByRole('button', { name: 'Full screen (F)' });

    fireEvent.keyDown(document.body, { key: 'f' });
    expect(screen.getByTestId('graph-fullscreen-frame')).toHaveAttribute('data-fullscreen', 'true');
    expect(screen.queryByTestId(NOTICE)).not.toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: 'f' });
    expect(await screen.findByTestId(NOTICE)).toBeInTheDocument();
  });

  it('reads the data again after a successful mapping and keeps the report', async () => {
    mocked.getBusinessSummary.mockResolvedValueOnce(summary(2)).mockResolvedValue(summary(0));
    mocked.mapUnmappedConcepts.mockResolvedValue({
      mode: 'map_unmapped',
      mapped: [
        { concept: 'Order', dataset: 'orders', keySource: 'primary_key' },
        { concept: 'Customer', dataset: 'customers', keySource: 'row' },
      ],
      skipped: [],
      layerVersion: 4,
    });
    const user = userEvent.setup();
    renderPanel(true);
    await screen.findByTestId(NOTICE);
    expect(mocked.getBusinessSummary).toHaveBeenCalledTimes(1);
    expect(mocked.getBusinessModel).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mocked.getNeighbourhood).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole('button', { name: 'Map from the semantic model' }));

    expect(mocked.mapUnmappedConcepts).toHaveBeenCalledWith('o1');
    await waitFor(() => expect(mocked.getBusinessSummary).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mocked.getBusinessModel).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mocked.getNeighbourhood).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('map-unmapped-result')).toHaveTextContent('Mapped 2 concepts.');
    expect(screen.queryByTestId(NOTICE)).not.toBeInTheDocument();
  });

  it('reads nothing again when nothing could be mapped', async () => {
    mocked.mapUnmappedConcepts.mockResolvedValue({
      mode: 'map_unmapped',
      mapped: [],
      skipped: [{ concept: 'Order', reason: 'no_matching_dataset' }],
      layerVersion: 3,
    });
    const user = userEvent.setup();
    renderPanel(true);
    await screen.findByTestId(NOTICE);
    await user.click(screen.getByRole('button', { name: 'Map from the semantic model' }));
    await screen.findByTestId('map-unmapped-result');
    expect(mocked.getBusinessSummary).toHaveBeenCalledTimes(1);
    expect(mocked.getBusinessModel).toHaveBeenCalledTimes(1);
  });
});
