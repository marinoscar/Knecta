import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';
import OntologyDetailPage from '../../pages/OntologyDetailPage';
import { ConfirmProvider } from '../../ui';
import { heldAnswer, stateChangesDuring } from '../helpers/lateAnswer';
import { ontologyBuild } from '../helpers/ontologyBuild';
import { cyInstances, lastCy } from '../helpers/cytoscapeMock';

let mockCanWrite = true;

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => vi.fn(),
    useParams: () => ({ id: 'onto-1' }),
  };
});

vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (perm: string) => perm !== 'ontologies:write' || mockCanWrite,
  }),
}));

// The graph draws on a canvas: use the shared fake Cytoscape.
vi.mock('cytoscape', () => import('../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../helpers/cytoscapeMock').then((m) => m.dagreModule()));

function renderPage(route = '/') {
  return render(
    <ConfirmProvider>
      <OntologyDetailPage />
    </ConfirmProvider>,
    { wrapperOptions: { route } },
  );
}

const rebuilt = {
  id: 'onto-1',
  name: 'Test Ontology',
  description: 'Test description',
  semanticModelId: 'sm-1',
  semanticModel: { name: 'Sales Model', status: 'ready' },
  status: 'ready',
  nodeCount: 40,
  relationshipCount: 45,
  errorMessage: null,
  createdByUserId: 'user-1',
  createdAt: '2026-02-09T00:00:00Z',
  updatedAt: '2026-02-10T00:00:00Z',
};

const rebuilding = { ...rebuilt, status: 'creating', build: ontologyBuild({ kind: 'rebuild' }) };

describe('OntologyDetailPage — Rebuild', () => {
  beforeEach(() => {
    mockCanWrite = true;
  });

  it('asks for confirmation, then shows the progress card at once', async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(
      http.post('*/api/ontologies/:id/rebuild', () => {
        calls += 1;
        return HttpResponse.json({ data: rebuilding }, { status: 202 });
      }),
    );

    renderPage();
    await user.click(await screen.findByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rebuild' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Rebuild ontology graph\?/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/Chats and preferences are kept/i)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /^rebuild$/i }));

    expect(await screen.findByRole('heading', { name: 'Rebuilding from the semantic model' })).toBeInTheDocument();
    expect(calls).toBe(1);
    expect(screen.queryByText('Ontology graph rebuilt')).not.toBeInTheDocument();
  });

  it('does nothing when the confirmation is cancelled', async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(
      http.post('*/api/ontologies/:id/rebuild', () => {
        calls += 1;
        return HttpResponse.json({ data: rebuilt });
      }),
    );

    renderPage();
    await user.click(await screen.findByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rebuild' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /cancel/i }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls).toBe(0);
  });

  it('hides Rebuild without ontologies:write', async () => {
    mockCanWrite = false;
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'Test Ontology' })).toBeInTheDocument();
    // Only Delete is left, so there is no More menu that could hold it
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^rebuild$/i })).not.toBeInTheDocument();
  });

  it('shows metric nodes with a Show Metrics switch', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('*/api/ontologies/:id/graph', () =>
        HttpResponse.json({
          data: {
            nodes: [
              { id: '1', label: 'Dataset', name: 'orders', properties: {} },
              { id: '9', label: 'Metric', name: 'total_revenue', properties: {} },
            ],
            edges: [{ id: 'e', source: '9', target: '1', type: 'USES', properties: {} }],
          },
        }),
      ),
    );

    // The dataset graph is the Physical view (BO.9); the Business view is the default
    renderPage('/ontologies/onto-1?view=physical');
    // The graph loads lazily, then draws the metric card. A cold import on a loaded machine takes more than a second.
    await waitFor(() => expect(cyInstances.length).toBeGreaterThan(0), { timeout: 10_000 });
    await waitFor(() => expect(lastCy().nodeIds()).toContain('9'));
    await user.click(screen.getByLabelText('Show Metrics'));
    await waitFor(() => expect(lastCy().nodeIds()).not.toContain('9'));
    expect(lastCy().nodeIds()).toContain('1');
  }, 20_000);

  it('selects and centres a dataset from "Related datasets" in the inspector (BO.17)', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('*/api/ontologies/:id/graph', () =>
        HttpResponse.json({
          data: {
            nodes: [
              { id: '1', label: 'Dataset', name: 'orders', properties: {} },
              { id: '2', label: 'Dataset', name: 'customers', properties: {} },
              { id: '3', label: 'Dataset', name: 'regions', properties: {} },
            ],
            edges: [
              { id: 'j1', source: '1', target: '2', type: 'RELATES_TO', properties: { fromColumns: 'customer_id', toColumns: 'id' } },
              { id: 'j2', source: '2', target: '3', type: 'RELATES_TO', properties: {} },
            ],
          },
        }),
      ),
    );
    renderPage('/ontologies/onto-1?view=physical');
    await waitFor(() => expect(cyInstances.length).toBeGreaterThan(0));
    await waitFor(() => expect(lastCy().nodeIds()).toContain('1'));
    const cy = lastCy();
    act(() => cy.tapNode('1'));
    const related = await screen.findByRole('list', { name: 'Related datasets' });
    const animations = cy.calls.animate.length;
    await user.click(within(related).getByRole('button', { name: /customers/ }));
    await waitFor(() => expect(cy.node('2')!.selected).toBe(true));
    expect(cy.calls.animate.length).toBe(animations + 1);
    // the inspector now shows customers, which joins to orders and regions
    expect(await screen.findByRole('list', { name: 'Related datasets' })).toHaveTextContent('regions');
  });
});

describe('OntologyDetailPage — Verified queries (DA2.15)', () => {
  beforeEach(() => {
    mockCanWrite = true;
  });

  it('has a Verified queries tab that lists the ontology\'s verified queries', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('*/api/ontologies/:id/verified-queries', () =>
        HttpResponse.json({
          data: {
            items: [
              {
                id: 'vq-1',
                ontologyId: 'onto-1',
                question: 'Revenue by region',
                sql: 'SELECT 1',
                notes: null,
                sourceMessageId: null,
                createdByUserId: null,
                status: 'active',
                lastValidatedAt: null,
                lastValidationError: null,
                createdAt: '2026-12-01T00:00:00Z',
                updatedAt: '2026-12-01T00:00:00Z',
              },
            ],
            total: 1,
          },
        }),
      ),
    );
    renderPage();
    await user.click(await screen.findByRole('tab', { name: /verified queries/i }));
    expect((await screen.findAllByText('Revenue by region')).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Show Fields')).not.toBeInTheDocument();
  });

  // The rebuild runs in the background: what it left to look at is in the report of the build.
  it.each([
    ['disabled one', { checked: 3, disabled: ['vq-2'] }, /1 verified query no longer runs and was disabled\./, false],
    ['did not check two', { checked: 1, disabled: [], notChecked: ['vq-3', 'vq-4'] }, /2 verified queries were not checked, because their SQL does not tell which connection it reads\. Validate them in Verified queries\./, true],
    ['disabled one and did not check one', { checked: 1, disabled: ['vq-2'], notChecked: ['vq-3'] }, /was disabled\. 1 verified query was not checked, because its SQL does not tell which connection it reads\. Validate it in Verified queries\./, true],
  ])('says that a rebuild %s (#648)', async (_name, verifiedQueries, text, notChecked) => {
    server.use(
      http.get('*/api/ontologies/:id', () =>
        HttpResponse.json({ data: { ...rebuilt, build: ontologyBuild({ kind: 'rebuild', status: 'completed', percent: 100, finishedAt: new Date().toISOString(), report: { verifiedQueries } }) } }),
      ),
    );
    renderPage();
    const report = (await screen.findByText(text)).closest('[role="alert"]') as HTMLElement;
    expect(within(report).getByRole('link', { name: 'Open verified queries' })).toHaveAttribute('href', expect.stringContaining('section=verified'));
    expect(within(report).queryByRole('link', { name: 'Open the glossary' })).not.toBeInTheDocument();
    if (!notChecked) expect(report).not.toHaveTextContent(/not checked/);
  });

  it.each([
    ['one connection', 'crm', 0],
    ['two connections', 'lake', 1],
  ])('with datasets on %s reads the model to name them only when needed (#648)', async (_name, other, reads) => {
    let modelReads = 0;
    server.use(
      http.get('*/api/ontologies/:id/graph', () =>
        HttpResponse.json({
          data: {
            nodes: [
              { id: '1', label: 'Dataset', name: 'orders', properties: { sourceKey: 'crm' } },
              { id: '2', label: 'Dataset', name: 'invoices', properties: { sourceKey: other } },
            ],
            edges: [],
          },
        }),
      ),
      http.get('*/api/semantic-models/:id', () => {
        modelReads += 1;
        return HttpResponse.json({ data: { id: 'sm-1', sources: [] } });
      }),
    );
    renderPage('/ontologies/onto-1?view=physical');
    await waitFor(() => expect(cyInstances.length).toBeGreaterThan(0), { timeout: 10_000 });
    await waitFor(() => expect(lastCy().nodeIds()).toContain('2'));
    await waitFor(() => expect(modelReads).toBe(reads));
  }, 20_000);
});

describe('OntologyDetailPage — a connection that could not be read (#648)', () => {
  let requests: string[] = [];
  const serve = (reasonSkipped: string) => {
    requests = [];
    server.use(
      http.get('*/api/ontologies/:id/values', ({ params }) =>
        HttpResponse.json({
          data: {
            ontologyId: params.id, enabled: true, state: 'idle', progress: null, refresh: null, lastRefreshedAt: '2026-02-10T00:00:00Z', fieldsIndexed: 4, fieldsSkipped: 1, valuesStored: 9,
            fields: [{ dataset: 'invoices', field: 'status', indexed: false, distinctCount: null, reasonSkipped, refreshedAt: '2026-02-10T00:00:00Z' }],
          },
        }),
      ),
      http.get('*/api/ontologies/:id/graph/overview', ({ params }) => {
        requests.push('overview');
        return HttpResponse.json({
          data: {
            ontologyId: params.id,
            datasets: [{ name: 'orders', label: null, fieldCount: 1, sourceKey: 'crm' }, { name: 'invoices', label: null, fieldCount: 1, sourceKey: 'lake' }],
            relationships: [], metrics: [], totals: { datasets: 2, fields: 2, relationships: 0, metrics: 0 }, truncated: false,
          },
        });
      }),
      http.get('*/api/ontologies/:id/graph', () => {
        requests.push('graph');
        return HttpResponse.json({ data: { nodes: [], edges: [] } });
      }),
      http.get('*/api/semantic-models/:id', () => {
        requests.push('model');
        return HttpResponse.json({ data: { id: 'sm-1', sources: [{ key: 'lake', connectionId: 'c-2', connectionName: 'Billing lake', dbType: 's3', databaseName: null }] } });
      }),
    );
  };

  it('names it with the Graph tab closed, from the overview and without the whole graph', async () => {
    serve('source_unavailable');
    renderPage('/ontologies/onto-1?section=verified');
    expect(await screen.findByText('The connection Billing lake could not be opened, so the values of 1 field are not indexed.')).toBeInTheDocument();
    expect(requests).toEqual(['overview', 'model']);
  });

  it('asks for nothing when every connection was read', async () => {
    serve('too_many_values');
    renderPage('/ontologies/onto-1?section=verified');
    await screen.findByText(/^Values: 4 fields/);
    await act(async () => void (await new Promise((done) => setTimeout(done, 100))));
    expect(requests).toEqual([]);
  });
});

describe('OntologyDetailPage — Available in the Data Agent', () => {
  beforeEach(() => {
    mockCanWrite = true;
  });

  it('shows the switch, and switches off after confirmation', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.patch('*/api/ontologies/:id', async ({ request }) => {
        const body = (await request.json()) as { dataAgentEnabled: boolean };
        bodies.push(body);
        return HttpResponse.json({ data: { ...rebuilt, nodeCount: 25, relationshipCount: 30, dataAgentEnabled: body.dataAgentEnabled } });
      }),
    );
    const user = userEvent.setup();
    renderPage();

    const toggle = await screen.findByRole('switch', { name: 'Available in the Data Agent: Test Ontology' });
    expect(toggle).toBeChecked();
    expect(toggle).toBeEnabled();
    await user.click(toggle);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Switch off' }));

    await waitFor(() => expect(bodies).toEqual([{ dataAgentEnabled: false }]));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('switch', { name: 'Available in the Data Agent: Test Ontology' })).not.toBeChecked();
    expect(screen.getByText('Off')).toBeInTheDocument();
  });

  it('shows the state but disables the switch without ontologies:write', async () => {
    mockCanWrite = false;
    renderPage();
    const toggle = await screen.findByRole('switch', { name: 'Available in the Data Agent: Test Ontology' });
    expect(toggle).toBeDisabled();
    expect(screen.getByText('On')).toBeInTheDocument();
  });
});

describe('OntologyDetailPage — left while it loads', () => {
  it.each([
    ['answers', () => HttpResponse.json({ data: rebuilt })],
    ['fails', () => HttpResponse.json({ code: 'INTERNAL', message: 'It failed' }, { status: 500 })],
  ])('changes no state when the ontology request %s after the page is gone', async (_name, response) => {
    const request = heldAnswer();
    const asked = vi.fn();
    server.use(
      http.get('*/api/ontologies/onto-1', () => {
        asked();
        return request.held;
      }),
    );
    const { unmount } = renderPage();
    await waitFor(() => expect(asked).toHaveBeenCalled());
    unmount();
    expect(await stateChangesDuring(() => request.answer(response()))).toBe(0);
  });
});
