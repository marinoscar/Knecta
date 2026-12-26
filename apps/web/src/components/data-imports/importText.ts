// Every word about an import run (#823): its steps, how it ended, and its line in the list.
import type { DataImport, DataImportProgress, DataImportRun, FailedParseResult, ImportStepKey } from '../../types';
import type { JobProgressStep } from '../../types/jobProgress';
import { CATCHES_UP, type JobStatusCompactProps, type ProgressStep } from '../../ui';
import { formatElapsed } from '../benchmarks/format';
import { formatCount } from '../ontologies/build/buildText';
import { startedText } from '../ontologies/deletion/deletionText';

const STEP: Record<ImportStepKey, { title: string; detail: string; unit: string | null }> = {
  parsing: { title: 'Read the file', detail: 'Sheets, headers and column types', unit: 'sheets' },
  converting: { title: 'Convert to tables', detail: 'One table per sheet', unit: 'tables' },
  uploading: { title: 'Store the tables', detail: 'Saved where the Data Agent can query them', unit: 'tables' },
  connecting: { title: 'Create the connection', detail: 'So a semantic model can be built on the tables', unit: null },
};

const stepWords = (key: string) => STEP[key as ImportStepKey] ?? { title: 'Work on the file', detail: '', unit: null };

export const importStepTitle = (key: string): string => stepWords(key).title;

export const IMPORT_TEXT = {
  connectionLost: `This does not stop the import. ${CATCHES_UP}`,
  footer: 'You can leave this page or close the browser: the import continues. If Knecta restarts, the import stops and you can try it again.',
  phoneFooter: 'You can leave this page: the import continues.',
  /** While an import runs again, and after one that gave no result. */
  keepsTables: 'The tables of the last import stay in use until a new one ends well.',
  waiting: 'Waiting to start',
};

const UNREADABLE = 'Knecta could not read this file. Check that it opens in a spreadsheet program, or save it as CSV, and upload it again.';

const FILE_PROBLEM: Record<NonNullable<FailedParseResult['errorCode']>, string> = {
  file_too_complex: 'This file is too large to read. Split it into smaller files and upload them.',
  file_read_too_slow: 'This file is saved, but it took too long to show what is in it. Run the import without a preview, or split the file into smaller ones.',
  file_reader_stopped: 'This file is saved, but reading it stopped unexpectedly. Run the import to try again.',
  file_unreadable: UNREADABLE,
};

/** Why an uploaded file has no preview, and what to do. */
export const fileProblemText = ({ errorCode }: Pick<FailedParseResult, 'errorCode'>): string =>
  (errorCode && FILE_PROBLEM[errorCode]) ?? UNREADABLE;

/** The import can still run: the file is not known to be the problem. */
export const runsWithoutPreview = ({ errorCode }: Pick<FailedParseResult, 'errorCode'>): boolean =>
  errorCode === 'file_read_too_slow' || errorCode === 'file_reader_stopped';

/** "3 of 7"; null for a single one, or before it is counted. */
const countOf = ({ done, total }: JobProgressStep): string | null =>
  total !== null && total > 1 ? `${formatCount(done ?? 0)} of ${formatCount(total)}` : null;

/** The state of a step in words; once the run ended, a step it did not reach is "Not started". */
function stepStateText(step: JobProgressStep, rowsDone: number, live: boolean): string {
  const { unit } = stepWords(step.key);
  const rows = step.key === 'converting' && rowsDone > 0 ? `${formatCount(rowsDone)} rows` : null;
  const count = unit && countOf(step) ? `${countOf(step)} ${unit}` : null;
  switch (step.state) {
    case 'done':
      return ['Done', unit && (step.total ?? 0) > 1 ? `${formatCount(step.total!)} ${unit}` : null, rows].filter(Boolean).join(' · ');
    case 'running':
      return [count, rows].filter(Boolean).join(' · ') || 'Working';
    case 'failed':
      return count ? `Stopped at ${count}` : 'Failed';
    case 'skipped':
      return 'Skipped';
    default:
      if (live) return 'Waiting';
      return count && step.done ? `Stopped at ${count}` : 'Not started';
  }
}

/** The steps of a run as the card shows them. `wide`: there is room for what each step does. */
export function importSteps({ status, steps, rowsDone }: DataImportProgress, wide: boolean): ProgressStep[] {
  return steps.map((step) => {
    const { title, detail } = stepWords(step.key);
    // Some tables failed and the import went on with the others
    const partial = status === 'partial' && step.state === 'failed';
    const missing = (step.total ?? 0) - (step.done ?? 0);
    return {
      key: step.key,
      title,
      state: step.state,
      stateText: partial ? `${countOf(step) ?? '0'} tables` : stepStateText(step, rowsDone, status === 'queued' || status === 'running'),
      detail: partial ? `${formatCount(missing)} ${missing === 1 ? 'table' : 'tables'} could not be converted` : wide ? detail : null,
      percent: step.state === 'running' && countOf(step) ? ((step.done ?? 0) / step.total!) * 100 : null,
    };
  });
}

/** "Step 2 of 4", or that it waits. */
const stepOf = ({ status, stepIndex, stepCount }: DataImportProgress): string =>
  status === 'queued' ? IMPORT_TEXT.waiting : `Step ${stepIndex} of ${stepCount}`;

const currentStep = ({ status, stepIndex, steps }: DataImportProgress): string | null =>
  status === 'queued' || !steps[stepIndex - 1] ? null : stepWords(steps[stepIndex - 1].key).title;

function tookText({ startedAt, finishedAt }: DataImportProgress): string {
  const ms = finishedAt ? new Date(finishedAt).getTime() - new Date(startedAt).getTime() : NaN;
  return Number.isNaN(ms) ? '' : ` · Took ${formatElapsed(Math.max(0, ms))}`;
}

/** " 1 sheet has no data and was left out."; empty when there is none. */
function leftOutText({ sheetsWithoutData: count = 0 }: DataImportProgress): string {
  if (count === 0) return '';
  return count === 1 ? ' 1 sheet has no data and was left out.' : ` ${formatCount(count)} sheets have no data and were left out.`;
}

/** " 3 values did not fit …"; empty when every value did. Which columns: the Tables tab of the import. */
function unfitText({ unfitValues: count = 0 }: DataImportProgress): string {
  if (count === 0) return '';
  const values = count === 1 ? '1 value did not fit its column type and was' : `${formatCount(count)} values did not fit their column types and were`;
  return ` ${values} left empty. The Tables tab of the import names the columns.`;
}

export interface ImportCardText {
  title: string;
  status: string;
  statusDetail: string | null;
  tone: 'error' | 'warning' | null;
}

/** The title of the card and the line under it. */
export function importCardText({ progress, errorMessage }: Pick<DataImportRun, 'progress' | 'errorMessage'>): ImportCardText {
  const tables = progress.steps.find((step) => step.key === 'converting');
  switch (progress.status) {
    case 'failed':
    case 'stopped':
      return { title: 'The import failed', status: errorMessage || 'Something went wrong on the server. Try again.', statusDetail: null, tone: 'error' };
    case 'cancelled':
      return { title: 'The import was cancelled', status: 'What it had converted was not kept.', statusDetail: null, tone: null };
    case 'partial':
      return {
        title: 'Some tables were not imported',
        status: `${tables ? `${countOf(tables)} tables were imported.` : 'The others were imported.'} Check the sheets that are missing, then try again.${leftOutText(progress)}${unfitText(progress)}`,
        statusDetail: null,
        tone: 'warning',
      };
    case 'completed': {
      if (tables?.total === 0) return { title: 'Nothing was imported', status: 'The file has no table to import.', statusDetail: null, tone: 'warning' };
      const counts = tables?.total ? `${formatCount(tables.total)} ${tables.total === 1 ? 'table' : 'tables'} · ${formatCount(progress.rowsDone)} rows` : 'All tables were imported';
      const notes = `${leftOutText(progress)}${unfitText(progress)}`;
      const tone = progress.unfitValues ? 'warning' : null;
      return { title: 'The import is complete', status: `${counts}${tookText(progress)}${notes && `.${notes}`}`, statusDetail: null, tone };
    }
    default:
      return { title: 'Importing this file', status: stepOf(progress), statusDetail: currentStep(progress), tone: null };
  }
}

/** "Started by Lucía Fernández at 09:15". */
export const importStartedText = ({ startedAt, startedBy }: DataImportProgress): string =>
  startedText({ startedAt, startedBy: startedBy && { id: startedBy.id, displayName: startedBy.name } });

/** An import's status for `JobStatusCompact`: how far its live run is, else its own status. */
export function importJobStatus({ name, status, liveRun }: Pick<DataImport, 'name' | 'status' | 'liveRun'>): JobStatusCompactProps {
  if (!liveRun) return { status };
  const { progress } = liveRun;
  return {
    status: 'importing',
    line: [stepOf(progress), currentStep(progress)].filter(Boolean).join(' · '),
    percent: progress.percent,
    percentLabel: `Progress of the import of ${name}`,
  };
}
