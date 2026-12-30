/**
 * The one view of a generation run (#822): step 3 of the wizard, the run page
 * and Run report tab, and the dialog of a regeneration. `RunProgressCard`
 * shows the run as `GET /semantic-models/runs/:runId` reads it, again and again
 * until it ends; the "Activity" section under it is the only part the
 * stream feeds. Stop asks first.
 */
import { useEffect, type ReactNode } from 'react';
import { Alert, Box, Button } from '@mui/material';
import { StopCircleOutlined as StopIcon } from '@mui/icons-material';
import { useNotifications } from '../../../contexts/NotificationContext';
import { runReportPathOf, type RunWithReport } from '../../../services/semanticModelRuns';
import { CardSkeleton, ConnectionNotice, ErrorBanner } from '../../../ui';
import { BudgetRetryButton } from '../../ai-usage/BudgetRetryButton';
import { isBudgetStop } from '../../ai-usage/budgetText';
import { AgentLog } from '../AgentLog';
import { failedCountWords, runTableWords } from '../queryEntries';
import { HowAcrossIsFound, RelationshipsFound } from './RelationshipsFound';
import { RunOverview } from './RunOverview';
import { RunProgressCard } from './RunProgressCard';
import { RunStatusLine } from './RunStatusLine';
import { sourcesOfRun, type ConnectionNameOf } from './runSources';
import { RUN_CONNECTION_LOST, isProgressLive, progressOfRun } from './runText';
import { useCancelRun } from './useCancelRun';
import { useFollowRun, type RunEnd } from './useFollowRun';

export interface RunProgressViewProps {
  /** One run for the life of the component: give it `key={runId}`. */
  runId: string;
  /** The run as it was read before; one that has ended is shown, not followed. */
  run?: RunWithReport | null;
  /** Names of the connections; the database stands in for one that is not known. */
  nameOf?: ConnectionNameOf;
  /** The live run, each time it is read. */
  onRun?: (run: RunWithReport) => void;
  /** Called once when the run ends (completed, failed, cancelled or deleted). */
  onEnded?: (end: RunEnd) => void;
  /** False where the page's own header has the chip and the times. */
  statusLine?: boolean;
  /** False in a dialog: only the card and its activity, not what the run covers. */
  facts?: boolean;
  /** False when the person's access to the model does not let them stop its run. */
  canStop?: boolean;
  /** Tell the end with a browser notification. */
  notifies?: boolean;
  /** Starts the run again; offered once it failed or was cancelled, never while it may still work. */
  onStartAgain?: () => void;
  /** More buttons once the run ended. */
  endActions?: ReactNode;
}

const NO_NAMES: ConnectionNameOf = () => null;

export function RunProgressView({ runId, run: initial = null, nameOf = NO_NAMES, onRun, onEnded, statusLine = true, facts = true, canStop, notifies = false, onStartAgain, endActions }: RunProgressViewProps) {
  const { notify } = useNotifications();
  const tell = ({ outcome, semanticModelId, failedTables, durationMs, message }: RunEnd) => {
    if (outcome === 'completed') {
      notify({
        title: semanticModelId ? 'Semantic Model Ready' : 'Model Generation Complete',
        body: failedTables.length
          ? `Generated with ${failedTables.length} table(s) skipped.`
          : `Generated successfully${durationMs ? ` in ${Math.floor(durationMs / 1000)}s` : ''}.`,
        module: 'semantic-models',
        severity: failedTables.length ? 'warning' : 'success',
        clickUrl: semanticModelId ? runReportPathOf(semanticModelId) : undefined,
      });
    } else if (outcome === 'failed') {
      notify({ title: 'Model Generation Failed', body: message || 'An error occurred during generation.', module: 'semantic-models', severity: 'error' });
    }
  };
  const { run, end, failing, lastSuccessAt, check, take } = useFollowRun(runId, {
    initial,
    onRun,
    onEnded: (e) => {
      if (notifies) tell(e);
      onEnded?.(e);
    },
  });
  // Started just now: do not wait a poll for the first look
  const unread = run === null;
  useEffect(() => {
    if (unread) void check();
  }, [unread, check]);

  const { canCancel, cancelling, error: cancelError, cancel } = useCancelRun(canStop);
  const progress = run ? progressOfRun(run) : null;
  const live = progress !== null && isProgressLive(progress);
  const stop = async () => {
    const stopped = await cancel(runId, progress);
    if (stopped === 'ended') await check();
    else if (stopped) take(stopped);
  };

  const canStartAgain = Boolean(onStartAgain) && (end?.outcome === 'failed' || end?.outcome === 'cancelled');
  const again = canStartAgain && (
    <BudgetRetryButton key="again" budgetStop={isBudgetStop(progress?.errorCode)} onClick={onStartAgain}>
      Start again
    </BudgetRetryButton>
  );
  const actions: ReactNode[] = [
    live && !end && progress.canCancel && canCancel && (
      <Button key="stop" variant="outlined" color="error" startIcon={<StopIcon />} onClick={() => void stop()} disabled={cancelling} sx={{ width: { xs: '100%', sm: 'auto' } }}>
        {cancelling ? 'Stopping…' : 'Stop the run'}
      </Button>
    ),
    again,
    end && endActions,
  ].filter(Boolean);
  const notice = failing && <ConnectionNotice>{RUN_CONNECTION_LOST}</ConnectionNotice>;
  const failed = progress?.failedTables ?? [];
  const several = facts && run !== null && sourcesOfRun(run).length > 1;

  let card: ReactNode;
  // Deleted: how it ended is not known, so its last state says nothing any more
  if (end?.outcome === 'gone') {
    card = (
      <>
        <ErrorBanner error={end.message} />
        {endActions}
      </>
    );
  } else if (!progress) {
    card = (
      <>
        {notice}
        <CardSkeleton rows={3} />
      </>
    );
  } else {
    card = (
      <RunProgressCard progress={progress} notice={notice} lastUpdateAt={lastSuccessAt} canStartAgain={canStartAgain} actions={actions.length > 0 ? actions : undefined}>
        {failed.length > 0 && (
          <Alert severity="warning" sx={{ mt: 2.5, overflowWrap: 'anywhere' }}>
            {`${failedCountWords(failed)} failed${live ? ' so far' : ''}: ${failed.map(runTableWords).join(', ')}`}
          </Alert>
        )}
        {cancelError && (
          <Alert severity="error" sx={{ mt: 2.5 }}>
            {cancelError}
          </Alert>
        )}
      </RunProgressCard>
    );
  }

  const left = (
    <Box sx={{ minWidth: 0 }}>
      {card}
      <AgentLog runId={runId} live={end === null && canCancel} onStreamEnded={check} />
      {facts && run && end?.outcome !== 'gone' && <RunOverview run={run} nameOf={nameOf} />}
    </Box>
  );
  return (
    <Box>
      {statusLine && progress && end?.outcome !== 'gone' && <RunStatusLine progress={progress} />}
      {several ? (
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'repeat(2, minmax(0, 1fr))' }, gap: 2, alignItems: 'start' }}>
          {left}
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <RelationshipsFound relationships={progress?.relationships ?? []} />
            <HowAcrossIsFound />
          </Box>
        </Box>
      ) : (
        left
      )}
    </Box>
  );
}
