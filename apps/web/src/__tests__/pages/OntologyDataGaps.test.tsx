/** The Data gaps tab on the ontology page (#1235): for a Viewer, with data and without. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes, useLocation } from 'react-router-dom';

vi.mock('cytoscape', () => import('../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../helpers/cytoscapeMock').then((m) => m.dagreModule()));
// A Viewer: may read ontologies and nothing else of them.
vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: (p: string) => p === 'ontologies:read', isAdmin: false }) }));

import OntologyDetailPage from '../../pages/OntologyDetailPage';
import { gapsPage } from '../helpers/dataGaps';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';

const base = {
  id: 'o-b', name: 'Supplier management', description: null, sourceModelVersion: null, status: 'ready', nodeCount: 0, relationshipCount: 0, errorMessage: null,
  dataAgentEnabled: true, build: null, deletion: null, createdByUserId: 'u-1', createdAt: '2026-12-20T10:00:00Z', updatedAt: '2026-12-20T10:00:00Z',
};
const KINDS = {
  'business-only': { ...base, semanticModelId: null, semanticModel: null },
  'with data': { ...base, semanticModelId: 'm-1', semanticModel: { id: 'm-1', name: 'Purchasing model', status: 'ready' }, sourceModelVersion: 1 },
};

const Address = () => <output data-testid="address">{useLocation().search}</output>;
const app = (route: string) =>
  render(
    <>
      <Routes>
        <Route path="/ontologies/:id" element={<OntologyDetailPage />} />
      </Routes>
      <Address />
    </>,
    { wrapperOptions: { route } },
  );

function serve(ontology: object) {
  server.use(
    http.get('*/api/ontologies/o-b/data-gaps', () => HttpResponse.json({ data: gapsPage() })),
    http.get('*/api/ontologies/o-b/business', () =>
      HttpResponse.json({ data: { ontologyId: 'o-b', exists: true, name: 'Supplier management', description: null, specVersion: '0.3.0.dev0', version: 1, counts: { concepts: 2, entityTypes: 2, valueTypes: 0, relationships: 1, mappings: 0 }, updatedAt: null } })),
    http.get('*/api/ontologies/o-b', () => HttpResponse.json({ data: ontology })),
    http.all('*/api/ontologies/o-b/*', () => HttpResponse.json({ code: 'NOT_FOUND', message: 'Not found' }, { status: 404 })),
  );
}

describe.each(Object.entries(KINDS))('the Data gaps tab of an ontology %s', (_name, ontology) => {
  beforeEach(() => serve(ontology));

  it('is there for a Viewer, between the glossary and the verified queries', async () => {
    const user = userEvent.setup();
    app('/ontologies/o-b');
    await user.click(await screen.findByRole('tab', { name: 'Data gaps' }));
    expect(await screen.findByRole('heading', { name: 'What your business needs and the data does not have' })).toBeInTheDocument();
    expect(await screen.findByText('Supplier · Risk level')).toBeInTheDocument();
    expect(screen.getByTestId('address')).toHaveTextContent('?section=gaps');
    const tabs = screen.getAllByRole('tab').map((t) => t.textContent);
    expect(tabs.slice(tabs.indexOf('Glossary'), tabs.indexOf('Glossary') + 3)).toEqual(['Glossary', 'Data gaps', 'Verified queries']);
  });

  it('opens the concept of a row at the tab that lists the item', async () => {
    const user = userEvent.setup();
    app('/ontologies/o-b?section=gaps');
    await user.click(await screen.findByText('Supplier · Risk level'));
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('?concept=Supplier&tab=attributes'));
    expect(screen.getByRole('tab', { name: 'Graph' })).toHaveAttribute('aria-selected', 'true');
  });
});

it('is reached from the notice of an ontology without data', async () => {
  const user = userEvent.setup();
  serve(KINDS['business-only']);
  app('/ontologies/o-b');
  await user.click(await screen.findByRole('link', { name: 'See data gaps' }));
  expect(await screen.findByText('Supplier · Risk level')).toBeInTheDocument();
});
