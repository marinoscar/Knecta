import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';
import DataImportDetailPage from '../../pages/DataImportDetailPage';
import { POLL_FAILING_AFTER, POLL_MAX_WAIT_MS, POLL_MS } from '../../hooks/usePolling';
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

function buildImport(overrides: Partial<DataImport> = {}): DataImport {
  return {
    id: 'import-1',
    name: 'Ventas 2026',
    sourceFileName: 'ventas.xlsx',
    sourceFileType: 'excel',
    sourceFileSizeBytes: 2048,
    sourceStoragePath: 'data-imports/import-1/source/ventas.xlsx',
    status: 'pending',
    config: null,
    parseResult: null,
    outputTables: null,
    totalRowCount: null,
    totalSizeBytes: null,
    errorMessage: null,
    connectionId: null,
    createdByUserId: 'user-1',
    createdAt: '2026-02-01T10:00:00Z',
    updatedAt: '2026-02-01T10:00:00Z',
    ...overrides,
  };
}

function buildRun(overrides: Partial<DataImportRun> = {}): DataImportRun {
  return {
    id: 'run-1',
    importId: 'import-1',
    status: 'converting',
    currentPhase: 'converting',
    progress: { phase: 'converting', tablesDone: 1, tablesTotal: 3, rowsDone: 40 },
    config: null,
    errorMessage: null,
    startedAt: '2026-02-01T10:00:00Z',
    completedAt: null,
    createdByUserId: 'user-1',
    createdAt: '2026-02-01T10:00:00Z',
    updatedAt: '2026-02-01T10:00:00Z',
    ...overrides,
  };
}

const completed = buildRun({
  status: 'completed',
  currentPhase: null,
  progress: { phase: 'connecting', tablesDone: 3, tablesTotal: 3, rowsDone: 120 },
  completedAt: '2026-02-01T10:01:00Z',
});

/** What the API answers; a test changes it to move the import along. */
let dataImport: DataImport;
/** Newest first, as the list of runs answers. */
let runs: DataImportRun[];
/** Requests the page made, by kind. */
let calls: { create: number; stream: number; cancel: number; poll: number };

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  permissions = ['data_imports:read', 'data_imports:write'];
  dataImport = buildImport({ status: 'importing' });
  runs = [buildRun()];
  calls = { create: 0, stream: 0, cancel: 0, poll: 0 };
  server.use(
    http.get('*/api/data-imports/import-1', () => HttpResponse.json({ data: dataImport })),
    http.get('*/api/data-imports/import-1/runs', () =>
      HttpResponse.json({ data: { items: runs, total: runs.length, page: 1, pageSize: 20, totalPages: 1 } }),
    ),
    http.get('*/api/data-imports/runs/run-1', () => {
      calls.poll += 1;
      return HttpResponse.json({ data: runs[0] });
    }),
    http.post('*/api/data-imports/runs/run-1/stream', () => {
      calls.stream += 1;
      return new HttpResponse(null, { status: 504 });
    }),
    http.post('*/api/data-imports/runs/run-1/cancel', () => {
      calls.cancel += 1;
      dataImport = buildImport({ status: 'failed', errorMessage: 'Cancelled' });
      runs = [buildRun({ status: 'cancelled', completedAt: '2026-02-01T10:00:30Z' })];
      return HttpResponse.json({ data: runs[0] }, { status: 202 });
    }),
  );
});

afterEach(() => vi.useRealTimers());

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
const tables = (text: string) => screen.findByText(new RegExp(`^${text} tables`));

function finish() {
  dataImport = buildImport({ status: 'ready', totalRowCount: 120 });
  runs = [completed];
}

describe('DataImportDetailPage with a live run', () => {
  it('shows the progress of a run that started before this page view, until it ends', async () => {
    render(<DataImportDetailPage />);

    expect(await tables('1 / 3')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Import progress' })).toBeInTheDocument();
    expect(screen.getByText('You can leave this page; the import goes on.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /run import/i })).not.toBeInTheDocument();

    finish();
    await wait(POLL_MS);

    expect(await screen.findByText(/import completed successfully/i)).toBeInTheDocument();
    expect(screen.queryByRole('progressbar', { name: 'Import progress' })).not.toBeInTheDocument();
    expect(await screen.findByText('120')).toBeInTheDocument();
    expect(calls.stream).toBe(0);
  });

  it('says that the connection is lost, without calling the import failed, and catches up', async () => {
    render(<DataImportDetailPage />);
    await tables('1 / 3');
    let lost = true;
    server.use(
      http.get('*/api/data-imports/runs/run-1', () =>
        lost ? HttpResponse.error() : HttpResponse.json({ data: buildRun({ progress: { phase: 'uploading', tablesDone: 2, tablesTotal: 3, rowsDone: 120 } }) }),
      ),
    );

    for (let i = 0; i < POLL_FAILING_AFTER; i++) await wait(POLL_MAX_WAIT_MS);

    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    expect(screen.getByText(/this does not stop the import/i)).toBeInTheDocument();
    expect(screen.getByText(/^1 \/ 3 tables/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    lost = false;
    await wait(POLL_MAX_WAIT_MS);

    expect(await tables('2 / 3')).toBeInTheDocument();
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
  });

  it('follows a run it started to its end after the stream drops', async () => {
    dataImport = buildImport({ status: 'ready' });
    runs = [];
    server.use(
      http.post('*/api/data-imports/runs', () => {
        calls.create += 1;
        runs = [buildRun({ status: 'pending', currentPhase: null, progress: null, startedAt: null })];
        return HttpResponse.json({ data: runs[0] }, { status: 201 });
      }),
      http.post('*/api/data-imports/runs/run-1/stream', () => {
        calls.stream += 1;
        runs = [buildRun()];
        return HttpResponse.error();
      }),
    );
    render(<DataImportDetailPage />);

    await user().click(await screen.findByRole('button', { name: /run import/i }));

    expect(await tables('1 / 3')).toBeInTheDocument();
    finish();
    await wait(POLL_MS);
    expect(await screen.findByText(/import completed successfully/i)).toBeInTheDocument();
    expect(calls).toMatchObject({ create: 1, stream: 1 });
  });

  it('follows the live run when "Try again" answers 409', async () => {
    dataImport = buildImport({ status: 'failed', errorMessage: 'bucket gone' });
    runs = [];
    server.use(
      http.post('*/api/data-imports/runs', () => {
        calls.create += 1;
        // Someone else started one meanwhile
        runs = [buildRun()];
        return HttpResponse.json({ code: 'IMPORT_RUN_IN_PROGRESS', message: 'This import is already running.' }, { status: 409 });
      }),
    );
    render(<DataImportDetailPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Import failed: bucket gone');

    await user().click(screen.getByRole('button', { name: 'Try again' }));

    expect(await tables('1 / 3')).toBeInTheDocument();
    expect(screen.queryByText(/bucket gone/)).not.toBeInTheDocument();
    expect(screen.queryByText('This import is already running.')).not.toBeInTheDocument();
    expect(calls.create).toBe(1);
  });

  it('cancels only after the confirmation', async () => {
    const actor = user();
    render(<DataImportDetailPage />);
    await tables('1 / 3');

    await actor.click(screen.getByRole('button', { name: 'Cancel import' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cancel this import?' });
    await actor.click(within(dialog).getByRole('button', { name: 'Keep importing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls.cancel).toBe(0);

    await actor.click(screen.getByRole('button', { name: 'Cancel import' }));
    await actor.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel import' }));

    expect(await screen.findByText('The import was cancelled.')).toBeInTheDocument();
    expect(calls.cancel).toBe(1);
    // The dialog's own button goes with it
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel import' })).not.toBeInTheDocument());
    expect(screen.queryByText(/import failed/i)).not.toBeInTheDocument();
  });

  it('shows why a run with no converted table failed, and tries again', async () => {
    const message = 'None of the tables of this file could be converted.';
    server.use(
      http.post('*/api/data-imports/runs', () => {
        calls.create += 1;
        runs = [buildRun({ id: 'run-2', progress: { phase: 'parsing', tablesDone: 0, tablesTotal: 3, rowsDone: 0 }, currentPhase: 'parsing', status: 'parsing' })];
        return HttpResponse.json({ data: runs[0] }, { status: 201 });
      }),
      http.get('*/api/data-imports/runs/run-2', () => HttpResponse.json({ data: runs[0] })),
    );
    render(<DataImportDetailPage />);
    await tables('1 / 3');

    dataImport = buildImport({ status: 'failed', errorMessage: message });
    runs = [
      buildRun({
        status: 'failed',
        errorMessage: message,
        progress: { phase: 'converting', tablesDone: 3, tablesTotal: 3, rowsDone: 0, code: 'no_table_converted' } as DataImportRun['progress'],
        completedAt: '2026-02-01T10:00:30Z',
      }),
    ];
    await wait(POLL_MS);

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByText(/import completed/i)).not.toBeInTheDocument();

    await user().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('progressbar', { name: 'Import progress' })).toBeInTheDocument();
    expect(calls.create).toBe(1);
  });

  const pending = buildRun({ status: 'pending', currentPhase: null, progress: null, startedAt: null });

  it('starts a waiting run for a person who may write', async () => {
    runs = [pending];
    render(<DataImportDetailPage />);

    await waitFor(() => expect(calls.stream).toBe(1));
  });

  it('only follows a waiting run for a person who may only read', async () => {
    permissions = ['data_imports:read'];
    runs = [pending];
    render(<DataImportDetailPage />);
    expect(await screen.findByText('Waiting to start')).toBeInTheDocument();

    await wait(POLL_MS);
    await wait(POLL_MS);

    await waitFor(() => expect(calls.poll).toBeGreaterThanOrEqual(2));
    expect(calls.stream).toBe(0);
    expect(screen.queryByRole('button', { name: 'Cancel import' })).not.toBeInTheDocument();

    finish();
    await wait(POLL_MS);
    expect(await screen.findByText(/import completed successfully/i)).toBeInTheDocument();
  });
});
