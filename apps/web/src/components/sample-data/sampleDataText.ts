// Every word about the install and removal of the sample data (#1007): the
// steps, and one sentence with a next action per error code. The keys and codes
// are those of apps/api/src/sample-data/.
import { ApiError } from '../../services/api';
import type { JobProgressStep, JobProgressView } from '../../types/jobProgress';
import { isJobLive } from '../../types/jobProgress';
import type { SampleDataBlocker, SampleDataInUse } from '../../types/sampleData';
import { BUDGET_STOP_STATUS } from '../ai-usage/budgetText';

const own = <T>(table: Record<string, T>, key: string | null | undefined): T | undefined =>
  key && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;

export const isRemoval = (job: Pick<JobProgressView, 'kind'> | null): boolean => job?.kind === 'remove';

const IN_BACKGROUND = 'You can leave this page: it goes on in the background.';

/** "Installing the sample data", also the name of the card and its bar. */
export const jobName = (job: JobProgressView): string => (isRemoval(job) ? 'Removing the sample data' : 'Installing the sample data');

export const jobTitle = (job: JobProgressView): string =>
  isJobLive(job) ? jobName(job) : `The ${isRemoval(job) ? 'removal' : 'install'} stopped at step ${job.stepIndex}`;

export const jobFooter = (job: JobProgressView): string => (isRemoval(job) ? `${IN_BACKGROUND} It cannot be undone.` : IN_BACKGROUND);

const STEP: Record<string, { title: string; detail: string; unit?: string }> = {
  download: { title: 'Download the files', detail: 'From GitHub', unit: 'files' },
  verify: { title: 'Check the files', detail: 'Nothing is created before every file is right' },
  create_database: { title: 'Create the database', detail: 'Its own database on the Knecta PostgreSQL server' },
  load_data: { title: 'Load the data', detail: 'Tables and rows', unit: 'tables' },
  create_connection: { title: 'Create the connection', detail: 'With a login that can only read' },
  create_model: { title: 'Create the semantic model', detail: 'What the tables and fields mean' },
  build_ontology: { title: 'Build the ontology', detail: 'So questions find the right table and field' },
  add_questions: { title: 'Add the verified questions', detail: 'Examples with a checked answer', unit: 'questions' },

  delete_ontology: { title: 'Delete the ontology', detail: 'With its chats and verified questions' },
  delete_model: { title: 'Delete the semantic model', detail: 'With the changes made to it' },
  delete_connection: { title: 'Delete the connection', detail: 'No other connection is touched' },
  drop_database: { title: 'Delete the database', detail: 'With its read-only login' },
};

export const stepTitle = (key: string): string => own(STEP, key)?.title ?? 'Another step';

/** "8 of 13 files"; null for a step with nothing counted. */
function stepCount({ key, done, total }: JobProgressStep): string | null {
  const unit = own(STEP, key)?.unit;
  return total && unit ? `${Math.min(done ?? 0, total)} of ${total} ${unit}` : null;
}

const SKIPPED: Record<string, { state: string; detail: string }> = {
  unchanged: { state: 'Not needed', detail: 'It is there already' },
  embeddings_unavailable: { state: 'Skipped', detail: 'No OpenAI key is set up' },
  nothing_to_delete: { state: 'Not needed', detail: 'There was nothing to delete' },
};

export function stepStateText(step: JobProgressStep, job: JobProgressView): string {
  switch (step.state) {
    case 'done':
      return 'Done';
    case 'running':
      return stepCount(step) ?? 'Working';
    case 'failed':
      return 'Failed';
    case 'skipped':
      return own(SKIPPED, step.errorCode)?.state ?? 'Skipped';
    default:
      return isJobLive(job) ? 'Waiting' : 'Not started';
  }
}

export function stepDetail(step: JobProgressStep): string | null {
  if (step.state === 'running') return own(STEP, step.key)?.detail ?? null;
  if (step.state === 'skipped') return own(SKIPPED, step.errorCode)?.detail ?? null;
  const count = step.state === 'failed' ? stepCount(step) : null;
  return count && `Stopped at ${count}`;
}

const ERROR_SENTENCE: Record<string, string> = {
  download_failed: 'The download did not finish. Check that the Knecta server can reach GitHub, then try again.',
  checksum_mismatch: 'A downloaded file is not the one Knecta expects, so nothing was created. Try again.',
  row_count_mismatch: 'A downloaded file does not have the rows Knecta expects, so nothing was created. Try again.',
  insufficient_privilege: 'The Knecta database login may not do this. Ask a PostgreSQL administrator to allow it, then try again.',
  database_exists: 'A database or a login with this name exists already, and Knecta did not create it. It was not touched.',
  login_can_write: 'The login of the sample could change data, so Knecta stopped. Ask a PostgreSQL administrator to check the default rights on the server, then try again.',
  model_name_taken: 'Another semantic model has the name of the sample. Rename or delete it, then try again.',
  model_refused: 'Knecta could not create the semantic model. Try again, and tell your administrator if it happens again.',
  embeddings_incomplete: 'OpenAI did not answer for every table and field. Check the key and its limits, then try again.',
  ontology_failed: 'The ontology could not be built. Check that the graph database is running, then try again.',
  questions_refused: 'Some verified questions could not be added. Try again: those already added stay.',
  in_use: 'Something else still uses the sample. Remove that first, then try again.',
  TOKEN_BUDGET_EXCEEDED: BUDGET_STOP_STATUS,
  interrupted: 'Knecta restarted while this was running. Try again to go on.',
  internal: 'Something went wrong on the server. Try again, and tell your administrator if it happens again.',
};

/** One sentence with a next action. An unknown code gets the general sentence, never the code. */
export const errorText = (code: string | null | undefined): string => own(ERROR_SENTENCE, code) ?? ERROR_SENTENCE.internal;

/** What a refused install or removal says, by the code of the 409. */
const REFUSED: Record<string, string> = {
  SEMANTIC_MODEL_NAME_TAKEN: ERROR_SENTENCE.model_name_taken,
  RUN_IN_PROGRESS: 'A run of the sample’s semantic model is still going. Wait until it ends, then remove the sample.',
  BENCHMARK_RUNNING: 'A benchmark on the sample’s ontology is queued or running. Wait for it or cancel it, then remove the sample.',
};

export interface Refusal {
  message?: string;
  blocker?: SampleDataBlocker;
  inUse?: SampleDataInUse;
}

/** Why a request to install or remove did not start. Empty when the page only has to be read again. */
export function refusalOf(err: unknown): Refusal {
  const { code, details } = err instanceof ApiError ? err : { code: undefined, details: undefined };
  if (code === 'SAMPLE_DATA_BUSY' || code === 'SAMPLE_DATA_NOT_INSTALLED') return {};
  if (code === 'INSUFFICIENT_PRIVILEGE' || code === 'DATABASE_EXISTS') {
    const { missing = [], adminSql = null } = (details ?? {}) as Partial<SampleDataBlocker>;
    return { blocker: { code: code === 'DATABASE_EXISTS' ? 'database_exists' : 'insufficient_privilege', missing, adminSql } };
  }
  if (code === 'SAMPLE_DATA_IN_USE') {
    const { semanticModels = [], ontologies = [] } = (details ?? {}) as Partial<SampleDataInUse>;
    return { inUse: { semanticModels, ontologies } };
  }
  return { message: own(REFUSED, code) ?? (err instanceof Error && err.message ? err.message : ERROR_SENTENCE.internal) };
}
