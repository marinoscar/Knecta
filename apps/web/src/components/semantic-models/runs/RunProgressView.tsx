/**
 * Live progress of a run that is still going, reopened from a list or a page
 * (SMQ.14). It polls `GET /semantic-models/runs/:runId` and never calls the
 * SSE stream: the stream starts the run, so calling it again would not
 * reattach. Cancel asks first; the API stops the run and saves no model.
 */
import { useEffect, useRef, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { useAuth } from '../../../contexts/AuthContext';
import { mergeProgress, type RunProgressState, type RunWithStarter } from '../../../services/semanticModelRunProgress';
import { getRun, isRunLive, type RunWithReport } from '../../../services/semanticModelRuns';
import { hasErrorStatus } from '../../../services/errorCodes';
import { usePolling } from '../../../hooks/usePolling';
import { CATCHES_UP, ConnectionNotice, ErrorBanner, StatusChip } from '../../../ui';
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
  /** The run is over, or was deleted: nothing is left to follow. */
  const [over, setOver] = useState<'ended' | 'gone' | null>(null);
  /** Also true once the view is left. */
  const ended = useRef(false);
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;
  const { canCancel, cancelling, error: cancelError, cancel } = useCancelRun();

  const finish = (r: RunWithReport) => {
    if (ended.current) return;
    ended.current = true;
    setOver('ended');
    onEndedRef.current(r);
  };

  useEffect(() => {
    ended.current = false;
    return () => {
      ended.current = true;
    };
  }, []);

  const poll = async () => {
    let next: RunWithReport;
    try {
      next = await getRun(initial.id);
    } catch (err) {
      if (!hasErrorStatus(err, 404)) throw err;
      if (!ended.current) setOver('gone');
      return;
    }
    if (ended.current) return;
    setRun(next);
    setProgress((p) => mergeProgress(p, next.progress));
    if (!isRunLive(next.status)) finish(next);
  };
  const { failing } = usePolling(poll, { active: over === null, intervalMs: RUN_POLL_MS });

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
      {failing && <ConnectionNotice>This does not stop the run. {CATCHES_UP}</ConnectionNotice>}
      <ErrorBanner error={over === 'gone' ? 'This run was deleted while it was open here.' : null} />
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
