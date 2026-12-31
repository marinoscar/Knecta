/**
 * The YAML or JSON file of an ontology (OSL.8): the Excel window over the
 * document routes, its data links, and what stays after an import.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { render } from '../utils/test-utils';
import { server } from '../mocks/server';
import { stepLine, runningTitle } from '../../components/shell/workInProgressText';
import { fileModelName, rememberFileModel } from '../../components/ontologies/fileModelName';
import type { DataLinkReport, ExcelJob, ExcelReport } from '../../services/excelWorkbooks';
import OntologyDetailPage from '../../pages/OntologyDetailPage';

vi.mock('cytoscape', () => import('../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../helpers/cytoscapeMock').then((m) => m.dagreModule()));
const permissions = new Set<string>();
vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: (p: string) => permissions.has(p), isAdmin: false }) }));

const data = (body: unknown, status = 200) => HttpResponse.json({ data: body }, { status });
const notFound = () => HttpResponse.json({ code: 'EXCEL_JOB_NOT_FOUND', message: 'none' }, { status: 404 });

const links = (over: Partial<DataLinkReport> = {}): DataLinkReport => ({
  state: 'other',
  file: { name: 'Procurement test', version: 4 },
  here: { name: 'Procurement', version: 13 },
  concepts: 1,
  links: 4,
  fit: 3,
  notFitting: [{ concept: 'Certification', column: 'Data field', value: 'certs.expiry', reason: 'unknown_field' }],
  ...over,
});

const report = (over: Partial<ExcelReport> = {}): ExcelReport => ({
  kind: 'ontology',
  mode: 'merge',
  valid: true,
  file: { name: 'supplier-concepts.yaml', exportedAt: null, version: 3, sameSubject: true, rows: 4 },
  outdated: null,
  counts: { concept: { added: 1, changed: 1, renamed: 0, removed: 0, unchanged: 2 } },
  changes: [
    { kind: 'concept', key: 'Certification', change: 'added', fields: [], sheet: 'Concepts', row: null, changedSince: false, concept: 'Certification', title: 'Certification' },
    { kind: 'concept', key: 'Supplier', change: 'changed', fields: ['Description'], sheet: 'Concepts', row: null, changedSince: false, concept: 'Supplier', title: 'Supplier' },
  ],
  changesTotal: 2,
  problems: [],
  problemsTotal: 0,
  dataLinks: links(),
  losingData: [],
  ...over,
});

const job = (kind: 'check' | 'import', jobId: string, over: Partial<ExcelJob> = {}, progress: Record<string, unknown> = {}): ExcelJob => ({
  jobId,
  kind,
  progress: {
    kind: `document_${kind}`, status: 'completed', percent: 100, stepIndex: 1, stepCount: 1, steps: [], canCancel: false,
    startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), errorCode: null, ...progress,
  } as never,
  report: null,
  file: null,
  ...over,
});

const ontology = {
  id: 'o-x', name: 'Supplier management', description: null, semanticModelId: null, semanticModel: null, status: 'ready', nodeCount: 0, relationshipCount: 0,
  errorMessage: null, dataAgentEnabled: true, createdByUserId: 'u', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
  sourceModelVersion: null, build: null, deletion: null,
};

interface Served {
  /** The multipart bodies as text. */
  checks: string[];
  imports: unknown[];
}

function serve({ checked = report(), checkJob, semanticModelId = null }: { checked?: ExcelReport; checkJob?: ExcelJob; semanticModelId?: string | null } = {}): Served {
  const served: Served = { checks: [], imports: [] };
  const done = job('check', 'd1', { report: checked });
  server.use(
    http.get('*/api/ontologies/o-x', () => data({ ...ontology, semanticModelId })),
    http.get('*/api/ontologies/o-x/business', () => data({ ontologyId: 'o-x', exists: false, name: 'Supplier management', description: null, specVersion: '0.3.0.dev0', version: 0, counts: { concepts: 0, entityTypes: 0, valueTypes: 0, relationships: 0, mappings: 0 }, updatedAt: null })),
    http.get('*/api/ontologies/o-x/business/summary', () => data({ concepts: 0, links: 0, status: { none: 0 } })),
    http.get('*/api/ontologies/o-x/business/excel/jobs/latest', notFound),
    http.get('*/api/ontologies/o-x/business/document/jobs/latest', notFound),
    http.post('*/api/ontologies/o-x/business/document/check', async ({ request }) => {
      served.checks.push(await request.text());
      return data(checkJob ?? done, 202);
    }),
    http.get('*/api/ontologies/o-x/business/document/jobs/d1', () => data(checkJob ?? done)),
    http.post('*/api/ontologies/o-x/business/document/import', async ({ request }) => {
      served.imports.push(await request.json());
      return data(job('import', 'd2', {}, { status: 'running', percent: 10, finishedAt: null }), 202);
    }),
    http.get('*/api/ontologies/o-x/business/document/jobs/d2', () => data(job('import', 'd2', { report: { ...checked, modelVersion: 4 } }))),
  );
  return served;
}

const open = (route = '/ontologies/o-x') =>
  render(
    <Routes>
      <Route path="/ontologies/:id" element={<OntologyDetailPage />} />
    </Routes>,
    { wrapperOptions: { route } },
  );

async function fileWindow(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /^(Import business model|More)$/ }));
  const item = screen.queryByRole('menuitem', { name: 'Import business model' });
  if (item) await user.click(item);
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'YAML or JSON' }));
  await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
  return screen.getByRole('dialog');
}

async function check(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await fileWindow(user);
  await user.upload(within(dialog).getByLabelText('YAML or JSON file'), new File(['name: x'], 'supplier-concepts.yaml'));
  await user.click(within(dialog).getByRole('button', { name: 'Check the file' }));
  return dialog;
}

beforeEach(() => {
  window.localStorage.clear();
  permissions.clear();
  for (const p of ['ontologies:read', 'ontologies:write']) permissions.add(p);
});

describe('the file of an ontology (OSL.8)', () => {
  it('sends both files in the chosen mode and shows the changes without sheets or rows', async () => {
    const served = serve({ checked: report({ dataLinks: links({ state: 'none_in_file', links: 0, fit: 0, concepts: 0, notFitting: [] }) }) });
    const user = userEvent.setup();
    open();
    const dialog = await fileWindow(user);
    await user.upload(within(dialog).getByLabelText('YAML or JSON file'), new File(['name: x'], 'supplier-concepts.yaml'));
    await user.upload(within(dialog).getByLabelText('Data links file (optional)'), new File(['m'], 'links.json'));
    await user.click(within(dialog).getByRole('radio', { name: 'Replace' }));
    await user.click(within(dialog).getByRole('button', { name: 'Check the file' }));
    expect(await within(dialog).findByRole('button', { name: 'Import 2 changes' })).toBeEnabled();
    expect(served.checks[0]).toMatch(/name="mode"\r\n\r\nreplace/);
    expect(served.checks[0]).toContain('name="file"');
    expect(served.checks[0]).toContain('name="mappingFile"');
    expect(dialog).toHaveTextContent('4 concepts');
    expect(dialog).not.toHaveTextContent(/row \d|Concepts, row/i);
    expect(within(dialog).queryByText(/another semantic model/)).not.toBeInTheDocument();
  });

  it('turns a workbook away before anything is sent', async () => {
    const served = serve();
    const user = userEvent.setup({ applyAccept: false });
    open();
    const dialog = await fileWindow(user);
    await user.upload(within(dialog).getByLabelText('YAML or JSON file'), new File(['x'], 'a.xlsx'));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('This is an Excel workbook.');
    expect(within(dialog).getByRole('button', { name: 'Check the file' })).toBeDisabled();
    expect(served.checks).toHaveLength(0);
  });

  it('keeps the progress card back for a second, then offers Stop and says what stays', async () => {
    serve({ checkJob: job('check', 'd1', {}, { status: 'running', percent: 56, finishedAt: null, canCancel: true, steps: [{ key: 'check_document', state: 'running', done: 2, total: 4, reason: null }] }) });
    const user = userEvent.setup();
    open();
    const dialog = await check(user);
    expect(within(dialog).queryByText('Checking your file')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Check the file' })).toBeDisabled();
    expect(await within(dialog).findByText('Checking your file', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(dialog).toHaveTextContent('Check each concept');
    expect(dialog).toHaveTextContent('The check goes on and waits here for you.');
    expect(within(dialog).getByRole('button', { name: 'Stop' })).toBeEnabled();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(await screen.findByText(/Checking your file\. Step/)).toBeInTheDocument();
  });

  it('leaves the links of another model out by default, or uses the ones that fit', async () => {
    const served = serve({ semanticModelId: 'm-1' });
    const user = userEvent.setup();
    open();
    const dialog = await check(user);
    expect(await within(dialog).findByText('This file was made for another semantic model.')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('File: Procurement test, version 4');
    expect(dialog).toHaveTextContent('This ontology: Procurement, version 13');
    expect(within(dialog).getByRole('radio', { name: 'Leave them out' })).toBeChecked();
    expect(dialog).toHaveTextContent('3 fit Procurement. 1 does not and is left out.');
    await user.click(within(dialog).getByRole('button', { name: 'See the 1 data link that does not fit' }));
    expect(within(dialog).getByRole('list', { name: 'Data links left out' })).toHaveTextContent('Data field: certs.expiry');
    await user.click(within(dialog).getByRole('radio', { name: 'Use the ones that fit' }));
    await user.click(within(dialog).getByRole('button', { name: 'Import 2 changes' }));
    await waitFor(() => expect(served.imports).toEqual([{ checkJobId: 'd1', dataLinks: 'use_fitting' }]));
    // One link did not fit: the page says so once, and keeps the model the file named
    const card = await screen.findByRole('region', { name: 'File import' });
    expect(card).toHaveTextContent('1 data link was not imported.');
    expect(within(card).getByRole('link', { name: 'Connect data' })).toHaveAttribute('href', '/ontologies/o-x/connect');
  });

  it('says that nothing is linked without a semantic model, and how to connect after', async () => {
    const served = serve({ checked: report({ dataLinks: links({ state: 'no_model', here: null, links: 6, fit: 0, notFitting: [{ concept: 'Site', column: 'Data table', value: 'sites', reason: 'no_model' }] }) }) });
    const user = userEvent.setup();
    open();
    const dialog = await check(user);
    expect(await within(dialog).findByText('6 data links are not imported.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'See the 6 data links' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('radio', { name: 'Use the ones that fit' })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Import 2 changes' }));
    await waitFor(() => expect(served.imports).toEqual([{ checkJobId: 'd1' }]));
    const card = await screen.findByRole('region', { name: 'File import' });
    expect(card).toHaveTextContent('6 data links were not imported.');
    expect(within(card).getByRole('button', { name: 'Choose a semantic model' })).toBeInTheDocument();
  });

  it('keeps the newest model name a file gave', () => {
    rememberFileModel('u', 'o', 'Procurement', '2026-12-02T00:00:00Z');
    rememberFileModel('u', 'o', 'Older', '2026-12-01T00:00:00Z');
    expect(fileModelName('u', 'o')).toBe('Procurement');
    rememberFileModel('u', 'o', null, '2026-12-03T00:00:00Z');
    expect(fileModelName('u', 'o')).toBeNull();
  });

  it('is named in Work in progress', () => {
    const mine = { type: 'document_check', id: 'j', subject: { kind: 'ontology', id: 'o', name: 'A' }, progress: { kind: 'document_check', status: 'running', stepIndex: 1, stepCount: 1, steps: [{ key: 'check_links' }] }, href: '/' };
    expect(runningTitle(mine as never)).toBe('Checking a file');
    expect(stepLine(mine as never)).toBe('Check the data links');
  });
});
