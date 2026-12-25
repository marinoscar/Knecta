// The card of every background job with named steps (epic #812, D4): title, "Step 2 of 5", percentage and bar,
// the steps with their icons, and a foot. The words come from the caller.
import AutorenewIcon from '@mui/icons-material/Autorenew';
import CheckIcon from '@mui/icons-material/Check';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlined';
import RemoveIcon from '@mui/icons-material/Remove';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import { Box, Card, LinearProgress, Stack, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { visuallyHidden } from '@mui/utils';
import { type ElementType, type ReactNode } from 'react';

import { DISPLAY_FONT } from '../theme/brand';
import type { JobStepState } from '../types/jobProgress';

export interface ProgressStep {
  key: string;
  title: string;
  state: JobStepState;
  /** The state in words, with its count: "6,400 of 10,500", "Done". */
  stateText: string;
  /** A second line under the title. */
  detail?: string | null;
  /** How far the step is, 0 to 100, as a thin bar; null draws none. */
  percent?: number | null;
}

export interface StepProgressCardProps {
  /** The card's accessible name. */
  label: string;
  /** Above the title: `ConnectionNotice` while the page cannot reach Knecta. */
  notice?: ReactNode;
  /** When what the card shows was read; told in place of `statusExtra` while the notice shows. */
  lastUpdateAt?: number | string | null;
  title: string;
  /** Read out when it changes: the step, or the outcome. Counts and time do not belong here. */
  status: string;
  /** The step's title, for a screen reader only ("Step 2 of 5: Delete the data graph"). */
  statusDetail?: string | null;
  /** After the status and outside the live region: the elapsed time. */
  statusExtra?: ReactNode;
  /** The outcome: it colours the border, a failed step and the bar. */
  tone?: 'error' | 'warning' | null;
  /** 0 to 100 as the API reported it; null: it runs and its percentage is not known; left out: no bar (it ended). */
  percent?: number | null;
  percentLabel: string;
  /** Empty when they are not known: no list. */
  steps: ProgressStep[];
  stepsLabel: string;
  footer?: ReactNode;
  /** Buttons at the foot. */
  actions?: ReactNode;
  /** Between the steps and the foot. */
  children?: ReactNode;
}

export function StepProgressCard({ label, notice, lastUpdateAt, title, status, statusDetail, statusExtra, tone = null, percent, percentLabel, steps, stepsLabel, footer, actions, children }: StepProgressCardProps) {
  const barColor = tone ?? 'primary';
  const lastUpdate = notice ? clockText(lastUpdateAt) : null;
  return (
    <Card
      variant="outlined"
      component="section"
      aria-label={label}
      sx={{ flex: 'none', mb: 2, p: { xs: 2.5, sm: 3.5 }, ...(tone && { borderColor: (theme) => alpha(theme.palette[tone].main, 0.5) }) }}
    >
      {notice}
      <Stack direction="row" spacing={2} sx={{ alignItems: 'flex-end', justifyContent: 'space-between' }}>
        <Box sx={{ minWidth: 0 }}>
          <Typography component="h2" sx={{ fontSize: { xs: 20, sm: 22 }, fontWeight: 600, lineHeight: 1.3, overflowWrap: 'anywhere' }}>
            {title}
          </Typography>
          <Typography color="text.secondary" sx={{ mt: 0.5, fontSize: 15 }}>
            {/* Live: read out when the step or the outcome changes. Counts and time stay outside it. */}
            <span role="status">
              {status}
              {statusDetail && (
                <Box component="span" sx={visuallyHidden}>
                  {`: ${statusDetail}`}
                </Box>
              )}
            </span>
            {lastUpdate ? ` · last update at ${lastUpdate}` : statusExtra}
          </Typography>
        </Box>
        {typeof percent === 'number' && (
          <Typography
            component="span"
            color={tone ? `${tone}.main` : 'primary'}
            sx={{ flex: 'none', fontFamily: DISPLAY_FONT, fontWeight: 700, fontSize: { xs: 34, sm: 40 }, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}
          >
            {`${percent}%`}
          </Typography>
        )}
      </Stack>

      {percent !== undefined && (
        <LinearProgress
          variant={percent === null ? 'indeterminate' : 'determinate'}
          color={barColor}
          value={percent ?? undefined}
          aria-label={percentLabel}
          sx={{ mt: 2.5, height: 10, borderRadius: 5 }}
        />
      )}

      {steps.length > 0 && (
        <Box component="ol" aria-label={stepsLabel} sx={{ listStyle: 'none', m: 0, mt: 2.5, p: 0 }}>
          {steps.map((step, i) => (
            <StepRow key={step.key} step={step} failedTone={tone ?? 'warning'} last={i === steps.length - 1} />
          ))}
        </Box>
      )}

      {children}

      {footer && (
        <Typography color="text.secondary" sx={{ mt: 2.5, pt: 2.5, borderTop: 1, borderColor: 'divider', fontSize: 14 }}>
          {footer}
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

/** "10:48:12" on the person's own clock; null for no time. */
function clockText(at: number | string | null | undefined): string | null {
  if (at === null || at === undefined) return null;
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function StepRow({ step, failedTone, last }: { step: ProgressStep; failedTone: 'error' | 'warning'; last: boolean }) {
  const { state, title } = step;
  const running = state === 'running';
  const quiet = state === 'waiting' || state === 'skipped';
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
            color={quiet ? 'text.secondary' : 'text.primary'}
            sx={{ fontSize: { xs: 15, sm: 16 }, letterSpacing: 0, lineHeight: 1.4, fontWeight: quiet ? 400 : 600 }}
          >
            {title}
          </Typography>
          <Typography
            component="span"
            sx={{ fontSize: 14, letterSpacing: 0, fontVariantNumeric: 'tabular-nums', color: running ? 'primary.main' : state === 'failed' ? `${failedTone}.main` : 'text.secondary' }}
          >
            {step.stateText}
          </Typography>
        </Box>
        {step.detail && (
          <Typography color="text.secondary" sx={{ mt: 0.25, fontSize: 14, lineHeight: 1.45 }}>
            {step.detail}
          </Typography>
        )}
        {typeof step.percent === 'number' && (
          <LinearProgress
            variant="determinate"
            color={state === 'failed' ? failedTone : 'primary'}
            value={Math.min(100, step.percent)}
            aria-label={title}
            sx={{ mt: 1.25, height: 6, borderRadius: 3 }}
          />
        )}
      </Box>
    </Box>
  );
}

const STEP_ICON: Partial<Record<JobStepState, ElementType>> = { done: CheckIcon, running: AutorenewIcon, skipped: RemoveIcon };

function StepIcon({ state, failedTone }: { state: JobStepState; failedTone: 'error' | 'warning' }) {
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
              animation: 'step-progress-spin 2s linear infinite',
              '@keyframes step-progress-spin': { to: { transform: 'rotate(360deg)' } },
              '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
            }),
          }}
        />
      )}
    </Box>
  );
}
