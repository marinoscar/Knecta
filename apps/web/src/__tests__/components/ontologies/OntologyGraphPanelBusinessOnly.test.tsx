/** The Graph tab of an ontology without a semantic model (#1229): concepts work, and nothing about data is asked. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('../../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api')>()),
  getOntologyGraph: vi.fn(),
  getOntologyGraphOverview: vi.fn(),
}));
vi.mock('../../../services/businessOntology', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/businessOntology')>()),
  getBusinessModel: vi.fn(),
  getBusinessSummary: vi.fn(),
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
import { getOntologyGraph, getOntologyGraphOverview } from '../../../services/api';
import { lastCy, resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { salesNeighbourhood } from '../../fixtures/businessNeighbourhood';

const mocked = vi.mocked(service);
const WAITS = 'Starts when data is connected';
const NOTICE = 'No data is connected yet';

const record = (entities: number) => ({
  ontologyId: 'o1', exists: entities > 0, name: 'Suppliers', description: null, specVersion: '0.3.0.dev0', version: entities,
  counts: { concepts: entities, entityTypes: entities, valueTypes: 0, relationships: 6, mappings: 0 }, updatedAt: null,
});

function show(query = '', props: Partial<Parameters<typeof OntologyGraphPanel>[0]> = {}) {
  render(<OntologyGraphPanel ontologyId="o1" canWrite semanticModelId={null} {...props} />, { wrapperOptions: { route: `/ontologies/o1${query}` } });
}

const noDataRequest = () => {
  expect(getOntologyGraph).not.toHaveBeenCalled();
  expect(getOntologyGraphOverview).not.toHaveBeenCalled();
};

describe('OntologyGraphPanel without a semantic model (#1229)', () => {
  beforeEach(() => {
    resetCytoscapeMock();
    vi.clearAllMocks();
    mocked.getBusinessModel.mockResolvedValue(record(8));
    mocked.getBusinessSummary.mockResolvedValue({
      concepts: 8, valueTypes: 0, attributes: 0, links: 6, domains: [], domainLinks: [], status: { mapped: 0, partial: 0, conflicting: 0, none: 8 }, notConnected: 1, calculated: 0,
    });
    mocked.getConcept.mockReturnValue(new Promise(() => {}) as never);
    mocked.getConceptMapping.mockReturnValue(new Promise(() => {}) as never);
    mocked.listConcepts.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5 } as never);
    mocked.getNeighbourhood.mockImplementation(async (_id, name) => ({ ...salesNeighbourhood, center: name }));
  });

  it('draws the concepts under a notice, and reads no graph of data', async () => {
    show('?entry=explore&concept=Order');
    await screen.findByText('Centred on Order');
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    await waitFor(() => expect(lastCy()).toBeDefined());
    noDataRequest();
  });

  it('does not offer to map concepts to data that is not there', async () => {
    show('?entry=explore&concept=Order');
    await screen.findByText('Centred on Order');
    await act(async () => {});
    expect(screen.queryByText(/no mapping|not mapped|without a mapping/i)).not.toBeInTheDocument();
  });

  it.each(['mapping', 'physical'])('says that the %s view waits for data, and keeps the view switch', async (view) => {
    const user = userEvent.setup();
    show(`?view=${view}&entry=explore&concept=Order`);
    expect(await screen.findByText(WAITS)).toBeInTheDocument();
    noDataRequest();
    await user.click(screen.getByRole('button', { name: 'Business' }));
    expect(await screen.findByText('Centred on Order')).toBeInTheDocument();
  });

  it('does not call every concept one that needs attention in Browse', async () => {
    show('?entry=browse');
    expect(await screen.findByRole('button', { name: /^Not connected/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Needs attention/ })).not.toBeInTheDocument();
  });

  it('offers the import, and no seed, while there is no concept', async () => {
    mocked.getBusinessModel.mockResolvedValue(record(0));
    const onImport = vi.fn();
    show('', { onImport });
    expect(await screen.findByText('No concepts yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button').map((b) => b.textContent).join('|')).not.toMatch(/seed|semantic model|Physical view/i);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Import business model' }));
    expect(onImport).toHaveBeenCalledTimes(1);
    noDataRequest();
  });

  it('shows a reader the sentence and no action', async () => {
    mocked.getBusinessModel.mockResolvedValue(record(0));
    show('', { canWrite: false });
    expect(await screen.findByText('Nobody has added business concepts to this ontology yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Import business model' })).not.toBeInTheDocument();
  });

  it('shows no notice for an ontology with a semantic model', async () => {
    vi.mocked(getOntologyGraphOverview).mockReturnValue(new Promise(() => {}));
    show('?entry=explore&concept=Order', { semanticModelId: 'm-1' });
    await screen.findByText('Centred on Order');
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    expect(getOntologyGraphOverview).toHaveBeenCalled();
  });
});
