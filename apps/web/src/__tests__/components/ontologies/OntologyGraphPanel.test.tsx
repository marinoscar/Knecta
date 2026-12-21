import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('../../../services/businessOntology', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/businessOntology')>()),
  getBusinessModel: vi.fn(),
  getConcept: vi.fn(),
  getConceptMapping: vi.fn(),
  getMostConnectedConcept: vi.fn(),
  getNeighbourhood: vi.fn(),
  listConcepts: vi.fn(),
  seedBusinessModel: vi.fn(),
}));

import { render } from '../../utils/test-utils';
import { OntologyGraphPanel } from '../../../components/ontologies/business/OntologyGraphPanel';
import * as service from '../../../services/businessOntology';
import type { BusinessModelSummary, Neighbourhood } from '../../../services/businessOntology';
import { lastCy, resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { salesNeighbourhood } from '../../fixtures/businessNeighbourhood';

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

const mocked = vi.mocked(service);

function centredOn(name: string): Neighbourhood {
  return { ...salesNeighbourhood, center: name };
}

describe('OntologyGraphPanel recentring (BO.17)', () => {
  beforeEach(() => {
    resetCytoscapeMock();
    vi.clearAllMocks();
    mocked.getBusinessModel.mockResolvedValue(model);
    mocked.getConcept.mockReturnValue(new Promise(() => {}) as never);
    mocked.getConceptMapping.mockReturnValue(new Promise(() => {}) as never);
    mocked.listConcepts.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5 } as never);
    mocked.getNeighbourhood.mockImplementation(async (_id, name) => centredOn(name));
  });

  async function renderPanel() {
    render(<OntologyGraphPanel ontologyId="o1" canWrite graph={null} />, { wrapperOptions: { route: '/ontologies/o1?concept=Order' } });
    await screen.findByText('Centred on Order');
    expect(mocked.getNeighbourhood).toHaveBeenCalledTimes(1);
    expect(mocked.getNeighbourhood).toHaveBeenLastCalledWith('o1', 'Order', expect.objectContaining({ depth: 1 }));
  }

  it('asks for exactly one neighbourhood when a card is double tapped', async () => {
    await renderPanel();
    act(() => lastCy().doubleTapNode('c:Customer'));
    await screen.findByText('Centred on Customer');
    expect(mocked.getNeighbourhood).toHaveBeenCalledTimes(2);
    expect(mocked.getNeighbourhood).toHaveBeenLastCalledWith('o1', 'Customer', expect.objectContaining({ depth: 1, expand: undefined }));
  });

  it('asks for exactly one neighbourhood from "Centre here", at the current depth', async () => {
    await renderPanel();
    fireEvent.click(screen.getByRole('button', { name: '2 hops' }));
    await waitFor(() => expect(mocked.getNeighbourhood).toHaveBeenCalledTimes(2));
    expect(mocked.getNeighbourhood).toHaveBeenLastCalledWith('o1', 'Order', expect.objectContaining({ depth: 2 }));

    act(() => lastCy().tapNode('c:SalesRep'));
    fireEvent.click(await screen.findByRole('button', { name: 'Centre here: Sales Rep' }));
    await screen.findByText('Centred on Sales Rep');
    expect(mocked.getNeighbourhood).toHaveBeenCalledTimes(3);
    expect(mocked.getNeighbourhood).toHaveBeenLastCalledWith('o1', 'SalesRep', expect.objectContaining({ depth: 2 }));
  });
});
