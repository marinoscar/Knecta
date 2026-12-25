import { Button, Typography } from '@mui/material';
import { type ReactNode } from 'react';

import type { JobProgressView } from '../../../types/jobProgress';
import { StepProgressCard, useBreakpoint } from '../../../ui';
import { Elapsed } from '../../ontologies/build/OntologyBuildCard';
import {
  currentJobStep,
  isJobRunning,
  jobCardTitle,
  jobErrorDetail,
  jobErrorText,
  jobFooter,
  jobStepDetail,
  jobStepOf,
  jobStepStateText,
  jobStepTitle,
  jobTitle,
} from './benchmarkJobText';

export interface BenchmarkJobCardProps {
  /** Of an operation that runs or failed. */
  progress: JobProgressView;
  /** Whose it is, where a page shows several: the title of a pack. */
  subject?: string;
  /** What the server said about the failure. */
  message?: string | null;
  /** `warning`: it failed, and what was there before still works. */
  failedTone?: 'error' | 'warning';
  /** The same action again; left out when this person cannot do it here. */
  onRetry?: () => void;
  retrying?: boolean;
  /** The page cannot reach Knecta: the notice, and when it last could. */
  notice?: ReactNode;
  lastUpdateAt?: number | null;
  /** In place of the foot of the operation; one that failed has none of its own. */
  footer?: string | null;
  /** Between the steps and the foot: the SQL for an administrator. */
  children?: ReactNode;
}

/** The steps of an operation on a benchmark suite, its generated semantics, a public pack or its component checks (#829). */
export function BenchmarkJobCard({
  progress,
  subject,
  message,
  failedTone = 'error',
  onRetry,
  retrying = false,
  notice,
  lastUpdateAt,
  footer,
  children,
}: BenchmarkJobCardProps) {
  const { isPhone } = useBreakpoint();
  const running = isJobRunning(progress);
  const name = subject ? `${jobTitle(progress)}: ${subject}` : jobTitle(progress);
  const detail = running ? null : jobErrorDetail(progress, message);
  return (
    <StepProgressCard
      label={name}
      notice={notice}
      lastUpdateAt={lastUpdateAt}
      title={jobCardTitle(progress)}
      status={running ? jobStepOf(progress) : jobErrorText(progress.errorCode)}
      statusDetail={running ? currentJobStep(progress) : null}
      statusExtra={running ? <Elapsed since={progress.startedAt} /> : null}
      tone={running ? null : failedTone}
      percent={running ? progress.percent : undefined}
      percentLabel={name}
      steps={progress.steps.map((step) => ({
        key: step.key,
        title: jobStepTitle(step.key, progress),
        state: step.state,
        stateText: jobStepStateText(step, progress),
        // On a phone a running step says its count only; why one was skipped or stopped always shows
        detail: isPhone && step.state === 'running' ? null : jobStepDetail(step, progress),
        percent: step.state === 'running' && step.total ? ((step.done ?? 0) / step.total) * 100 : null,
      }))}
      stepsLabel={`Steps: ${name}`}
      footer={footer ?? (running ? jobFooter(progress) : null)}
      actions={
        !running && onRetry ? (
          <Button variant="contained" onClick={onRetry} disabled={retrying} aria-label={subject ? `Try again: ${name}` : undefined}>
            {retrying ? 'Starting…' : 'Try again'}
          </Button>
        ) : undefined
      }
    >
      {detail && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 2, overflowWrap: 'anywhere' }}>
          {`Details: ${detail}`}
        </Typography>
      )}
      {children}
    </StepProgressCard>
  );
}
