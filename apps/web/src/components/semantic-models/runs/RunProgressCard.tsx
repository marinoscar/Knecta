/** A generation run as every screen that follows one shows it (#822): the wizard, the run page and the regeneration dialog. */
import type { ReactNode } from 'react';
import { useCanOpenLlmProviders } from '../../../hooks/useCanOpenLlmProviders';
import type { RunProgress } from '../../../services/semanticModelRunProgress';
import { StepProgressCard } from '../../../ui';
import { isBudgetStop } from '../../ai-usage/budgetText';
import { ProviderPageLink } from './ProviderPageLink';
import { cardStatus, cardTitle, currentStepTitle, footerText, isProgressLive, stepDetail, stepStateText, stepTitle } from './runText';

export interface RunProgressCardProps {
  progress: RunProgress;
  /** The page cannot reach Knecta: the notice, and when it last could. */
  notice?: ReactNode;
  lastUpdateAt?: number | null;
  /** Start again is offered beside the card: the outcome says what it keeps. */
  canStartAgain?: boolean;
  actions?: ReactNode;
  children?: ReactNode;
}

export function RunProgressCard({ progress, notice, lastUpdateAt, canStartAgain, actions, children }: RunProgressCardProps) {
  const { status, steps } = progress;
  const canOpenProviders = useCanOpenLlmProviders();
  const live = isProgressLive(progress);
  // A run that stopped keeps the percentage it reached
  const stopped = status === 'failed' || status === 'cancelled';
  const failedTone = isBudgetStop(progress.errorCode) ? 'warning' : 'error';
  return (
    <StepProgressCard
      label="Generation run"
      notice={notice}
      lastUpdateAt={lastUpdateAt}
      title={cardTitle(progress)}
      status={<ProviderPageLink text={cardStatus(progress, canStartAgain, canOpenProviders)} />}
      statusDetail={status === 'running' ? currentStepTitle(progress) : null}
      tone={status === 'failed' ? failedTone : status === 'partial' ? 'warning' : null}
      percent={live || stopped ? progress.percent : undefined}
      percentLabel="Progress of the run"
      steps={steps.map((step) => ({
        key: step.key,
        title: stepTitle(step.key, steps),
        state: step.state,
        stateText: stepStateText(step, progress),
        detail: stepDetail(step, progress),
        percent: step.state === 'running' && step.total ? ((step.done ?? 0) / step.total) * 100 : null,
      }))}
      stepsLabel="Steps of the run"
      footer={footerText(progress)}
      actions={actions}
    >
      {children}
    </StepProgressCard>
  );
}
