/**
 * Live progress of a run that is still going, reopened from a list or a page
 * (SMQ.14). It polls `GET /semantic-models/runs/:runId` and never calls the
 * SSE stream: the stream starts the run, so calling it again would not
 * reattach. Cancel asks first; the API stops the run and saves no model.
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import { useAuth } from '../../../contexts/AuthContext';
import { mergeProgress, type RunProgressState, type RunWithStarter } from '../../../services/semanticModelRunProgress';
import { getRun, isRunLive, type RunWithReport } from '../../../services/semanticModelRuns';
import { StatusChip } from '../../../ui';
import { CancelRunButton } from './CancelRunButton';
import { RunOverview, type RunContext } from './RunOverview';
import { sourcesOfRun, tablesOfRun, type ConnectionNameOf } from './runSources';
import { useCancelRun } from './useCancelRun';

/** How often the run is read while it runs. */
export const RUN_POLL_MS = 3000;

export interface RunProgressViewProps {
  run: RunWithReport;
  /** Names of the connections; the database stands in for one that is not known. */
  nameOf?: ConnectionNameOf;
  /** Called once with the run when it is no longer live (completed, failed or cancelled). */
  onEnded: (run: RunWithReport) => void;
}

const NO_NAMES: ConnectionNameOf = () => null;

/** The size of the context of a run; from an older API its parts, or the one text of a run before the parts. */
function contextOf(run: RunWithReport): RunContext {
  if (run.contextSummary) return run.contextSummary;
  if (run.contextParts?.length) return run.contextParts;
  return run.instructions ? [{ kind: 'text' as const, text: run.instructions }] : [];
}

export function RunProgressView({ run: initial, nameOf = NO_NAMES, onEnded }: RunProgressViewProps) {
  const { user } = useAuth();
  const [run, setRun] = useState(initial);
  const [progress, setProgress] = useState<RunProgressState>(() => mergeProgress(null, initial.progress));
  const [pollError, setPollError] = useState<string | null>(null);
  const ended = useRef(false);
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;
  const { canCancel, cancelling, error: cancelError, cancel } = useCancelRun();

  const finish = (r: RunWithReport) => {
    if (ended.current) return;
    ended.current = true;
    onEndedRef.current(r);
  };

  useEffect(() => {
    let live = true;
    const tick = async () => {
      try {
        const next = await getRun(initial.id);
        if (!live) return;
        setRun(next);
        setProgress((p) => mergeProgress(p, next.progress));
        setPollError(null);
        if (!isRunLive(next.status)) finish(next);
      } catch (err) {
        if (live) setPollError(err instanceof Error ? err.message : 'The run could not be read');
      }
    };
    const timer = setInterval(() => void tick(), RUN_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial.id]);

  const handleCancel = async () => {
    const cancelled = await cancel(run.id);
    if (cancelled) {
      setRun(cancelled);
      finish(cancelled);
    }
  };

  const starter = (run as RunWithStarter).createdByUserId;
  return (
    <Box component="section" aria-labelledby="run-live-title">
      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'flex-start', sm: 'center' }, gap: 1.5, mb: 2 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography id="run-live-title" variant="h6" component="h2">
            This run is still going
          </Typography>
          <Typography variant="body2" color="text.secondary">
            This page follows it; you can leave and come back.
          </Typography>
        </Box>
        <StatusChip status={run.status} />
      </Box>
      {pollError && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          {`The progress could not be refreshed: ${pollError}. Trying again.`}
        </Alert>
      )}
      <RunOverview
        name={run.name || 'Generation run'}
        sources={sourcesOfRun(run)}
        tables={tablesOfRun(run)}
        nameOf={nameOf}
        context={contextOf(run)}
        // The run names who started it by id only (#646)
        startedBy={user && starter === user.id ? user.displayName || user.email : null}
        startedAt={new Date(run.startedAt ?? run.createdAt).getTime()}
        progress={progress}
        outcome={isRunLive(run.status) ? 'running' : run.status === 'completed' ? 'completed' : 'stopped'}
      >
        <CancelRunButton show={canCancel} cancelling={cancelling} error={cancelError} onCancel={() => void handleCancel()} />
      </RunOverview>
    </Box>
  );
}
