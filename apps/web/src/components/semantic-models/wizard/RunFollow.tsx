/** Step 3 while the run works (#646): the stream of `AgentLog` feeds the same view as the run page. */
import { useCallback, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { applyRunEvent, type RunProgressState } from '../../../services/semanticModelRunProgress';
import type { ContextPartInput } from '../../../services/semanticModelSuggestions';
import { AgentLog, type AgentLogView } from '../AgentLog';
import { CancelRunButton } from '../runs/CancelRunButton';
import { RunOverview } from '../runs/RunOverview';
import type { ConnectionNameOf, RunSource } from '../runs/runSources';

export interface RunFollowProps {
  runId: string;
  name: string;
  sources: readonly RunSource[];
  nameOf: ConnectionNameOf;
  context: readonly ContextPartInput[];
  onRetry: () => void;
  onExit: () => void;
}

export function RunFollow({ runId, name, sources, nameOf, context, onRetry, onExit }: RunFollowProps) {
  const { user } = useAuth();
  const [startedAt] = useState(() => Date.now());
  const [progress, setProgress] = useState<RunProgressState>({});
  const onEvent = useCallback((event: { type: string }) => setProgress((p) => applyRunEvent(p, event)), []);

  const overview = ({ status, canCancel, cancelling, cancelError, onCancel }: AgentLogView) => (
    <RunOverview
      name={name}
      sources={sources}
      tables={sources.reduce((sum, s) => sum + (s.tables ?? 0), 0)}
      nameOf={nameOf}
      context={context}
      startedBy={user ? user.displayName || user.email : null}
      startedAt={startedAt}
      progress={progress}
      outcome={status === 'completed' ? 'completed' : status === 'error' || status === 'cancelled' ? 'stopped' : 'running'}
    >
      <CancelRunButton show={canCancel && status === 'running'} cancelling={cancelling} error={cancelError} onCancel={onCancel} />
    </RunOverview>
  );
  return <AgentLog runId={runId} onRetry={onRetry} onExit={onExit} onEvent={onEvent} overview={overview} />;
}
