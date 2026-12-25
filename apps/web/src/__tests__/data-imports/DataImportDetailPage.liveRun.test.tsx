import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';
import DataImportDetailPage from '../../pages/DataImportDetailPage';
import { POLL_FAILING_AFTER, POLL_MAX_WAIT_MS, POLL_MS } from '../../hooks/usePolling';
import { IMPORT_PROGRESS, buildDataImport as buildImport, buildImportRun as buildRun, importProgress, importRunSteps } from '../utils/importRuns';
import type { DataImport, DataImportRun } from '../../types';

// The page with the real `useDataImportRun`, against a mocked API (#818).

vi.mock('react-router-dom', async () => ({
  ...(await vi.importActual('react-router-dom')),
  useParams: () => ({ id: 'import-1' }),
}));

let permissions: string[] = [];
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (permission: string) => permissions.includes(permission) }),
}));

const completed = buildRun({
  status: 'completed',
  currentPhase: null,
  progress: IMPORT_PROGRESS.completed,
  completedAt: '2026-02-01T10:02:05Z',
});

/** What the API answers; a test changes it to move the import along. */
let dataImport: DataImport;
/** Newest first, as the list of runs answers. */
let runs: DataImportRun[];
/** Requests the page made, by kind. */
let calls: { create: number; cancel: number; poll: number };

/** Moves the import and its only run on together. */
function setRun(run: DataImportRun, over: Partial<DataImport> = {}) {
  runs = [run];
  const live = ['queued', 'running'].includes(run.progress.status);
  dataImport = buildImport({ status: live ? 'importing' : 'ready', liveRun: live ? run : null, ...over });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  permissions = ['data_imports:read', 'data_imports:write'];
  setRun(buildRun());
  calls = { create: 0, cancel: 0, poll: 0 };
  server.use(
    http.get('*/api/data-imports/import-1', () => HttpResponse.json({ data: dataImport })),
    http.get('*/api/data-imports/import-1/runs', () =>
      HttpResponse.json({ data: { items: runs, total: runs.length, page: 1, pageSize: 20, totalPages: 1 } }),
    ),
    http.get('*/api/data-imports/runs/run-1', () => {
      calls.poll += 1;
      return HttpResponse.json({ data: runs[0] });
    }),
    http.post('*/api/data-imports/runs/run-1/cancel', () => {
      calls.cancel += 1;
      setRun(buildRun({ status: 'cancelled', progress: IMPORT_PROGRESS.cancelled }), { status: 'failed', errorMessage: 'Cancelled' });
      return HttpResponse.json({ data: runs[0] }, { status: 202 });
    }),
  );
});

afterEach(() => vi.useRealTimers());

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
const tables = (text: string) => screen.findByText(new RegExp(`^${text} tables`));
const COMPLETE = 'The import is complete';
const bar = () => screen.queryByRole('progressbar', { name: 'Progress of the import' });

const finish = () => setRun(completed, { totalRowCount: 2410022 });

describe('DataImportDetailPage with a live run', () => {
  it('shows the progress of a run that started before this page view, until it ends', async () => {
    render(<DataImportDetailPage />);

    expect(await tables('3 of 7')).toBeInTheDocument();
    expect(bar()).toBeInTheDocument();
    expect(screen.getByText(/^Started by Lucía Fernández/)).toBeInTheDocument();
    expect(screen.getByText('ventas.xlsx · 2.0 KB')).toBeInTheDocument();
    // Nothing to list before the first import ends
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /run import/i })).not.toBeInTheDocument();

    finish();
    await wait(POLL_MS);

    expect(await screen.findByText(COMPLETE)).toBeInTheDocument();
    expect(bar()).not.toBeInTheDocument();
    expect(await screen.findByText('2,410,022')).toBeInTheDocument();
    expect(screen.queryByText(/^Started by/)).not.toBeInTheDocument();
  });

  it('keeps the tables of the last import on the page while it runs again', async () => {
    const outputTables = [{ tableName: 'ventas_norte', outputPath: 'x', rowCount: 5, columnCount: 2, outputSizeBytes: 10, columns: [] }] as unknown as DataImport['outputTables'];
    setRun(buildRun(), { outputTables });
    render(<DataImportDetailPage />);

    await tables('3 of 7');
    expect(screen.getByText(/ventas_norte/)).toBeInTheDocument();
    expect(screen.getByText(/The tables of the last import stay in use until a new one ends well/)).toBeInTheDocument();
  });

  it('says that the connection is lost, without calling the import failed, and catches up', async () => {
    render(<DataImportDetailPage />);
    await tables('3 of 7');
    let lost = true;
    server.use(
      http.get('*/api/data-imports/runs/run-1', () =>
        lost
          ? HttpResponse.error()
          : HttpResponse.json({ data: buildRun({ progress: importProgress({ stepIndex: 3, steps: importRunSteps(3, 'running', [{}, {}, { done: 2, total: 7 }]) }) }) }),
      ),
    );

    for (let i = 0; i < POLL_FAILING_AFTER; i++) await wait(POLL_MAX_WAIT_MS);

    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    expect(screen.getByText(/this does not stop the import/i)).toBeInTheDocument();
    expect(screen.getByText(/^3 of 7 tables/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    lost = false;
    await wait(POLL_MAX_WAIT_MS);

    expect(await tables('2 of 7')).toBeInTheDocument();
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
  });

  it('follows a run it started to its end', async () => {
    dataImport = buildImport({ status: 'ready' });
    runs = [];
    server.use(
      http.post('*/api/data-imports/runs', () => {
        calls.create += 1;
        setRun(buildRun());
        return HttpResponse.json({ data: buildRun({ status: 'pending', currentPhase: null, progress: IMPORT_PROGRESS.queued, startedAt: null }) }, { status: 201 });
      }),
    );
    render(<DataImportDetailPage />);

    await user().click(await screen.findByRole('button', { name: /run import/i }));

    expect(await screen.findByText('Waiting to start')).toBeInTheDocument();
    await wait(POLL_MS);
    expect(await tables('3 of 7')).toBeInTheDocument();
    finish();
    await wait(POLL_MS);
    expect(await screen.findByText(COMPLETE)).toBeInTheDocument();
    expect(calls.create).toBe(1);
  });

  it('follows the live run when "Try again" answers 409', async () => {
    setRun(buildRun({ id: 'run-0', status: 'failed', errorMessage: 'bucket gone', progress: IMPORT_PROGRESS.failed }), { status: 'failed', errorMessage: 'bucket gone' });
    server.use(
      http.post('*/api/data-imports/runs', () => {
        calls.create += 1;
        // Someone else started one meanwhile
        setRun(buildRun());
        return HttpResponse.json({ code: 'IMPORT_RUN_IN_PROGRESS', message: 'This import is already running.' }, { status: 409 });
      }),
    );
    render(<DataImportDetailPage />);
    expect(await screen.findByText('bucket gone')).toBeInTheDocument();
    // The card offers it: not twice on the page
    expect(screen.queryByRole('button', { name: /run import/i })).not.toBeInTheDocument();

    await user().click(screen.getByRole('button', { name: 'Try again' }));

    expect(await tables('3 of 7')).toBeInTheDocument();
    expect(screen.queryByText(/bucket gone/)).not.toBeInTheDocument();
    expect(screen.queryByText('This import is already running.')).not.toBeInTheDocument();
    expect(calls.create).toBe(1);
  });

  it('cancels only after the confirmation', async () => {
    const actor = user();
    render(<DataImportDetailPage />);
    await tables('3 of 7');

    await actor.click(screen.getByRole('button', { name: 'Cancel the import' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cancel this import?' });
    await actor.click(within(dialog).getByRole('button', { name: 'Keep importing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls.cancel).toBe(0);

    await actor.click(screen.getByRole('button', { name: 'Cancel the import' }));
    await actor.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel the import' }));

    expect(await screen.findByText('The import was cancelled')).toBeInTheDocument();
    expect(calls.cancel).toBe(1);
    // The dialog's own button goes with it
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel the import' })).not.toBeInTheDocument());
    expect(screen.queryByText(/import failed/i)).not.toBeInTheDocument();
  });

  it('shows why a run with no converted table failed, and tries again', async () => {
    const message = 'None of the tables of this file could be converted.';
    server.use(
      http.post('*/api/data-imports/runs', () => {
        calls.create += 1;
        setRun(buildRun({ id: 'run-2', status: 'parsing', progress: importProgress({ stepIndex: 1, steps: importRunSteps(1, 'running') }) }));
        return HttpResponse.json({ data: runs[0] }, { status: 201 });
      }),
      http.get('*/api/data-imports/runs/run-2', () => HttpResponse.json({ data: runs[0] })),
    );
    render(<DataImportDetailPage />);
    await tables('3 of 7');

    setRun(buildRun({ status: 'failed', errorMessage: message, progress: { ...IMPORT_PROGRESS.failed, errorCode: 'no_table_converted' } }), { status: 'failed', errorMessage: message });
    await wait(POLL_MS);

    expect(await screen.findByText('The import failed')).toBeInTheDocument();
    expect(screen.getAllByText(message)).toHaveLength(1);
    expect(screen.queryByText(COMPLETE)).not.toBeInTheDocument();

    await user().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Importing this file')).toBeInTheDocument();
    expect(calls.create).toBe(1);
  });

  it('only follows a run for a person who may only read', async () => {
    permissions = ['data_imports:read'];
    setRun(buildRun({ status: 'pending', currentPhase: null, progress: IMPORT_PROGRESS.queued, startedAt: null }));
    render(<DataImportDetailPage />);
    expect(await screen.findByText('Waiting to start')).toBeInTheDocument();

    await wait(POLL_MS);
    await wait(POLL_MS);

    await waitFor(() => expect(calls.poll).toBeGreaterThanOrEqual(2));
    expect(screen.queryByRole('button', { name: 'Cancel the import' })).not.toBeInTheDocument();

    finish();
    await wait(POLL_MS);
    expect(await screen.findByText(COMPLETE)).toBeInTheDocument();
  });

  it('shows how a partial import ended before this page view, once', async () => {
    setRun(buildRun({ status: 'completed', progress: IMPORT_PROGRESS.partial }), { status: 'partial' });
    let reads = 0;
    server.use(
      http.get('*/api/data-imports/import-1', () => {
        reads += 1;
        return HttpResponse.json({ data: dataImport });
      }),
    );
    render(<DataImportDetailPage />);
    expect(await screen.findByText('Some tables were not imported')).toBeInTheDocument();
    await wait(POLL_MS * 3);
    expect(reads).toBe(1);
  });
});
