/**
 * What each level sees on the lists and pages of connections, semantic models
 * and ontologies (#1383): role permission and level both count.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';

vi.mock('cytoscape', () => import('../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../helpers/cytoscapeMock').then((m) => m.dagreModule()));

import ConnectionsPage from '../../pages/ConnectionsPage';
import OntologiesPage from '../../pages/OntologiesPage';
import OntologyDetailPage from '../../pages/OntologyDetailPage';
import SemanticModelDetailPage from '../../pages/SemanticModelDetailPage';
import SemanticModelsPage from '../../pages/SemanticModelsPage';
import type { AccessLevel, ItemAccess } from '../../types';
import { server } from '../mocks/server';
import { mockUser, render } from '../utils/test-utils';

const READ = ['connections:read', 'semantic_models:read', 'ontologies:read', 'data_agent:read'];
const ALL = [
  ...READ, 'connections:write', 'connections:test', 'connections:delete', 'semantic_models:write', 'semantic_models:delete', 'semantic_models:generate', 'ontologies:write', 'ontologies:delete',
];
const TIMES = { createdByUserId: 'x', createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-20T10:00:00Z' };
const ANDRES = { id: 'andres', displayName: 'Andrés Vega' };
const MARIA = { id: 'maria', displayName: 'María López' };
const accessOf = (level: AccessLevel): ItemAccess => ({ level, owner: level === 'owner' ? MARIA : ANDRES, ...(level === 'owner' ? { shared: 'some' as const } : {}) });

const connection = (level: AccessLevel) => ({
  id: 'c-1', name: 'Finance warehouse', description: null, dbType: 'postgresql', databaseName: 'finance', capabilities: { discovery: true }, access: accessOf(level),
  ...(level === 'owner' ? { host: 'db.example.com', port: 5432, username: 'reader', hasCredential: true, useSsl: true, options: null, lastTestedAt: null, lastTestResult: true, lastTestMessage: null } : {}),
  ...TIMES,
});
const model = (level: AccessLevel, access: object = {}) => ({
  id: 'm-1', name: 'Finance model', description: null, connectionId: 'c-1', databaseName: 'finance', status: 'ready', modelVersion: 3, tableCount: 1, fieldCount: 1, relationshipCount: 0, metricCount: 0,
  model: { version: '0.1.1', semantic_model: [{ name: 'finance', datasets: [{ name: 'orders', source: 'finance.public.orders' }] }] },
  connection: { name: 'Finance warehouse', dbType: 'postgresql' }, sources: [{ key: 'finance', connectionId: 'c-1', connectionName: 'Finance warehouse', dbType: 'postgresql', databaseName: 'finance' }],
  specVersion: '0.1.1', specValid: true, hasGenerationContext: false, access: { ...accessOf(level), canReadWarehouse: true, ...access }, ...TIMES,
});
const ontology = (level: AccessLevel) => ({
  id: 'o-1', name: 'Finance', description: null, semanticModelId: 'm-1', semanticModel: { name: 'Finance model', status: 'ready' }, sourceModelVersion: 3, status: 'ready',
  nodeCount: 5, relationshipCount: 4, errorMessage: null, dataAgentEnabled: true, build: null, deletion: null, access: accessOf(level), ...TIMES,
});

const data = (body: unknown) => HttpResponse.json({ data: body });
const page = (item: object) => ({ items: [item], total: 1, page: 1, pageSize: 20, totalPages: 1, canCreate: false });
function open(route: string, level: AccessLevel, permissions = ALL, modelAccess: object = {}) {
  server.use(
    http.get('*/api/connections', () => data(page(connection(level)))),
    http.get('*/api/semantic-models', () => data(page(model(level)))),
    http.get('*/api/semantic-models/m-1', () => data(model(level, modelAccess))),
    http.get('*/api/ontologies', () => data(page(ontology(level)))),
    http.get('*/api/ontologies/o-1', () => data(ontology(level))),
  );
  render(
    <Routes>
      <Route path="/connections" element={<ConnectionsPage />} />
      <Route path="/semantic-models" element={<SemanticModelsPage />} />
      <Route path="/semantic-models/:id" element={<SemanticModelDetailPage />} />
      <Route path="/ontologies" element={<OntologiesPage />} />
      <Route path="/ontologies/:id" element={<OntologyDetailPage />} />
    </Routes>,
    { wrapperOptions: { route, user: { ...mockUser, id: 'maria', displayName: 'María López', permissions } } },
  );
}
const row = async (name: string) => (await screen.findByText(name)).closest('tr') as HTMLElement;
const buttons = (el: HTMLElement) => within(el).queryAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent ?? '');
/** Every action of a page's header, those in "More" too. */
async function headerActions(title: string) {
  const header = (await screen.findByRole('heading', { level: 1, name: title })).closest('header') as HTMLElement;
  const names = buttons(header);
  if (!names.includes('More')) return names;
  fireEvent.click(within(header).getByRole('button', { name: 'More' }));
  const items = within(await screen.findByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent ?? '');
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  return [...names, ...items];
}
const CHANGES = /share|edit|test|delete|import|rebuild|validate|regenerate/i;

beforeEach(() => vi.clearAllMocks());

describe('lists', () => {
  // jsdom has no layout: the width itself is measured in tests/e2e/specs/ontology-start.spec.ts
  it.each(['/connections', '/semantic-models', '/ontologies'])('%s: the filters wrap, so that a small window does not scroll sideways', async (route) => {
    open(route, 'owner');
    const filters = (await screen.findByRole('combobox', { name: 'Owner' })).closest('.MuiStack-root') as HTMLElement;
    expect(within(filters).getByLabelText('Search')).toBeInTheDocument();
    expect(filters).toHaveStyle({ flexWrap: 'wrap' });
  });

  it.each([
    ['/connections', 'Finance warehouse', /^(share|edit|test|delete)/i, 4],
    ['/semantic-models', 'Finance model', /^(share|delete)/i, 2],
    ['/ontologies', 'Finance', /^(share|delete)/i, 2],
  ])('%s: the owner sees "You" and the actions; "Can use" sees the owner and none', async (route, name, actions, count) => {
    open(route, 'owner');
    const own = await row(name);
    expect(within(own).getByText('You')).toBeInTheDocument();
    expect(within(own).getByText('Shared')).toBeInTheDocument();
    expect(buttons(own).filter((b) => actions.test(b))).toHaveLength(count);
  });

  it.each([
    ['/connections', 'Finance warehouse'],
    ['/semantic-models', 'Finance model'],
    ['/ontologies', 'Finance'],
  ])('%s: "Can use" sees the owner and no action that changes', async (route, name) => {
    open(route, 'use');
    const other = await row(name);
    expect(within(other).getByText('Andrés Vega')).toBeInTheDocument();
    expect(within(other).getByText('Can use')).toBeInTheDocument();
    expect(buttons(other).filter((b) => CHANGES.test(b))).toEqual([]);
  });

  it('a connection of others shows its database but no host, and is "Not tested"', async () => {
    open('/connections', 'use');
    const other = await row('Finance warehouse');
    expect(within(other).getByText(/finance$/)).toBeInTheDocument();
    expect(other).not.toHaveTextContent('undefined');
    expect(within(other).getByText('Not tested')).toBeInTheDocument();
    // The list said that this person cannot create one
    expect(screen.queryByRole('link', { name: /new connection/i })).not.toBeInTheDocument();
  });

  it('an owner whose role only reads sees no action either', async () => {
    open('/ontologies', 'owner', READ);
    expect(buttons(await row('Finance')).filter((b) => CHANGES.test(b))).toEqual([]);
  });
});

describe('the page of an ontology', () => {
  it.each([
    ['owner', ['Share', 'Rebuild', 'Import business model', 'Delete']],
    ['edit', ['Rebuild', 'Import business model']],
    ['use', []],
  ] as const)('%s', async (level, expected) => {
    open('/ontologies/o-1', level);
    const actions = await headerActions('Finance');
    expect(actions.filter((a) => CHANGES.test(a)).sort()).toEqual([...expected].sort());
    expect(actions).toContain('Export');
  });
});

describe('the page of a semantic model', () => {
  it.each([
    ['owner', ['Share', 'Validate', 'Import', 'Delete']],
    ['edit', ['Validate', 'Import']],
    ['use', []],
  ] as const)('%s', async (level, expected) => {
    open('/semantic-models/m-1', level);
    const actions = (await headerActions('Finance model')).filter((a) => CHANGES.test(a));
    expect(actions).toHaveLength(expected.length);
    for (const name of expected) expect(actions.some((a) => a.startsWith(name))).toBe(true);
  });

  it('without the connection: names what is missing and whose it is, and turns off what asks it', async () => {
    open('/semantic-models/m-1', 'edit', ALL, { canReadWarehouse: false, missingSources: [{ sourceKey: 'finance', connectionName: 'Finance warehouse', ownerName: 'Andrés Vega' }] });
    expect(await screen.findByText(/need access to the connection “Finance warehouse”/)).toHaveTextContent('Ask Andrés Vega to share it with you.');
    for (const button of screen.getAllByRole('button', { name: /schema changes/i })) expect(button).toBeDisabled();
  });
});
