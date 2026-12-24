/**
 * The Physical view and the data it asks for (#698), through the graph panel:
 * what is requested, what is drawn and what the user is told.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('@uiw/react-codemirror', () => ({ default: ({ value }: { value: string }) => <pre>{value}</pre> }));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

const service = vi.hoisted(() => ({
  getBusinessModel: vi.fn(),
  getMostConnectedConcept: vi.fn(),
  getNeighbourhood: vi.fn(),
  listConcepts: vi.fn(),
  getBusinessSummary: vi.fn(),
}));
vi.mock('../../../services/businessOntology', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/businessOntology')>()),
  ...service,
}));

import { render, mockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { server } from '../../mocks/server';
import { OntologyGraphPanel } from '../../../components/ontologies/business/OntologyGraphPanel';
import { lastCy, resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { salesNeighbourhood } from '../../fixtures/businessNeighbourhood';
import { datasetOf, fullGraphOf, largeShape, overviewOf, type Shape } from '../../fixtures/physicalGraph';

const small: Shape = { datasets: ['orders', 'customers'], joins: [['orders', 'customers']], metrics: [['revenue', ['orders']]] };

/** Requests of the dataset graph, as `overview`, `graph`, `dataset:<name>`, `search:<q>`. */
let requests: string[] = [];
interface Api {
  overviewFails?: number;
  datasetFails?: boolean;
  truncated?: boolean;
  hits?: unknown[];
}

function serve(shape: Shape, api: Api = {}) {
  let failures = api.overviewFails ?? 0;
  server.use(
    http.get('*/api/ontologies/:id/graph/overview', () => {
      requests.push('overview');
      if (failures-- > 0) return HttpResponse.json({ message: 'Neo4j is away' }, { status: 500 });
      return HttpResponse.json({ data: overviewOf(shape) });
    }),
    http.get('*/api/ontologies/:id/graph', () => {
      requests.push('graph');
      return HttpResponse.json({ data: fullGraphOf(shape) });
    }),
    http.get('*/api/ontologies/:id/graph/datasets/:name', ({ params }) => {
      requests.push(`dataset:${params.name}`);
      if (api.datasetFails) return HttpResponse.json({ message: 'Dataset not available' }, { status: 500 });
      return HttpResponse.json({ data: datasetOf(shape, String(params.name), api.truncated) });
    }),
    http.get('*/api/ontologies/:id/graph/search', ({ request }) => {
      requests.push(`search:${new URL(request.url).searchParams.get('q')}`);
      return HttpResponse.json({ data: { items: api.hits ?? [], truncated: false } });
    }),
  );
}

const renderPanel = (route = '/?view=physical') =>
  render(<OntologyGraphPanel ontologyId="o1" canWrite={false} ontologyName="Sales" />, { wrapperOptions: { route, user: mockUser } });

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 100))));
const notice = () => screen.findByRole('note', { name: 'What is drawn' });
const drawn = () => lastCy().nodeIds();
const drawnDatasets = () => drawn().filter((id) => id.startsWith('d:'));

async function searchAndPick(text: string, option: RegExp) {
  const input = await screen.findByRole('combobox', { name: 'Find a dataset, field or metric' });
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(await screen.findByRole('option', { name: option }, { timeout: 2000 }));
}

beforeEach(() => {
  requests = [];
  resetCytoscapeMock();
  Object.values(service).forEach((fn) => fn.mockReset());
  service.getBusinessModel.mockResolvedValue({
    ontologyId: 'o1',
    exists: true,
    name: 'Sales',
    description: null,
    specVersion: '0.3.0.dev0',
    version: 1,
    counts: { concepts: 9, entityTypes: 8, valueTypes: 1, relationships: 9, mappings: 7 },
    updatedAt: null,
  });
  service.getMostConnectedConcept.mockResolvedValue('Order');
  service.getNeighbourhood.mockResolvedValue(salesNeighbourhood);
  service.listConcepts.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5 });
  service.getBusinessSummary.mockResolvedValue({ domains: [], links: [], status: { mapped: 8, partial: 0, conflicting: 0, none: 0 }, notConnected: 0, calculated: 0, totalConcepts: 8 });
});

describe('what the graph panel asks for', () => {
  it('asks a Business view for the overview only, and for the graph when Physical opens', async () => {
    serve(small);
    renderPanel('/');
    await waitFor(() => expect(requests).toEqual(['overview']));
    // The first test also imports the lazy drawing, which is slow on a busy machine.
    await screen.findByText('Centred on Order', {}, { timeout: 4000 });
    await settle();
    expect(requests).toEqual(['overview']);

    fireEvent.click(within(screen.getByRole('group', { name: 'View' })).getByRole('button', { name: 'Physical' }));
    await waitFor(() => expect(drawn()).toContain('neo-d-orders'));
    expect(requests).toEqual(['overview', 'graph']);
    expect(screen.queryByRole('note', { name: 'What is drawn' })).not.toBeInTheDocument();
  });

  it('loads the whole graph of exactly 150 datasets', async () => {
    serve({ datasets: Array.from({ length: 150 }, (_, i) => `t${i}`) });
    renderPanel();
    await waitFor(() => expect(requests).toEqual(['overview', 'graph']));
  });

  it('never asks for the graph above 150 datasets, and draws around the most connected one', async () => {
    serve(largeShape(5, 160));
    renderPanel();
    expect(await notice()).toHaveTextContent('Showing 6 of 168 datasets, around orders.');
    expect(screen.getByText('Centred on orders')).toBeInTheDocument();
    expect(drawnDatasets().sort()).toEqual(['d:dim_000', 'd:dim_001', 'd:dim_002', 'd:dim_003', 'd:dim_004', 'd:orders']);
    await settle();
    expect(requests).toEqual(['overview']);
  });

  it('says that the overview failed, and loads it again', async () => {
    serve(small, { overviewFails: 1 });
    renderPanel();
    expect(await screen.findByText('Neo4j is away')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show the Business view' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry|try again/i }));
    await waitFor(() => expect(drawn()).toContain('neo-d-orders'));
    expect(requests).toEqual(['overview', 'overview', 'graph']);
  });

  it('says that the KPIs could not be loaded and keeps the business graph', async () => {
    serve(small, { overviewFails: 1 });
    renderPanel('/');
    expect(await screen.findByText("Couldn't load the KPIs of the concepts.")).toBeInTheDocument();
    expect(screen.getByText('Centred on Order')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry|try again/i }));
    await waitFor(() => expect(screen.queryByText("Couldn't load the KPIs of the concepts.")).not.toBeInTheDocument());
    expect(requests).toEqual(['overview', 'overview']);
  });
});

describe('a large ontology', () => {
  it('draws two hops on request and one again', async () => {
    serve(largeShape());
    renderPanel();
    await notice();
    fireEvent.click(screen.getByRole('button', { name: '2 hops' }));
    await waitFor(() => expect(drawnDatasets()).toContain('d:regions'));
    expect(drawnDatasets()).not.toContain('d:archive');
    fireEvent.click(screen.getByRole('button', { name: '1 hop' }));
    await waitFor(() => expect(drawnDatasets()).not.toContain('d:regions'));
  });

  it('draws at most 150 datasets and says how many are left out', async () => {
    serve(largeShape(200, 0));
    renderPanel();
    expect(await notice()).toHaveTextContent('Showing 150 of 203 datasets, around orders. 51 more within reach are not drawn: the limit is 150.');
    expect(drawnDatasets()).toHaveLength(150);
  });

  it('offers the picture download for the part drawn', async () => {
    serve(largeShape());
    renderPanel();
    await notice();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Download PNG' })).toBeEnabled());
  });

  it('loads a dataset when it is opened and shows its fields', async () => {
    serve(largeShape());
    renderPanel();
    await notice();
    act(() => lastCy().tapNode('d:dim_001'));
    const fields = await screen.findByRole('list', { name: 'Fields' });
    expect(fields).toHaveTextContent('dim_001_id');
    expect(screen.getByRole('list', { name: 'Related datasets' })).toHaveTextContent('orders');
    expect(requests).toEqual(['overview', 'dataset:dim_001']);
  });

  it('makes a related dataset that is not drawn the centre', async () => {
    serve(largeShape());
    renderPanel();
    await notice();
    act(() => lastCy().tapNode('d:dim_000'));
    const related = await screen.findByRole('list', { name: 'Related datasets' });
    fireEvent.click(within(related).getByRole('button', { name: /regions/ }));
    await waitFor(() => expect(screen.getByRole('note', { name: 'What is drawn', hidden: true })).toHaveTextContent('around regions.'));
    expect(requests).toContain('dataset:regions');
  });

  it('centres on a disconnected dataset found by the search and says it is alone', async () => {
    serve(largeShape(), { hits: [{ type: 'dataset', name: 'archive', label: null, dataset: 'archive' }] });
    renderPanel();
    await notice();
    await searchAndPick('arch', /archive/);
    await waitFor(() => expect(screen.getByRole('note', { name: 'What is drawn', hidden: true })).toHaveTextContent('Showing 1 of 168 datasets, around archive.'));
    expect(drawnDatasets()).toEqual(['d:archive']);
    expect(requests).toEqual(['overview', 'search:arch', 'dataset:archive']);
  });

  it('opens a searched field over its dataset, and the next one after closing', async () => {
    const hit = (name: string) => ({ type: 'field', name, label: null, dataset: 'archive' });
    serve(largeShape(), { hits: [hit('archive_id'), hit('amount')] });
    renderPanel();
    await notice();

    await searchAndPick('arch', /archive_id/);
    expect(await screen.findByText('About archive.archive_id')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('list', { name: 'Fields' })).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole('list', { name: 'Fields' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Fields' })).not.toBeInTheDocument());
    await searchAndPick('amo', /amount/);
    expect(await screen.findByText('About archive.amount')).toBeInTheDocument();

    // A third one, with the dataset loaded before the search.
    fireEvent.keyDown(screen.getByText('About archive.amount'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('About archive.amount')).not.toBeInTheDocument());
    await searchAndPick('arch', /archive_id/);
    expect(await screen.findByText('About archive.archive_id')).toBeInTheDocument();
  });

  it('centres on a metric over several datasets and opens it', async () => {
    serve(largeShape(), { hits: [{ type: 'metric', name: 'returns_per_region', label: null, dataset: null, datasets: ['orders', 'regions'] }] });
    renderPanel();
    await notice();
    await searchAndPick('ret', /returns_per_region/);
    await waitFor(() => expect(drawn().sort()).toEqual(['d:orders', 'd:regions', 'm:returns_per_region']));
    expect(screen.getByText('Centred on returns_per_region')).toBeInTheDocument();
  });

  it('centres on the dataset of a metric that the cut overview does not hold', async () => {
    serve(largeShape(), { hits: [{ type: 'metric', name: 'cut_metric', label: null, dataset: null, datasets: ['orders', 'regions'] }] });
    renderPanel();
    await notice();
    await searchAndPick('cut', /cut_metric/);
    await settle();
    expect(screen.queryByRole('progressbar', { name: 'Loading graph', hidden: true })).not.toBeInTheDocument();
  });

  it('says that a very large dataset is shown in part', async () => {
    serve(largeShape(), { truncated: true });
    renderPanel();
    await notice();
    act(() => lastCy().tapNode('d:orders'));
    expect(await screen.findByText(/only a part of its fields, relationships and metrics was loaded/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('note', { name: 'What is drawn', hidden: true })).toHaveTextContent('orders is very large'));
  });

  it('fits the view again when fields change the cards, and keeps the zoom of the user otherwise', async () => {
    serve(largeShape(), { hits: [{ type: 'dataset', name: 'archive', label: null, dataset: 'archive' }] });
    renderPanel();
    await notice();
    const cy = lastCy();
    const fits = () => cy.calls.fit.length;
    const cardHeight = (id: string) => Number(cy.node(id)?.data.cardHeight);

    // Opening a dataset loads its join columns: nothing is re-arranged.
    cy.emit('scrollzoom');
    let before = fits();
    act(() => cy.tapNode('d:orders'));
    await waitFor(() => expect(requests).toContain('dataset:orders'));
    await settle();
    fireEvent.keyDown(screen.getByRole('list', { name: 'Fields' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Fields' })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Join labels' }));
    expect(fits()).toBe(before);

    const closed = cardHeight('d:orders');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show Fields' }));
    await waitFor(() => expect(cardHeight('d:orders')).toBeGreaterThan(closed));
    expect(fits()).toBeGreaterThan(before);

    // Another dataset: fitted when it is drawn, and again when its fields arrive and its card grows.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get('*/api/ontologies/:id/graph/datasets/:name', async ({ params }) => {
        await held;
        return HttpResponse.json({ data: datasetOf(largeShape(), String(params.name)) });
      }),
    );
    await searchAndPick('archive', /archive/);
    await waitFor(() => expect(drawnDatasets()).toEqual(['d:archive']));
    await settle();
    before = fits();
    const small = cardHeight('d:archive');
    release();
    await waitFor(() => expect(cardHeight('d:archive')).toBeGreaterThan(small));
    expect(fits()).toBeGreaterThan(before);
  });

  it('asks once for a dataset that cannot be loaded while fields are shown', async () => {
    serve(largeShape(), { datasetFails: true });
    renderPanel();
    await notice();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show Fields' }));
    await waitFor(() => expect(requests).toContain('dataset:orders'));
    await settle();
    await settle();
    expect(requests.filter((r) => r === 'dataset:orders')).toHaveLength(1);
  });

  it('says that a dataset could not be loaded and tries again on request only', async () => {
    serve(largeShape(), { datasetFails: true });
    renderPanel();
    await notice();
    act(() => lastCy().tapNode('d:orders'));
    expect(await screen.findByText('Dataset not available')).toBeInTheDocument();
    await settle();
    expect(requests).toEqual(['overview', 'dataset:orders']);
    fireEvent.click(screen.getByRole('button', { name: /retry|try again/i }));
    await waitFor(() => expect(requests).toEqual(['overview', 'dataset:orders', 'dataset:orders']));
  });
});

describe('a large ontology over several connections (#648)', () => {
  const reader = { ...mockUser, permissions: [...mockUser.permissions, 'semantic_models:read'] };
  const sourced = (other: string): Shape => {
    const shape = largeShape();
    return { ...shape, sources: Object.fromEntries(shape.datasets.map((name) => [name, name === 'dim_001' ? other : 'crm'])) };
  };
  const open = (shape: Shape) => {
    serve(shape);
    server.use(
      http.get('*/api/semantic-models/:id', () => {
        requests.push('model');
        const source = (key: string, connectionName: string) => ({ key, connectionId: key, connectionName, dbType: 'postgresql', databaseName: 'db' });
        return HttpResponse.json({ data: { id: 'sm-1', sources: [source('crm', 'Sales warehouse'), source('lake', 'Billing lake')] } });
      }),
    );
    render(<OntologyGraphPanel ontologyId="o1" canWrite={false} ontologyName="Sales" semanticModelId="sm-1" />, { wrapperOptions: { route: '/?view=physical', user: reader } });
    return notice();
  };

  it('names the connection in the inspector and marks the join between two', async () => {
    await open(sourced('lake'));
    await waitFor(() => expect(requests).toEqual(['overview', 'model']));
    act(() => lastCy().pointer('mouseover', 'r:1'));
    expect(screen.getByRole('tooltip')).toHaveTextContent('orders_to_dim_001');
    expect(screen.getByRole('tooltip')).toHaveTextContent('Links two connections');
    act(() => lastCy().pointer('mouseover', 'r:0'));
    expect(screen.getByRole('tooltip')).not.toHaveTextContent('Links two connections');
    act(() => lastCy().tapNode('d:dim_001'));
    expect(await screen.findByText('Billing lake')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Related datasets' })).toHaveTextContent('Links two connections');
    await screen.findByRole('list', { name: 'Fields' });
    expect(screen.getByText('Billing lake')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Related datasets' })).toHaveTextContent('Links two connections');
    expect(requests).toEqual(['overview', 'model', 'dataset:dim_001']);
  });

  it('names nothing and does not read the model on one connection', async () => {
    await open(sourced('crm'));
    act(() => lastCy().tapNode('d:dim_001'));
    await screen.findByRole('list', { name: 'Fields' });
    expect(screen.queryByText('Connection')).not.toBeInTheDocument();
    expect(screen.queryByText('Links two connections')).not.toBeInTheDocument();
    expect(requests).toEqual(['overview', 'dataset:dim_001']);
  });
});

describe('a large ontology on a phone', () => {
  let restore: () => void;
  beforeEach(() => {
    restore = mockViewportWidth(390);
  });
  afterEach(() => restore());

  it('keeps the search, the hops and the notice, with Centre in the overflow menu', async () => {
    serve(largeShape());
    renderPanel();
    expect(await notice()).toHaveTextContent('around orders.');
    expect(screen.getByRole('combobox', { name: 'Find a dataset, field or metric' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '2 hops' })).toBeInTheDocument();

    act(() => lastCy().tapNode('d:dim_002'));
    fireEvent.keyDown(await screen.findByRole('list', { name: 'Fields' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Fields' })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'More graph tools' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Centre on the selection' }));
    await waitFor(() => expect(screen.getByRole('note', { name: 'What is drawn' })).toHaveTextContent('around dim_002.'));
  });
});
