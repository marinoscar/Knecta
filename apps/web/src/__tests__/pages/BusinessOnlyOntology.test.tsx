/** The list and the page of an ontology that started from the business (#1229). Every API request is recorded: none may be about data. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';

vi.mock('cytoscape', () => import('../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (p: string) => p.startsWith('ontologies:') || p === 'semantic_models:read', isAdmin: false }),
}));

import { server } from '../mocks/server';
import { render } from '../utils/test-utils';
import { ontologyDeletion } from '../helpers/ontologyDeletion';
import OntologiesPage from '../../pages/OntologiesPage';
import OntologyDetailPage from '../../pages/OntologyDetailPage';

const WAITS = 'Starts when data is connected';
const ontology = {
  id: 'o-b', name: 'Supplier management', description: null, semanticModelId: null, semanticModel: null, sourceModelVersion: null, status: 'ready',
  nodeCount: 0, relationshipCount: 0, errorMessage: null, dataAgentEnabled: true, build: null, deletion: null, createdByUserId: 'u-1',
  createdAt: '2026-12-20T10:00:00Z', updatedAt: '2026-12-20T10:00:00Z',
};

let requests: string[];

function serve({ concepts = 0, summaryFails = false, rows = [ontology] as object[] } = {}) {
  requests = [];
  const data = (body: unknown) => HttpResponse.json({ data: body });
  const seen = (request: Request) => requests.push(`${request.method} ${new URL(request.url).pathname.replace(/^\/api/, '')}`);
  server.use(
    http.all('*/api/ontologies/o-b/*', ({ request }) => {
      seen(request);
      const path = new URL(request.url).pathname;
      if (path.endsWith('/business')) {
        return data({ ontologyId: 'o-b', exists: concepts > 0, name: 'Supplier management', description: null, specVersion: '0.3.0.dev0', version: 1, counts: { concepts, entityTypes: concepts, valueTypes: 0, relationships: 0, mappings: 0 }, updatedAt: null });
      }
      if (path.endsWith('/business/summary')) {
        if (summaryFails) return HttpResponse.json({ message: 'No' }, { status: 500 });
        return data({ concepts, valueTypes: 0, attributes: 0, links: 1234, domains: [], domainLinks: [], status: { mapped: 0, partial: 0, conflicting: 0, none: concepts }, notConnected: 0, calculated: 0 });
      }
      return HttpResponse.json({ code: 'ONTOLOGY_NO_SEMANTIC_MODEL', message: 'No semantic model' }, { status: 409 });
    }),
    http.get('*/api/ontologies/o-b', ({ request }) => {
      seen(request);
      return data(ontology);
    }),
    http.get('*/api/ontologies', () => data({ items: rows, total: rows.length, page: 1, pageSize: 20, totalPages: 1 })),
  );
}

const app = (route: string) =>
  render(
    <Routes>
      <Route path="/ontologies" element={<OntologiesPage />} />
      <Route path="/ontologies/:id" element={<OntologyDetailPage />} />
    </Routes>,
    { wrapperOptions: { route } },
  );

const askedAboutData = () => requests.filter((r) => /\/(graph|values|doctor|verified-queries|rebuild|build|rdf|seed)(\/|$)/.test(r));

describe('the page of a business-only ontology', () => {
  beforeEach(() => serve());

  it('says what it is and that no data is connected, with the counts of the business layer', async () => {
    app('/ontologies/o-b');
    expect(await screen.findByText('Business only')).toBeInTheDocument();
    expect(screen.getByText('No data connected')).toBeInTheDocument();
    expect(await screen.findByText('Concepts: 0')).toBeInTheDocument();
    expect(screen.getByText('Relationships: 1,234')).toBeInTheDocument();
    expect(screen.getByText('Value index: starts when data is connected')).toBeInTheDocument();
    expect(screen.queryByText(/^Nodes:|^Model:/)).not.toBeInTheDocument();
    expect(askedAboutData()).toEqual([]);
  });

  it('leaves the counts out when they could not be read', async () => {
    serve({ summaryFails: true });
    app('/ontologies/o-b');
    expect(await screen.findByText('Business only')).toBeInTheDocument();
    await waitFor(() => expect(requests).toContain('GET /ontologies/o-b/business/summary'));
    expect(screen.queryByText(/^Concepts:/)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('offers neither a rebuild nor the RDF file of the data graph, and opens the import from the empty layer', async () => {
    const user = userEvent.setup();
    app('/ontologies/o-b');
    const empty = await screen.findByTestId('data-steps');
    expect(within(empty).getByRole('heading', { name: 'No concepts yet' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /rebuild/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /rdf/i })).not.toBeInTheDocument();
    await user.click(within(empty).getByRole('button', { name: 'Start from Excel' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('shows the path to data on the Graph tab, with no request about data', async () => {
    serve({ concepts: 4 });
    app('/ontologies/o-b?entry=browse');
    const steps = await screen.findByTestId('data-steps');
    expect(within(steps).getByText('4 concepts')).toBeInTheDocument();
    expect(within(steps).getByRole('button', { name: 'Choose a semantic model' })).toBeInTheDocument();
    expect(steps).not.toHaveTextContent(/dataset/i);
    expect(askedAboutData()).toEqual([]);
  });

  it.each([
    ['verified', /new verified query|add|create/i],
    ['doctor', /check-up|examination/i],
  ])('says that the %s tab waits for data, with no start button and no request', async (section, start) => {
    app(`/ontologies/o-b?section=${section}`);
    expect(await screen.findByText(WAITS)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: start })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(askedAboutData()).toEqual([]);
  });
});

describe('the list with a business-only ontology', () => {
  const withModel = { ...ontology, id: 'o-m', name: 'Sites', semanticModelId: 'm-1', semanticModel: { name: 'Sites model', status: 'ready' }, nodeCount: 25, relationshipCount: 30, dataAgentEnabled: true };

  it('says "Business only" where the model name is, and counts no graph', async () => {
    serve({ rows: [ontology, withModel] });
    app('/ontologies');
    const row = (await screen.findByText('Supplier management')).closest('tr') as HTMLElement;
    expect(within(row).getByText('Business only')).toBeInTheDocument();
    // No column counts the graph
    expect(screen.queryByRole('columnheader', { name: /nodes|relationships/i })).not.toBeInTheDocument();
    expect(within(row).getByRole('switch')).toBeEnabled();
    const other = screen.getByText('Sites').closest('tr') as HTMLElement;
    expect(within(other).getByText('Sites model')).toBeInTheDocument();
    expect(within(other).getByRole('switch')).toBeEnabled();
  });

  it('opens the new ontology after a start from the business', async () => {
    serve();
    const user = userEvent.setup();
    server.use(
      http.get('*/api/semantic-models', () => HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 100, totalPages: 0 } })),
      http.post('*/api/ontologies', () => HttpResponse.json({ data: ontology }, { status: 201 })),
    );
    app('/ontologies');
    await user.click(await screen.findByRole('button', { name: 'New ontology' }));
    const dialog = await screen.findByRole('dialog', { name: 'New ontology' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'Supplier management');
    await user.click(within(dialog).getByRole('button', { name: 'Create ontology' }));
    expect(await screen.findByText('No data connected')).toBeInTheDocument();
  });

  it('names no semantic model in the question and at the end of a deletion', async () => {
    const user = userEvent.setup();
    serve({ rows: [ontology] });
    app('/ontologies');
    await user.click(await screen.findByRole('button', { name: /delete.*Supplier management/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/this ontology used none of them/)).toBeInTheDocument();
  });

  it('says only that it was deleted when its deletion ended', async () => {
    serve({ rows: [{ ...ontology, status: 'deleting', deletion: ontologyDeletion() }] });
    server.use(http.get('*/api/ontologies/o-b', () => HttpResponse.json({ message: 'Not found' }, { status: 404 })));
    app('/ontologies');
    await screen.findByText('Supplier management');
    server.use(http.get('*/api/ontologies', () => HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 20, totalPages: 0 } })));
    expect(await screen.findByText('“Supplier management” was deleted.', undefined, { timeout: 10_000 })).toBeInTheDocument();
  }, 15_000);
});
