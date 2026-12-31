/** "Import a complete package" (#1514): read, choose connections, check, import, stopped, done. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { render } from '../utils/test-utils';
import { server } from '../mocks/server';
import { runningTitle, stepLine } from '../../components/shell/workInProgressText';
import { CreateOntologyDialog } from '../../components/ontologies/CreateOntologyDialog';
import { matchingConnection } from '../../components/ontologies/package/PackageChoices';
import { packageCodeText } from '../../components/ontologies/package/packageText';
import type { OntologyPackage } from '../../services/ontologyPackages';
import OntologyPackagePage from '../../pages/OntologyPackagePage';

const permissions = new Set<string>();
vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: (p: string) => permissions.has(p), isAdmin: false }) }));

const data = (body: unknown, status = 200) => HttpResponse.json({ data: body }, { status });

const connection = (id: string, name: string, dbType = 'postgresql') => ({
  id, name, dbType, databaseName: 'purchasing', description: null, capabilities: { discovery: true }, access: { level: 'use', owner: null },
});

const progress = (phase: string, over: Record<string, unknown> = {}, steps: [string, string][] = []) => ({
  kind: `ontology_package_${phase}`, status: 'completed', percent: 100, stepIndex: 1, stepCount: steps.length || 1,
  steps: steps.map(([key, state]) => ({ key, state, done: null, total: null, errorCode: null })),
  startedAt: '2026-12-30T10:00:00Z', finishedAt: '2026-12-30T10:01:48Z', updatedAt: '2026-12-30T10:01:48Z', startedBy: null, errorCode: null, canCancel: false, canRetry: false,
  ...over,
});

const manifest = {
  exportedAt: '2026-12-30T18:20:00Z',
  ontology: { name: 'Supplier management', layerVersion: 2, concepts: 4 },
  semanticModel: {
    name: 'Procurement', tables: 7,
    sources: [{ key: 'purchasing', connectionName: 'Purchasing warehouse', dbType: 'postgresql', databaseName: 'purchasing', tables: 7 }],
  },
  notIncluded: [],
};

const sourceMap = { purchasing: { connectionId: 'c1', database: 'purchasing' } };
const checkResult = (over: Record<string, unknown> = {}) => ({
  passed: true,
  checkedAt: '2026-12-30T10:00:00Z',
  sources: [{ sourceKey: 'purchasing', connectionId: 'c1', connectionName: 'Purchasing warehouse', status: 'checked', code: null, tables: 7, found: 6, missing: [{ dataset: 'audits', source: 'public.audits' }], unchecked: [] }],
  problems: [], warnings: [], links: { total: 4, fit: 4, notFitting: [] },
  ...over,
});

const pkg = (over: Partial<OntologyPackage> = {}): OntologyPackage => ({
  packageId: 'p1', fileName: 'supplier-management.knecta.zip', hasFile: true, phase: 'read', status: 'completed', errorCode: null,
  progress: progress('read') as never, manifest, problems: [],
  sourceNames: [{ name: 'purchasing', databases: ['purchasing'], tables: 7, connectionName: 'Purchasing warehouse', dbType: 'postgresql' }],
  links: { total: 4, fit: 4, notFitting: [] }, choices: null, check: null, linksLeftOut: [], semanticModelId: null, ontologyId: null, canContinue: false,
  createdAt: '2026-12-30T10:00:00Z', updatedAt: '2026-12-30T10:00:00Z',
  ...over,
});

const checked = (over: Partial<OntologyPackage> = {}) =>
  pkg({ phase: 'check', progress: progress('check') as never, choices: { ontologyName: 'Supplier management', modelName: 'Procurement', sourceMap }, check: checkResult() as never, ...over });

function serve(first: OntologyPackage, after: Partial<Record<'check' | 'import' | 'continue' | 'cancel', OntologyPackage>> = {}) {
  const sent: { check: unknown[]; calls: string[] } = { check: [], calls: [] };
  let current = first;
  server.use(
    http.get('*/api/ontologies/packages/p1', () => data(current)),
    http.get('*/api/catalog/connections', () => data([connection('c1', 'Purchasing warehouse'), connection('c2', 'Purchasing warehouse', 'snowflake'), connection('c3', 'Finance reporting')])),
    http.get('*/api/catalog/connections/:id/tree', () => data({ items: [{ name: 'purchasing', default: true }], total: 1, page: 1, pageSize: 100, totalPages: 1, listing: { status: 'complete' } })),
    ...(['check', 'import', 'continue', 'cancel'] as const).map((action) =>
      http.post(`*/api/ontologies/packages/p1/${action}`, async ({ request }) => {
        sent.calls.push(action);
        if (action === 'check') sent.check.push(await request.json());
        current = after[action] ?? current;
        return data(current, 202);
      }),
    ),
    http.delete('*/api/ontologies/packages/p1', () => {
      sent.calls.push('delete');
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return sent;
}

const open = () =>
  render(
    <Routes>
      <Route path="/ontologies/import/:packageId" element={<OntologyPackagePage />} />
      <Route path="/ontologies" element={<p>Ontology list</p>} />
      <Route path="/" element={<p>Home page</p>} />
    </Routes>,
    { wrapperOptions: { route: '/ontologies/import/p1' } },
  );

beforeEach(() => {
  window.localStorage.clear();
  permissions.clear();
  for (const p of ['ontologies:read', 'ontologies:write', 'semantic_models:write', 'connections:read', 'data_agent:write']) permissions.add(p);
});

describe('package import page', () => {
  it('preselects the connection with the same name and type, checks, then offers the import', async () => {
    const user = userEvent.setup();
    const sent = serve(pkg(), { check: checked() });
    open();

    expect(await screen.findByText('Which connections hold this data here?')).toBeInTheDocument();
    expect(await screen.findByText('Preselected: it has the same name and type.')).toBeInTheDocument();
    expect(screen.getByText('7 tables in the file · PostgreSQL')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Import package' })).not.toBeInTheDocument();

    const button = screen.getByRole('button', { name: 'Check the package' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);

    await waitFor(() => expect(sent.check).toEqual([{ ontologyName: 'Supplier management', modelName: 'Procurement', sourceMap }]));
    expect(await screen.findByText('7 tables in the file, 6 found · PostgreSQL')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Tables not found' })).toHaveTextContent('public.audits in Purchasing warehouse');
    expect(screen.getByRole('button', { name: 'Import package' })).toBeEnabled();
  });

  it('asks for a new check when a name is changed after the check', async () => {
    const user = userEvent.setup();
    serve(checked());
    open();
    expect(await screen.findByRole('button', { name: 'Import package' })).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Ontology name' }), ' 2');

    expect(screen.queryByRole('button', { name: 'Import package' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check the package' })).toBeEnabled();
  });

  it('does not offer the import when a source could not be checked', async () => {
    serve(
      checked({
        check: checkResult({
          passed: false,
          sources: [{ sourceKey: 'purchasing', connectionId: 'c1', connectionName: 'Purchasing warehouse', status: 'could_not_be_checked', code: 'listing_failed', tables: 7, found: 0, missing: [], unchecked: [] }],
        }) as never,
      }),
    );
    open();
    expect(await screen.findByText('Purchasing warehouse was not checked.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Import package' })).not.toBeInTheDocument();
  });

  it('shows the running check with its steps, after a reload too', async () => {
    serve(checked({ status: 'running', check: null, progress: progress('check', { status: 'running', percent: 38, finishedAt: null, canCancel: true }, [['look_up_tables', 'running'], ['check_model', 'waiting'], ['check_links', 'waiting']]) as never }));
    open();
    const card = await screen.findByRole('region', { name: 'Package import' });
    expect(within(card).getByRole('heading', { name: 'Checking the package on your connections' })).toBeInTheDocument();
    expect(within(card).getByText('Look up the tables')).toBeInTheDocument();
    expect(within(card).getByText('Check the semantic model')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Stop' })).toBeEnabled();
    expect(card).toHaveTextContent('Nothing is created yet.');
  });

  it('stops an import after the step, once confirmed', async () => {
    const user = userEvent.setup();
    const running = checked({ phase: 'import', status: 'running', progress: progress('import', { status: 'running', percent: 58, finishedAt: null, canCancel: true, stepIndex: 2 }, [['create_model', 'done'], ['create_ontology', 'running']]) as never });
    const sent = serve(running);
    open();
    expect(await screen.findByRole('heading', { name: 'Importing Supplier management' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stop after this step' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(sent.calls).toContain('cancel'));
  });

  it('offers to continue a stopped import and to open what was made', async () => {
    const user = userEvent.setup();
    const stopped = checked({
      phase: 'import', status: 'stopped', errorCode: 'PACKAGE_BUILD_FAILED', canContinue: true, ontologyId: 'o1', semanticModelId: 'm1',
      progress: progress('import', { status: 'stopped', stepIndex: 2 }, [['create_model', 'done'], ['connect_data', 'failed']]) as never,
    });
    const sent = serve(stopped);
    open();
    expect(await screen.findByRole('heading', { name: 'Supplier management is not finished' })).toBeInTheDocument();
    expect(screen.getByText('Stopped')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Supplier management' })).toHaveAttribute('href', '/ontologies/o1');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(sent.calls).toContain('continue'));
  });

  it('says what was made and leads to a question about it', async () => {
    const user = userEvent.setup();
    serve(checked({ phase: 'import', status: 'completed', hasFile: false, ontologyId: 'o1', semanticModelId: 'm1', progress: progress('import') as never }));
    open();
    expect(await screen.findByRole('heading', { name: 'Supplier management is ready' })).toBeInTheDocument();
    expect(screen.getByText('4 concepts, with their data links')).toBeInTheDocument();
    expect(screen.getByText('Finished in 1 min 48 s')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Procurement' })).toHaveAttribute('href', '/semantic-models/m1');
    await user.click(screen.getByRole('button', { name: 'Ask a question' }));
    expect(await screen.findByText('Home page')).toBeInTheDocument();
    expect(window.localStorage.getItem('knecta.home.ontologyId')).toBe('o1');
  });

  it('deletes the package on Cancel', async () => {
    const user = userEvent.setup();
    const sent = serve(pkg());
    open();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Ontology list')).toBeInTheDocument();
    expect(sent.calls).toContain('delete');
  });

  it('lists the problems of a package that cannot be imported and takes another one', async () => {
    serve(pkg({ status: 'failed', errorCode: 'PACKAGE_INVALID', hasFile: false, problems: [{ document: 'ontology', severity: 'error', code: 'shape', message: 'Concept Supplier has no name', path: '/concepts/0' }] }));
    open();
    expect(await screen.findByRole('heading', { name: 'The package was not read' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Problems' })).toHaveTextContent('Concept Supplier has no name');
    expect(screen.getByLabelText('Knecta package file')).toBeInTheDocument();
  });

  it('shows the not-found page for a package that is gone or another person’s', async () => {
    server.use(http.get('*/api/ontologies/packages/p1', () => HttpResponse.json({ code: 'PACKAGE_NOT_FOUND', message: 'none' }, { status: 404 })));
    open();
    expect(await screen.findByText('Page not found')).toBeInTheDocument();
  });

  it('says what is missing and who can do it, without a permission', async () => {
    permissions.delete('semantic_models:write');
    open();
    expect(await screen.findByText(/cannot create and change semantic models\. Ask an administrator/)).toBeInTheDocument();
  });
});

describe('New ontology from a package', () => {
  it('uploads the package and opens its page', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('*/api/semantic-models', () => data({ items: [], total: 0, page: 1, pageSize: 100, totalPages: 0 })),
      http.post('*/api/ontologies/packages', () => data(pkg({ status: 'running' }), 202)),
    );
    render(
      <Routes>
        <Route path="/ontologies" element={<CreateOntologyDialog open onClose={() => undefined} onCreated={() => undefined} />} />
        <Route path="/ontologies/import/:packageId" element={<p>Package page</p>} />
      </Routes>,
      { wrapperOptions: { route: '/ontologies' } },
    );
    await user.click(await screen.findByRole('radio', { name: /From a file/ }));
    await user.click(screen.getByRole('button', { name: 'Knecta package' }));
    expect(screen.queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument();
    await user.upload(screen.getByLabelText('Knecta package file'), new File(['PK'], 'supplier.knecta.zip', { type: 'application/zip' }));
    await user.click(screen.getByRole('button', { name: 'Upload and read the package' }));
    expect(await screen.findByText('Package page')).toBeInTheDocument();
  });
});

describe('package words', () => {
  it('matches a connection by name and type only', () => {
    const source = { name: 'p', databases: [], tables: 1, connectionName: 'purchasing warehouse', dbType: 'postgresql' };
    expect(matchingConnection(source, [connection('a', 'Purchasing warehouse', 'snowflake'), connection('b', 'Purchasing warehouse')] as never)).toBe('b');
    expect(matchingConnection(source, [connection('c', 'Purchasing')] as never)).toBeNull();
  });

  it('gives every code a sentence, and a family one of its own', () => {
    expect(packageCodeText('IMPORT_INVALID')).toBe('The semantic model in the package could not be imported.');
    expect(packageCodeText('PACKAGE_DAMAGED')).toContain('damaged');
    expect(packageCodeText('something_new')).toBe('The work could not be finished. Try again.');
  });

  it('names a package job in Work in progress', () => {
    const job = { type: 'ontology_package', id: 'p1', subject: { kind: 'ontology', id: null, name: 'x.knecta.zip' }, href: '/ontologies/import/p1', progress: progress('import', { status: 'running', stepIndex: 1 }, [['create_model', 'running'], ['create_ontology', 'waiting']]) };
    expect(runningTitle(job as never)).toBe('Importing a package');
    expect(stepLine(job as never)).toBe('Step 1 of 2 · Create the semantic model');
  });
});
