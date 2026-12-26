import { useState } from 'react';
import { Button } from '@mui/material';
import { CATCHES_UP, ConnectionNotice, ErrorBanner, StepProgressCard, useConfirm } from '../../../ui';
import type { BulkSynonymsJob } from '../../../services/semanticModelBulkSynonyms';
import { BudgetRetryButton } from '../../ai-usage/BudgetRetryButton';
import { currentStep, endedEarlyText, fieldTotal, plural, progressSteps, stepOf } from './synonymJob';
import type { SynonymJobs } from './useSynonymJob';

export interface SynonymJobCardProps {
  job: BulkSynonymsJob;
  jobs: Pick<SynonymJobs, 'failing' | 'lastSuccessAt' | 'stop'>;
  onClose: () => void;
}

/** How far the running bulk synonym job is (#827, mock 07 of `docs/ux/mocks/long-running-work/`). */
export function SynonymJobCard({ job: { progress }, jobs, onClose }: SynonymJobCardProps) {
  const confirm = useConfirm();
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const total = fieldTotal(progress);

  const stop = async () => {
    const ok = await confirm({
      title: 'Stop suggesting synonyms?',
      body: 'The suggestions made so far are kept for you to review. The other fields are not asked about.',
      confirmLabel: 'Stop',
      cancelLabel: 'Keep going',
      destructive: true,
    });
    if (!ok) return;
    setStopping(true);
    setError(null);
    try {
      await jobs.stop();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The request could not be stopped');
    } finally {
      setStopping(false);
    }
  };

  return (
    <StepProgressCard
      label="Synonym suggestions"
      notice={jobs.failing ? <ConnectionNotice>This does not stop the suggestions. {CATCHES_UP}</ConnectionNotice> : undefined}
      lastUpdateAt={jobs.lastSuccessAt}
      title="Suggesting synonyms"
      status={stepOf(progress)}
      statusDetail={currentStep(progress)}
      statusExtra={total ? ` · ${plural(total, 'field', 'fields')} with no synonym` : null}
      percent={progress.percent}
      percentLabel="Progress of the suggestions"
      steps={progressSteps(progress)}
      stepsLabel="Steps of the suggestions"
      footer="You can close this window: the suggestions are kept and wait here for you. Nothing is saved to the model until you save them."
      actions={
        <>
          <Button variant="outlined" onClick={onClose}>
            Close
          </Button>
          <Button variant="outlined" color="error" onClick={() => void stop()} disabled={stopping || !progress.canCancel}>
            Stop
          </Button>
        </>
      }
    >
      <ErrorBanner error={error} />
    </StepProgressCard>
  );
}

/** A job that stopped at the person's daily AI budget (#998): why, what is kept, and the retry. */
export function SynonymBudgetStopCard({ job, onRetry }: { job: BulkSynonymsJob; onRetry: () => void }) {
  return (
    <StepProgressCard
      label="Synonym suggestions"
      title="The suggestions stopped"
      status={endedEarlyText(job) ?? ''}
      tone="warning"
      percentLabel="Progress of the suggestions"
      steps={progressSteps(job.progress)}
      stepsLabel="Steps of the suggestions"
      actions={
        <BudgetRetryButton budgetStop onClick={onRetry}>
          {job.result?.items.length ? 'Ask again' : 'Retry'}
        </BudgetRetryButton>
      }
    />
  );
}
