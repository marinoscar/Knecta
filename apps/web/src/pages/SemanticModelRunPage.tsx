/**
 * One generation run, reopened from the Runs list (SMQ.14):
 * `/semantic-models/runs/:runId`. A run that is still going shows its live
 * progress (polled, never a second SSE stream) with Cancel; when it completes
 * with a model the page moves to that model's Run report tab. An ended run
 * shows its report; a run that saved no model (failed, cancelled) shows it
 * here, with Retry.
 */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Replay as RetryIcon, OpenInNew as OpenIcon } from '@mui/icons-material';
import { getRun, isRunLive, retryRunState, type RunWithReport } from '../services/semanticModelRuns';
import { usePermissions } from '../hooks/usePermissions';
import { CardSkeleton, ErrorBanner, PageContainer, PageHeader } from '../ui';
import { RunProgressView } from '../components/semantic-models/runs/RunProgressView';
import { needsNames, runSourcesText, sourcesOfRun, tablesOfRun, tablesText } from '../components/semantic-models/runs/runSources';
import { useConnectionNames } from '../components/semantic-models/runs/useConnectionNames';
import { RunReportView } from '../components/semantic-models/runs/RunReportView';

const BACK = { to: '/semantic-models', label: 'Semantic models' };

/** The model's Run report tab, which shows its newest run. */
export function runReportPath(modelId: string): string {
  return `/semantic-models/${modelId}/run-report`;
}

export default function SemanticModelRunPage() {
  const { runId } = useParams<{ runId: string }>();
  const navigate = useNavigate();
  const { hasPermission } = usePermissions();
  const canGenerate = hasPermission('semantic_models:generate');
  const canWrite = hasPermission('semantic_models:write');
  const [run, setRun] = useState<RunWithReport | null>(null);
  const nameOf = useConnectionNames(run !== null && needsNames(run));
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!runId) return;
    let live = true;
    setError(null);
    getRun(runId)
      .then((r) => {
        if (!live) return;
        // A completed run with its model: the model's Run report tab is the report
        if (r.status === 'completed' && r.semanticModelId) navigate(runReportPath(r.semanticModelId), { replace: true });
        else setRun(r);
      })
      .catch((err) => live && setError(err instanceof Error ? err.message : 'The run could not be loaded'));
    return () => {
      live = false;
    };
  }, [runId, reload, navigate]);

  const onEnded = useCallback(
    (ended: RunWithReport) => {
      if (ended.status === 'completed' && ended.semanticModelId) navigate(runReportPath(ended.semanticModelId), { replace: true });
      else setReload((k) => k + 1);
    },
    [navigate],
  );

  const title = run?.name || 'Generation run';
  if (error || !run) {
    return (
      <PageContainer width="wide">
        <PageHeader title={title} back={BACK} />
        {error ? <ErrorBanner error={error} onRetry={() => setReload((k) => k + 1)} /> : <CardSkeleton rows={3} />}
      </PageContainer>
    );
  }

  const sources = sourcesOfRun(run);
  const ended = !isRunLive(run.status);
  return (
    <PageContainer width="wide">
      <PageHeader
        title={title}
        subtitle={`${runSourcesText(sources, nameOf)} · ${tablesText(sources, tablesOfRun(run))}`}
        back={BACK}
        actions={[
          {
            key: 'retry',
            label: 'Retry',
            Icon: RetryIcon,
            onClick: () => navigate('/semantic-models/new', { state: retryRunState(run) }),
            hidden: !canGenerate || !ended || run.status === 'completed',
          },
          {
            key: 'model',
            label: 'Open the model',
            Icon: OpenIcon,
            to: run.semanticModelId ? `/semantic-models/${run.semanticModelId}` : undefined,
            hidden: !run.semanticModelId,
          },
        ]}
      />
      {ended ? (
        <RunReportView run={run} modelId={run.semanticModelId} isLatest={false} canWrite={canWrite} />
      ) : (
        <RunProgressView key={run.id} run={run} nameOf={nameOf} onEnded={onEnded} />
      )}
    </PageContainer>
  );
}
