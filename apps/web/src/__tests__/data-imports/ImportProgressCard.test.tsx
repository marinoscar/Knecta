import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';
import { IMPORT_PROGRESS, buildImportRun, importProgress, importRunSteps } from '../utils/importRuns';
import { ImportProgressCard, type ImportProgressCardProps } from '../../components/data-imports/ImportProgressCard';
import type { UseDataImportRunResult } from '../../hooks/useDataImportRun';
import type { DataImportRun } from '../../types';

const cancel = vi.fn();
const onTryAgain = vi.fn();

function show(run: Partial<DataImportRun>, { following = {}, ...props }: Partial<Omit<ImportProgressCardProps, 'following'>> & { following?: Partial<UseDataImportRunResult> } = {}) {
  const built = buildImportRun(run);
  const isLive = ['queued', 'running'].includes(built.progress.status);
  return render(
    <ImportProgressCard
      following={{
        run: built,
        isLive,
        connectionLost: false,
        lastSuccessAt: null,
        isStarting: false,
        cancelError: null,
        isCancelling: false,
        start: vi.fn(),
        follow: vi.fn(),
        cancel,
        ...following,
      }}
      canWrite
      onTryAgain={onTryAgain}
      {...props}
    />,
  );
}

const step = (name: string) => within(screen.getByRole('list', { name: 'Steps of the import' })).getByText(name).closest('li')!;

beforeEach(() => vi.clearAllMocks());

describe('ImportProgressCard', () => {
  it('shows how far a running import is, step by step', () => {
    show({});
    expect(screen.getByText('Importing this file')).toBeInTheDocument();
    expect(screen.getByText('36%')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Progress of the import' })).toHaveAttribute('aria-valuenow', '36');
    expect(screen.getByRole('status')).toHaveTextContent('Step 2 of 4');
    expect(step('Read the file')).toHaveTextContent('Done · 7 sheets');
    expect(step('Convert to tables')).toHaveTextContent('One table per sheet');
    expect(step('Convert to tables')).toHaveTextContent('3 of 7 tables · 1,204,880 rows');
    expect(step('Store the tables')).toHaveTextContent('Waiting');
    expect(step('Create the connection')).toHaveTextContent('Waiting');
    expect(screen.getByText(/You can leave this page or close the browser/)).toBeInTheDocument();
  });

  it('counts nothing for a file with one table', () => {
    show({ progress: importProgress({ steps: importRunSteps(2, 'running', [{ done: 1, total: 1 }, { done: 0, total: 1 }]), rowsDone: 0 }) });
    expect(step('Convert to tables')).toHaveTextContent('Working');
    expect(screen.queryByText(/of 1/)).not.toBeInTheDocument();
  });

  it('says that a new run waits to start', () => {
    show({ status: 'pending', progress: IMPORT_PROGRESS.queued });
    expect(screen.getByRole('status')).toHaveTextContent('Waiting to start');
  });

  it('shows what was imported', () => {
    show({ status: 'completed', progress: IMPORT_PROGRESS.completed }, { actions: <button>View import</button> });
    expect(screen.getByText('The import is complete')).toBeInTheDocument();
    expect(screen.getByText('7 tables · 2,410,022 rows · Took 2 min 5 s')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar', { name: 'Progress of the import' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View import' })).toBeInTheDocument();
  });

  it.each([
    [undefined, /Took 2 min 5 s$/],
    [0, /Took 2 min 5 s$/],
    [1, /^7 tables · 2,410,022 rows · Took 2 min 5 s\. 1 sheet has no data and was left out\.$/],
    [2, /Took 2 min 5 s\. 2 sheets have no data and were left out\.$/],
  ])('says how many sheets a complete import left out (%s)', (sheetsWithoutData, text) => {
    show({ status: 'completed', progress: { ...IMPORT_PROGRESS.completed, sheetsWithoutData } });
    expect(screen.getByText('The import is complete')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(text);
  });

  it.each([
    [1, /1 value did not fit its column type and was left empty\. The Tables tab of the import names the columns\.$/],
    [1200, /Took 2 min 5 s\. 1,200 values did not fit their column types and were left empty\./],
  ])('says how many values did not fit (%s)', (unfitValues, text) => {
    show({ status: 'completed', progress: { ...IMPORT_PROGRESS.completed, unfitValues } });
    expect(screen.getByRole('status')).toHaveTextContent(text);
  });

  it('tells sheets without data from tables that failed', () => {
    show({ status: 'completed', progress: { ...IMPORT_PROGRESS.partial, sheetsWithoutData: 1 } });
    expect(screen.getByRole('status')).toHaveTextContent(
      '5 of 7 tables were imported. Check the sheets that are missing, then try again. 1 sheet has no data and was left out.',
    );
  });

  it('never calls a file with no table a complete import', () => {
    show({ status: 'completed', progress: { ...IMPORT_PROGRESS.completed, steps: importRunSteps(4, 'done', [{}, { done: 0, total: 0 }]), rowsDone: 0 } });
    expect(screen.getByText('Nothing was imported')).toBeInTheDocument();
    expect(screen.queryByText('The import is complete')).not.toBeInTheDocument();
  });

  it('says how many tables are missing', async () => {
    show({ status: 'completed', progress: IMPORT_PROGRESS.partial });
    expect(screen.getByText('Some tables were not imported')).toBeInTheDocument();
    expect(screen.getByText(/^5 of 7 tables were imported\./)).toBeInTheDocument();
    expect(step('Convert to tables')).toHaveTextContent('2 tables could not be converted');
    expect(screen.queryByText(/tables_failed/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onTryAgain).toHaveBeenCalledOnce();
  });

  it('gives the sentence of a failed run, never its code', () => {
    show({ status: 'failed', progress: IMPORT_PROGRESS.failed, errorMessage: 'This file is too complex to read.' }, { hasEarlierTables: true });
    expect(screen.getByText('The import failed')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('This file is too complex to read.');
    expect(step('Convert to tables')).toHaveTextContent('Stopped at 3 of 7 tables');
    expect(step('Store the tables')).toHaveTextContent('Not started');
    expect(screen.queryByText(/file_too_complex/)).not.toBeInTheDocument();
    expect(screen.getByText(/The tables of the last import stay in use/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  it('does not call a cancelled import a failure', () => {
    show({ status: 'cancelled', progress: IMPORT_PROGRESS.cancelled, errorMessage: null });
    expect(screen.getByText('The import was cancelled')).toBeInTheDocument();
    expect(screen.queryByText(/failed/i)).not.toBeInTheDocument();
    expect(step('Create the connection')).toHaveTextContent('Not started');
    expect(screen.queryByText('Waiting')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it.each([
    [false, /tables of the last import/i, false],
    [true, /The tables of the last import stay as they are/, true],
  ])('asks before it cancels (earlier tables: %s)', async (hasEarlierTables, text, shown) => {
    show({}, { hasEarlierTables });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel the import' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cancel this import?' });
    expect(text.test(dialog.textContent ?? '')).toBe(shown);
    expect(cancel).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel the import' }));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('says why a cancel did not work', () => {
    show({}, { following: { cancelError: 'Knecta could not be reached.' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Knecta could not be reached.');
    expect(screen.getByRole('button', { name: 'Cancel the import' })).toBeEnabled();
  });

  it('keeps the last figures and their time while the connection is lost', () => {
    show({}, { following: { connectionLost: true, lastSuccessAt: Date.now() } });
    expect(screen.getByText('Connection lost.')).toBeInTheDocument();
    expect(screen.getByText(/This does not stop the import\./)).toBeInTheDocument();
    expect(screen.getByText('36%')).toBeInTheDocument();
    expect(screen.getByText(/last update at/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each(['running', 'failed'] as const)('offers no button without the permission to write (%s)', (state) => {
    show({ progress: IMPORT_PROGRESS[state] }, { canWrite: false });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('leaves out what each step does on a phone', () => {
    const restore = mockViewportWidth(390);
    try {
      show({});
      expect(step('Convert to tables')).toHaveTextContent('3 of 7 tables');
      expect(screen.queryByText('One table per sheet')).not.toBeInTheDocument();
      expect(screen.getByText('You can leave this page: the import continues.')).toBeInTheDocument();
    } finally {
      restore();
    }
  });
});
