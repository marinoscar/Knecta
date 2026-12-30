import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { alpha, Box, Button, Checkbox, FormControlLabel, LinearProgress, Link, Stack, Typography } from '@mui/material';
import { Check as CheckIcon } from '@mui/icons-material';
import { visuallyHidden } from '@mui/utils';
import { useCanCreateConnections } from '../access/useItemAccess';
import { SAMPLE_DATA_PATH } from '../../config/adminSections';
import { usePermissions } from '../../hooks/usePermissions';
import { useNotifications } from '../../contexts/NotificationContext';
import type { HomeSetup } from '../../types';
import type { TokenBudget } from '../../types/aiUsage';
import { AiBudgetNotice } from '../ai-usage/AiBudgetNotice';
import { ASK_AGAIN_TEXT } from '../ai-usage/budgetText';
import { AskComposer } from '../ask';
import { FLOW } from '../shell/flowText';

/** How often the summary is fetched again while a semantic model run is under way. */
export const SETUP_POLL_MS = 10_000;

/** The slower poll while the tab is hidden, only for a user who asked to be notified. */
export const SETUP_POLL_HIDDEN_MS = 60_000;

/** Home's column: one left edge, at most 860 px (the same as the ready home). */
const COLUMN_MAX_WIDTH = 860;

type StepState = 'done' | 'current' | 'pending';
type SetupStep = HomeSetup['step'];

const STEP_ORDER: SetupStep[] = ['connect', 'model', 'ontology'];

/** The permission that finishes each step; without it the step has no button. */
export const STEP_PERMISSION: Record<SetupStep, string> = {
  connect: 'connections:write',
  model: 'semantic_models:generate',
  ontology: 'ontologies:write',
};

const HEADLINE: Record<SetupStep, string> = {
  connect: 'Three steps before you can ask',
  model: 'Two steps left before you can ask',
  ontology: 'One step left before you can ask',
};

const STATE_TEXT: Record<StepState, string> = {
  done: 'Done',
  current: 'Current step',
  pending: 'Not started',
};

export interface FirstRunProps {
  /** The summary's setup block; null when it failed to load (then the first step is assumed). */
  setup: HomeSetup | null;
  /** The person's daily AI budget (#998), read by the page. */
  budget?: TokenBudget | null;
  /** The muted line above the headline, e.g. "Welcome, María". */
  welcomeLine: string;
  /** Fetches the summary again (polled while a run is active). */
  onRefresh: () => unknown;
  /** The "Notify me" checkbox, owned by the page so the choice outlives this view. */
  notifyWhenReady: boolean;
  onNotifyWhenReadyChange: (on: boolean) => void;
}

/**
 * Polls `onRefresh` every 10 seconds while `active` and the tab is visible, and
 * once more as soon as the tab is shown again. While the tab is hidden it pauses,
 * unless `pollWhileHidden` (the user asked to be notified and the browser allows
 * it): then it polls every 60 seconds, so the change to ready can notify in the
 * background. It stops when `active` turns false (the run ended) and on unmount
 * (the page switched to the ready home).
 */
export function useSetupPolling(active: boolean, onRefresh: () => unknown, pollWhileHidden = false): void {
  // The latest callback, so a new function on each render does not restart the timer.
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  useEffect(() => {
    if (!active) return undefined;
    const refresh = () => void refreshRef.current();
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const schedule = () => {
      stop();
      if (!document.hidden) timer = setInterval(refresh, SETUP_POLL_MS);
      else if (pollWhileHidden) timer = setInterval(refresh, SETUP_POLL_HIDDEN_MS);
    };
    const onVisibility = () => {
      if (!document.hidden) refresh();
      schedule();
    };
    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active, pollWhileHidden]);
}

/** The marker at the left of a step: a check when done, the number otherwise. */
function StepMarker({ index, state }: { index: number; state: StepState }) {
  return (
    <Box
      aria-hidden
      sx={{
        width: 32,
        height: 32,
        borderRadius: '50%',
        flex: 'none',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        typography: 'body2',
        fontWeight: 700,
        ...(state === 'done' && {
          color: 'success.main',
          bgcolor: (t) => alpha(t.palette.success.main, 0.14),
        }),
        ...(state === 'current' && { color: 'secondary.contrastText', bgcolor: 'secondary.main' }),
        ...(state === 'pending' && { color: 'text.secondary', border: 1, borderColor: 'text.disabled' }),
      }}
    >
      {state === 'done' ? <CheckIcon fontSize="small" /> : index + 1}
    </Box>
  );
}

interface StepProps {
  index: number;
  state: StepState;
  title: string;
  detail: ReactNode;
  /** A link at the right (desktop) or under the text (phone). */
  aside?: ReactNode;
  children?: ReactNode;
}

function Step({ index, state, title, detail, aside, children }: StepProps) {
  return (
    <Box
      component="li"
      aria-current={state === 'current' ? 'step' : undefined}
      data-state={state}
      sx={{
        display: 'flex',
        gap: 2,
        p: { xs: 2, sm: 2.5 },
        borderRadius: 2,
        bgcolor: state === 'pending' ? 'transparent' : 'background.paper',
        border: state === 'current' ? 2 : 1,
        borderStyle: state === 'pending' ? 'dashed' : 'solid',
        borderColor: state === 'current' ? 'primary.main' : 'divider',
        minWidth: 0,
      }}
    >
      <StepMarker index={index} state={state} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Box
          sx={{
            display: 'flex',
            flexDirection: { xs: 'column', sm: 'row' },
            alignItems: { xs: 'flex-start', sm: 'flex-start' },
            justifyContent: 'space-between',
            columnGap: 2,
          }}
        >
          <Box sx={{ minWidth: 0 }}>
            <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
              {title}
              <Box component="span" sx={visuallyHidden}>
                {`. ${STATE_TEXT[state]}`}
              </Box>
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {detail}
            </Typography>
          </Box>
          {aside && <Box sx={{ flex: 'none' }}>{aside}</Box>}
        </Box>
        {children && <Box sx={{ mt: 2 }}>{children}</Box>}
      </Box>
    </Box>
  );
}

function StepLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link
      component={RouterLink}
      to={to}
      variant="body2"
      underline="hover"
      sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}
    >
      {children}
    </Link>
  );
}

function StepButton({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Button component={RouterLink} to={to} variant="contained" sx={{ minHeight: 44 }}>
      {children}
    </Button>
  );
}

/** What the run is doing, in words, when it has no table counts yet. */
function runStatusLine(run: NonNullable<HomeSetup['run']>): string {
  if (run.progress) return `${run.progress.done} of ${run.progress.total} tables described`;
  if (run.status === 'pending') return 'Waiting to start';
  if (run.status === 'planning') return 'Planning which tables to describe';
  return 'Describing your tables';
}

function RunProgress({ run, canWatch }: { run: NonNullable<HomeSetup['run']>; canWatch: boolean }) {
  const counts = run.progress && run.progress.total > 0 ? run.progress : null;
  const line = runStatusLine(run);
  return (
    <Box>
      {counts ? (
        <LinearProgress
          variant="determinate"
          color="secondary"
          value={Math.min(100, (counts.done / counts.total) * 100)}
          aria-label="Semantic model progress"
          aria-valuenow={counts.done}
          aria-valuemin={0}
          aria-valuemax={counts.total}
          aria-valuetext={line}
          sx={{ height: 6, borderRadius: 3 }}
        />
      ) : (
        <LinearProgress
          variant="indeterminate"
          color="secondary"
          aria-label="Semantic model progress"
          aria-valuetext={line}
          sx={{ height: 6, borderRadius: 3 }}
        />
      )}
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          columnGap: 2,
          mt: 0.5,
        }}
      >
        <Typography variant="body2" color="text.secondary" role="status">
          {line}
        </Typography>
        {canWatch && <StepLink to="/semantic-models">Watch it work</StepLink>}
      </Box>
    </Box>
  );
}

/** The browser-notification opt-in: the only place on home that asks for the permission. */
function NotifyOptIn({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) {
  const { isSupported, browserPermission, requestBrowserPermission } = useNotifications();
  const [blocked, setBlocked] = useState(false);
  const [asking, setAsking] = useState(false);
  const granted = isSupported && browserPermission === 'granted';

  // Already allowed: the page says the user will be notified, so it counts as opted in.
  useEffect(() => {
    if (granted && !checked) onChange(true);
  }, [granted, checked, onChange]);

  if (!isSupported) return null;
  if (browserPermission === 'granted') {
    return (
      <Typography variant="body2" color="text.secondary">
        You will be notified here when it is ready.
      </Typography>
    );
  }

  const handleChange = async (on: boolean) => {
    setBlocked(false);
    if (!on) {
      onChange(false);
      return;
    }
    onChange(true);
    setAsking(true);
    let granted = false;
    try {
      granted = await requestBrowserPermission();
    } catch {
      granted = false;
    } finally {
      setAsking(false);
    }
    if (!granted) {
      onChange(false);
      setBlocked(true);
    }
  };

  return (
    <Box>
      <FormControlLabel
        sx={{ minHeight: 44, mr: 0 }}
        control={
          <Checkbox
            checked={checked}
            disabled={asking}
            onChange={(e) => void handleChange(e.target.checked)}
            sx={{ p: 1.25 }}
          />
        }
        label="Notify me in this browser when it is ready"
      />
      {blocked && (
        <Typography variant="body2" color="text.secondary" role="status">
          Your browser blocked notifications for Knecta. You can allow them in the browser&apos;s site settings.
        </Typography>
      )}
    </Box>
  );
}

/**
 * Home before the first ontology is ready (epic #397 §3.3, mock 3): what is
 * left to do, how far the current step is, and where the user will ask.
 */
export function FirstRun({ setup, budget = null, welcomeLine, onRefresh, notifyWhenReady, onNotifyWhenReadyChange }: FirstRunProps) {
  const { hasPermission } = usePermissions();
  const step: SetupStep = setup?.step ?? 'connect';
  const run = step === 'model' ? (setup?.run ?? null) : null;
  const currentIndex = STEP_ORDER.indexOf(step);
  const stateOf = (index: number): StepState =>
    index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'pending';
  const { mayCreate: canAddConnection } = useCanCreateConnections();
  const canAct = step === 'connect' ? canAddConnection : hasPermission(STEP_PERMISSION[step]);
  const canInstallSample = hasPermission('system_settings:write');

  const { browserPermission } = useNotifications();
  useSetupPolling(run !== null, onRefresh, notifyWhenReady && browserPermission === 'granted');

  const connectState = stateOf(0);
  const modelState = stateOf(1);
  const ontologyState = stateOf(2);

  return (
    <Box sx={{ maxWidth: COLUMN_MAX_WIDTH, minWidth: 0 }} data-testid="home-first-run">
      <Stack spacing={{ xs: 2, sm: 3 }}>
        <Box>
          <Typography variant="body1" color="text.secondary">
            {welcomeLine}
          </Typography>
          <Typography
            variant="h4"
            component="h1"
            sx={{ fontSize: { xs: '1.75rem', sm: '2.5rem' }, overflowWrap: 'anywhere' }}
          >
            {HEADLINE[step]}
          </Typography>
          <Typography variant="body1" color="text.secondary" sx={{ mt: 1 }}>
            Knecta answers questions from a model of your business, not from raw tables. It builds that model for you;
            you review it.
          </Typography>
        </Box>

        <Stack component="ol" spacing={2} aria-label="Setup steps" sx={{ listStyle: 'none', m: 0, p: 0 }}>
          <Step
            index={0}
            state={connectState}
            title="Connect a database"
            detail={
              connectState === 'done'
                ? setup?.connection
                  ? `Done. ${setup.connection.name}.`
                  : 'Done.'
                : 'Knecta reads your tables through a read-only connection.'
            }
            aside={connectState === 'done' && canAddConnection ? <StepLink to="/connections">Add another</StepLink> : undefined}
          >
            {connectState === 'current' && (canAct || canInstallSample) ? (
              <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center', columnGap: 2 }}>
                {canAct && <StepButton to="/connections">Connect a database</StepButton>}
                {canInstallSample && <StepLink to={SAMPLE_DATA_PATH}>Or try it with sample data</StepLink>}
              </Stack>
            ) : null}
          </Step>

          <Step
            index={1}
            state={modelState}
            title="Describe what the data means"
            detail={
              modelState === 'done'
                ? 'Done.'
                : modelState === 'pending'
                  ? 'Knecta reads your tables and writes a semantic model of what they mean. Starts when step 1 ends.'
                  : run
                    ? 'Knecta is reading your tables and writing the semantic model. You can leave this page; it keeps going.'
                    : 'Knecta reads your tables and writes a semantic model of what they mean.'
            }
          >
            {modelState === 'current' &&
              (run ? (
                <RunProgress run={run} canWatch={hasPermission('semantic_models:read')} />
              ) : canAct ? (
                <StepButton to="/semantic-models/new">Generate the semantic model</StepButton>
              ) : null)}
          </Step>

          <Step
            index={2}
            state={ontologyState}
            title="Review the business concepts"
            detail={
              ontologyState === 'pending'
                ? 'Knecta drafts your business concepts and how they relate. Starts when step 2 ends.'
                : `Knecta drafts your business concepts and how they relate; you review them. Then the ${FLOW.dataAgent.name} can answer.`
            }
          >
            {ontologyState === 'current' && canAct ? <StepButton to="/ontologies">Create the ontology</StepButton> : null}
          </Step>
        </Stack>

        {!canAct && (
          <Typography variant="body2" color="text.secondary">
            Ask an administrator to finish the setup.
          </Typography>
        )}

        <Box component="section" aria-labelledby="home-first-run-preview">
          <Typography
            id="home-first-run-preview"
            variant="subtitle2"
            component="h2"
            color="text.secondary"
            sx={{ fontWeight: 600, mb: 1 }}
          >
            Then you ask the {FLOW.dataAgent.name}
          </Typography>
          <AiBudgetNotice budget={budget} sx={{ mb: 1 }} />
          <AskComposer
            variant="hero"
            onSubmit={() => undefined}
            ontologies={[]}
            ontologyId={null}
            disabled
            disabledReason={budget?.state === 'reached' ? ASK_AGAIN_TEXT : 'Unlocks when your first ontology is ready'}
            placeholder="Ask about your data…"
          />
        </Box>

        <NotifyOptIn checked={notifyWhenReady} onChange={onNotifyWhenReadyChange} />
      </Stack>
    </Box>
  );
}
