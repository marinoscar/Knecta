// Every word about the background work on benchmark suites (#829): the steps of
// an install, reload, restore and uninstall, of the generated semantics, of the
// public packs and of the component checks, and one sentence per error code.
// Keys and codes: apps/api/src/benchmarks/suites/suite-job-steps.ts and
// apps/api/src/benchmarks/checks/component-checks.service.ts.
import type { BenchmarkSuite, BenchmarkSuiteState } from '../../../types/benchmarks';
import { SUITE_BUSY_STATES } from '../../../types/benchmarks';
import type { JobProgressStep, JobProgressView } from '../../../types/jobProgress';
import type { JobStatusCompactProps } from '../../../ui';
import { formatDownloadSize, suiteStateChip } from '../format';

/** A value of a table by a key that comes from the API; undefined for one this version does not know. */
const own = <T>(table: Record<string, T>, key: string | null | undefined): T | undefined =>
  key && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;

// ─── The operations ──────────────────────────────────────────────────────────

const IN_BACKGROUND = 'You can leave this page: it goes on in the background.';
const REMOVAL = `${IN_BACKGROUND} It cannot be undone. Benchmark results stay.`;

const KIND: Record<string, { title: string; noun: string; footer: string }> = {
  install: { title: 'Installing the suite', noun: 'install', footer: `${IN_BACKGROUND} Checks and benchmarks can run when it is done.` },
  reload_data: { title: 'Reloading the data', noun: 'reload', footer: `${IN_BACKGROUND} The semantic model and the ontology are not touched.` },
  restore: { title: 'Restoring factory settings', noun: 'restore', footer: `${IN_BACKGROUND} Past benchmark results are kept.` },
  uninstall: { title: 'Uninstalling the suite', noun: 'uninstall', footer: REMOVAL },
  generate: { title: 'Generating the semantic model', noun: 'generation', footer: IN_BACKGROUND },
  remove_generated: { title: 'Deleting the generated semantics', noun: 'deletion', footer: REMOVAL },
  pack_install: { title: 'Downloading and installing', noun: 'install', footer: `${IN_BACKGROUND} Benchmarks can run on the pack when it is done.` },
  pack_uninstall: { title: 'Uninstalling the pack', noun: 'uninstall', footer: REMOVAL },
  component_checks: { title: 'Running the component checks', noun: 'run', footer: `${IN_BACKGROUND} The results show when all checks have ended.` },
};
const OTHER_KIND = { title: 'Working', noun: 'operation', footer: IN_BACKGROUND };
const kindOf = (job: Pick<JobProgressView, 'kind'>) => own(KIND, job.kind) ?? OTHER_KIND;

export const isJobRunning = (job: Pick<JobProgressView, 'status'>): boolean => job.status === 'running' || job.status === 'queued';

/** "Installing the suite": what runs, also the name of its card and its bar. */
export const jobTitle = (job: Pick<JobProgressView, 'kind'>): string => kindOf(job).title;

export const jobCardTitle = (job: JobProgressView): string => (isJobRunning(job) ? jobTitle(job) : `The ${kindOf(job).noun} stopped at step ${job.stepIndex}`);

export const jobFooter = (job: Pick<JobProgressView, 'kind'>): string => kindOf(job).footer;

// ─── Steps ───────────────────────────────────────────────────────────────────

type Unit = 'percent' | 'bytes' | 'tables' | 'questions' | 'databases';

const STEP: Record<string, { title: string; detail: string; unit?: Unit }> = {
  create_database: { title: 'Create the database', detail: 'Its own database on the Knecta PostgreSQL server' },
  load_data: { title: 'Load the data', detail: 'Tables and rows, exactly as shipped', unit: 'tables' },
  create_connection: { title: 'Create the connection', detail: 'With a login that can only read' },
  create_model: { title: 'Create the semantic model', detail: 'The gold model that ships with the suite' },
  build_ontology: { title: 'Build the ontology', detail: 'So questions find the right table and field' },
  index_values: { title: 'Index the values', detail: 'So questions find the right value in the data', unit: 'percent' },

  delete_generated: { title: 'Delete the generated semantics', detail: 'The model that Knecta wrote, and its ontology' },
  delete_ontology: { title: 'Delete the ontology', detail: 'With its graph and business concepts' },
  delete_model: { title: 'Delete the semantic model', detail: 'With its changes from factory' },
  delete_connection: { title: 'Delete the connection', detail: 'No other connection is touched' },
  drop_database: { title: 'Delete the database', detail: 'With its read-only login', unit: 'databases' },
  delete_files: { title: 'Delete the downloaded files', detail: 'A later install downloads them again' },

  generate_model: { title: 'Write the semantic model', detail: "Knecta's agent reads the suite database; this spends tokens", unit: 'percent' },
  score: { title: 'Compare it with the gold model', detail: 'Relationships, metrics and primary keys' },

  download: { title: 'Download the files', detail: 'From the publisher', unit: 'bytes' },
  verify: { title: 'Check the files', detail: 'Against their pinned checksum' },
  check_reference_sql: { title: 'Run the reference queries', detail: 'A question whose query does not run is left out', unit: 'questions' },

  context_pack_recall: { title: 'Context-pack recall', detail: 'Whether each question finds the tables it needs', unit: 'questions' },
  join_paths: { title: 'Join paths', detail: 'Whether the joins match those of the reference queries' },
  value_index_matches: { title: 'Value index matches', detail: 'Whether words in a question find their value' },
  semantic_model_vs_gold: { title: 'Semantic model against gold', detail: 'How close the generated model is to the gold one' },
};

/** What a step does in one operation, where the general words do not fit. */
const STEP_OF: Record<string, Record<string, { title: string; detail: string }>> = {
  reload_data: { create_database: { title: 'Check the database', detail: 'It is there, and Knecta may write to it' } },
  pack_install: { load_data: { title: 'Load the data', detail: 'Into a database of its own' } },
  restore: {
    create_database: { title: 'Check the database', detail: 'It is there, and Knecta may write to it' },
    create_model: { title: 'Put back the semantic model', detail: 'As it ships with the suite' },
    build_ontology: { title: 'Rebuild the ontology', detail: 'The same ontology, from the factory model' },
  },
  remove_generated: { delete_model: { title: 'Delete the semantic model', detail: 'The one that Knecta wrote; the gold model stays' } },
};

type Kind = Pick<JobProgressView, 'kind'>;
const stepWords = (key: string, job: Kind) => own(own(STEP_OF, job.kind) ?? {}, key) ?? own(STEP, key);

export const jobStepTitle = (key: string, job: Kind): string => stepWords(key, job)?.title ?? 'Another step';

const fmt = (n: number) => n.toLocaleString('en-US');

/** "8 of 13 tables", "312 MB of 801 MB", "42%"; null for a step with nothing counted. */
export function jobStepCount(step: Pick<JobProgressStep, 'key' | 'done' | 'total'>): string | null {
  const { total } = step;
  const unit = own(STEP, step.key)?.unit;
  if (!total) return null;
  const done = Math.min(step.done ?? 0, total);
  if (unit === 'percent') return `${Math.floor((done / total) * 100)}%`;
  if (unit === 'bytes') return `${formatDownloadSize(done)} of ${formatDownloadSize(total)}`;
  // "0 of 1 databases" says nothing
  if (unit === 'databases' && total === 1) return null;
  return `${fmt(done)} of ${fmt(total)}${unit ? ` ${unit}` : ''}`;
}

const SKIPPED: Record<string, { state: string; detail: string }> = {
  unchanged: { state: 'Not needed', detail: 'It stays as it is' },
  value_index_off: { state: 'Skipped', detail: 'The value index is switched off in the system settings' },
  no_gold_model: { state: 'Skipped', detail: 'A public pack has no gold model to compare with' },
  already_downloaded: { state: 'Not needed', detail: 'The files were downloaded before' },
  nothing_to_delete: { state: 'Not needed', detail: 'There was nothing to delete' },
  files_kept: { state: 'Kept', detail: 'A later install does not download them again' },
  inconclusive: { state: 'Inconclusive', detail: 'This check could not run, so it says nothing about the suite' },
  not_applicable: { state: 'Not applicable', detail: 'There is nothing for this check to look at' },
};

/** The state in words. A check that ended is "Checked", never "Done": it can have found problems. */
export function jobStepStateText(step: JobProgressStep, job: Pick<JobProgressView, 'kind' | 'status'>): string {
  switch (step.state) {
    case 'done':
      return job.kind === 'component_checks' ? 'Checked' : 'Done';
    case 'running':
      return jobStepCount(step) ?? 'Working';
    case 'failed':
      return 'Failed';
    case 'skipped':
      return own(SKIPPED, step.errorCode)?.state ?? 'Skipped';
    default:
      return isJobRunning(job) ? 'Waiting' : 'Not started';
  }
}

export function jobStepDetail(step: JobProgressStep, job: Kind): string | null {
  if (step.state === 'running') return stepWords(step.key, job)?.detail ?? null;
  if (step.state === 'skipped') return own(SKIPPED, step.errorCode)?.detail ?? null;
  if (step.state !== 'failed') return null;
  const count = jobStepCount(step);
  return count ? `Stopped at ${count}` : null;
}

/** "Step 2 of 6". */
export const jobStepOf = (job: Pick<JobProgressView, 'stepIndex' | 'stepCount'>): string => `Step ${job.stepIndex} of ${job.stepCount}`;

export function currentJobStep(job: JobProgressView): string {
  const step = job.steps[job.stepIndex - 1];
  return step ? jobStepTitle(step.key, job) : '';
}

// ─── Failures ────────────────────────────────────────────────────────────────

const ERROR_SENTENCE: Record<string, string> = {
  insufficient_privilege: 'The Knecta database login lacks a PostgreSQL privilege: ask a PostgreSQL administrator to grant it, then try again.',
  embeddings_unavailable: 'No embedding provider is available: ask your administrator to set one up, then try again.',
  embeddings_incomplete: 'The embedding provider did not answer for every table and field: check its key and limits, then try again.',
  relationship_not_confirmed: 'The data did not confirm a relationship between the connections of the suite: try again, which loads the data again.',
  ontology_failed: 'The ontology could not be built: check that the graph database is running, then try again.',
  value_index_failed: 'The values could not be indexed: try again, and tell your administrator if it happens again.',
  agent_failed: 'The agent did not finish the semantic model: check the LLM provider, then try again.',
  checksum_mismatch: 'A file is not the one Knecta expects, so it was not used: the publisher may have changed it. Ask your administrator to check it.',
  download_failed: 'The download did not finish: check that the Knecta server can reach the publisher, then try again.',
  pack_empty: 'The files hold no table or no question that runs, so there is nothing to measure: ask your administrator to check them.',
  in_use: 'Something else still uses what was to be removed: remove that first, then try again.',
  internal: 'Something went wrong on the server: try again, and tell your administrator if it happens again.',
  interrupted: 'Knecta restarted while this was running: try again, it goes through every step.',
};

/** One sentence with a next action. An unknown code gets the general sentence, never the code. */
export const jobErrorText = (code: string | null | undefined): string => own(ERROR_SENTENCE, code) ?? ERROR_SENTENCE.internal;

/** What the server said about it, when that adds to the sentence. */
export const jobErrorDetail = (job: Pick<JobProgressView, 'errorCode'>, message: string | null | undefined): string | null =>
  message && job.errorCode !== 'interrupted' ? message : null;

// ─── A suite in a list ───────────────────────────────────────────────────────

/**
 * The job the state speaks of: the running one of a busy suite, the failed one
 * of a failed suite. Null when it was not recorded (a version before #829
 * started it): what is stored then is an older job.
 */
export function jobOfState(progress: JobProgressView | null | undefined, state: BenchmarkSuiteState): JobProgressView | null {
  if (!progress) return null;
  if (SUITE_BUSY_STATES.includes(state)) return isJobRunning(progress) ? progress : null;
  return state === 'failed' && progress.status === 'failed' ? progress : null;
}

/** One line for a list: "Step 2 of 6 · Load the data". */
export function jobListLine(job: JobProgressView): string {
  const line = `${jobStepOf(job)} · ${currentJobStep(job)}`;
  return isJobRunning(job) ? line : `Stopped at ${line.charAt(0).toLowerCase()}${line.slice(1)}`;
}

/** A suite's state for `JobStatusCompact`: how far its operation is, or where it stopped. */
export function suiteJobStatus({ title, state, progress }: Pick<BenchmarkSuite, 'title' | 'state' | 'progress'>): JobStatusCompactProps {
  const job = jobOfState(progress, state);
  const chip = suiteStateChip(state, job?.kind);
  const base = { status: chip.status, statusLabel: chip.label };
  if (SUITE_BUSY_STATES.includes(state)) {
    return { ...base, line: job ? jobListLine(job) : 'Its steps were not recorded', percent: job?.percent ?? null, percentLabel: `${chip.label}: ${title}` };
  }
  return { ...base, line: job ? jobListLine(job) : null };
}
