// The history of a business ontology (#1176): the tab, the panel of a version,
// and restoring a deleted concept.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OntologyDetailPage from '../../pages/OntologyDetailPage';
import { ConceptHistoryRedirect, OntologyComparePage, OntologyElementHistoryPage, OntologyVersionPage } from '../../pages/OntologyHistoryPages';
import { ConfirmProvider, setPreferredTimeZone } from '../../ui';
import { V112, conceptElement, conceptPreview, conceptState, deletion, mappingElement, relationshipElement } from '../helpers/businessHistory';
import { historyPage, historyVersion } from '../helpers/history';
import { historyTimeline, timelineEntry, versionDetail } from '../helpers/historyElements';
import { impact } from '../helpers/historyRestore';
import { server } from '../mocks/server';
import { mockUser, render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';

vi.mock('cytoscape', () => import('../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../helpers/cytoscapeMock').then((m) => m.dagreModule()));

const O = '/ontologies/o-1';
const H = `${O}/business/history`;
const TAB = `${O}?section=history`;
const READ = ['ontologies:read'];
const WRITE = [...READ, 'ontologies:write'];
const ONTOLOGY = { id: 'o-1', name: 'Sales', description: null, semanticModelId: 'm-1', semanticModel: { name: 'Sales model', status: 'ready' }, status: 'ready', nodeCount: 4, relationshipCount: 3, errorMessage: null, dataAgentEnabled: true, createdByUserId: 'u', createdAt: '2026-02-09T00:00:00Z', updatedAt: '2026-02-10T00:00:00Z' };
const LIST = [
  V112,
  historyVersion({ version: 111, action: 'mapping_edited', labels: [{ kind: 'mapping', key: 'Order', fields: ['content'] }], counts: { mapping: { added: 0, changed: 1, removed: 0, affected: 0 } } }),
  historyVersion({ version: 110, action: 'imported', labels: [{ kind: 'concept', key: 'Order', fields: ['description'] }], elementCount: 3, counts: { concept: { added: 0, changed: 3, removed: 0, affected: 0 } } }),
];

interface Sent {
  path: string;
  body: Record<string, unknown>;
  ifMatch: string | null;
}
let sent: Sent[];
let lists: number;
let where: string;
let restoreViewport: (() => void) | undefined;

const get = (path: string, data: unknown) => http.get(`*/api${path}`, () => HttpResponse.json({ data: data as object }));
function restores(preview: (references: boolean) => object, done: object = { version: 113, element: { lineageId: 'l-tier', kind: 'concept', key: 'LoyaltyTier' }, impact: impact({ check: null }) }) {
  server.use(
    http.post('*/api/*/restore', async ({ request }) => {
      const body = (await request.json()) as Sent['body'];
      sent.push({ path: new URL(request.url).pathname.replace(/^\/api/, ''), body, ifMatch: request.headers.get('If-Match') });
      return HttpResponse.json({ data: body.dryRun ? preview(body.includeReferences !== false) : done });
    }),
  );
}

function Where() {
  const { pathname, search } = useLocation();
  where = pathname + search;
  return null;
}
const show = (route: string, permissions = WRITE) =>
  render(
    <ConfirmProvider>
      <Where />
      <Routes>
        <Route path="/ontologies/:id" element={<OntologyDetailPage />} />
        <Route path="/ontologies/:id/history/compare" element={<OntologyComparePage />} />
        <Route path="/ontologies/:id/history/elements/:lineageId" element={<OntologyElementHistoryPage />} />
        <Route path="/ontologies/:id/history/:version" element={<OntologyVersionPage />} />
        <Route path="/ontologies/:id/concepts/:name/history" element={<ConceptHistoryRedirect />} />
      </Routes>
    </ConfirmProvider>,
    { wrapperOptions: { route, user: { ...mockUser, permissions } } },
  );
const panel = (version = 112) => screen.findByRole('dialog', { name: `Version ${version}` }, { timeout: 5000 });
const dialogOf = (name = 'Restore concept LoyaltyTier') => screen.findByRole('dialog', { name });

beforeEach(() => {
  sent = [];
  lists = 0;
  act(() => setPreferredTimeZone('America/Mexico_City'));
  restoreViewport = mockViewportWidth(1280);
  server.use(
    get(O, ONTOLOGY),
    http.get(`*/api${H}`, () => {
      lists += 1;
      return HttpResponse.json({ data: historyPage(LIST, { currentVersion: 112 }) });
    }),
    get(`${H}/authors`, { items: [V112.actor] }),
    get(`${H}/112`, deletion()),
    get(`${H}/elements/l-tier`, historyTimeline([timelineEntry({ version: 112, change: 'removed', key: 'LoyaltyTier', fields: [], after: null }), timelineEntry({ version: 90, change: 'added', key: 'LoyaltyTier', fields: [], after: conceptState('A level.') })], { lineageId: 'l-tier', kind: 'concept', key: 'LoyaltyTier', currentVersion: 112, exists: false })),
  );
});
afterEach(() => {
  restoreViewport?.();
  act(() => setPreferredTimeZone(null));
});

describe('the History tab', () => {
  it('lists the versions of the business ontology, and reads well without a file name', async () => {
    show(TAB);
    expect(await screen.findByText('v112', undefined, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/Deleted the concept/)).toHaveTextContent('Deleted the concept LoyaltyTier');
    expect(screen.getByText(/Imported a document/)).toHaveTextContent('Imported a document: 3 elements changed');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('stands before Doctor, and needs ontologies:read', async () => {
    show(`${O}?section=verified`);
    const names = (await screen.findAllByRole('tab')).map((t) => t.textContent);
    expect(names.indexOf('History')).toBe(names.indexOf('Doctor') - 1);
  });

  it('is not there without ontologies:read', async () => {
    show(TAB, []);
    expect((await screen.findAllByRole('tab')).map((t) => t.textContent)).not.toContain('History');
    expect(lists).toBe(0);
  });

  it('opens a version over the filtered list, and closes it back to the same list', async () => {
    const user = userEvent.setup();
    show(`${TAB}&who=u-andres`);
    const view = await screen.findByRole('link', { name: 'View version 112' }, { timeout: 5000 });
    await user.click(view);
    expect(where).toBe(`${TAB}&who=u-andres&version=112`);
    await user.click(within(await panel()).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(where).toBe(`${TAB}&who=u-andres`);
  });

  it('leaves none of its address behind on another tab', async () => {
    const user = userEvent.setup();
    show(`${TAB}&who=u-andres&change=edit&period=30&find=tier`);
    await screen.findByText('v112', undefined, { timeout: 5000 });
    await user.click(screen.getByRole('tab', { name: 'Verified queries' }));
    expect(where).toBe(`${O}?section=verified`);
  });
});

describe('the panel of a deleted concept', () => {
  it('shows its definition, mapping and relationships, and that it was deleted', async () => {
    show(`${TAB}&version=112&lineage=l-tier`);
    const p = await panel();
    expect(await within(p).findByRole('heading', { name: 'LoyaltyTier' })).toBeInTheDocument();
    expect(p).toHaveTextContent('Loyalty tier · Concept · deleted in version 112');
    expect(within(p).getAllByText('Deleted').length).toBeGreaterThan(0);
    expect(within(p).getByRole('region', { name: 'Definition' })).toHaveTextContent(/The level a customer reached in the loyalty programme\..*Reviewed/);
    expect(within(p).getByRole('region', { name: 'Mapping' })).toHaveTextContent('customers.loyalty_tier');
    expect(within(p).getByRole('region', { name: 'Relationship' })).toHaveTextContent('LoyaltyTier is held by Customer');
    expect(within(p).getByRole('link', { name: 'History of this concept' })).toHaveAttribute('href', `${O}/history/elements/l-tier`);
    expect(within(p).getByRole('link', { name: 'Open version 112' })).toHaveAttribute('href', `${O}/history/112?element=l-tier`);
    // Its parts come back with it
    expect(within(p).getAllByRole('button', { name: /^Restore/ }).map((b) => b.textContent)).toEqual(['Restore this concept from version 111', 'Restore the whole business ontology to version 111']);
  });

  it('restores nothing without ontologies:write', async () => {
    show(`${TAB}&version=112`, READ);
    const p = await panel();
    await within(p).findByRole('heading', { name: 'LoyaltyTier' });
    expect(within(p).queryByRole('button', { name: /Restore/ })).not.toBeInTheDocument();
    expect(p).not.toHaveTextContent(/Restoring brings back/);
    expect(within(p).getByRole('link', { name: 'History of this concept' })).toBeInTheDocument();
  });

  it('is a full-screen sheet on a phone', async () => {
    restoreViewport?.();
    restoreViewport = mockViewportWidth(390);
    show(`${TAB}&version=112`);
    const p = await panel();
    expect(await within(p).findByRole('button', { name: 'Restore this concept from version 111' })).toBeInTheDocument();
    expect(within(p).getByRole('button', { name: 'Close' })).toHaveStyle({ width: '44px', height: '44px' });
  });

  it('goes from one concept to the other when a version changed several', async () => {
    const user = userEvent.setup();
    server.use(get(`${H}/111`, versionDetail([conceptElement({ change: 'changed', fields: ['description'], after: conceptState('A level.') }), conceptElement({ lineageId: 'l-order', key: 'Order', change: 'added', before: null, after: conceptState('An order.') })], { version: 111, previousVersion: 110 })));
    show(`${TAB}&version=111`);
    const p = await panel(111);
    await user.click(await within(p).findByRole('combobox', { name: 'Changed in this version (2)' }));
    await user.click(screen.getByRole('option', { name: 'Order · added' }));
    expect(await within(p).findByRole('heading', { name: 'Order' })).toBeInTheDocument();
    expect(where).toBe(`${TAB}&version=111&lineage=l-order`);
  });

  it('names the concept when only a relationship of it changed, and restores that alone', async () => {
    const rel = relationshipElement({ change: 'changed', fields: ['content'], after: { fragment: { name: 'belongs_to', roles: [{ concept: 'Customer' }], verbalizes: ['{LoyaltyTier} belongs to {Customer}'] }, row: null } });
    server.use(get(`${H}/112`, deletion({}, [rel])));
    show(`${TAB}&version=112`);
    const p = await panel();
    expect(await within(p).findByRole('heading', { name: 'LoyaltyTier' })).toBeInTheDocument();
    expect(p).toHaveTextContent('Concept · a part of it changed in version 112');
    expect(within(p).getByRole('button', { name: 'Restore this relationship from version 111' })).toBeInTheDocument();
  });

  it('says so when the asked concept is not in the version', async () => {
    show(`${TAB}&version=112&lineage=l-gone`);
    expect(await within(await panel()).findByText(/not among those shown here/)).toBeInTheDocument();
  });

  it('shows why a version is not there', async () => {
    server.use(http.get(`*/api${H}/5`, () => HttpResponse.json({ code: 'HISTORY_VERSION_NOT_FOUND', message: 'Version 5 is not in the history' }, { status: 404 })));
    show(`${TAB}&version=5`);
    expect(await within(await panel(5)).findByText('This version is not in the history')).toBeInTheDocument();
    expect(within(await panel(5)).queryByRole('button', { name: /Restore/ })).not.toBeInTheDocument();
  });
});

describe('restoring a deleted concept', () => {
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    show(`${TAB}&who=u-andres&version=112`);
    await user.click(await within(await panel()).findByRole('button', { name: 'Restore this concept from version 111' }));
    return dialogOf();
  };
  const PATH = `${H}/111/elements/l-tier/restore`;

  it('previews with the relationships of other concepts, then restores what was previewed', async () => {
    const user = userEvent.setup();
    restores((references) => conceptPreview(references));
    const dialog = await open(user);
    expect(await within(dialog).findByLabelText(/relationships of other concepts/)).toBeChecked();
    expect(dialog).toHaveTextContent('Customer.has_tier');
    await user.click(within(dialog).getByRole('button', { name: 'Restore as version 113' }));

    const notice = await screen.findByRole('region', { name: 'Restored' });
    expect(notice).toHaveTextContent('Concept LoyaltyTier restored as version 113');
    expect(sent.map((s) => [s.path, s.body, s.ifMatch])).toEqual([
      [PATH, { dryRun: true, includeReferences: true }, '"112"'],
      [PATH, { dryRun: false, includeReferences: true }, '"112"'],
    ]);
    // Nothing on the data source and no graph depends on it
    expect(screen.queryByRole('button', { name: /Rebuild ontology|Validate/ })).not.toBeInTheDocument();
    // The panel closed over the same list, which was read again
    expect(where).toBe(`${TAB}&who=u-andres`);
    expect(lists).toBeGreaterThan(1);
  });

  it('previews again without them, keeps the reason, and sends the same choice', async () => {
    const user = userEvent.setup();
    restores((references) => conceptPreview(references));
    const dialog = await open(user);
    await user.type(await within(dialog).findByRole('textbox', { name: /Reason/ }), 'Still in use');
    await user.click(within(dialog).getByLabelText(/relationships of other concepts/));
    await waitFor(() => expect(sent).toHaveLength(2));
    await waitFor(() => expect(dialog).not.toHaveTextContent('Customer.has_tier'));
    expect(within(dialog).getByLabelText(/relationships of other concepts/)).not.toBeChecked();
    await user.click(await within(dialog).findByRole('button', { name: 'Restore as version 113' }));
    await screen.findByRole('region', { name: 'Restored' });
    expect(sent.map((s) => s.body)).toEqual([
      { dryRun: true, includeReferences: true },
      { dryRun: true, includeReferences: false },
      { dryRun: false, reason: 'Still in use', includeReferences: false },
    ]);
  });

  it('does not ask for a concept that is still there, nor for a mapping', async () => {
    const user = userEvent.setup();
    server.use(get(`${H}/112`, deletion({}, [mappingElement()])));
    restores(() => ({ ...conceptPreview(true), changes: [{ ...conceptPreview(true).changes[0], kind: 'mapping', lineageId: 'l-map' }] }));
    show(`${TAB}&version=112`);
    await user.click(await within(await panel()).findByRole('button', { name: 'Restore this mapping from version 111' }));
    const dialog = await dialogOf('Restore mapping LoyaltyTier');
    await within(dialog).findByRole('button', { name: 'Restore as version 113' });
    expect(within(dialog).queryByLabelText(/relationships of other concepts/)).not.toBeInTheDocument();
    expect(sent[0].body).toEqual({ dryRun: true });
  });
});

describe('the pages of a business ontology', () => {
  it('goes from a concept name to its history, also of a deleted concept', async () => {
    server.use(get(`${O}/business/concepts/LoyaltyTier/history`, historyTimeline([], { lineageId: 'l-tier' })));
    show(`${O}/concepts/LoyaltyTier/history`);
    await waitFor(() => expect(where).toBe(`${O}/history/elements/l-tier`));
    expect(await screen.findByRole('heading', { level: 1, name: /LoyaltyTier/ })).toBeInTheDocument();
  });

  it('shows a version in full, with the way back to the tab', async () => {
    show(`${O}/history/112`);
    expect(await screen.findByRole('heading', { level: 1, name: /112/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← History' })).toHaveAttribute('href', TAB);
  });
});
