import { Button } from '@mui/material';
import { type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import type { DoctorLiveRun, DoctorRunSummary } from '../../../services/ontologyDoctor';
import type { JobProgressView } from '../../../types/jobProgress';
import { StepProgressCard, useBreakpoint, type ProgressStep } from '../../../ui';
import { Elapsed } from '../build/OntologyBuildCard';
import {
  RUNNING_FOOTER,
  RUNNING_TITLE,
  currentStepTitle,
  endedText,
  endedTitle,
  liveStatusText,
  starterText,
  stepDetail,
  stepStateText,
  stepTitle,
} from './doctorProgressText';
import { useDisplayTimeZone } from '../../../ui';

/** The steps as the card shows them. `wide`: there is room for what each does. */
const cardSteps = (view: JobProgressView | null, wide: boolean): ProgressStep[] =>
  (view?.steps ?? []).map((step) => ({
    key: step.key,
    title: stepTitle(step.key),
    state: step.state,
    stateText: view ? stepStateText(step, view) : '',
    detail: wide ? stepDetail(step.key) : null,
    percent: (step.state === 'running' || step.state === 'failed') && step.total ? ((step.done ?? 0) / step.total) * 100 : null,
  }));

export interface DoctorProgressCardProps {
  live: DoctorLiveRun;
  /** `ontologies:write`: the run can be stopped. */
  canStop: boolean;
  stopping: boolean;
  onStop: () => void;
  /** The page cannot reach Knecta: the notice, and when it last could. */
  notice?: ReactNode;
  lastUpdateAt?: number | null;
}

/** The check-up that is running: its steps and how far it is. Without steps (a run started before they were recorded), only its state. */
export function DoctorProgressCard({ live, canStop, stopping, onStop, notice, lastUpdateAt }: DoctorProgressCardProps) {
  const { isPhone } = useBreakpoint();
  const { progress, status } = live;
  const running = status === 'running';
  useDisplayTimeZone();
  const starter = starterText(live);
  const since = progress?.startedAt ?? live.startedAt;
  return (
    <StepProgressCard
      label="Check-up in progress"
      notice={notice}
      lastUpdateAt={lastUpdateAt}
      title={RUNNING_TITLE[live.tier]}
      status={liveStatusText(live)}
      statusDetail={running && progress ? currentStepTitle(progress) : null}
      statusExtra={
        <>
          {starter && ` · ${starter}`}
          {running && since && <Elapsed since={since} />}
        </>
      }
      percent={progress ? progress.percent : null}
      percentLabel="Progress of the check-up"
      steps={cardSteps(progress, !isPhone)}
      stepsLabel="Steps of the check-up"
      footer={RUNNING_FOOTER}
      actions={
        canStop && (progress?.canCancel ?? true) ? (
          <Button variant="outlined" onClick={onStop} disabled={stopping}>
            Stop the check-up
          </Button>
        ) : undefined
      }
    />
  );
}

/** A check-up that failed or was cancelled: the step it stopped at, and why. */
export function DoctorEndedCard({ run, progress, back }: { run: DoctorRunSummary; progress: JobProgressView; back: { to: string; label: string } }) {
  const { isPhone } = useBreakpoint();
  return (
    <StepProgressCard
      label="Check-up that did not finish"
      title={endedTitle(run, progress)}
      status={endedText(run)}
      tone={run.status === 'failed' ? 'error' : null}
      percentLabel="Progress of the check-up"
      steps={cardSteps(progress, !isPhone)}
      stepsLabel="Steps of the check-up"
      footer={run.status === 'failed' ? 'It has no diagnosis. Nothing was changed.' : null}
      actions={
        <Button variant="outlined" component={RouterLink} to={back.to}>
          {back.label}
        </Button>
      }
    />
  );
}
