// Every word about the progress of a check-up (#824): its steps, who started
// it, and one sentence with a next action per error code. The step titles are
// also those of the CLI (tools/app/src/commands/doctor.ts): change both together.
import type { DoctorLiveRun, DoctorRunSummary, DoctorTier } from '../../../services/ontologyDoctor';
import type { JobProgressStep, JobProgressView } from '../../../types/jobProgress';
import type { JobStatusCompactProps } from '../../../ui';
import { startedText } from '../deletion/deletionText';
import { num, plural, runStarterText } from './findingText';

const STEPS: Record<string, { title: string; detail: string }> = {
  loading: { title: 'Read the ontology', detail: 'With its semantic model, business concepts and verified queries' },
  catalog: { title: 'Read the tables and columns', detail: 'As they are in the source today' },
  warehouse: { title: 'Check the warehouse', detail: 'What was removed, changed or added since' },
  semantic_model: { title: 'Check the semantic model', detail: 'Datasets, fields, relationships and metrics' },
  business_ontology: { title: 'Check the business ontology', detail: 'Concepts and their links to data' },
  verified_queries: { title: 'Check the verified queries', detail: 'Whether the tables and columns they use still exist' },
  proving_relationships: { title: 'Prove relationships', detail: 'Each join is run on the warehouse, read-only' },
  dry_running_metrics: { title: 'Dry-run metrics', detail: 'Each formula is tested on the warehouse, read-only' },
  dry_running_verified_queries: { title: 'Dry-run verified queries', detail: 'Each approved query is tested on the warehouse, read-only' },
  saving: { title: 'Save the diagnosis', detail: 'The findings, with a treatment for each' },
};

/** What the counted steps count. */
const UNIT: Record<string, [string, string]> = {
  proving_relationships: ['relationship', 'relationships'],
  dry_running_metrics: ['metric', 'metrics'],
  dry_running_verified_queries: ['verified query', 'verified queries'],
};

const own = <T>(table: Record<string, T>, key: string | null): T | undefined => (key !== null && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);

/** An unknown key is shown in words. */
export function stepTitle(key: string): string {
  const text = key.replace(/_/g, ' ');
  return own(STEPS, key)?.title ?? text.charAt(0).toUpperCase() + text.slice(1);
}

export const stepDetail = (key: string): string | null => own(STEPS, key)?.detail ?? null;

const isRunning = (view: Pick<JobProgressView, 'status'>) => view.status === 'queued' || view.status === 'running';

/** The state of a step with its count; "Not started" once the run ended without it. */
export function stepStateText(step: JobProgressStep, view: Pick<JobProgressView, 'status'>): string {
  const counted = step.done !== null && !!step.total;
  const count = counted ? `${num(step.done ?? 0)} of ${num(step.total ?? 0)}` : null;
  switch (step.state) {
    case 'done': {
      const unit = own(UNIT, step.key);
      return step.total && unit ? `Done · ${plural(step.total, ...unit)}` : 'Done';
    }
    case 'running':
      if (isRunning(view)) return count ?? 'Working';
      return count ? `Stopped at ${count}` : 'Stopped';
    case 'failed':
      return count ? `Stopped at ${count}` : 'Failed';
    case 'skipped':
      return 'Skipped';
    default:
      return isRunning(view) ? 'Waiting' : 'Not started';
  }
}

export const stepOfText = (view: JobProgressView): string => `Step ${view.stepIndex} of ${view.stepCount}`;

export const currentStepTitle = (view: JobProgressView): string | null => {
  const step = view.steps[view.stepIndex - 1];
  return step ? stepTitle(step.key) : null;
};

/** "Step 3 of 7", or only the state for a run that waits or has no steps. */
export function liveStatusText(live: Pick<DoctorLiveRun, 'status' | 'progress'>): string {
  if (live.status === 'queued') return 'Waiting to start';
  return live.progress ? stepOfText(live.progress) : 'Running';
}

export const RUNNING_TITLE: Record<DoctorTier, string> = { quick: 'Checking this ontology', full: 'Examining this ontology' };

/** "Started by María López at 10:42", "Scheduled", or what else started it, in the words of the history. */
export function starterText({ trigger, progress, startedAt }: Pick<DoctorLiveRun, 'trigger' | 'progress' | 'startedAt'>): string | null {
  if (trigger === 'schedule') return 'Scheduled';
  if (trigger !== 'manual') return runStarterText({ trigger, startedBy: null });
  const at = progress?.startedAt ?? startedAt;
  const by = progress?.startedBy;
  return at ? startedText({ startedAt: at, startedBy: by ? { id: by.id, displayName: by.name } : null }) : null;
}

export const RUNNING_FOOTER = 'You can leave this page: the check-up continues. The diagnosis appears here when every step is done.';

export const CONNECTION_LOST = 'This does not stop the check-up.';

export const STOP_CONFIRM = {
  title: 'Stop this check-up?',
  body: 'What it checked so far is not kept. The last diagnosis stays as it is.',
  confirmLabel: 'Stop the check-up',
  cancelLabel: 'Keep it running',
  destructive: true,
} as const;

const ERROR_SENTENCE: Record<string, string> = {
  timeout: 'It took longer than its time limit. Run it again, or ask an administrator to raise the limit.',
  interrupted: 'Knecta restarted while it was running. Run it again.',
  model_unreadable: 'The semantic model could not be read. Check the semantic model, then run it again.',
};

const GENERAL_ERROR = 'Something went wrong inside Knecta. Run it again, and tell your administrator if it happens again.';

export function endedTitle(run: Pick<DoctorRunSummary, 'status' | 'tier'>, view: JobProgressView): string {
  const what = run.tier === 'full' ? 'The examination' : 'The check-up';
  return `${what} ${run.status === 'cancelled' ? 'was stopped' : 'stopped'} at step ${view.stepIndex}`;
}

/** Why it has no diagnosis. An unknown code gets a general sentence, never the code. */
export const endedText = (run: Pick<DoctorRunSummary, 'status' | 'errorCode'>): string =>
  run.status === 'cancelled' ? 'It was cancelled, so it has no diagnosis.' : (own(ERROR_SENTENCE, run.errorCode) ?? GENERAL_ERROR);

/** The live check-up for `JobStatusCompact`. `short`: only the chip, where its card is on the page too. */
export function doctorJobStatus(live: DoctorLiveRun, short: boolean): JobStatusCompactProps {
  const chip = { status: live.status, statusLabel: live.status === 'queued' ? 'Check-up waiting' : 'Check-up running' };
  if (short || live.status === 'queued' || !live.progress) return chip;
  return {
    ...chip,
    line: `${stepOfText(live.progress)} · ${currentStepTitle(live.progress)}`,
    percent: live.progress.percent,
    percentLabel: 'Progress of the check-up',
  };
}
