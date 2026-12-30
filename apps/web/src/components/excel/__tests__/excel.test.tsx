import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StrictMode } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useLocation, useNavigate } from 'react-router-dom';
import { render } from '../../../__tests__/utils/test-utils';
import { server } from '../../../__tests__/mocks/server';
import { apiJobCodes, apiRefusalCodes, apiRowProblemCodes } from '../../../__tests__/utils/apiCodes';
import { saveBlob } from '../../../utils/saveBlob';
import type { ExcelJob, ExcelReport } from '../../../services/excelWorkbooks';
import type { JobProgressView } from '../../../types/jobProgress';
import { modelExcelSubject, newModelExcelSubject } from '../excelSubject';
import { useExcelPanel } from '../useExcelPanel';
import { NewModelExcelDialog } from '../NewModelExcelDialog';
import { changeDetail, codeText, EXCEL_CODES, excelStepTitle, problemText, PROBLEM_CODES, UNKNOWN_CODE, UNKNOWN_PROBLEM, UNKNOWN_STEP } from '../excelText';
import { outcomeOf, runningTitle, stepLine } from '../../shell/workInProgressText';
import type { MyJob } from '../../../services/jobs';

vi.mock('../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));

const BASE = '*/api/semantic-models/m-1/excel';

function progress(over: Partial<JobProgressView> = {}, keys = ['read_content', 'write_workbook', 'store_file']): JobProgressView {
  return {
    kind: 'excel_export',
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
const ended = (status: JobProgressView['status'], over: Partial<JobProgressView> = {}, keys?: string[]) =>
  progress({ status, percent: 100, canCancel: false, finishedAt: new Date().toISOString(), ...over }, keys);

const CHECK_KEYS = ['read_file', 'check_rows', 'check_document', 'look_up_tables', 'compare'];

const exportJob = (over: Partial<ExcelJob> = {}): ExcelJob => ({ jobId: 'e-1', kind: 'export', progress: progress(), report: null, file: null, ...over });
const FILE = { name: 'ventas.xlsx', size: 49_000, version: 7, availableUntil: new Date(Date.now() + 86_400_000).toISOString() };

const counts = (over: Partial<{ added: number; changed: number; renamed: number; removed: number }> = {}) => ({ added: 0, changed: 0, renamed: 0, removed: 0, unchanged: 0, ...over });
const report = (over: Partial<ExcelReport> = {}): ExcelReport => ({
  mode: 'merge',
  valid: true,
  file: { name: 'ventas.xlsx', version: 7, rows: 168 },
  counts: { field: counts({ renamed: 1, changed: 1 }), metric: counts({ added: 1 }) },
  changes: [
    { kind: 'field', key: 'Order.Order total', previousKey: 'Order.Total due', change: 'renamed', fields: ['name'], sheet: 'Fields', row: 18, changedSince: false, followed: { metrics: 1 } },
    { kind: 'field', key: 'Order.Status', change: 'changed', fields: ['description', 'synonyms'], sheet: 'Fields', row: 19, changedSince: false },
    { kind: 'metric', key: 'Margin', change: 'added', fields: [], sheet: 'Metrics', row: 3, changedSince: false },
  ],
  changesTotal: 3,
  problems: [],
  problemsTotal: 0,
  ...over,
});
const checkJob = (over: Partial<ExcelJob> = {}, r: ExcelReport | null = report()): ExcelJob => ({
  jobId: 'c-1',
  kind: 'check',
  progress: ended('completed', { kind: 'excel_check' }, CHECK_KEYS),
  report: r,
  file: null,
  ...over,
});

const notFound = () => HttpResponse.json({ code: 'EXCEL_JOB_NOT_FOUND', message: 'No job' }, { status: 404 });

/** The jobs the API knows: the latest of each kind, and each by id. */
function serve(jobs: Partial<Record<'export' | 'check' | 'import', ExcelJob>>, base = BASE) {
  server.use(
    http.get(`${base}/jobs/latest`, ({ request }) => {
      const job = jobs[new URL(request.url).searchParams.get('kind') as 'export'];
      return job ? HttpResponse.json({ data: job }) : notFound();
    }),
    http.get(`${base}/jobs/:jobId`, ({ params }) => {
      const job = Object.values(jobs).find((j) => j?.jobId === params.jobId);
      return job ? HttpResponse.json({ data: job }) : notFound();
    }),
  );
}

const onImported = vi.fn();
const onYaml = vi.fn();

function Harness({ canImport = true }: { canImport?: boolean }) {
  const excel = useExcelPanel(modelExcelSubject('m-1', 'Ventas'), { enabled: true, canImport, currentVersion: 7, onImported, onYaml });
  const location = useLocation();
  return (
    <>
      <button onClick={excel.exportExcel}>do export</button>
      <button onClick={excel.openImport}>do import</button>
      <output data-testid="search">{location.search}</output>
      {excel.status}
      {excel.dialog}
    </>
  );
}

const show = (route = '/semantic-models/m-1', canImport = true) => render(<Harness canImport={canImport} />, { wrapperOptions: { route } });

const pick = (name = 'ventas.xlsx') =>
  fireEvent.change(screen.getByLabelText('Excel workbook file'), { target: { files: [new File(['x'], name)] } });

beforeEach(() => {
  window.localStorage.clear();
  onImported.mockClear();
  onYaml.mockClear();
  vi.mocked(saveBlob).mockClear();
});
afterEach(() => vi.useRealTimers());

describe('Excel export', () => {
  it('shows a running export with its steps, and stops it after asking', async () => {
    serve({ export: exportJob() });
    const cancel = vi.fn();
    server.use(
      http.post(`${BASE}/jobs/e-1/cancel`, () => {
        cancel();
        return HttpResponse.json({ data: { jobId: 'e-1', progress: ended('cancelled') } }, { status: 202 });
      }),
    );
    const user = userEvent.setup();
    show();
    const card = await screen.findByRole('region', { name: 'Excel export' });
    expect(within(card).getByText('Preparing your Excel workbook')).toBeInTheDocument();
    expect(card).toHaveTextContent('Step 2 of 3');
    expect(card).toHaveTextContent('Read the semantic model');
    expect(card).toHaveTextContent('Keep it ready for you');
    expect(card).toHaveTextContent('The workbook waits here for you for 24 hours.');
    await user.click(within(card).getByRole('button', { name: 'Stop' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Stop the export?' })).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(cancel).toHaveBeenCalled());
  });

  it('downloads once, by itself, a workbook asked for on this page', async () => {
    const jobs: { export?: ExcelJob } = {};
    server.use(
      http.get(`${BASE}/jobs/latest`, notFound),
      http.post(`${BASE}/export`, () => {
        jobs.export = exportJob({ progress: ended('completed'), file: FILE });
        return HttpResponse.json({ data: { jobId: 'e-1', progress: progress() } }, { status: 202 });
      }),
      http.get(`${BASE}/jobs/e-1`, () => HttpResponse.json({ data: jobs.export })),
      http.get(`${BASE}/jobs/e-1/file`, () => new HttpResponse('xlsx')),
    );
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: 'do export' }));
    const card = await screen.findByRole('region', { name: 'Excel export' });
    await within(card).findByText('Your workbook is ready');
    expect(card).toHaveTextContent('ventas.xlsx · 48 KB · version 7');
    expect(card).toHaveTextContent('Kept until');
    await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(1));
  });

  it('offers a finished workbook without downloading it, and stays closed once closed', async () => {
    serve({ export: exportJob({ progress: ended('completed'), file: FILE }) });
    server.use(http.get(`${BASE}/jobs/e-1/file`, () => new HttpResponse('xlsx')));
    const user = userEvent.setup();
    const { unmount } = show();
    await screen.findByText('Your workbook is ready');
    expect(saveBlob).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('Your workbook is ready')).not.toBeInTheDocument();
    unmount();
    show();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('Your workbook is ready')).not.toBeInTheDocument();
  });

  it('says why an export failed, never the code, and tries again', async () => {
    serve({ export: exportJob({ progress: ended('failed', { errorCode: 'subject_deleting' }) }) });
    const again = vi.fn();
    server.use(
      http.post(`${BASE}/export`, () => {
        again();
        return HttpResponse.json({ data: { jobId: 'e-2', progress: progress() } }, { status: 202 });
      }),
    );
    const user = userEvent.setup();
    show();
    const card = await screen.findByRole('region', { name: 'Excel export' });
    expect(card).toHaveTextContent(EXCEL_CODES.subject_deleting);
    expect(card).not.toHaveTextContent('subject_deleting');
    await user.click(within(card).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(again).toHaveBeenCalled());
  });

  it('says a stopped export was stopped', async () => {
    serve({ export: exportJob({ progress: ended('cancelled') }) });
    show();
    expect(await screen.findByText('The export was stopped')).toBeInTheDocument();
  });

  it('says that a lost connection stops nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    server.use(
      http.get(`${BASE}/jobs/latest`, ({ request }) => (request.url.includes('kind=export') ? HttpResponse.json({ data: exportJob() }) : notFound())),
      http.get(`${BASE}/jobs/e-1`, () => HttpResponse.error()),
    );
    show();
    await screen.findByText('Preparing your Excel workbook');
    for (let i = 0; i < 6; i++) await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(await screen.findByText(/This does not stop the export\./)).toBeInTheDocument();
  });

  it('says that a lost connection does not stop the check, in the check view', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const running = checkJob({ progress: progress({ kind: 'excel_check' }, CHECK_KEYS) }, null);
    server.use(
      http.get(`${BASE}/jobs/latest`, ({ request }) => (request.url.includes('kind=check') ? HttpResponse.json({ data: running }) : notFound())),
      http.get(`${BASE}/jobs/c-1`, () => HttpResponse.error()),
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    show();
    await user.click(await screen.findByRole('button', { name: 'See progress' }));
    const dialog = screen.getByRole('dialog', { name: 'Import into Ventas' });
    for (let i = 0; i < 6; i++) await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(await within(dialog).findByText(/This does not stop the check\./)).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('does not stop the import');
  });
});

describe('Excel import', () => {
  it('opens the file chooser from the keyboard, with Enter and with Space', async () => {
    serve({});
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: 'do import' }));
    const dialog = screen.getByRole('dialog', { name: 'Import into Ventas' });
    const opened = vi.spyOn(screen.getByLabelText<HTMLInputElement>('Excel workbook file'), 'click');
    const button = within(dialog).getByRole('button', { name: 'Choose a file' });
    for (let i = 0; i < 20 && document.activeElement !== button; i++) await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(opened).toHaveBeenCalledTimes(1);
    await user.keyboard(' ');
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it('asks for the kind of file, the file and the mode, then shows the check', async () => {
    serve({});
    const sent = vi.fn();
    server.use(
      http.post(`${BASE}/check`, async ({ request }) => {
        sent(await request.text());
        return HttpResponse.json({ data: { jobId: 'c-1', progress: progress({ kind: 'excel_check' }, CHECK_KEYS) } }, { status: 202 });
      }),
      http.get(`${BASE}/jobs/c-1`, () => HttpResponse.json({ data: checkJob({ progress: progress({ kind: 'excel_check' }, CHECK_KEYS) }, null) })),
    );
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: 'do import' }));
    const dialog = screen.getByRole('dialog', { name: 'Import into Ventas' });
    const go = within(dialog).getByRole('button', { name: 'Check the file' });
    expect(go).toBeDisabled();
    expect(within(dialog).getByRole('radio', { name: 'Merge' })).toBeChecked();
    pick('data.csv');
    expect(within(dialog).getByText('Choose an .xlsx file.')).toBeInTheDocument();
    pick();
    await user.click(within(dialog).getByRole('radio', { name: 'Replace' }));
    await user.click(go);
    await within(dialog).findByText('Checking your workbook');
    for (const title of ['Read the workbook', 'Check each row', 'Check the whole model', 'Look up the tables', 'Compare with the model']) {
      expect(dialog).toHaveTextContent(title);
    }
    expect(sent.mock.calls[0][0]).toContain('replace');
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    // Closing stops nothing: the page says it goes on
    expect(await screen.findByRole('button', { name: 'See progress' })).toBeInTheDocument();
  });

  it('opens the YAML dialog for YAML or JSON', async () => {
    serve({});
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: 'do import' }));
    await user.click(screen.getByRole('button', { name: 'YAML or JSON' }));
    expect(onYaml).toHaveBeenCalled();
  });

  const seeResult = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: 'See the result' }));
    return screen.findByRole('dialog', { name: 'Import into Ventas' });
  };

  it('keeps a finished check for later, then previews every change and imports', async () => {
    const jobs: { check: ExcelJob; import?: ExcelJob } = { check: checkJob() };
    serve(jobs);
    const body = vi.fn();
    server.use(
      http.post(`${BASE}/import`, async ({ request }) => {
        body(await request.json());
        jobs.import = {
          jobId: 'i-1',
          kind: 'import',
          progress: ended('completed', { kind: 'excel_import' }, ['read_file', 'save']),
          report: report({ modelVersion: 8, needsReview: 2 }),
          file: null,
        };
        return HttpResponse.json({ data: { jobId: 'i-1', progress: progress({ kind: 'excel_import' }, ['read_file', 'save']) } }, { status: 202 });
      }),
    );
    const user = userEvent.setup();
    show();
    expect(await screen.findByText('Your check is ready')).toBeInTheDocument();
    const dialog = await seeResult(user);
    expect(within(dialog).getByRole('list', { name: 'Totals' })).toHaveTextContent('1Added1Changed1Renamed0Removed');
    expect(dialog).toHaveTextContent('Order › Order total');
    expect(dialog).toHaveTextContent('was “Total due”. 1 metric follows the new name');
    expect(dialog).toHaveTextContent('Description, Synonyms');
    expect(dialog).toHaveTextContent('Fields, row 18');
    expect(dialog).toHaveTextContent('All 3 are saved together, as version 8.');
    await user.click(within(dialog).getByRole('button', { name: 'Import 3 changes' }));
    expect(await screen.findByText('Imported 3 changes')).toBeInTheDocument();
    expect(body).toHaveBeenCalledWith({ checkJobId: 'c-1' });
    expect(screen.getByText(/The model is now version 8\. The 2 new items wait for a review\./)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'See the changes' })).toHaveAttribute('href', '/semantic-models/m-1/history/8');
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it('says which concepts lose their data, and on the button (#1512)', async () => {
    const impact = {
      concepts: [{ ontologyId: 'o-1', ontologyName: 'Ventas', name: 'Order', displayName: 'Order', reason: 'field_renamed' as const, table: 'Order', renamedTo: 'Order total' }],
      verifiedQueries: 0,
      ontologiesToRebuild: [{ id: 'o-1', name: 'Ventas' }],
      hidden: { concepts: 1, verifiedQueries: 0, ontologies: 1 },
    };
    serve({ check: checkJob({}, report({ impact })) });
    const user = userEvent.setup();
    show();
    const dialog = await seeResult(user);
    expect(within(dialog).getByRole('region', { name: 'Concepts that lose their data' })).toHaveTextContent('and 1 concept in ontologies you cannot see');
    expect(within(dialog).getByRole('button', { name: 'Import and affect 2 concepts' })).toBeEnabled();
    expect(within(dialog).queryByRole('button', { name: 'Import 3 changes' })).not.toBeInTheDocument();
  });

  it('shows five changes and then the rest', async () => {
    const changes = Array.from({ length: 12 }, (_, i) => ({ kind: 'metric', key: `M${i}`, change: 'added' as const, fields: [], sheet: 'Metrics', row: i + 2, changedSince: false }));
    serve({ check: checkJob({}, report({ changes, changesTotal: 12, counts: { metric: counts({ added: 12 }) } })) });
    const user = userEvent.setup();
    show();
    const dialog = await seeResult(user);
    expect(dialog).not.toHaveTextContent('M7');
    await user.click(within(dialog).getByRole('button', { name: 'Show 7 more changes' }));
    expect(dialog).toHaveTextContent('M11');
  });

  it('says when the workbook changes nothing, with only Close', async () => {
    serve({ check: checkJob({}, report({ counts: { field: counts() }, changes: [], changesTotal: 0 })) });
    const user = userEvent.setup();
    show();
    const dialog = await seeResult(user);
    expect(dialog).toHaveTextContent('This workbook changes nothing.');
    expect(within(dialog).queryByRole('button', { name: /^Import/ })).not.toBeInTheDocument();
  });

  it('lists the rows to fix, grouped by sheet, with import off', async () => {
    const problems = [
      { severity: 'error' as const, code: 'CELL_REQUIRED', sheet: 'Metrics', row: 18, column: 'Expression', message: '' },
      { severity: 'error' as const, code: 'NEVER_HEARD_OF', sheet: 'Fields', row: 2, column: 'Name', message: '' },
    ];
    serve({ check: checkJob({}, report({ valid: false, problems, problemsTotal: 2 })) });
    const user = userEvent.setup();
    show();
    const dialog = await seeResult(user);
    expect(dialog).toHaveTextContent('2 rows need fixing');
    expect(dialog).toHaveTextContent('Nothing was changed in Knecta.');
    expect(dialog).toHaveTextContent(PROBLEM_CODES.CELL_REQUIRED);
    expect(dialog).toHaveTextContent(UNKNOWN_PROBLEM);
    expect(dialog).not.toHaveTextContent('NEVER_HEARD_OF');
    expect(within(dialog).getByRole('button', { name: 'Import' })).toBeDisabled();
    expect(dialog).toHaveTextContent('Import is off until every row is fixed.');
  });

  const outdated = { fileVersion: 7, currentVersion: 9, changedByTotal: 7, marked: true, changedBy: [{ displayName: 'María López', at: '2026-12-14T12:00:00Z' }, { displayName: null, at: '2026-12-15T12:00:00Z' }] };

  it('asks for a look at an outdated file before importing it', async () => {
    const changes = report().changes!.map((c, i) => ({ ...c, changedSince: i === 1 }));
    serve({ check: checkJob({}, report({ outdated, changes })) });
    const body = vi.fn();
    server.use(
      http.post(`${BASE}/import`, async ({ request }) => {
        body(await request.json());
        return HttpResponse.json({ data: { jobId: 'i-1', progress: progress({ kind: 'excel_import' }, ['save']) } }, { status: 202 });
      }),
      http.get(`${BASE}/jobs/i-1`, () => HttpResponse.json({ data: { jobId: 'i-1', kind: 'import', progress: progress({ kind: 'excel_import', canCancel: false }, ['read_file', 'save']), report: null, file: null } })),
    );
    const user = userEvent.setup();
    show();
    const dialog = await seeResult(user);
    expect(dialog).toHaveTextContent('The model changed after this file was exported');
    expect(dialog).toHaveTextContent('The file is from version 7. The model is now version 9.');
    expect(dialog).toHaveTextContent(/María López on .*14.*, someone on .*15.* and 5 others/);
    expect(dialog).toHaveTextContent('also changed in Knecta since the export');
    expect(within(dialog).getByRole('button', { name: 'Export the current version' })).toBeInTheDocument();
    const go = within(dialog).getByRole('button', { name: 'Import 3 changes' });
    expect(go).toBeDisabled();
    expect(dialog).toHaveTextContent('Tick the box to import.');
    await user.click(within(dialog).getByRole('checkbox', { name: 'I looked at the changes below' }));
    await user.click(go);
    // The save cannot be stopped
    await within(dialog).findByText('Saving cannot be stopped.');
    expect(within(dialog).queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    expect(body).toHaveBeenCalledWith({ checkJobId: 'c-1', acceptOutdated: true });
  });

  it('says when it cannot tell what changed since', async () => {
    serve({ check: checkJob({}, report({ outdated: { ...outdated, marked: false } })) });
    const user = userEvent.setup();
    show();
    expect(await seeResult(user)).toHaveTextContent('Knecta cannot tell which elements changed since.');
  });

  it('names the counts before it removes anything', async () => {
    const r = report({
      mode: 'replace',
      counts: { metric: counts({ removed: 2 }) },
      changes: [{ kind: 'metric', key: 'Old', change: 'removed', fields: [], sheet: 'Metrics', row: null, changedSince: false }],
    });
    serve({ check: checkJob({}, r) });
    const post = vi.fn();
    server.use(
      http.post(`${BASE}/import`, () => {
        post();
        return HttpResponse.json({ code: 'WORKBOOK_OUTDATED', message: 'x' }, { status: 409 });
      }),
    );
    const user = userEvent.setup();
    show();
    const dialog = await seeResult(user);
    await user.click(within(dialog).getByRole('button', { name: 'Import 2 changes' }));
    const ask = screen.getByRole('dialog', { name: 'Remove 2 metrics?' });
    expect(post).not.toHaveBeenCalled();
    await user.click(within(ask).getByRole('button', { name: 'Import and remove' }));
    expect(await screen.findByText(EXCEL_CODES.WORKBOOK_OUTDATED)).toBeInTheDocument();
  });

  it('says why a check failed', async () => {
    serve({ check: checkJob({ progress: ended('failed', { errorCode: 'workbook_not_knecta' }, CHECK_KEYS) }, null) });
    const user = userEvent.setup();
    show('/semantic-models/m-1?excel=c-1');
    expect(await screen.findByText(EXCEL_CODES.workbook_not_knecta)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Choose another file' }));
    expect(screen.getByRole('button', { name: 'Check the file' })).toBeInTheDocument();
  });

  const importJob = (over: Partial<ExcelJob> = {}): ExcelJob => ({ jobId: 'i-1', kind: 'import', progress: progress({ kind: 'excel_import' }, ['read_file', 'save']), report: null, file: null, ...over });
  const address = () => screen.getByTestId('search').textContent;

  it.each([
    ['a running check', { check: checkJob({ progress: progress({ kind: 'excel_check' }, CHECK_KEYS) }, null) }, 'c-1', 'Checking your workbook'],
    ['a check with its preview', { check: checkJob() }, 'c-1', 'What will change'],
    ['a running import', { import: importJob() }, 'i-1', 'Importing your workbook'],
  ])('shows %s again after a reload while its link has the dialog open, and not once it is closed', async (_what, jobs, id, text) => {
    serve(jobs);
    const user = userEvent.setup();
    const route = `/semantic-models/m-1?tab=runs&excel=${id}`;
    const first = show(route);
    expect(await screen.findByRole('dialog', { name: 'Import into Ventas' })).toHaveTextContent(text);
    expect(address()).toBe(`?tab=runs&excel=${id}`);
    first.unmount();

    show(route);
    const dialog = await screen.findByRole('dialog', { name: 'Import into Ventas' });
    expect(dialog).toHaveTextContent(text);
    await user.click(within(dialog).getByRole('button', { name: /^(Close|Cancel)$/ }));
    await waitFor(() => expect(address()).toBe('?tab=runs'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows the check of a link once and keeps it in StrictMode', async () => {
    serve({ check: checkJob() });
    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
      { wrapperOptions: { route: '/semantic-models/m-1?excel=c-1' } },
    );
    expect(await screen.findByRole('dialog', { name: 'Import into Ventas' })).toHaveTextContent('What will change');
    expect(address()).toBe('?excel=c-1');
  });

  it.each([
    ['an export', { export: exportJob() }, 'e-1'],
    ['an import that was completed', { import: importJob({ progress: ended('completed', { kind: 'excel_import' }, ['save']), report: report() }) }, 'i-1'],
  ])('takes the link to %s out at once, with no dialog', async (_what, jobs, id) => {
    serve(jobs);
    show(`/semantic-models/m-1?excel=${id}`);
    await waitFor(() => expect(address()).toBe(''));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('takes the link out when another file is checked, with the dialog still open', async () => {
    const jobs: { check: ExcelJob } = { check: checkJob() };
    serve(jobs);
    server.use(
      http.post(`${BASE}/check`, () => {
        jobs.check = checkJob({ jobId: 'c-2' });
        return HttpResponse.json({ data: { jobId: 'c-2', progress: progress({ kind: 'excel_check' }, CHECK_KEYS) } }, { status: 202 });
      }),
    );
    const user = userEvent.setup();
    show('/semantic-models/m-1?excel=c-1');
    const dialog = await screen.findByRole('dialog', { name: 'Import into Ventas' });
    await user.click(await within(dialog).findByRole('button', { name: 'Choose another file' }));
    expect(address()).toBe('?excel=c-1');
    pick();
    await user.click(within(dialog).getByRole('button', { name: 'Check the file' }));
    await waitFor(() => expect(address()).toBe(''));
    expect(await within(dialog).findByText('What will change')).toBeInTheDocument();
  });

  it('takes the link out when the import of its check starts, with the dialog still open', async () => {
    const jobs: { check: ExcelJob; import?: ExcelJob } = { check: checkJob() };
    serve(jobs);
    server.use(
      http.post(`${BASE}/import`, () => {
        jobs.import = importJob();
        return HttpResponse.json({ data: { jobId: 'i-1', progress: jobs.import.progress } }, { status: 202 });
      }),
    );
    const user = userEvent.setup();
    show('/semantic-models/m-1?excel=c-1');
    const dialog = await screen.findByRole('dialog', { name: 'Import into Ventas' });
    await user.click(await within(dialog).findByRole('button', { name: 'Import 3 changes' }));
    await waitFor(() => expect(address()).toBe(''));
    expect(dialog).toHaveTextContent('Importing your workbook');
  });

  it('ignores a link to a job that is gone', async () => {
    serve({});
    show('/semantic-models/m-1?excel=nope');
    await waitFor(() => expect(screen.getByTestId('search')).toBeEmptyDOMElement());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('reads nothing of imports and has no import dialog without the permission', async () => {
    const asked: string[] = [];
    server.use(
      http.get(`${BASE}/jobs/latest`, ({ request }) => {
        asked.push(new URL(request.url).searchParams.get('kind')!);
        return notFound();
      }),
    );
    const user = userEvent.setup();
    show('/semantic-models/m-1', false);
    await user.click(screen.getByRole('button', { name: 'do import' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(asked).toEqual(['export']);
  });
});

describe('a new model from a workbook', () => {
  function NewHarness() {
    const excel = useExcelPanel(newModelExcelSubject, { enabled: true, canImport: true, Dialog: NewModelExcelDialog, onImported });
    return (
      <>
        <button onClick={excel.openImport}>do import</button>
        {excel.status}
        {excel.dialog}
      </>
    );
  }

  it('asks for a name, then for the connection of an unknown source, and checks again', async () => {
    const jobs: { check?: ExcelJob } = {};
    serve(jobs, '*/api/semantic-models/excel');
    const bodies: string[] = [];
    server.use(
      http.get('*/api/catalog/connections', () =>
        HttpResponse.json({ data: [{ id: 'conn-1', name: 'sales', dbType: 'postgresql', databaseName: 'sales', capabilities: { discovery: true } }] }),
      ),
      http.get('*/api/catalog/connections/conn-1/tree', () =>
        HttpResponse.json({ data: { databases: [{ name: 'sales', default: true }], listing: { status: 'complete' } } }),
      ),
      http.post('*/api/semantic-models/excel/check', async ({ request }) => {
        bodies.push(await request.text());
        jobs.check =
          bodies.length === 1
            ? checkJob({}, report({ valid: false, unmapped: [{ key: 'sales', datasets: ['Order'], databases: ['sales'] }], mode: null }))
            : checkJob({ jobId: 'c-2' }, report({ mode: null, unmapped: [] }));
        return HttpResponse.json({ data: { jobId: jobs.check.jobId, progress: progress({ kind: 'excel_check' }, CHECK_KEYS) } }, { status: 202 });
      }),
    );
    const user = userEvent.setup();
    render(<NewHarness />);
    await user.click(screen.getByRole('button', { name: 'do import' }));
    const dialog = screen.getByRole('dialog', { name: 'New semantic model from a file' });
    expect(within(dialog).queryByRole('radio', { name: 'Merge' })).not.toBeInTheDocument();
    pick('Ventas.xlsx');
    expect(within(dialog).getByRole('textbox', { name: /Name of the model/ })).toHaveValue('Ventas');
    await user.click(within(dialog).getByRole('button', { name: 'Check the file' }));
    const again = await within(dialog).findByRole('button', { name: 'Check again' });
    await waitFor(() => expect(again).toBeEnabled());
    await user.click(again);
    await within(dialog).findByRole('button', { name: 'Import 3 changes' });
    expect(bodies[1]).toContain('c-1');
    expect(bodies[1]).toContain('conn-1');
    expect(bodies[1]).toContain('Ventas');
  });
});

describe('a link to the import of a new model', () => {
  function LinkHarness() {
    const navigate = useNavigate();
    const { pathname, search } = useLocation();
    const excel = useExcelPanel(newModelExcelSubject, {
      enabled: pathname === '/semantic-models',
      canImport: true,
      Dialog: NewModelExcelDialog,
      onImported: (job) => navigate(`/semantic-models/${job.semanticModelId}`),
    });
    return (
      <>
        <output data-testid="where">{pathname + search}</output>
        {excel.dialog}
      </>
    );
  }
  const imported: ExcelJob = { jobId: 'i-1', kind: 'import', semanticModelId: 'm-9', progress: ended('completed', { kind: 'excel_import' }, ['save']), report: report(), file: null };

  it('opens the new model when the import has ended', async () => {
    serve({ import: imported }, '*/api/semantic-models/excel');
    render(<LinkHarness />, { wrapperOptions: { route: '/semantic-models?excel=i-1' } });
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/semantic-models/m-9'));
  });

  it('keeps the link while the import runs, then opens the new model', async () => {
    const jobs = { import: { ...imported, progress: progress({ kind: 'excel_import' }, ['read_file', 'save']) } };
    serve(jobs, '*/api/semantic-models/excel');
    render(<LinkHarness />, { wrapperOptions: { route: '/semantic-models?excel=i-1' } });
    expect(await screen.findByRole('dialog')).toHaveTextContent('Importing your workbook');
    expect(screen.getByTestId('where').textContent).toBe('/semantic-models?excel=i-1');
    jobs.import = imported;
    // The next poll
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/semantic-models/m-9'), { timeout: 5000 });
  }, 10_000);
});

describe('a new model from a workbook: what the API can answer', () => {
  function NewHarness() {
    const excel = useExcelPanel(newModelExcelSubject, { enabled: true, canImport: true, Dialog: NewModelExcelDialog, onImported });
    return (
      <>
        <button onClick={excel.openImport}>do import</button>
        {excel.status}
        {excel.dialog}
      </>
    );
  }

  const jobs: { check?: ExcelJob } = {};
  let bodies: string[] = [];
  let imports: Record<string, unknown>[] = [];

  function setup(reports: ExcelReport[]) {
    delete jobs.check;
    bodies = [];
    imports = [];
    serve(jobs, '*/api/semantic-models/excel');
    server.use(
      http.get('*/api/catalog/connections', () =>
        HttpResponse.json({ data: [{ id: 'conn-1', name: 'sales', dbType: 'postgresql', databaseName: 'sales', capabilities: { discovery: true } }] }),
      ),
      http.get('*/api/catalog/connections/conn-1/tree', () =>
        HttpResponse.json({ data: { databases: [{ name: 'sales', default: true }], listing: { status: 'complete' } } }),
      ),
      http.post('*/api/semantic-models/excel/check', async ({ request }) => {
        bodies.push(await request.text());
        jobs.check = checkJob({ jobId: `c-${bodies.length}` }, reports[bodies.length - 1]);
        return HttpResponse.json({ data: { jobId: jobs.check.jobId, progress: progress({ kind: 'excel_check' }, CHECK_KEYS) } }, { status: 202 });
      }),
      http.post('*/api/semantic-models/excel/import', async ({ request }) => {
        imports.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ code: 'CHECK_HAS_PROBLEMS', message: 'x' }, { status: 409 });
      }),
    );
  }

  async function checkFile(user: ReturnType<typeof userEvent.setup>) {
    render(<NewHarness />);
    await user.click(screen.getByRole('button', { name: 'do import' }));
    const dialog = screen.getByRole('dialog', { name: 'New semantic model from a file' });
    pick('Ventas.xlsx');
    await user.click(within(dialog).getByRole('button', { name: 'Check the file' }));
    return dialog;
  }

  const fresh = (over: Partial<ExcelReport> = {}) => report({ mode: 'merge', choices: { name: 'Ventas' }, ...over });
  const field = (body: string, name: string) => new RegExp(`name="${name}"\r\n\r\n([^\r]*)`).exec(body)?.[1];

  it('checks an unmapped source and the datasets that name none again, without a second upload', async () => {
    setup([
      fresh({
        valid: false,
        problems: [],
        unmapped: [
          { key: 'sales', datasets: ['Order'], databases: ['sales'] },
          { key: '', datasets: ['Note'], databases: [] },
        ],
      }),
      fresh(),
    ]);
    const user = userEvent.setup();
    const dialog = await checkFile(user);
    const again = await within(dialog).findByRole('button', { name: 'Check again' });
    expect(within(dialog).queryByRole('button', { name: /^Import/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('list', { name: 'Rows to fix' })).not.toBeInTheDocument();
    // Datasets without a source state nothing: the person chooses their connection
    await user.click(within(dialog).getByRole('combobox', { name: 'Connection for datasets without a source' }));
    await user.click(screen.getByRole('option', { name: /sales/ }));
    await waitFor(() => expect(again).toBeEnabled());
    await user.click(again);
    await within(dialog).findByRole('button', { name: 'Import 3 changes' });
    expect(field(bodies[1], 'checkJobId')).toBe('c-1');
    expect(bodies[1]).not.toContain('name="file"');
    expect(field(bodies[1], 'name')).toBe('Ventas');
    expect(JSON.parse(field(bodies[1], 'sourceMap')!)).toEqual({ sales: { connectionId: 'conn-1', database: 'sales' } });
    expect(JSON.parse(field(bodies[1], 'defaultSource')!)).toEqual({ connectionId: 'conn-1', database: 'sales' });

    await user.click(within(dialog).getByRole('button', { name: 'Import 3 changes' }));
    expect(await within(dialog).findByText(codeText('CHECK_HAS_PROBLEMS'))).toBeInTheDocument();
    expect(imports[0]).toMatchObject({ checkJobId: 'c-2', name: 'Ventas', sourceMap: { sales: { connectionId: 'conn-1' } } });
  });

  it('lets a source over several databases keep them', async () => {
    const problem = { severity: 'error' as const, code: 'SOURCE_SEVERAL_DATABASES', sheet: null, row: null, column: null, message: 'The source covers 2 databases.' };
    setup([
      fresh({
        valid: false,
        problems: [problem],
        problemsTotal: 1,
        severalDatabases: [{ key: 'sales', databases: ['sales', 'archive'] }],
        choices: { name: 'Ventas', sourceMap: { sales: { connectionId: 'conn-1', database: 'sales' } } },
      }),
      fresh(),
    ]);
    const user = userEvent.setup();
    const dialog = await checkFile(user);
    const again = await within(dialog).findByRole('button', { name: 'Check again' });
    expect(within(dialog).getByText('The source covers 2 databases.')).toBeInTheDocument();
    expect(within(dialog).getByText('It keeps its databases.')).toBeInTheDocument();
    await waitFor(() => expect(again).toBeEnabled());
    await user.click(again);
    await within(dialog).findByRole('button', { name: 'Import 3 changes' });
    expect(JSON.parse(field(bodies[1], 'sourceMap')!)).toEqual({ sales: { connectionId: 'conn-1', database: null } });
  });

  it('shows the rows to fix beside the source question', async () => {
    const problem = { severity: 'error' as const, code: 'CELL_REQUIRED', sheet: 'Fields', row: 4, column: 'Name', message: 'Fill in the name.' };
    setup([fresh({ valid: false, problems: [problem], problemsTotal: 1, unmapped: [{ key: 'sales', datasets: ['Order'], databases: ['sales'] }] })]);
    const dialog = await checkFile(userEvent.setup());
    await within(dialog).findByRole('button', { name: 'Check again' });
    expect(within(dialog).getByText('Fill in the name.')).toBeInTheDocument();
  });

  it('keeps the name field in the report, and imports under a changed name', async () => {
    setup([fresh({ databasesChanged: [{ from: 'dev', to: 'prod', datasets: 2 }] })]);
    const user = userEvent.setup();
    const dialog = await checkFile(user);
    const importButton = await within(dialog).findByRole('button', { name: 'Import 3 changes' });
    expect(within(dialog).getByText('2 datasets will read the database prod in place of dev.')).toBeInTheDocument();
    const name = within(dialog).getByRole('textbox', { name: /Name of the model/ });
    await user.clear(name);
    await user.type(name, 'Ventas 2');
    await user.click(importButton);
    await waitFor(() => expect(imports).toHaveLength(1));
    expect(imports[0]).toMatchObject({ checkJobId: 'c-1', name: 'Ventas 2' });
  });

  it('opens a waiting check again with what it was asked, and keeps the earlier answers', async () => {
    setup([fresh()]);
    jobs.check = checkJob(
      { jobId: 'c-0' },
      fresh({
        valid: false,
        unmapped: [{ key: 'hr', datasets: ['People'], databases: ['sales'] }],
        choices: { name: 'Ventas', sourceMap: { sales: { connectionId: 'conn-1', database: 'sales' } } },
      }),
    );
    const user = userEvent.setup();
    render(<NewHarness />);
    await user.click(await screen.findByRole('button', { name: 'See the result' }));
    const dialog = screen.getByRole('dialog', { name: 'New semantic model from a file' });
    expect(within(dialog).getByRole('textbox', { name: /Name of the model/ })).toHaveValue('Ventas');
    await user.click(within(dialog).getByRole('combobox', { name: 'Connection for hr' }));
    await user.click(screen.getByRole('option', { name: /sales/ }));
    const again = within(dialog).getByRole('button', { name: 'Check again' });
    await waitFor(() => expect(again).toBeEnabled());
    await user.click(again);
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(field(bodies[0], 'checkJobId')).toBe('c-0');
    expect(Object.keys(JSON.parse(field(bodies[0], 'sourceMap')!))).toEqual(['sales', 'hr']);
  });

  it.each([
    [409, 'SEMANTIC_MODEL_NAME_TAKEN', codeText('SEMANTIC_MODEL_NAME_TAKEN')],
    [409, 'CHECK_NOT_COMPLETED', codeText('CHECK_NOT_COMPLETED')],
    [409, 'EXCEL_JOB_RUNNING', codeText('EXCEL_JOB_RUNNING')],
    [422, 'SOURCE_NOT_DISCOVERABLE', codeText('SOURCE_NOT_DISCOVERABLE')],
    [413, 'PAYLOAD_TOO_LARGE', codeText('workbook_too_large')],
    [429, 'RATE_LIMITED', 'Too many tries in one minute. Wait a moment and try again.'],
  ])('says why a check is refused: %s %s', async (status, code, sentence) => {
    setup([]);
    server.use(http.post('*/api/semantic-models/excel/check', () => HttpResponse.json({ code, message: 'raw' }, { status })));
    const dialog = await checkFile(userEvent.setup());
    expect(await within(dialog).findByText(sentence)).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: /Name of the model/ })).toHaveValue('Ventas');
  });
});

describe('what a screen reader is told', () => {
  it('reads the progress of an export, and of a check and an import, as a status', async () => {
    serve({ export: exportJob(), check: checkJob({ progress: progress({ kind: 'excel_check' }, CHECK_KEYS) }, null) });
    const user = userEvent.setup();
    show();
    const card = await screen.findByRole('region', { name: 'Excel export' });
    expect(within(card).getByRole('status')).toHaveTextContent('Step 2 of 3: Write the workbook');
    await user.click(await screen.findByRole('button', { name: 'See progress' }));
    const dialog = screen.getByRole('dialog', { name: 'Import into Ventas' });
    expect(within(dialog).getByRole('status')).toHaveTextContent('Step 2 of 5: Check each row');
  });

  it('reads the progress of an import as a status', async () => {
    serve({ import: { jobId: 'i-1', kind: 'import', progress: progress({ kind: 'excel_import' }, ['read_file', 'save']), report: null, file: null } });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'See progress' }));
    const dialog = screen.getByRole('dialog', { name: 'Import into Ventas' });
    expect(within(dialog).getByRole('status')).toHaveTextContent('Step 2 of 2: Save the changes');
  });

  it.each([
    ['a ready workbook', { export: exportJob({ progress: ended('completed'), file: FILE }) }, 'Excel export', 'Your workbook is ready'],
    ['a failed export', { export: exportJob({ progress: ended('failed', { errorCode: 'internal' }) }) }, 'Excel export', EXCEL_CODES.internal],
    ['an import', { import: { jobId: 'i-1', kind: 'import' as const, progress: ended('completed', { kind: 'excel_import' }, ['save']), report: report(), file: null } }, 'Excel import', 'Imported 3 changes'],
  ])('reads the outcome of %s as a status', async (_what, jobs, label, text) => {
    serve(jobs);
    show();
    const card = await screen.findByRole('region', { name: label });
    expect(within(card).getByRole('status')).toHaveTextContent(text);
    // The card's title stays a heading: the live region is around it, not instead of it
    expect(within(card).getByRole('heading', { level: 2 })).toBeInTheDocument();
  });

  it('reads a refused export as an alert', async () => {
    serve({});
    server.use(http.post(`${BASE}/export`, () => HttpResponse.json({ code: 'MODEL_EMPTY', message: 'x' }, { status: 409 })));
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: 'do export' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(EXCEL_CODES.MODEL_EMPTY);
  });

  it('reads a wrong file and a refused check as alerts', async () => {
    serve({});
    server.use(http.post(`${BASE}/check`, () => HttpResponse.json({ code: 'EXCEL_JOB_RUNNING', message: 'x' }, { status: 409 })));
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: 'do import' }));
    const dialog = screen.getByRole('dialog', { name: 'Import into Ventas' });
    pick('data.csv');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Choose an .xlsx file.');
    pick();
    await user.click(within(dialog).getByRole('button', { name: 'Check the file' }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(EXCEL_CODES.EXCEL_JOB_RUNNING));
  });

  it.each([
    ['a failed check', checkJob({ progress: ended('failed', { errorCode: 'workbook_unreadable' }, CHECK_KEYS) }, null), EXCEL_CODES.workbook_unreadable],
    ['rows to fix', checkJob({}, report({ valid: false, problems: [{ severity: 'error', code: 'CELL_REQUIRED', sheet: 'Fields', row: 2, column: 'Name', message: '' }], problemsTotal: 1 })), '1 row needs fixing'],
  ])('reads %s as an alert', async (_what, check, text) => {
    serve({ check });
    show('/semantic-models/m-1?excel=c-1');
    const dialog = await screen.findByRole('dialog', { name: 'Import into Ventas' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(text);
  });
});

describe('the words', () => {
  it('has a sentence for every step, code and row problem, and shows none as it is', () => {
    for (const key of ['read_content', 'write_workbook', 'store_file', 'read_file', 'check_rows', 'check_document', 'look_up_tables', 'compare', 'save', 'update_graph']) {
      expect(excelStepTitle(key)).not.toBe(UNKNOWN_STEP);
    }
    // The API's own lists (`__tests__/utils/apiCodes.ts`)
    for (const code of [...apiJobCodes(), ...apiRefusalCodes('semantic_model')]) {
      if (code !== 'internal') expect(codeText(code), code).not.toBe(UNKNOWN_CODE);
      expect(codeText(code), code).not.toContain('_');
    }
    for (const code of apiRowProblemCodes()) {
      expect(problemText({ code, message: '' }), code).not.toBe(UNKNOWN_PROBLEM);
    }
    expect(codeText('constructor')).toBe(UNKNOWN_CODE);
    expect(excelStepTitle('toString')).toBe(UNKNOWN_STEP);
    expect(changeDetail({ kind: 'metric', key: 'A', change: 'added', fields: [], sheet: 'Metrics', row: 1, changedSince: false })).toBe('New metric');
    // As the API sends it: titles and column headers
    expect(
      changeDetail({ kind: 'field', key: 'orders.total', previousKey: 'orders.due', title: 'Sales order › Order total', previousTitle: 'Sales order › Total due', change: 'renamed', fields: ['Name', 'AI instructions'], sheet: 'Fields', row: 2, changedSince: false }),
    ).toBe('was “Total due”. AI instructions');
  });

  it.each([
    ['excel_export', 'Preparing an Excel workbook', 'Excel workbook ready', 'write_workbook', 'Write the workbook'],
    ['excel_check', 'Checking an Excel workbook', 'Excel workbook checked', 'check_rows', 'Check each row'],
    ['excel_import', 'Importing an Excel workbook', 'Excel workbook imported', 'save', 'Save the changes'],
  ])('names %s in work in progress', (kind, running, done, key, title) => {
    const job = {
      type: kind,
      id: 'j',
      subject: { kind: 'semantic_model', id: 'm-1', name: 'Ventas' },
      href: '/semantic-models/m-1?excel=j',
      progress: progress({ kind, stepIndex: 1, stepCount: 2 }, [key, 'x']),
    } as MyJob;
    expect(runningTitle(job)).toBe(running);
    expect(stepLine(job)).toBe(`Step 1 of 2 · ${title}`);
    expect(outcomeOf({ ...job, progress: ended('completed', { kind }) }).text).toBe(done);
  });
});
