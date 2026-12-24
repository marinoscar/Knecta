import AutorenewIcon from '@mui/icons-material/Autorenew';
import CheckIcon from '@mui/icons-material/Check';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlined';
import RemoveIcon from '@mui/icons-material/Remove';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import { Box, Card, LinearProgress, Stack, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { visuallyHidden } from '@mui/utils';
import { useEffect, useState, type ElementType, type ReactNode } from 'react';

import { DISPLAY_FONT } from '../../../theme/brand';
import type { OntologyBuild, OntologyBuildStep } from '../../../types';
import { useBreakpoint } from '../../../ui';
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
} from './buildText';

export interface OntologyBuildCardProps {
  build: OntologyBuild;
  /** The page shows nothing else until the build ends (the ontology is `creating`). */
  opensWhenDone?: boolean;
  /** Buttons at the foot of the card (retry, open the graph). */
  actions?: ReactNode;
  /** Extra content between the steps and the foot (the result of a rebuild). */
  children?: ReactNode;
}

/** The steps of an ontology build: how far it is while it runs, and what is missing when it failed or lost a part. */
export function OntologyBuildCard({ build, opensWhenDone = false, actions, children }: OntologyBuildCardProps) {
  const running = isBuildRunning(build);
  const tone = build.status === 'failed' ? 'error' : build.status === 'partial' ? 'warning' : null;

  return (
    <Card
      variant="outlined"
      component="section"
      aria-label="Ontology build"
      sx={{ flex: 'none', mb: 2, p: { xs: 2.5, sm: 3.5 }, ...(tone && { borderColor: (theme) => alpha(theme.palette[tone].main, 0.5) }) }}
    >
      <Stack direction="row" spacing={2} sx={{ alignItems: 'flex-end', justifyContent: 'space-between' }}>
        <Box sx={{ minWidth: 0 }}>
          <Typography component="h2" sx={{ fontSize: { xs: 20, sm: 22 }, fontWeight: 600, lineHeight: 1.3, overflowWrap: 'anywhere' }}>
            {cardTitle(build)}
          </Typography>
          <Typography color="text.secondary" sx={{ mt: 0.5, fontSize: 15 }}>
            {/* Live: read out when the step or the outcome changes. Counts and time stay outside it. */}
            <span role="status">
              {running ? stepOfText(build) : outcomeText(build)}
              {running && (
                <Box component="span" sx={visuallyHidden}>
                  {`: ${currentStepTitle(build)}`}
                </Box>
              )}
            </span>
            {running && <Elapsed since={build.startedAt} />}
          </Typography>
        </Box>
        {running && (
          <Typography
            component="span"
            color="primary"
            sx={{ flex: 'none', fontFamily: DISPLAY_FONT, fontWeight: 700, fontSize: { xs: 34, sm: 40 }, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}
          >
            {`${build.percent}%`}
          </Typography>
        )}
      </Stack>

      {running && (
        <LinearProgress variant="determinate" value={build.percent} aria-label="Progress of the build" sx={{ mt: 2.5, height: 10, borderRadius: 5 }} />
      )}

      <Box component="ol" aria-label="Steps of the build" sx={{ listStyle: 'none', m: 0, mt: 2.5, p: 0 }}>
        {build.steps.map((step, i) => (
          <BuildStep key={step.key} step={step} build={build} last={i === build.steps.length - 1} />
        ))}
      </Box>

      {children}

      {running && (
        <Typography color="text.secondary" sx={{ mt: 2.5, pt: 2.5, borderTop: 1, borderColor: 'divider', fontSize: 14 }}>
          {footerText(build.kind, opensWhenDone)}
        </Typography>
      )}
      {actions && (
        <Stack direction="row" spacing={1} useFlexGap sx={{ mt: 3, flexWrap: 'wrap', '& .MuiButton-root': { minHeight: 44 } }}>
          {actions}
        </Stack>
      )}
    </Card>
  );
}

/** " · Running for 1 min 20 s", counted from the start the API recorded, so a reload shows the same time. */
function Elapsed({ since }: { since: string }) {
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

function BuildStep({ step, build, last }: { step: OntologyBuildStep; build: OntologyBuild; last: boolean }) {
  const { isPhone } = useBreakpoint();
  const { state } = step;
  const running = state === 'running';
  const title = stepTitle(step.key, build);
  // A failed step stops the whole build, or only its own part.
  const failedTone = build.status === 'failed' ? 'error' : 'warning';
  const wide = !isPhone && isBuildRunning(build);

  let detail: string | null = null;
  if (running || (state === 'done' && wide)) detail = stepDescription(step.key, build);
  else if (state === 'skipped') detail = errorText(step.errorCode);
  else if (state === 'failed') {
    // The reason of a failed build is under the card's title; here is how far the step got.
    detail = build.status === 'failed' ? countText(step) : errorText(step.errorCode);
  }

  return (
    <Box component="li" data-state={state} aria-current={running ? 'step' : undefined} sx={{ display: 'flex', gap: { xs: 1.5, sm: 2 } }}>
      <Box aria-hidden sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 'none' }}>
        <StepIcon state={state} failedTone={failedTone} />
        {!last && <Box sx={{ flex: 1, width: 2, minHeight: 12, bgcolor: state === 'done' ? 'success.main' : 'divider' }} />}
      </Box>
      <Box sx={{ flex: 1, minWidth: 0, pt: '3px', pb: last ? 0 : 2.25 }}>
        <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, columnGap: 2, justifyContent: 'space-between', alignItems: { xs: 'flex-start', sm: 'baseline' } }}>
          <Typography
            component="span"
            color={state === 'waiting' || state === 'skipped' ? 'text.secondary' : 'text.primary'}
            sx={{ fontSize: { xs: 15, sm: 16 }, letterSpacing: 0, lineHeight: 1.4, fontWeight: state === 'waiting' || state === 'skipped' ? 400 : 600 }}
          >
            {title}
          </Typography>
          <Typography
            component="span"
            sx={{ fontSize: 14, letterSpacing: 0, fontVariantNumeric: 'tabular-nums', color: running ? 'primary.main' : state === 'failed' ? `${failedTone}.main` : 'text.secondary' }}
          >
            {stepStateText(step, build)}
            {state === 'done' && wide && step.total > 0 && ` · ${formatCount(step.total)} ${step.total === 1 ? 'item' : 'items'}`}
          </Typography>
        </Box>
        {detail && (
          <Typography color="text.secondary" sx={{ mt: 0.25, fontSize: 14, lineHeight: 1.45 }}>
            {detail}
          </Typography>
        )}
        {running && step.total > 0 && (
          <LinearProgress
            variant="determinate"
            value={Math.min(100, (step.done / step.total) * 100)}
            aria-label={title}
            sx={{ mt: 1.25, height: 6, borderRadius: 3 }}
          />
        )}
      </Box>
    </Box>
  );
}

const STEP_ICON: Partial<Record<OntologyBuildStep['state'], ElementType>> = { done: CheckIcon, running: AutorenewIcon, skipped: RemoveIcon };

function StepIcon({ state, failedTone }: { state: OntologyBuildStep['state']; failedTone: 'error' | 'warning' }) {
  const Icon = state === 'failed' ? (failedTone === 'error' ? ErrorOutlineIcon : WarningAmberIcon) : STEP_ICON[state];
  const tone = state === 'done' ? 'success' : state === 'running' ? 'primary' : state === 'failed' ? failedTone : null;
  return (
    <Box
      data-testid={`step-icon-${state}`}
      sx={{
        width: 28,
        height: 28,
        borderRadius: '50%',
        display: 'grid',
        placeItems: 'center',
        ...(tone ? { bgcolor: `${tone}.main`, color: `${tone}.contrastText` } : { border: 2, borderColor: 'text.disabled', color: 'text.secondary' }),
      }}
    >
      {Icon && (
        <Icon
          sx={{
            fontSize: 18,
            ...(state === 'running' && {
              animation: 'ontology-build-spin 2s linear infinite',
              '@keyframes ontology-build-spin': { to: { transform: 'rotate(360deg)' } },
              '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
            }),
          }}
        />
      )}
    </Box>
  );
}
