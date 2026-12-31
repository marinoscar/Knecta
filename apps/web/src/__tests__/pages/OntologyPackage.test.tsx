/**
 * The Export window of an ontology and its package (OSL.10, #1513). The card is
 * the Excel one (components/excel/__tests__/excel.test.tsx covers its states).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes, useLocation } from 'react-router-dom';
import { render } from '../utils/test-utils';
import { server } from '../mocks/server';
import { runningTitle, stepLine } from '../../components/shell/workInProgressText';
import type { ExcelJob } from '../../services/excelWorkbooks';
import OntologyDetailPage from '../../pages/OntologyDetailPage';

vi.mock('cytoscape', () => import('../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../helpers/cytoscapeMock').then((m) => m.dagreModule()));
const permissions = new Set<string>();
vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: (p: string) => permissions.has(p), isAdmin: false }) }));

const data = (body: unknown, status = 200) => HttpResponse.json({ data: body }, { status });

const FILE = 'supplier-management.knecta.zip';

const steps = (...states: [string, string, (number | null)?, (number | null)?][]) =>
  states.map(([key, state, done = null, total = null]) => ({ key, state, done, total, errorCode: null }));

function job(status: 'running' | 'completed' | 'failed', over: Partial<ExcelJob> = {}, readModel: 'done' | 'skipped' = 'done'): ExcelJob {
  const running = status === 'running';
  return {
    jobId: 'p1',
    kind: 'export',
    progress: {
      kind: 'package_export',
      status,
      percent: running ? 45 : 100,
      stepIndex: 2,
      stepCount: 4,
      steps: steps(
        ['read_content', 'done'],
        ['read_model', running ? 'running' : readModel, 7, 11],
        ['write_package', running ? 'waiting' : 'done'],
        ['store_file', running ? 'waiting' : 'done'],
      ),
      startedAt: new Date().toISOString(),
      finishedAt: running ? null : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      errorCode: null,
      canCancel: running,
      canRetry: false,
    } as ExcelJob['progress'],
    report: null,
    file: status === 'completed' ? { name: FILE, size: 188416, version: 9, availableUntil: new Date(Date.now() + 86_400_000).toISOString() } : null,
    ...over,
  };
}

const ontology = (model: 'usable' | 'hidden' | 'none') => ({
  id: 'o-s', name: 'Supplier management', description: null,
  ...(model === 'usable' ? { semanticModelId: 'm-1', semanticModel: { id: 'm-1', name: 'Procurement', status: 'ready' } } : {}),
  ...(model === 'hidden' ? { semanticModel: { hidden: true } } : {}),
  ...(model === 'none' ? { semanticModelId: null, semanticModel: null } : {}),
  status: 'ready', nodeCount: 0, relationshipCount: 0, errorMessage: null, dataAgentEnabled: true, createdByUserId: 'u',
  createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', sourceModelVersion: 13, build: null, deletion: null,
});

function serve({ model = 'usable' as 'usable' | 'hidden' | 'none', latest = null as ExcelJob | null, after = job('running'), refusal = '' } = {}) {
  const posted: string[] = [];
  server.use(
    http.get('*/api/ontologies/o-s', () => data(ontology(model))),
    http.get('*/api/ontologies/o-s/business', () => data({ ontologyId: 'o-s', exists: true, name: 'Supplier management', version: 9, counts: { concepts: 4, entityTypes: 4, valueTypes: 0, relationships: 0, mappings: 4 } })),
    http.get('*/api/ontologies/o-s/business/summary', () => data({ concepts: 4, links: 0, domains: [], status: { none: 0, partial: 0, conflicting: 0, mapped: 4 } })),
    http.get('*/api/ontologies/o-s/data-link', () =>
      data({ semanticModel: { id: 'm-1', name: 'Procurement', version: 13, canEdit: true }, graph: 'current', sources: [{ key: 'a' }, { key: 'b' }], tables: Array.from({ length: 11 }, (_, i) => ({ name: `t${i}` })), notInGraph: 0, truncated: false }),
    ),
    http.get('*/api/semantic-models/m-1/ontologies', () =>
      data({ items: [], hidden: 0, tables: [1, 2, 3, 4].map((i) => ({ dataset: `t${i}`, concepts: [{ ontologyId: 'o-s', name: `C${i}`, displayName: `C${i}` }] })) }),
    ),
    http.get('*/api/ontologies/o-s/business/excel/jobs/latest', () => HttpResponse.json({ code: 'EXCEL_JOB_NOT_FOUND', message: 'none' }, { status: 404 })),
    http.get('*/api/ontologies/o-s/package/jobs/latest', () => (latest ? data(latest) : HttpResponse.json({ code: 'EXCEL_JOB_NOT_FOUND', message: 'none' }, { status: 404 }))),
    http.post('*/api/ontologies/o-s/package/export', () => {
      posted.push('export');
      if (refusal) return HttpResponse.json({ code: refusal, message: 'no' }, { status: refusal === 'PACKAGE_MODEL_NO_ACCESS' ? 403 : 409 });
      return data({ jobId: 'p1', progress: job('running').progress }, 202);
    }),
    http.get('*/api/ontologies/o-s/package/jobs/p1', () => data(after)),
  );
  return posted;
}

function Where() {
  return <output data-testid="where">{useLocation().search}</output>;
}

function open(route = '/ontologies/o-s') {
  return render(
    <>
      <Routes>
        <Route path="/ontologies/:id" element={<OntologyDetailPage />} />
      </Routes>
      <Where />
    </>,
    { wrapperOptions: { route } },
  );
}

async function openExport(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Export' }));
  return screen.findByRole('dialog', { name: 'Export Supplier management' });
}

beforeEach(() => {
  window.localStorage.clear();
  permissions.clear();
  for (const p of ['ontologies:read', 'ontologies:write', 'semantic_models:read']) permissions.add(p);
});

describe('Export window of an ontology', () => {
  it('offers the complete package first and says what it holds', async () => {
    serve();
    const user = userEvent.setup();
    open();
    const dialog = await openExport(user);
    expect(within(dialog).getByRole('radio', { name: 'Complete package' })).toBeChecked();
    expect(within(dialog).getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual(['package', 'excel', 'files', 'rdf']);
    expect(await within(dialog).findByText('Supplier management, version 9 · 4 concepts')).toBeInTheDocument();
    expect(await within(dialog).findByText('4 concepts linked to 4 tables')).toBeInTheDocument();
    expect(await within(dialog).findByText('Procurement, version 13 · 11 tables from 2 connections')).toBeInTheDocument();
    expect(within(dialog).getByText(/Your data, passwords and connection settings/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Prepare package' })).toBeEnabled();
  });

  it('lists the separate files, the semantic model among them', async () => {
    serve();
    const user = userEvent.setup();
    open();
    const dialog = await openExport(user);
    await user.click(within(dialog).getByRole('radio', { name: 'Separate files' }));
    for (const name of ['ontology', 'data links', 'semantic model']) {
      expect(within(dialog).getByRole('button', { name: `Download ${name} as YAML` })).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: `Download ${name} as JSON` })).toBeInTheDocument();
    }
    expect(within(dialog).queryByRole('button', { name: 'Prepare package' })).not.toBeInTheDocument();
  });

  it('turns the package off with the reason for a model the person cannot use', async () => {
    serve({ model: 'hidden' });
    const user = userEvent.setup();
    open();
    const dialog = await openExport(user);
    expect(within(dialog).getByRole('radio', { name: 'Complete package' })).toBeDisabled();
    expect(within(dialog).getByText('You cannot use the semantic model behind this ontology, so you cannot export them together.')).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: 'Excel workbook' })).toBeChecked();
    await user.click(within(dialog).getByRole('radio', { name: 'Separate files' }));
    expect(within(dialog).queryByRole('button', { name: 'Download semantic model as YAML' })).not.toBeInTheDocument();
  });

  it('turns the package off for a role that cannot open semantic models', async () => {
    permissions.delete('semantic_models:read');
    serve();
    const user = userEvent.setup();
    open();
    const dialog = await openExport(user);
    expect(within(dialog).getByRole('radio', { name: 'Complete package' })).toBeDisabled();
    expect(within(dialog).getByText('Your role cannot open semantic models, so it cannot export a package.')).toBeInTheDocument();
  });

  it('offers a package without RDF for a business-only ontology', async () => {
    serve({ model: 'none' });
    const user = userEvent.setup();
    open();
    const dialog = await openExport(user);
    expect(within(dialog).getByRole('radio', { name: 'Complete package' })).toBeChecked();
    expect(within(dialog).queryByRole('radio', { name: 'RDF' })).not.toBeInTheDocument();
    expect(within(dialog).getByText('None: this ontology has no semantic model')).toBeInTheDocument();
  });

  it('keeps the window and says why when the export is refused', async () => {
    serve({ refusal: 'PACKAGE_MODEL_NO_ACCESS' });
    const user = userEvent.setup();
    open();
    const dialog = await openExport(user);
    await user.click(within(dialog).getByRole('button', { name: 'Prepare package' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('so you cannot export them together');
    expect(within(dialog).getByRole('button', { name: 'Prepare package' })).toBeEnabled();
  });
});

describe('the package on the page', () => {
  it('closes the window and shows the steps of the running job', async () => {
    const posted = serve();
    const user = userEvent.setup();
    open();
    const dialog = await openExport(user);
    await user.click(within(dialog).getByRole('button', { name: 'Prepare package' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(), { timeout: 3000 });
    expect(posted).toEqual(['export']);
    const card = await screen.findByRole('region', { name: 'Package export' });
    expect(within(card).getByText('Preparing your package')).toBeInTheDocument();
    expect(within(card).getByText('Read the ontology')).toBeInTheDocument();
    expect(card).toHaveTextContent('7 of 11');
    expect(card).toHaveTextContent('The package waits here for you for 24 hours.');
    expect(within(card).getByRole('button', { name: 'Stop' })).toBeInTheDocument();
  });

  it('stops a running export after the person confirms', async () => {
    serve({ latest: job('running') });
    const cancelled: string[] = [];
    server.use(
      http.post('*/api/ontologies/o-s/package/jobs/p1/cancel', () => {
        cancelled.push('p1');
        return data({ jobId: 'p1', progress: { ...job('running').progress, canCancel: false } }, 202);
      }),
    );
    const user = userEvent.setup();
    open();
    const card = await screen.findByRole('region', { name: 'Package export' });
    await user.click(within(card).getByRole('button', { name: 'Stop' }));
    const confirm = await screen.findByRole('dialog', { name: 'Stop the export?' });
    expect(cancelled).toEqual([]);
    await user.click(within(confirm).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(cancelled).toEqual(['p1']));
  });

  it('finds the finished package again, with what is in it and what is not', async () => {
    serve({ latest: job('completed') });
    open();
    const card = await screen.findByRole('region', { name: 'Package export' });
    expect(within(card).getByText('Your package is ready')).toBeInTheDocument();
    expect(card).toHaveTextContent(`${FILE}`);
    expect(card).toHaveTextContent('version 9');
    expect(card).toHaveTextContent('Ontology, its data links and the semantic model Procurement');
    expect(card).toHaveTextContent('Not included');
    expect(within(card).getByRole('button', { name: 'Download' })).toBeInTheDocument();
    expect(card).not.toHaveTextContent('Import');
  });

  it('says that a package of an ontology without a model holds the ontology', async () => {
    serve({ model: 'none', latest: job('completed', {}, 'skipped') });
    open();
    const card = await screen.findByRole('region', { name: 'Package export' });
    expect(card).toHaveTextContent('The ontology. It has no semantic model.');
  });

  it('opens the job of a ?package= link from work in progress, also one closed before', async () => {
    window.localStorage.setItem('knecta.excel.closed./ontologies/o-s/package', JSON.stringify(['p1']));
    serve({ after: job('completed') });
    open('/ontologies/o-s?package=p1');
    const card = await screen.findByRole('region', { name: 'Package export' });
    expect(within(card).getByText('Your package is ready')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(''));
  });

  it('says why a package could not be made', async () => {
    const failed = job('failed');
    serve({ latest: { ...failed, progress: { ...failed.progress, errorCode: 'package_too_large' } } });
    open();
    const card = await screen.findByRole('region', { name: 'Package export' });
    expect(card).toHaveTextContent('The package could not be made');
  });

  it('names the step in work in progress', () => {
    const mine = { type: 'x', id: 'p1', subject: { kind: 'ontology', id: 'o-s', name: 'A' }, progress: job('running').progress, href: '/' };
    expect(stepLine(mine as never)).toContain('Read the semantic model');
    expect(runningTitle(mine as never)).toBe('Preparing a package');
  });
});
