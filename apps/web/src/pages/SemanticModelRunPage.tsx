/**
 * One generation run, reopened from the Runs list (SMQ.14):
 * `/semantic-models/runs/:runId`. It shows the run on the same card as the
 * wizard (#822), with Stop while it works; when it completes with a model the
 * page moves to that model's Run report tab. A run that saved no model
 * (failed, cancelled) keeps its card, with Start again and, when it has one,
 * its report.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { Box, Button } from '@mui/material';
import { OpenInNew as OpenIcon } from '@mui/icons-material';
import { useReadAccess } from '../components/access/useReadAccess';
import { fromRunState, getRun, runReportPathOf, type RunWithReport } from '../services/semanticModelRuns';
import { usePermissions } from '../hooks/usePermissions';
import { leftBehindText } from '../utils/leftBehind';
import { ItemNotFound } from '../components/access/ItemNotFound';
import { hasErrorStatus } from '../services/errorCodes';
import { CardSkeleton, ErrorBanner, PageContainer, PageHeader } from '../ui';
import { RunProgressView } from '../components/semantic-models/runs/RunProgressView';
import { RunStatusLine } from '../components/semantic-models/runs/RunStatusLine';
import { isRegeneration, progressOfRun } from '../components/semantic-models/runs/runText';
import type { RunEnd } from '../components/semantic-models/runs/useFollowRun';
import { needsNames, runSourcesText, sourcesOfRun, tablesOfRun, tablesText } from '../components/semantic-models/runs/runSources';
import { useConnectionNames } from '../components/semantic-models/runs/useConnectionNames';
import { RunReportView } from '../components/semantic-models/runs/RunReportView';

const BACK = { to: '/semantic-models', label: 'Semantic models' };

/** A failed run whose report says more than its card; an old run without a code says why there only. */
function hasReport(run: RunWithReport): boolean {
  if (run.status === 'completed') return true;
  return run.status === 'failed' && (!run.progress?.errorCode || (Boolean(run.report) && !leftBehindText(run.report?.outcome)));
}

export default function SemanticModelRunPage() {
  const { runId } = useParams<{ runId: string }>();
  const navigate = useNavigate();
  const { hasPermission } = usePermissions();
  const canGenerate = hasPermission('semantic_models:generate');
  const [run, setRun] = useState<RunWithReport | null>(null);
  const onModel = useReadAccess('semantic_model', run?.semanticModelId, true);
  const nameOf = useConnectionNames(run !== null && needsNames(run));
  /** Deleted while it was open: its last state says nothing any more. */
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!runId) return;
    let live = true;
    setError(null);
    setNotFound(false);
    setGone(false);
    getRun(runId)
      .then((r) => {
        if (!live) return;
        // A completed run with its model: the model's Run report tab is the report
        if (r.status === 'completed' && r.semanticModelId) navigate(runReportPathOf(r.semanticModelId), { replace: true });
        else setRun(r);
      })
      .catch((err) => {
        if (!live) return;
        setNotFound(hasErrorStatus(err, 404));
        setError(err instanceof Error ? err.message : 'The run could not be loaded');
      });
    return () => {
      live = false;
    };
  }, [runId, reload, navigate]);

  const onEnded = useCallback(
    ({ outcome, semanticModelId, run: ended }: RunEnd) => {
      if (outcome === 'completed' && semanticModelId) navigate(runReportPathOf(semanticModelId), { replace: true });
      else if (ended) setRun(ended);
      else setGone(true);
    },
    [navigate],
  );

  if (notFound) return <ItemNotFound list="semanticModels" />;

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
  const progress = progressOfRun(run);
  return (
    <PageContainer width="wide">
      <PageHeader
        title={title}
        subtitle={`${runSourcesText(sources, nameOf)} · ${tablesText(sources, tablesOfRun(run))}`}
        back={BACK}
        actions={[
          {
            key: 'model',
            label: 'Open the model',
            Icon: OpenIcon,
            to: run.semanticModelId ? `/semantic-models/${run.semanticModelId}` : undefined,
            hidden: !run.semanticModelId,
          },
        ]}
      >
        {!gone && <RunStatusLine progress={progress} />}
      </PageHeader>
      <RunProgressView
        key={run.id}
        runId={run.id}
        run={run}
        nameOf={nameOf}
        onRun={setRun}
        onEnded={onEnded}
        statusLine={false}
        canStop={!run.semanticModelId || onModel.canGenerate}
        // The wizard would make another model of a regeneration: that one is started again on its model
        onStartAgain={canGenerate && !isRegeneration(progress) ? () => navigate('/semantic-models/new', { state: fromRunState(run.id) }) : undefined}
        endActions={
          <Button key="back" variant="outlined" component={RouterLink} to={BACK.to}>
            Back to Semantic models
          </Button>
        }
      />
      {hasReport(run) && (
        <Box sx={{ mt: { xs: 3, sm: 4 } }}>
          <RunReportView run={run} modelId={run.semanticModelId} isLatest={false} canWrite={onModel.canEdit} />
        </Box>
      )}
    </PageContainer>
  );
}
