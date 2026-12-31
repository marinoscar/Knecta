// Every word about a job in the header's "Work in progress" (#830): what it
// does, its step line and its outcome. The steps are named as on the page of
// each process; one that has its own `…Text.ts` here is asked for its titles.
import type { MyJob } from '../../services/jobs';
import type { OntologyBuild, OntologyBuildStepKey, OntologyDeletionStepKey } from '../../types';
import { isJobLive } from '../../types/jobProgress';
import { CATCHES_UP, getDisplayTimeZone, startOfZonedDay, zonedDateKey } from '../../ui';
import { excelStepTitle, FILE_STEPS, MODEL_FILE_STEPS, ONTOLOGY_STEPS } from '../excel/excelText';
import { jobStepTitle as suiteStepTitle } from '../benchmarks/jobs/benchmarkJobText';
import { importStepTitle } from '../data-imports/importText';
import { stepTitle as buildStepTitle } from '../ontologies/build/buildText';
import { PACKAGE_EXPORT_STEPS, PACKAGE_STEPS } from '../ontologies/package/packageText';
import { deletionStepTitle } from '../ontologies/deletion/deletionText';
import { stepTitle as doctorStepTitle } from '../ontologies/doctor/doctorProgressText';
import { refreshLine, refreshPercent } from '../ontologies/valueRefreshText';
import { modelDeletionStepTitle } from '../semantic-models/deletion/deletionText';
import { currentStep as synonymStepTitle } from '../semantic-models/review/synonymJob';
import { stepTitle as sampleStepTitle } from '../sample-data/sampleDataText';
import { stepTitle as runStepTitle } from '../semantic-models/runs/runText';

export const WORK_TEXT = {
  title: 'Work in progress',
  finished: 'Finished today',
  nothingRuns: 'Nothing is running now.',
  connectionLost: `This does not stop your work. ${CATCHES_UP}`,
  unavailable: 'Some work could not be listed right now.',
};

interface JobWords {
  running: string;
  done: string;
  /** "{noun} stopped", "{noun} cancelled", "{noun} finished in part". */
  noun: string;
}

/** By `type:kind` where two types share a kind, else by `progress.kind`, else by `type`. */
const WORDS: Record<string, JobWords> = {
  generate: { running: 'Generating a semantic model', done: 'Semantic model generated', noun: 'Run' },
  regenerate: { running: 'Regenerating a semantic model', done: 'Semantic model regenerated', noun: 'Regeneration' },
  suggest_synonyms: { running: 'Suggesting synonyms', done: 'Synonyms suggested', noun: 'Synonym suggestions' },
  semantic_model_deletion: { running: 'Deleting a semantic model', done: 'Semantic model deleted', noun: 'Deletion' },
  create: { running: 'Building an ontology', done: 'Ontology built', noun: 'Build' },
  rebuild: { running: 'Rebuilding an ontology', done: 'Ontology rebuilt', noun: 'Rebuild' },
  retry: { running: 'Building an ontology', done: 'Ontology built', noun: 'Build' },
  ontology_deletion: { running: 'Deleting an ontology', done: 'Ontology deleted', noun: 'Deletion' },
  usage_rebuild: { running: 'Rebuilding usage', done: 'Usage rebuilt', noun: 'Usage rebuild' },
  value_refresh: { running: 'Indexing values', done: 'Values indexed', noun: 'Indexing of values' },
  check_up_quick: { running: 'Checking an ontology', done: 'Check-up finished', noun: 'Check-up' },
  check_up_full: { running: 'Examining an ontology', done: 'Examination finished', noun: 'Examination' },
  import: { running: 'Importing a file', done: 'File imported', noun: 'Import' },
  install: { running: 'Installing a benchmark suite', done: 'Benchmark suite installed', noun: 'Install' },
  reload_data: { running: 'Reloading benchmark data', done: 'Benchmark data reloaded', noun: 'Reload' },
  restore: { running: 'Restoring factory settings', done: 'Factory settings restored', noun: 'Restore' },
  uninstall: { running: 'Uninstalling a benchmark suite', done: 'Benchmark suite uninstalled', noun: 'Uninstall' },
  'benchmark_generated:generate': { running: 'Generating benchmark semantics', done: 'Benchmark semantics generated', noun: 'Generation' },
  remove_generated: { running: 'Deleting generated semantics', done: 'Generated semantics deleted', noun: 'Deletion' },
  pack_install: { running: 'Installing a public pack', done: 'Public pack installed', noun: 'Install' },
  pack_uninstall: { running: 'Uninstalling a public pack', done: 'Public pack uninstalled', noun: 'Uninstall' },
  'sample_data:install': { running: 'Installing sample data', done: 'Sample data installed', noun: 'Install' },
  'sample_data:remove': { running: 'Removing sample data', done: 'Sample data removed', noun: 'Removal' },
  excel_export: { running: 'Preparing an Excel workbook', done: 'Excel workbook ready', noun: 'Export' },
  excel_check: { running: 'Checking an Excel workbook', done: 'Excel workbook checked', noun: 'Check' },
  excel_import: { running: 'Importing an Excel workbook', done: 'Excel workbook imported', noun: 'Import' },
  document_check: { running: 'Checking a file', done: 'File checked', noun: 'Check' },
  document_import: { running: 'Importing a file of concepts', done: 'File of concepts imported', noun: 'Import' },
  context_file: { running: 'Reading a context file', done: 'Context file read', noun: 'Reading' },
  ontology_package_read: { running: 'Reading a package', done: 'Package read', noun: 'Reading' },
  ontology_package_check: { running: 'Checking a package', done: 'Package checked', noun: 'Check' },
  ontology_package_import: { running: 'Importing a package', done: 'Package imported', noun: 'Import' },
  package_export: { running: 'Preparing a package', done: 'Package ready', noun: 'Export' },
  component_checks: { running: 'Running component checks', done: 'Component checks finished', noun: 'Component checks' },
};
const OTHER: JobWords = { running: 'Working', done: 'Work finished', noun: 'Work' };

const own = <T>(table: Record<string, T>, key: string): T | undefined => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);

/** An ontology's file holds concepts; a semantic model's does not. */
const MODEL_FILE_IMPORT: JobWords = { running: 'Importing a file', done: 'File imported', noun: 'Import' };

const wordsOf = ({ type, progress, subject }: MyJob): JobWords =>
  progress.kind === 'document_import' && subject.kind !== 'ontology'
    ? MODEL_FILE_IMPORT
    : (own(WORDS, `${type}:${progress.kind}`) ?? own(WORDS, progress.kind) ?? own(WORDS, type) ?? OTHER);

/** "Generating a semantic model". */
export const runningTitle = (job: MyJob): string => wordsOf(job).running;

function stepTitle(job: MyJob): string | null {
  const { type, progress } = job;
  const key = progress.steps[progress.stepIndex - 1]?.key;
  if (!key) return null;
  if (progress.kind === 'context_file') return 'Reading the file';
  if (progress.kind.startsWith('ontology_package_')) return excelStepTitle(key, PACKAGE_STEPS);
  if (progress.kind.startsWith('excel_')) return excelStepTitle(key, job.subject.kind === 'ontology' ? ONTOLOGY_STEPS : undefined);
  if (progress.kind.startsWith('package_')) return excelStepTitle(key, PACKAGE_EXPORT_STEPS);
  if (progress.kind.startsWith('document_')) return excelStepTitle(key, job.subject.kind === 'ontology' ? FILE_STEPS : MODEL_FILE_STEPS);
  if (type === 'ontology_build') return buildStepTitle(key as OntologyBuildStepKey, { kind: progress.kind as OntologyBuild['kind'] }) ?? null;
  if (type === 'ontology_deletion') return deletionStepTitle(key as OntologyDeletionStepKey);
  if (type === 'semantic_model_deletion') return modelDeletionStepTitle(key);
  if (type === 'data_import_run') return importStepTitle(key);
  if (type === 'usage_rebuild') return 'Reading the stored answers';
  if (type === 'sample_data') return sampleStepTitle(key);
  if (type.startsWith('benchmark_')) return suiteStepTitle(key, progress);
  if (progress.kind === 'suggest_synonyms') return synonymStepTitle(progress);
  if (type === 'semantic_model_run') return runStepTitle(key, progress.steps);
  return doctorStepTitle(key);
}

/** "Step 2 of 6 · Describe tables and fields". */
export function stepLine(job: MyJob): string {
  const { type, progress } = job;
  if (progress.status === 'queued') return 'Waiting to start';
  if (type === 'value_refresh') return refreshLine(progress);
  const title = stepTitle(job);
  if (progress.stepCount < 2) return title ?? 'Running';
  return [`Step ${progress.stepIndex} of ${progress.stepCount}`, title].filter(Boolean).join(' · ');
}

/** Null while its share is not known. */
export const jobPercent = ({ type, progress }: MyJob): number | null => (type === 'value_refresh' ? refreshPercent(progress) : progress.percent);

export type OutcomeTone = 'success' | 'warning' | 'error' | 'neutral';

export interface JobOutcomeText {
  /** "Ontology built", "Run stopped". */
  text: string;
  tone: OutcomeTone;
  /** What to do about it, on the job's page; null: nothing. */
  action: string | null;
}

export function outcomeOf(job: MyJob): JobOutcomeText {
  const { done, noun } = wordsOf(job);
  const { status, canRetry } = job.progress;
  if (status === 'completed') return { text: done, tone: 'success', action: null };
  if (status === 'cancelled') return { text: `${noun} cancelled`, tone: 'neutral', action: null };
  if (status === 'partial') return { text: `${noun} finished in part`, tone: 'warning', action: canRetry ? 'Try again' : 'See why' };
  return { text: `${noun} stopped`, tone: 'error', action: status === 'stopped' ? 'Continue' : canRetry ? 'Try again' : 'See why' };
}

/** A job that ended without a stated end is counted from its last sign of life. */
export const endedAt = ({ progress }: MyJob): number => new Date(progress.finishedAt ?? progress.updatedAt).getTime();

/** Ended since the start of today in the display zone, last ended first. */
export function finishedToday(items: MyJob[], now: Date = new Date(), timeZone: string = getDisplayTimeZone()): MyJob[] {
  const midnight = startOfZonedDay(zonedDateKey(now, timeZone)!, timeZone).getTime();
  return items.filter((job) => !isJobLive(job.progress) && endedAt(job) >= midnight).sort((a, b) => endedAt(b) - endedAt(a));
}
