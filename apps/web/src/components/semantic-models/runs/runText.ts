// Every word about a generation run (#822): the titles and descriptions of its steps, what they
// counted, its outcomes, and one sentence with a next action per error code. Pure.
import type { CheckedRelationship, RunProgress } from '../../../services/semanticModelRunProgress';
import { isRunLive } from '../../../services/semanticModelRuns';
import type { SemanticModelRun } from '../../../types';
import type { JobProgressStep } from '../../../types/jobProgress';
import { CATCHES_UP, type JobStatusCompactProps } from '../../../ui';
import { providerFaultText } from '../../../utils/providerFault';
import { BUDGET_STOP_STATUS, BUDGET_STOP_TEXT, isBudgetStop } from '../../ai-usage/budgetText';
import { shareText } from '../review/crossSourceProof';
import { proofSentence } from '../review/relationshipEvidence';
import { n, plural } from './runReport';

const ACROSS = 'cross_source_relationships';
const EVIDENCE = 'collect_evidence';
const CONTEXT = 'read_context';

const STEP_WORDS: Record<string, { title: string; description: string; missing: string }> = {
  [CONTEXT]: { title: 'Read your context', description: 'Your notes and files, matched to the tables of the run', missing: 'your context was not read' },
  profile_tables: { title: 'Profile the tables', description: 'Row counts, keys and sample values of each table', missing: 'some tables were not read' },
  [EVIDENCE]: { title: 'Learn from how the data is used', description: 'Joins, filters and calculations in your views and SQL files', missing: 'views and SQL files were not used' },
  describe_datasets: { title: 'Describe tables and fields', description: 'Names, descriptions and synonyms written with the AI model', missing: 'some tables have no description' },
  prove_relationships: { title: 'Find and prove relationships', description: 'Each join is proven on the warehouse before it enters the model', missing: 'relationships are missing' },
  [ACROSS]: { title: 'Relationships across connections', description: 'Keys of one connection are looked up in another', missing: 'relationships across connections are missing' },
  suggest_domains: { title: 'Suggest domains', description: 'A business domain for each table', missing: 'no domains were suggested' },
  check_metrics: { title: 'Propose and check metrics', description: 'Each metric is dry-run on the warehouse', missing: 'no metrics were proposed' },
  verify_and_save: { title: 'Verify and save the model', description: 'A last review, then the model is saved for you to check', missing: 'the last review did not finish' },
};

/** The code of a step that was skipped, or of a run that failed. */
const CODE_SENTENCE: Record<string, string> = {
  switched_off: 'This step is switched off in the settings.',
  nothing_to_do: 'There was nothing to do in this step.',
  not_requested: 'This run was not asked to do this step.',
  no_tables_read: 'None of the tables could be read: check the connection and what it may read, then start again.',
  no_tables_described: 'The AI model answered, but no answer could be used. Try again or choose another model.',
  TOKEN_BUDGET_EXCEEDED: BUDGET_STOP_TEXT,
  model_invalid: 'The generated model has a problem that Knecta could not repair: start again.',
  merge_failed: 'The new version could not be put into the model: start again.',
  model_not_found: 'The semantic model was deleted while the run worked.',
  context_exceeds_model_window: 'Your notes and the general parts of your files do not fit the AI model: shorten them, or choose a model with a larger window, then start again.',
  interrupted: 'Knecta restarted while the run worked: start again.',
  abandoned: 'The run was asked for but never started: start again.',
  internal: 'Something went wrong on the server: start again, and tell your administrator if it happens again.',
};

const known = <T,>(table: Record<string, T>, key: string | null | undefined): T | undefined =>
  key && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;

/** What happened, with a next action. An unknown code gets a general sentence, never the code. `canOpenProviders`: `useCanOpenLlmProviders()`. */
export const runErrorText = (code: string | null | undefined, canOpenProviders = false): string =>
  providerFaultText(code, canOpenProviders) ?? known(CODE_SENTENCE, code) ?? CODE_SENTENCE.internal;

/** What a step that failed in a run that was saved means: the model lacks it. */
const lostStepText = (code: string | null): string => {
  if (isBudgetStop(code)) return `${BUDGET_STOP_TEXT} The rest of the model is saved.`;
  // Here the code also stands for an answer that could not be used
  return code === 'llm_error' ? 'The AI model did not answer as expected. The rest of the model is saved.' : 'This step did not finish. The rest of the model is saved.';
};

export const isProgressLive = ({ status }: Pick<RunProgress, 'status'>): boolean => status === 'queued' || status === 'running';
export const isRegeneration = ({ kind }: Pick<RunProgress, 'kind'>): boolean => kind === 'regenerate';

export function stepTitle(key: string, steps: readonly Pick<JobProgressStep, 'key'>[]): string {
  if (key === 'prove_relationships' && steps.some((s) => s.key === ACROSS)) return 'Relationships inside each connection';
  return known(STEP_WORDS, key)?.title ?? 'Another step';
}

const failedText = (failed: number) => (failed > 0 ? `, ${n(failed)} failed` : '');

/** The tables that failed so far belong to the step that counts them: the first one until it ends, then the second. */
function failedOf(step: JobProgressStep, progress: RunProgress): number {
  const failed = progress.failedTables?.length ?? 0;
  return step.key === 'describe_datasets' || (step.key === 'profile_tables' && step.state !== 'done') ? failed : 0;
}

/** What a step counts, where a bare number would not say it. */
const COUNTED: Record<string, string> = { [EVIDENCE]: ' queries', [CONTEXT]: ' sources' };

/** "46 of 120, 2 failed"; null while nothing is counted. */
export function countText(step: JobProgressStep, progress: RunProgress): string | null {
  return step.total ? `${n(step.done ?? 0)} of ${n(step.total)}${known(COUNTED, step.key) ?? ''}${failedText(failedOf(step, progress))}` : null;
}

/** "120 tables", "118 tables, 2 failed", "14 checked": what a finished step did. */
function doneText(step: JobProgressStep, progress: RunProgress): string | null {
  if (!step.total) return null;
  if (step.key === EVIDENCE) return `${plural(step.total, 'query', 'queries')} read`;
  if (step.key === CONTEXT) {
    const read = step.done ?? step.total;
    return read < step.total ? `${n(read)} of ${n(step.total)} sources read` : `${plural(step.total, 'source', 'sources')} read`;
  }
  if (step.key !== 'profile_tables' && step.key !== 'describe_datasets') return `${n(step.total)} checked`;
  const failed = failedOf(step, progress);
  return `${plural(Math.max(0, step.total - failed), 'table', 'tables')}${failedText(failed)}`;
}

/** The state of a step in words, with its count. */
export function stepStateText(step: JobProgressStep, progress: RunProgress): string {
  const count = countText(step, progress);
  switch (step.state) {
    case 'done':
      return ['Done', doneText(step, progress)].filter(Boolean).join(' · ');
    case 'running':
      return count ?? 'Working';
    case 'failed':
      return count && progress.status === 'failed' ? `Stopped at ${count}` : 'Failed';
    case 'skipped':
      return 'Skipped';
    default:
      if (isProgressLive(progress)) return 'Waiting';
      return count ? `Stopped at ${count}` : 'Not started';
  }
}

/** The line under the title of a step: what it does, why it was skipped, or what the model lacks. */
export function stepDetail(step: JobProgressStep, progress: RunProgress): string | null {
  if (step.state === 'skipped') return step.key === CONTEXT && step.errorCode === 'nothing_to_do' ? 'This run has no context.' : runErrorText(step.errorCode);
  // The reason of a failed run is under the card's title
  if (step.state === 'failed') return progress.status === 'failed' ? null : lostStepText(step.errorCode);
  return known(STEP_WORDS, step.key)?.description ?? null;
}

/** "Step 2 of 6". */
export const stepOfText = ({ stepIndex, stepCount }: Pick<RunProgress, 'stepIndex' | 'stepCount'>): string => `Step ${Math.max(1, stepIndex)} of ${stepCount}`;

export function currentStepTitle(progress: RunProgress): string | null {
  const step = progress.steps[progress.stepIndex - 1];
  return step ? stepTitle(step.key, progress.steps) : null;
}

export function cardTitle(progress: RunProgress): string {
  const again = isRegeneration(progress);
  switch (progress.status) {
    case 'failed':
    case 'stopped':
      return progress.stepCount > 0 ? `The run stopped at step ${Math.max(1, progress.stepIndex)}` : 'The run stopped';
    case 'cancelled':
      return 'The run was cancelled';
    case 'partial': {
      const missing = progress.steps.filter((s) => s.state === 'failed').map((s) => known(STEP_WORDS, s.key)?.missing);
      return `The model is ready, but ${missing.filter(Boolean).join(' and ') || 'a step did not finish'}`;
    }
    case 'completed':
      return again ? 'The model is up to date' : 'The model is ready';
    default:
      return again ? 'Regenerating part of this model' : 'Generating this semantic model';
  }
}

/** What is left after a run that saved nothing. */
const keptText = (progress: RunProgress, canStartAgain: boolean): string => {
  if (isRegeneration(progress)) return 'The model was not changed.';
  return `No model was saved.${canStartAgain ? ' The tables, the name and the context you chose are kept for the next try.' : ''}`;
};

/** Under the title: the step while the run works, then the outcome. */
export function cardStatus(progress: RunProgress, canStartAgain = false, canOpenProviders = false): string {
  switch (progress.status) {
    case 'queued':
      return 'Waiting to start';
    case 'running':
    case 'stopped':
      return progress.stepCount > 0 ? stepOfText(progress) : 'Working';
    case 'failed':
      // Without its model there is nothing that was kept
      if (progress.errorCode === 'model_not_found') return runErrorText(progress.errorCode);
      return `${isBudgetStop(progress.errorCode) ? BUDGET_STOP_STATUS : runErrorText(progress.errorCode, canOpenProviders)} ${keptText(progress, canStartAgain)}`;
    case 'cancelled':
      return keptText(progress, canStartAgain);
    case 'partial':
      return 'The model is saved and waits for your review.';
    default:
      return 'All steps are done.';
  }
}

/** Under the steps while the run works. A run does not survive a restart of Knecta, so it does not say so. */
export function footerText(progress: RunProgress): string | null {
  if (!isProgressLive(progress)) return null;
  const then = isRegeneration(progress) ? 'The model is updated when all steps are done.' : 'The model opens for review when all steps are done.';
  return `You can leave this page or close the browser: the run continues. ${then}`;
}

/** After "Connection lost." while a run is followed. */
export const RUN_CONNECTION_LOST = `This does not stop the run. ${CATCHES_UP}`;

/** What the confirmation of Stop says is lost. */
export const stopRunBody = (progress: Pick<RunProgress, 'kind'> | null): string =>
  progress && isRegeneration(progress) ? 'The run stops and the model stays as it is. The work done so far is lost.' : 'The run stops and no model is saved. The work done so far is lost.';

/** The chip of a run. */
export function runChip(progress: RunProgress): { status: string; label?: string } {
  if (isProgressLive(progress)) return { status: 'generating', label: isRegeneration(progress) ? 'Regenerating' : 'Generating' };
  // Nothing is broken: it goes on when the budget does
  if (progress.status === 'failed' && isBudgetStop(progress.errorCode)) return { status: 'partial', label: 'Stopped' };
  return progress.status === 'failed' || progress.status === 'stopped' ? { status: 'failed', label: 'Run stopped' } : { status: progress.status };
}

type RunOfStatus = Pick<SemanticModelRun, 'status' | 'progress'>;

/** A run for `JobStatusCompact`: how far it is, or where it stopped. `name`: what the bar is named after. */
export function runJobStatus({ status, progress }: RunOfStatus, name: string): JobStatusCompactProps {
  if (!progress) return { status };
  const chip = runChip(progress);
  const props = { status: chip.status, statusLabel: chip.label };
  const { stepCount, percent } = progress;
  if (isProgressLive(progress)) {
    const line = stepCount > 0 ? [stepOfText(progress), currentStepTitle(progress)].filter(Boolean).join(' · ') : 'Waiting to start';
    return { ...props, line, percent, percentLabel: `Progress of: ${name}` };
  }
  return (progress.status === 'failed' || progress.status === 'stopped') && stepCount > 0 ? { ...props, line: `Stopped at step ${Math.max(1, progress.stepIndex)} of ${stepCount}` } : props;
}

/** The progress of a run; made from the run itself for one that an older API answered without it. */
export function progressOfRun(run: Omit<SemanticModelRun, 'report'>): RunProgress {
  if (run.progress) return run.progress;
  const live = isRunLive(run.status);
  const startedAt = run.startedAt ?? run.createdAt;
  return {
    kind: 'generate',
    status: live ? 'running' : (run.status as 'completed' | 'failed' | 'cancelled'),
    percent: 0,
    stepIndex: 0,
    stepCount: 0,
    steps: [],
    startedAt,
    finishedAt: live ? null : (run.completedAt ?? run.updatedAt),
    updatedAt: run.updatedAt,
    startedBy: null,
    errorCode: null,
    canCancel: live,
    canRetry: false,
  };
}

/** `crm_accounts.account_id`; a key of several columns as `crm_accounts (a, b)`. */
export function endText(dataset: string, columns: readonly string[]): string {
  return columns.length === 1 ? `${dataset}.${columns[0]}` : `${dataset} (${columns.join(', ')})`;
}

/** What the check of a relationship found, in the words of the review tab. */
export function foundSentence(r: CheckedRelationship): string {
  if (!r.crossSource && r.outcome === 'passed') return typeof r.matchRate === 'number' ? `Proved in the data source: ${shareText(r.matchRate)} match` : 'Proved in the data source';
  const said = proofSentence({
    checkStatus: r.outcome,
    reasonCode: r.reasonCode ?? null,
    evidence: r.crossSource ? { kind: 'cross_source', sampledKeys: r.sampledKeys, matchedKeys: r.matchedKeys, matchRate: r.matchRate } : {},
  });
  if (r.outcome === 'passed') return `Proved in DuckDB: ${said}`;
  return r.outcome === 'failed' ? `Not added: ${said.charAt(0).toLowerCase()}${said.slice(1)}` : said;
}
