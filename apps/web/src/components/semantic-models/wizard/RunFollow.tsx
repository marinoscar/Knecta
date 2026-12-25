/** Step 3 while the run works (#646): the stream of `AgentLog` and the polled run (#816) feed the same view as the run page. */
import { useCallback, useState } from 'react';
import { Typography } from '@mui/material';
import { useAuth } from '../../../contexts/AuthContext';
import { applyRunEvent, mergeProgress, type RunProgressState, type RunWithStarter } from '../../../services/semanticModelRunProgress';
import type { RunWithReport } from '../../../services/semanticModelRuns';
import type { ContextPartInput } from '../../../services/semanticModelSuggestions';
import { AgentLog, type AgentLogView } from '../AgentLog';
import { CancelRunButton } from '../runs/CancelRunButton';
import { RunOverview } from '../runs/RunOverview';
import type { ConnectionNameOf, RunSource } from '../runs/runSources';

export interface RunFollowProps {
  runId: string;
  /** The run as the reloaded page read it; null for one this page started. */
  run: RunWithReport | null;
  name: string;
  sources: readonly RunSource[];
  nameOf: ConnectionNameOf;
  context: readonly ContextPartInput[];
  onRetry: () => void;
  onExit: () => void;
}

export function RunFollow({ runId, run, name, sources, nameOf, context, onRetry, onExit }: RunFollowProps) {
  const { user } = useAuth();
  const [startedAt] = useState(() => (run ? new Date(run.startedAt ?? run.createdAt).getTime() : Date.now()));
  const [progress, setProgress] = useState<RunProgressState>(() => mergeProgress(null, run?.progress ?? null));
  // A run names who started it by id only (#646)
  const mine = !run || (run as RunWithStarter).createdByUserId === user?.id;
  const onEvent = useCallback((event: { type: string }) => setProgress((p) => applyRunEvent(p, event)), []);
  const onRun = useCallback((next: RunWithReport) => setProgress((p) => mergeProgress(p, next.progress)), []);

  const overview = ({ status, canCancel, cancelling, cancelError, onCancel }: AgentLogView) => (
    <>
      {status === 'running' && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          You can leave this page: the run continues. Come back to it from the Runs list.
        </Typography>
      )}
      <RunOverview
        name={name}
        sources={sources}
        tables={sources.reduce((sum, s) => sum + (s.tables ?? 0), 0)}
        nameOf={nameOf}
        context={context}
        startedBy={user && mine ? user.displayName || user.email : null}
        startedAt={startedAt}
        progress={progress}
        outcome={status === 'completed' ? 'completed' : status === 'error' || status === 'cancelled' ? 'stopped' : 'running'}
      >
        <CancelRunButton show={canCancel && status === 'running'} cancelling={cancelling} error={cancelError} onCancel={onCancel} />
      </RunOverview>
    </>
  );
  return <AgentLog runId={runId} run={run} onRetry={onRetry} onExit={onExit} onEvent={onEvent} onRun={onRun} overview={overview} />;
}
