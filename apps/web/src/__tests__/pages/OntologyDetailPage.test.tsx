import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';
import OntologyDetailPage from '../../pages/OntologyDetailPage';
import { ConfirmProvider } from '../../ui';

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

// The graph draws on a canvas; render its nodes as plain elements.
vi.mock('react-force-graph-2d', () => ({
  default: ({ graphData }: any) => (
    <div data-testid="force-graph">
      {graphData.nodes.map((node: any) => (
        <span key={node.id} data-testid={`node-${node.id}`}>
          {node.name}
        </span>
      ))}
    </div>
  ),
}));

function renderPage() {
  return render(
    <ConfirmProvider>
      <OntologyDetailPage />
    </ConfirmProvider>,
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

describe('OntologyDetailPage — Rebuild', () => {
  beforeEach(() => {
    mockCanWrite = true;
  });

  it('asks for confirmation, rebuilds and shows the new counts', async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(
      http.post('*/api/ontologies/:id/rebuild', () => {
        calls += 1;
        return HttpResponse.json({ data: rebuilt });
      }),
    );

    renderPage();
    await user.click(await screen.findByRole('button', { name: /^rebuild$/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Rebuild ontology graph\?/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/Chats and preferences are kept/i)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /^rebuild$/i }));

    expect(await screen.findByText('Ontology graph rebuilt')).toBeInTheDocument();
    expect(calls).toBe(1);
    expect(screen.getByText('Nodes: 40')).toBeInTheDocument();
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
    await user.click(await screen.findByRole('button', { name: /^rebuild$/i }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /cancel/i }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls).toBe(0);
  });

  it('hides Rebuild without ontologies:write', async () => {
    mockCanWrite = false;
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'Test Ontology' })).toBeInTheDocument();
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

    renderPage();
    expect(await screen.findByTestId('node-9')).toBeInTheDocument();
    await user.click(screen.getByLabelText('Show Metrics'));
    expect(screen.queryByTestId('node-9')).not.toBeInTheDocument();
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

  it('reports verified queries a rebuild disabled', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('*/api/ontologies/:id/rebuild', () =>
        HttpResponse.json({
          data: {
            ...rebuilt,
            verifiedQueries: { checked: 3, disabled: [{ id: 'vq-2', question: 'Orders by channel', error: 'column gone' }] },
          },
        }),
      ),
    );
    renderPage();
    await user.click(await screen.findByRole('button', { name: /^rebuild$/i }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^rebuild$/i }));
    expect(await screen.findByText(/1 verified query no longer runs and was disabled/i)).toBeInTheDocument();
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
