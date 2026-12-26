import { type ReactNode } from 'react';

import type { JobProgressView } from '../../types/jobProgress';
import { isJobLive } from '../../types/jobProgress';
import { StepProgressCard, useBreakpoint } from '../../ui';
import { isBudgetStop } from '../ai-usage/budgetText';
import { Elapsed } from '../ontologies/build/OntologyBuildCard';
import { errorText, jobFooter, jobName, jobTitle, stepDetail, stepStateText, stepTitle } from './sampleDataText';

export interface SampleDataJobCardProps {
  /** An install or a removal that runs or failed. */
  progress: JobProgressView;
  /** The page cannot reach Knecta: the notice, and when it last could. */
  notice?: ReactNode;
  lastUpdateAt?: number | null;
  actions?: ReactNode;
  children?: ReactNode;
}

/** The steps of the install or removal of the sample data (#1007). */
export function SampleDataJobCard({ progress, notice, lastUpdateAt, actions, children }: SampleDataJobCardProps) {
  const { isPhone } = useBreakpoint();
  const running = isJobLive(progress);
  const name = jobName(progress);
  const current = progress.steps[progress.stepIndex - 1];
  return (
    <StepProgressCard
      label={name}
      notice={notice}
      lastUpdateAt={lastUpdateAt}
      title={jobTitle(progress)}
      status={running ? `Step ${progress.stepIndex} of ${progress.stepCount}` : errorText(progress.errorCode)}
      statusDetail={running && current ? stepTitle(current.key) : null}
      statusExtra={running ? <Elapsed since={progress.startedAt} /> : null}
      tone={running ? null : isBudgetStop(progress.errorCode) ? 'warning' : 'error'}
      percent={running ? progress.percent : undefined}
      percentLabel={name}
      steps={progress.steps.map((step) => ({
        key: step.key,
        title: stepTitle(step.key),
        state: step.state,
        stateText: stepStateText(step, progress),
        detail: isPhone && step.state === 'running' ? null : stepDetail(step),
        percent: step.state === 'running' && step.total ? ((step.done ?? 0) / step.total) * 100 : null,
      }))}
      stepsLabel={`Steps: ${name}`}
      footer={running ? jobFooter(progress) : null}
      actions={actions}
    >
      {children}
    </StepProgressCard>
  );
}
