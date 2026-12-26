import { Box } from '@mui/material';
import { useEffect, useState, type ReactNode } from 'react';

import type { OntologyBuild, OntologyBuildStep } from '../../../types';
import { StepProgressCard, useBreakpoint, type ProgressStep } from '../../../ui';
import { formatElapsed } from '../../benchmarks/format';
import {
  cardTitle,
  countText,
  currentStepTitle,
  errorText,
  footerText,
  formatCount,
  isBuildRunning,
  outcomeText,
  stepDescription,
  stepOfText,
  stepStateText,
  stepTitle,
  stoppedAtBudget,
} from './buildText';

export interface OntologyBuildCardProps {
  build: OntologyBuild;
  /** The page shows nothing else until the build ends (the ontology is `creating`). */
  opensWhenDone?: boolean;
  /** The page cannot reach Knecta: the notice, and when it last could. */
  notice?: ReactNode;
  lastUpdateAt?: number | null;
  /** Buttons at the foot of the card (retry, open the graph). */
  actions?: ReactNode;
  /** Extra content between the steps and the foot (the result of a rebuild). */
  children?: ReactNode;
}

/** The steps of an ontology build: how far it is while it runs, and what is missing when it failed or lost a part. */
export function OntologyBuildCard({ build, opensWhenDone = false, notice, lastUpdateAt, actions, children }: OntologyBuildCardProps) {
  const { isPhone } = useBreakpoint();
  const running = isBuildRunning(build);
  return (
    <StepProgressCard
      label="Ontology build"
      notice={notice}
      lastUpdateAt={lastUpdateAt}
      title={cardTitle(build)}
      status={running ? stepOfText(build) : outcomeText(build)}
      statusDetail={running ? currentStepTitle(build) : null}
      statusExtra={running ? <Elapsed since={build.startedAt} /> : null}
      tone={build.status === 'failed' && !stoppedAtBudget(build) ? 'error' : build.status === 'failed' || build.status === 'partial' ? 'warning' : null}
      percent={running ? build.percent : undefined}
      percentLabel="Progress of the build"
      steps={build.steps.map((step) => progressStep(step, build, running && !isPhone))}
      stepsLabel="Steps of the build"
      footer={running ? footerText(build.kind, opensWhenDone) : null}
      actions={actions}
    >
      {children}
    </StepProgressCard>
  );
}

/** A step of the build as the card shows it. `wide`: there is room for what a finished step did. */
function progressStep(step: OntologyBuildStep, build: OntologyBuild, wide: boolean): ProgressStep {
  const { state } = step;
  const running = state === 'running';
  let detail: string | null = null;
  if (running || (state === 'done' && wide)) detail = stepDescription(step.key, build);
  else if (state === 'skipped') detail = errorText(step.errorCode);
  else if (state === 'failed') {
    // The reason of a failed build is under the card's title; here is how far the step got.
    detail = build.status === 'failed' ? countText(step) : errorText(step.errorCode);
  }
  const items = state === 'done' && wide && step.total > 0 ? ` · ${formatCount(step.total)} ${step.total === 1 ? 'item' : 'items'}` : '';
  return {
    key: step.key,
    title: stepTitle(step.key, build),
    state,
    stateText: `${stepStateText(step, build)}${items}`,
    detail,
    percent: running && step.total > 0 ? (step.done / step.total) * 100 : null,
  };
}

/** " · Running for 1 min 20 s", counted from the start the API recorded, so a reload shows the same time. */
export function Elapsed({ since }: { since: string }) {
  const { isPhone } = useBreakpoint();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const elapsed = now - new Date(since).getTime();
  if (Number.isNaN(elapsed)) return null;
  return (
    <Box component="span" sx={{ fontVariantNumeric: 'tabular-nums' }}>
      {` · ${isPhone ? '' : 'Running for '}${formatElapsed(Math.max(0, elapsed))}`}
    </Box>
  );
}
