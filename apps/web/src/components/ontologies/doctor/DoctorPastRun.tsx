/**
 * A check-up other than the latest (OD.11): `?run=<id>`. A banner says so and
 * links to the latest; the diagnosis under it is the one recorded then.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Button } from '@mui/material';
import { HistoryToggleOff as UnfinishedIcon, SearchOff as MissingIcon } from '@mui/icons-material';
import { Link as RouterLink } from 'react-router-dom';
import { ApiError } from '../../../services/api';
import { getDoctorRun, type DoctorRunSummary } from '../../../services/ontologyDoctor';
import { CardSkeleton, EmptyState, ErrorBanner, isLive } from '../../../ui';
import { DoctorEndedCard } from './DoctorProgressCard';
import { runFailureReason } from './findingText';
import { doctorPath } from './treatmentLinks';

export interface DoctorPastRunProps {
  ontologyId: string;
  runId: string;
  /** There is a latest diagnosis to go to. */
  hasLatest: boolean;
  /** The diagnosis of the check-up once it is read. */
  children: (run: DoctorRunSummary) => ReactNode;
}

function unfinishedText(run: DoctorRunSummary): string {
  if (isLive(run.status)) return 'It is still running. The Diagnosis section shows its progress.';
  if (run.status === 'cancelled') return 'It was cancelled, so it has no diagnosis.';
  const reason = runFailureReason(run.errorCode);
  return `${reason ? `The reason: ${reason}. ` : ''}It has no diagnosis.`;
}

export function DoctorPastRun({ ontologyId, runId, hasLatest, children }: DoctorPastRunProps) {
  const [run, setRun] = useState<DoctorRunSummary | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setRun(null);
    setMissing(false);
    setError(null);
    try {
      const result = await getDoctorRun(ontologyId, runId);
      if (id === request.current) setRun(result);
    } catch (err) {
      if (id !== request.current) return;
      // 400: the address holds something that is not an id.
      if (err instanceof ApiError && (err.status === 404 || err.status === 400)) setMissing(true);
      else setError(err instanceof Error ? err.message : 'Failed to load the check-up');
    }
  }, [ontologyId, runId]);

  useEffect(() => {
    void load();
    return () => {
      request.current += 1;
    };
  }, [load]);

  const latestLink = { key: 'latest', label: hasLatest ? 'Go to the latest' : 'Open the diagnosis', to: doctorPath(ontologyId) };
  if (missing) {
    return <EmptyState Icon={MissingIcon} title="This check-up is no longer kept" body="Only the newest check-ups of an ontology are kept." action={latestLink} />;
  }
  if (error) return <ErrorBanner error={error} onRetry={() => void load()} />;
  if (!run) return <CardSkeleton rows={3} />;
  if (run.status !== 'completed') {
    if (run.progress && !isLive(run.status)) return <DoctorEndedCard run={run} progress={run.progress} back={latestLink} />;
    return <EmptyState Icon={UnfinishedIcon} title="This check-up did not finish" body={unfinishedText(run)} action={latestLink} />;
  }
  return (
    <>
      <Alert
        severity="info"
        sx={{ flexWrap: 'wrap', alignItems: 'center', '& .MuiAlert-message': { flex: '1 1 200px' }, '& .MuiAlert-action': { pt: 0, alignItems: 'center' } }}
        action={
          <Button component={RouterLink} to={latestLink.to} color="inherit" sx={{ minHeight: 44 }}>
            {latestLink.label}
          </Button>
        }
      >
        You are viewing a past check-up. It is shown as it was recorded; the ontology may have changed since.
      </Alert>
      {children(run)}
    </>
  );
}
