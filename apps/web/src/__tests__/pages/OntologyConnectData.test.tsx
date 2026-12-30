/** "Connect data" on the page of an ontology (#1237): the model, the build, the way to the matches and the banner. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Link, Route, Routes, useLocation } from 'react-router-dom';

vi.mock('cytoscape', () => import('../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../helpers/cytoscapeMock').then((m) => m.dagreModule()));
const { permissions } = vi.hoisted(() => ({ permissions: new Set<string>() }));
vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: (p: string) => permissions.has(p), isAdmin: false }) }));

import OntologyDetailPage from '../../pages/OntologyDetailPage';
import { gapsPage } from '../helpers/dataGaps';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';

const business = {
  id: 'o-b', name: 'Supplier management', description: null, semanticModelId: null, semanticModel: null, sourceModelVersion: null, status: 'ready', nodeCount: 0, relationshipCount: 0,
  errorMessage: null, dataAgentEnabled: true, build: null, deletion: null, createdByUserId: 'u-1', createdAt: '2026-12-20T10:00:00Z', updatedAt: '2026-12-20T10:00:00Z',
};
const steps = (states: string[]) => ['load_graph', 'embed_graph', 'seed_concepts', 'project_concepts', 'embed_concepts'].map((key, i) => ({ key, state: states[i] ?? 'waiting', done: 0, total: 10, errorCode: states[i] === 'failed' ? 'internal' : null }));
const build = (status: string, states: string[]) => ({ kind: 'rebuild', status, percent: 20, stepIndex: 1, stepCount: 5, startedAt: '2026-12-20T10:00:00Z', finishedAt: status === 'running' ? null : '2026-12-20T10:01:00Z', report: null, steps: steps(states) });
const connected = { ...business, semanticModelId: 'm-1', semanticModel: { name: 'Procurement', status: 'ready' } };
const building = { ...connected, status: 'creating', build: build('running', ['running']) };
const failed = { ...connected, status: 'failed', build: build('failed', ['failed']) };
const ready = { ...connected, nodeCount: 35, build: build('completed', ['done', 'done', 'done', 'done', 'done']) };
const model = (id: string, name: string) => ({ id, name, status: 'ready', description: null, tableCount: 4, fieldCount: 31, createdAt: '2026-12-20T10:00:00Z', updatedAt: '2026-12-20T10:00:00Z', sources: [] });

let now: Record<string, unknown>;
let concepts: number;
let models: object[];
let sent: string[];
let refuse: { status: number; code: string } | null;

const data = (body: unknown, status = 200) => HttpResponse.json({ data: body }, { status });
beforeEach(() => {
  permissions.clear();
  for (const p of ['ontologies:read', 'ontologies:write', 'semantic_models:read']) permissions.add(p);
  now = business;
  concepts = 6;
  models = [model('m-1', 'Procurement'), model('m-2', 'Finance')];
  sent = [];
  refuse = null;
  // "How it fits together" has its own "Connect data" (#1509): these tests are about the header's.
  for (const user of ['test-user-id', 'admin-user-id', 'anonymous']) localStorage.setItem(`knecta.dataFlow.${user}`, 'closed');
  server.use(
    http.get('*/api/ontologies/o-b', () => data(now)),
    http.get('*/api/ontologies/o-b/business/summary', () => data({ concepts, valueTypes: 0, attributes: 0, links: 0, domains: [], domainLinks: [], status: { mapped: 0, partial: 0, conflicting: 0, none: concepts }, notConnected: 0, calculated: 0 })),
    http.get('*/api/ontologies/o-b/*', () => HttpResponse.json({ code: 'NOT_FOUND', message: 'No' }, { status: 404 })),
    http.put('*/api/ontologies/o-b/semantic-model', async ({ request }) => {
      sent.push(((await request.json()) as { semanticModelId: string }).semanticModelId);
      if (refuse) return HttpResponse.json({ code: refuse.code, message: 'Refused' }, { status: refuse.status });
      now = building;
      return data(building, 202);
    }),
    http.post('*/api/ontologies/o-b/build/retry', () => {
      sent.push('retry');
      now = building;
      return data(building, 202);
    }),
    http.get('*/api/semantic-models', () => data({ items: models, total: models.length, page: 1, pageSize: 100, totalPages: 1 })),
    http.get('*/api/semantic-models/:id/elements/summary', ({ params }) => data({ total: 5, needs_review: params.id === 'm-1' ? 0 : 2 })),
  );
});

/** What the browser would give back after a reload. */
const Kept = () => <output data-testid="kept">{JSON.stringify(useLocation().state)}</output>;
const app = (state?: unknown, route = '/ontologies/o-b') =>
  render(
    <Routes>
      <Route path="/" element={<Link to="/ontologies/o-b" state={state}>Go</Link>} />
      <Route path="/ontologies/:id" element={<><OntologyDetailPage /><Kept /></>} />
      <Route path="/ontologies/:id/connect" element={<p>The matches</p>} />
    </Routes>,
    { wrapperOptions: { route: state === undefined ? route : '/' } },
  );
const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: 'Connect data' }));
  return screen.findByRole('dialog', { name: 'Connect data' });
};

describe('Connect data', () => {
  it('opens from a link that asks for it, as the one a concept without data has (#1509)', async () => {
    app(undefined, '/ontologies/o-b?connect=data');
    expect(await screen.findByRole('dialog', { name: 'Connect data' })).toBeInTheDocument();
  });

  it('chooses no model beforehand, says what happens and marks only a model that is reviewed whole', async () => {
    const user = userEvent.setup();
    app();
    await screen.findByText('Concepts: 6');
    const dialog = await openDialog(user);
    const first = await within(dialog).findByRole('radio', { name: /Procurement.*4 tables · 31 fields/ });
    expect(first).not.toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Find matches' })).toBeDisabled();
    expect(await within(dialog).findAllByText('Reviewed')).toHaveLength(1);
    expect(within(dialog).getByText('Your 6 concepts, their definitions and relationships stay as they are.')).toBeInTheDocument();
    // A limit, not one more reassurance: it stands apart from the ticks.
    const warning = within(dialog).getByRole('note');
    expect(warning).toHaveTextContent('This choice is for goodThe semantic model cannot be changed later, or deleted while this ontology exists.');
    expect(within(warning).getByTestId('WarningAmberIcon')).toBeInTheDocument();
    expect(within(dialog).getByRole('list')).not.toHaveTextContent(/cannot be changed/);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(sent).toEqual([]);
  });

  it('follows the build and leads to the matches, also after a failure and a retry', async () => {
    const user = userEvent.setup();
    app();
    await screen.findByText('Concepts: 6');
    const dialog = await openDialog(user);
    await user.click(await within(dialog).findByRole('radio', { name: /Procurement/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Find matches' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    now = failed;
    // The model stays connected: only the build is tried again.
    const again = await screen.findByRole('button', { name: 'Try again' }, { timeout: 8000 });
    expect(screen.queryByRole('button', { name: 'Connect data' })).not.toBeInTheDocument();
    await user.click(again);
    await waitFor(() => expect(sent).toEqual(['m-1', 'retry']));
    now = ready;
    expect(await screen.findByText('The matches', undefined, { timeout: 8000 })).toBeInTheDocument();
  }, 25_000);

  it('stays on the page after a build that lost a part, and leads to the matches when that is done', async () => {
    const user = userEvent.setup();
    app();
    await screen.findByText('Concepts: 6');
    const dialog = await openDialog(user);
    await user.click(await within(dialog).findByRole('radio', { name: /Procurement/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Find matches' }));
    await waitFor(() => expect(sent).toEqual(['m-1']));
    now = { ...ready, build: build('partial', ['done', 'failed', 'done', 'done', 'done']) };
    const again = await screen.findByRole('button', { name: 'Retry from step 2' }, { timeout: 8000 });
    expect(screen.getByText(/^Ready, but/)).toBeInTheDocument();
    expect(screen.queryByText('The matches')).not.toBeInTheDocument();
    await user.click(again);
    await waitFor(() => expect(sent).toEqual(['m-1', 'retry']));
    now = ready;
    expect(await screen.findByText('The matches', undefined, { timeout: 8000 })).toBeInTheDocument();
  }, 25_000);

  it('lists every semantic model, also with more than one page of them', async () => {
    models = Array.from({ length: 130 }, (_, i) => model(`m-${i + 1}`, `Model ${i + 1}`));
    server.use(
      http.get('*/api/semantic-models', ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get('page') ?? 1);
        return data({ items: models.slice((page - 1) * 100, page * 100), total: 130, page, pageSize: 100, totalPages: 2 });
      }),
    );
    const user = userEvent.setup();
    app();
    await screen.findByText('Concepts: 6');
    const dialog = await openDialog(user);
    await user.type(await within(dialog).findByRole('textbox', { name: 'Find a semantic model' }), 'Model 130');
    expect(within(dialog).getByRole('radio', { name: /Model 130/ })).toBeInTheDocument();
  }, 20_000);

  it('says that concepts are drafted when there are none, and stays on the page', async () => {
    concepts = 0;
    models = [model('m-1', 'Procurement')];
    const user = userEvent.setup();
    app();
    await screen.findByText('Concepts: 0');
    const dialog = await openDialog(user);
    // The only model is chosen already.
    expect(await within(dialog).findByRole('radio', { name: /Procurement/ })).toBeChecked();
    expect(within(dialog).getByText(/Knecta drafts them from the semantic model/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Connect data' }));
    await waitFor(() => expect(sent).toEqual(['m-1']));
    now = ready;
    expect(await screen.findByRole('link', { name: 'Procurement' }, { timeout: 8000 })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('link', { name: 'Connect data' })).toHaveAttribute('href', '/ontologies/o-b/connect'), { timeout: 8000 });
    expect(screen.queryByText('The matches')).not.toBeInTheDocument();
  }, 20_000);

  it('shows the latest state when someone else connected a model', async () => {
    const user = userEvent.setup();
    app();
    const dialog = await openDialog(user);
    await user.click(await within(dialog).findByRole('radio', { name: /Finance/ }));
    refuse = { status: 409, code: 'ONTOLOGY_HAS_SEMANTIC_MODEL' };
    now = ready;
    await user.click(within(dialog).getByRole('button', { name: 'Find matches' }));
    expect(await screen.findByText('Someone else already connected a semantic model to this ontology.')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Procurement' })).toBeInTheDocument();
  });

  it('keeps the dialog open for another error', async () => {
    const user = userEvent.setup();
    app();
    const dialog = await openDialog(user);
    await user.click(await within(dialog).findByRole('radio', { name: /Finance/ }));
    refuse = { status: 409, code: 'SEMANTIC_MODEL_DELETING' };
    await user.click(within(dialog).getByRole('button', { name: 'Find matches' }));
    expect(await within(dialog).findByText('This semantic model is being deleted. Choose another one.')).toBeInTheDocument();
  });

  it('leads to the semantic models when none is ready', async () => {
    models = [];
    const dialog = await (async () => {
      app();
      return openDialog(userEvent.setup());
    })();
    expect(await within(dialog).findByText('No semantic model is ready yet')).toBeInTheDocument();
  });

  it.each(['ontologies:write', 'semantic_models:read'])('is not offered without %s', async (permission) => {
    permissions.delete(permission);
    app();
    await screen.findByText('Business only');
    expect(screen.queryByRole('button', { name: 'Connect data' })).not.toBeInTheDocument();
  });

  it('keeps the actions in the header, with the Excel workbook first in Export', async () => {
    permissions.add('ontologies:delete');
    now = ready;
    const user = userEvent.setup();
    app();
    const connect = await screen.findByRole('link', { name: 'Connect data' });
    const header = connect.closest('header') as HTMLElement;
    await user.click(within(header).getByRole('button', { name: 'Export' }));
    const items = within(await screen.findByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent);
    expect(items).toEqual(['Excel workbookEdit it in Excel, then import it again', 'Export to RDF']);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

    // Import asks which file first; YAML or JSON is today's dialog
    await user.click(within(header).getByRole('button', { name: 'More' }));
    const more = await screen.findByRole('menu');
    expect(within(more).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Import business model', 'Rebuild', 'Delete']);
    await user.click(within(more).getByRole('menuitem', { name: 'Import business model' }));
    const first = await screen.findByRole('dialog');
    expect(within(first).getByRole('button', { name: 'Excel workbook' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(first).getByRole('button', { name: 'YAML or JSON' }));
    expect(await screen.findByRole('dialog', { name: 'Import business model' })).toBeInTheDocument();
  });

  it.each([true, false])('leads from the notice about concepts without a mapping to the matches: may read semantic models %s', async (may) => {
    if (!may) permissions.delete('semantic_models:read');
    now = ready;
    server.use(
      http.get('*/api/ontologies/o-b/business', () => data({ ontologyId: 'o-b', exists: true, name: 'Supplier management', description: null, specVersion: '0.3.0.dev0', version: 1, counts: { concepts, entityTypes: concepts, valueTypes: 0, relationships: 0, mappings: 0 }, updatedAt: null })),
      http.get('*/api/ontologies/o-b/business/concepts', () => data({ items: [], total: 0, page: 1, pageSize: 50, totalPages: 0, layerVersion: 1 })),
    );
    app(undefined, '/ontologies/o-b?entry=browse');
    const notice = await screen.findByTestId('unmapped-concepts-notice');
    expect(within(notice).getByRole('button', { name: 'Map from the semantic model' })).toBeEnabled();
    const link = within(notice).queryByRole('link', { name: 'Choose the data' });
    if (may) expect(link).toHaveAttribute('href', '/ontologies/o-b/connect');
    else expect(link).not.toBeInTheDocument();
  });

  it('says once what was connected, with the version in the history', async () => {
    now = ready;
    const user = userEvent.setup();
    app({ connectedData: { version: 12, concepts: 4, attributes: 12, relationships: 3, attributesWithout: 0, relationshipsWithout: 0, without: ['Invoice', 'Risk assessment'], withoutTotal: 2 } });
    await user.click(screen.getByRole('link', { name: 'Go' }));
    const banner = (await screen.findByText('19 items now have data: 4 concepts, 12 attributes and 3 relationships')).closest('[role="region"]') as HTMLElement;
    // It takes the focus, which reads it: a live region would say it twice
    expect(banner).toHaveAccessibleName('19 items now have data: 4 concepts, 12 attributes and 3 relationships');
    expect(banner.closest('[role="status"]')).toBeNull();
    expect(banner).toHaveTextContent('Still without data: Invoice and Risk assessment.');
    // The button that connected them is on another page
    expect(banner).toHaveFocus();
    expect(within(banner).getByRole('link', { name: 'See the change in the history' }).getAttribute('href')).toMatch(/\/ontologies\/o-b\/.*12/);
    await user.click(within(banner).getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(/19 items now have data/)).not.toBeInTheDocument();
    expect(screen.getByTestId('kept')).toHaveTextContent('null');
  });

  it('does not say it on the page of another ontology', async () => {
    now = ready;
    server.use(http.get('*/api/ontologies/o-c', () => data({ ...ready, id: 'o-c', name: 'Vehicle fleet' })));
    const user = userEvent.setup();
    render(
      <Routes>
        <Route path="/" element={<Link to="/ontologies/o-b" state={{ connectedData: { version: 12, concepts: 1, attributes: 0, relationships: 0, attributesWithout: 0, relationshipsWithout: 0, without: [], withoutTotal: 0 } }}>Go</Link>} />
        <Route path="/ontologies/:id" element={<><Link to="/ontologies/o-c">Another</Link><OntologyDetailPage /></>} />
      </Routes>,
      { wrapperOptions: { route: '/' } },
    );
    await user.click(screen.getByRole('link', { name: 'Go' }));
    expect(await screen.findByText(/1 item now has data/)).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Another' }));
    expect(await screen.findByRole('heading', { name: /Vehicle fleet/ })).toBeInTheDocument();
    expect(screen.queryByText(/1 item now has data/)).not.toBeInTheDocument();
  });

  describe('beside the data gaps (#1237)', () => {
    const gaps = () => {
      server.use(http.get('*/api/ontologies/o-b/data-gaps', () => data(gapsPage())));
      app(undefined, '/ontologies/o-b?section=gaps');
    };
    const panel = async () => {
      await screen.findByText('Supplier · Risk level');
      return within(screen.getByRole('region', { name: 'What your business needs and the data does not have' }));
    };

    it('opens the choice of a semantic model when none is connected', async () => {
      const user = userEvent.setup();
      gaps();
      await user.click(await (await panel()).findByRole('button', { name: 'Connect data' }));
      expect(await screen.findByRole('dialog', { name: 'Connect data' })).toBeInTheDocument();
    });

    it('chooses a model with the keyboard alone, and Escape goes back to the button', async () => {
      const user = userEvent.setup();
      gaps();
      const opener = await (await panel()).findByRole('button', { name: 'Connect data' });
      act(() => opener.focus());
      await user.keyboard('{Enter}');
      const dialog = await screen.findByRole('dialog', { name: 'Connect data' });
      await within(dialog).findByRole('radio', { name: /Procurement/ });
      await user.keyboard('{Escape}');
      await waitFor(() => expect(opener).toHaveFocus());

      await user.keyboard('{Enter}');
      const radio = await within(await screen.findByRole('dialog', { name: 'Connect data' })).findByRole('radio', { name: /Procurement/ });
      await user.tab();
      await user.tab();
      expect(radio).toHaveFocus();
      await user.keyboard(' ');
      expect(radio).toBeChecked();
      await user.tab();
      await user.tab();
      expect(screen.getByRole('button', { name: 'Find matches' })).toHaveFocus();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(sent).toEqual(['m-1']));
      // The build, which comes next
      await waitFor(() => expect(document.activeElement).toHaveTextContent(/build/i));
      expect(document.body).not.toHaveFocus();
    });

    it('leads to the matches of an ontology with a model', async () => {
      now = ready;
      gaps();
      expect(await (await panel()).findByRole('link', { name: 'Connect data' })).toHaveAttribute('href', '/ontologies/o-b/connect');
    });

    it.each<[string, () => void]>([
      ['every concept has data and only attributes are left', () => { now = ready; concepts = 0; }],
      ['the person may not change the ontology', () => permissions.delete('ontologies:write')],
      ['the person may not read semantic models', () => permissions.delete('semantic_models:read')],
      ['the ontology is not ready', () => { now = failed; }],
    ])('is not offered when %s', async (_why, given) => {
      given();
      gaps();
      const shown = await panel();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Download list' })).toBeEnabled());
      // Time for the counts of the business model to arrive
      await new Promise((r) => setTimeout(r, 100));
      expect(shown.queryByRole('button', { name: 'Connect data' })).not.toBeInTheDocument();
      expect(shown.queryByRole('link', { name: 'Connect data' })).not.toBeInTheDocument();
    });
  });
});
