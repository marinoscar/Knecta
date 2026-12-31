/** OSL.14 (#1536): a semantic model's YAML or JSON file, checked and imported in the background. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useLocation } from 'react-router-dom';
import { render } from '../../../__tests__/utils/test-utils';
import { server } from '../../../__tests__/mocks/server';
import { apiJobCodes } from '../../../__tests__/utils/apiCodes';
import type { ExcelJob, ExcelReport } from '../../../services/excelWorkbooks';
import type { JobProgressView } from '../../../types/jobProgress';
import type { SemanticModelSource } from '../../../types';
import { modelFileSubject, newModelFileSubject } from '../excelSubject';
import { useExcelPanel } from '../useExcelPanel';
import { NewModelExcelDialog } from '../NewModelExcelDialog';
import { outcomeOf, stepLine } from '../../shell/workInProgressText';
import type { MyJob } from '../../../services/jobs';
import { codeText, excelStepTitle, MODEL_FILE_STEPS, UNKNOWN_CODE, UNKNOWN_STEP } from '../excelText';

const BASE = '*/api/semantic-models/m-1/document';
const CHECK_KEYS = ['read_file', 'check_document', 'look_up_tables', 'compare'];

function progress(over: Partial<JobProgressView> = {}, keys = CHECK_KEYS): JobProgressView {
  return {
    kind: 'document_check',
    status: 'running',
    percent: 40,
    stepIndex: 2,
    stepCount: keys.length,
    steps: keys.map((key, i) => ({ key, state: i === 0 ? 'done' : i === 1 ? 'running' : 'waiting', done: null, total: null, errorCode: null })),
    startedAt: new Date().toISOString(),
    finishedAt: null,
    updatedAt: new Date().toISOString(),
    startedBy: null,
    errorCode: null,
    canCancel: true,
    canRetry: false,
    ...over,
  } as JobProgressView;
}
const ended = (status: JobProgressView['status'], over: Partial<JobProgressView> = {}) =>
  progress({ status, percent: 100, canCancel: false, finishedAt: new Date().toISOString(), ...over });

const counts = (over: Partial<{ added: number; changed: number; removed: number }> = {}) => ({ added: 0, changed: 0, renamed: 0, removed: 0, unchanged: 0, ...over });
const report = (over: Partial<ExcelReport> = {}): ExcelReport => ({
  mode: 'merge',
  valid: true,
  file: { name: 'ventas.yaml', version: null, rows: 3 },
  counts: { dataset: counts({ added: 1 }), field: counts({ changed: 1 }) },
  changes: [
    { kind: 'dataset', key: 'returns', change: 'added', fields: [], sheet: 'Tables', row: null as unknown as number, changedSince: false },
    { kind: 'field', key: 'orders.status', change: 'changed', fields: ['description'], sheet: 'Fields', row: null as unknown as number, changedSince: false },
  ],
  changesTotal: 2,
  problems: [],
  problemsTotal: 0,
  documentChanged: true,
  ...over,
});
const checkJob = (r: ExcelReport | null = report(), over: Partial<ExcelJob> = {}): ExcelJob => ({
  jobId: 'c-1',
  kind: 'check',
  progress: ended('completed'),
  report: r,
  file: null,
  ...over,
});

const notFound = () => HttpResponse.json({ code: 'EXCEL_JOB_NOT_FOUND', message: 'No job' }, { status: 404 });

function serve(jobs: Partial<Record<'check' | 'import', ExcelJob>>, base = BASE) {
  server.use(
    http.get(`${base}/jobs/latest`, ({ request }) => {
      const job = jobs[new URL(request.url).searchParams.get('kind') as 'check'];
      return job ? HttpResponse.json({ data: job }) : notFound();
    }),
    http.get(`${base}/jobs/:jobId`, ({ params }) => {
      const job = Object.values(jobs).find((j) => j?.jobId === params.jobId);
      return job ? HttpResponse.json({ data: job }) : notFound();
    }),
  );
}

const source = (key: string, database: string) => ({ key, connectionId: `c-${key}`, connectionName: `${key} warehouse`, dbType: 'postgresql', databaseName: database }) as SemanticModelSource;
const SOURCES = [source('retail', 'retail'), source('support', 'support')];

function Harness() {
  const panel = useExcelPanel(modelFileSubject('m-1', 'Ventas', SOURCES), { enabled: true, canImport: true, currentVersion: 7, onImported: () => undefined, onExcel: () => undefined });
  return (
    <>
      <button onClick={panel.openImport}>do import</button>
      <output data-testid="search">{useLocation().search}</output>
      {panel.status}
      {panel.dialog}
    </>
  );
}

const show = (route = '/semantic-models/m-1') => render(<Harness />, { wrapperOptions: { route } });
const pick = (name = 'ventas.yaml', text = 'semantic_model: []') =>
  fireEvent.change(screen.getByLabelText('YAML or JSON file'), { target: { files: [new File([text], name)] } });

beforeEach(() => window.localStorage.clear());

describe('A semantic model file (#1536)', () => {
  it('checks the file in the background, then imports what the check listed', async () => {
    const jobs: { check?: ExcelJob; import?: ExcelJob } = {};
    let posted = '';
    let applied: unknown = null;
    serve(jobs);
    server.use(
      http.post(`${BASE}/check`, async ({ request }) => {
        posted = await request.text();
        jobs.check = checkJob();
        return HttpResponse.json({ data: { jobId: 'c-1', progress: progress() } }, { status: 202 });
      }),
      http.post(`${BASE}/import`, async ({ request }) => {
        applied = await request.json();
        jobs.import = { jobId: 'i-1', kind: 'import', progress: progress({ kind: 'document_import' }, ['read_file', 'save']), report: null, file: null };
        return HttpResponse.json({ data: { jobId: 'i-1', progress: jobs.import.progress } }, { status: 202 });
      }),
    );
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: 'do import' }));
    const dialog = screen.getByRole('dialog', { name: 'Import into Ventas' });
    // There is no starter file for a semantic model, and the export is offered instead
    expect(within(dialog).queryByText('Download a starter file')).not.toBeInTheDocument();
    pick();
    await user.click(within(dialog).getByRole('button', { name: 'Check the file' }));
    expect(await within(dialog).findByText(/3 tables/, undefined, { timeout: 6000 })).toBeInTheDocument();
    expect(posted).toContain('name="mode"\r\n\r\nmerge');
    await user.click(within(dialog).getByRole('button', { name: 'Import 2 changes' }));
    expect(await within(dialog).findByText('Importing your file')).toBeInTheDocument();
    expect(applied).toEqual({ checkJobId: 'c-1' });
  });

  it('opens a check by its link, after the window was closed or the page reloaded', async () => {
    serve({ check: checkJob() });
    show('/semantic-models/m-1?document=c-1');
    const dialog = await screen.findByRole('dialog', { name: 'Import into Ventas' });
    expect(await within(dialog).findByRole('button', { name: 'Import 2 changes' })).toBeInTheDocument();
  });

  it('keeps a reminder on the page for a running check', async () => {
    serve({ check: checkJob(null, { progress: progress() }) });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'See progress' }));
    expect(await screen.findByText('Checking your file', { selector: 'h2, h3, p, span, div' })).toBeInTheDocument();
  });

  it('asks which connection a database of the file is, and checks the same file again', async () => {
    const jobs: { check?: ExcelJob } = {};
    const maps: (string | null)[] = [];
    serve(jobs);
    server.use(
      http.post(`${BASE}/check`, async ({ request }) => {
        const map = /name="sourceMap"\r\n\r\n(.*?)\r\n/.exec(await request.text())?.[1] ?? null;
        maps.push(map);
        jobs.check = map
          ? checkJob(report({ modelSourceMap: { old_retail: 'retail' } }), { jobId: 'c-2' })
          : checkJob(report({ valid: false, unmapped: [{ key: 'old_retail', datasets: ['orders'], databases: ['old_retail'] }] }));
        return HttpResponse.json({ data: { jobId: jobs.check.jobId, progress: progress() } }, { status: 202 });
      }),
    );
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: 'do import' }));
    pick();
    await user.click(screen.getByRole('button', { name: 'Check the file' }));
    const again = await screen.findByRole('button', { name: 'Check again' }, { timeout: 6000 });
    expect(again).toBeDisabled();
    expect(screen.queryByText(/to fix/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: /old_retail/ }));
    await user.click(screen.getByRole('option', { name: /retail warehouse/ }));
    await user.click(again);
    await screen.findByRole('button', { name: 'Import 2 changes' }, { timeout: 6000 });
    expect(maps).toEqual([null, JSON.stringify({ old_retail: 'retail' })]);
  });

  it('lists the problems by their place, with a way to the element', async () => {
    serve({
      check: checkJob(
        report({
          valid: false,
          changes: [],
          counts: {},
          problems: [
            { severity: 'error', code: 'UNKNOWN_COLUMN', sheet: null as unknown as string, row: null as unknown as number, column: null, message: 'The metric names a column that is not there.', pointer: '/semantic_model/0/metrics/0', source: 'knecta', element: { kind: 'metric', key: 'revenue' } },
          ],
          problemsTotal: 1,
        }),
      ),
    });
    show('/semantic-models/m-1?document=c-1');
    expect(await screen.findByText('/semantic_model/0/metrics/0')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to metric revenue' })).toHaveAttribute('href', '/semantic-models/m-1/metrics?element=revenue');
    expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  });

  it('says which concepts lose their data before the import, and what a 0.3 file leaves out', async () => {
    const impact = {
      concepts: [{ ontologyId: 'o-1', ontologyName: 'Ventas', name: 'Order', displayName: 'Order', reason: 'table_removed' as const, table: 'orders' }],
      verifiedQueries: 0,
      ontologiesToRebuild: [],
      hidden: { concepts: 0, verifiedQueries: 0, ontologies: 0 },
    };
    serve({ check: checkJob(report({ impact, specVersion: '0.3.0.dev0', lossy: [{ pointer: '/semantic_model/0', code: 'HIDDEN_NOT_STORED', element: null }] })) });
    show('/semantic-models/m-1?document=c-1');
    expect(await screen.findByRole('region', { name: 'Concepts that lose their data' })).toHaveTextContent('Order');
    expect(screen.getByRole('button', { name: 'Import and affect 1 concept' })).toBeEnabled();
    expect(screen.getByTestId('ossie-03-left-out')).toBeInTheDocument();
  });

  it('names the connection that did not answer', async () => {
    serve({ check: checkJob(report({ unavailable: [{ connectionId: 'c-retail', connectionName: 'retail warehouse' }] }), { progress: ended('failed', { errorCode: 'source_unavailable' }) }) });
    show('/semantic-models/m-1?document=c-1');
    expect(await screen.findByText('The connection retail warehouse did not answer. Try again when it answers.')).toBeInTheDocument();
  });

  it('offers to import a change that is no element', async () => {
    serve({ check: checkJob(report({ counts: {}, changes: [], changesTotal: 0, modelChanged: true })) });
    show('/semantic-models/m-1?document=c-1');
    expect(await screen.findByText(/changes the model itself/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import' })).toBeEnabled();
  });

  it('has words for every step and code the API can answer with', () => {
    for (const key of CHECK_KEYS.concat('save')) expect(excelStepTitle(key, MODEL_FILE_STEPS)).not.toBe(UNKNOWN_STEP);
    for (const code of apiJobCodes()) expect(codeText(code)).not.toBe(UNKNOWN_CODE);
  });

  it('is worded as a file, not as concepts, in Work in progress', () => {
    const job = { type: 'excel_job', id: 'i-1', subject: { kind: 'semantic_model', id: 'm-1', name: 'Ventas' }, href: '/semantic-models/m-1?document=i-1', progress: ended('completed', { kind: 'document_import' }) } as MyJob;
    expect(outcomeOf(job).text).toBe('File imported');
    expect(stepLine({ ...job, progress: progress({ kind: 'document_check', stepIndex: 1 }) })).toBe('Step 1 of 4 · Read the file');
  });

  it('names a new model after what the file states', async () => {
    serve({}, '*/api/semantic-models/document');
    server.use(http.get('*/api/catalog/connections', () => HttpResponse.json({ data: [] })));
    function New() {
      const panel = useExcelPanel(newModelFileSubject, { enabled: true, canImport: true, Dialog: NewModelExcelDialog, onExcel: () => undefined });
      return (
        <>
          <button onClick={panel.openImport}>do import</button>
          {panel.dialog}
        </>
      );
    }
    const user = userEvent.setup();
    render(<New />);
    await user.click(screen.getByRole('button', { name: 'do import' }));
    pick('export (3).yaml', 'semantic_model:\n  - name: Ventas\n');
    await waitFor(() => expect(screen.getByRole('textbox', { name: /Name of the model/ })).toHaveValue('Ventas'));
  });
});
