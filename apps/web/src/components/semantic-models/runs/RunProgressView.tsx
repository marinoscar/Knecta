/**
 * Live progress of a run that is still going, reopened from a list or a page
 * (SMQ.14). It polls `GET /semantic-models/runs/:runId` and never calls the
 * SSE stream: the stream starts the run, so calling it again would not
 * reattach. Cancel asks first; the API stops the run and saves no model.
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, LinearProgress, Paper, Typography } from '@mui/material';
import { StopCircleOutlined as CancelIcon } from '@mui/icons-material';
import { getRun, isRunLive, type RunWithReport } from '../../../services/semanticModelRuns';
import { StatusChip } from '../../../ui';
import { formatDuration, n } from './runReport';
import { useCancelRun } from './useCancelRun';

/** How often the run is read while it runs. */
export const RUN_POLL_MS = 3000;

export interface RunProgressViewProps {
  run: RunWithReport;
  /** Called once with the run when it is no longer live (completed, failed or cancelled). */
  onEnded: (run: RunWithReport) => void;
}

export function RunProgressView({ run: initial, onEnded }: RunProgressViewProps) {
  const [run, setRun] = useState(initial);
  const [pollError, setPollError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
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
        setPollError(null);
        if (!isRunLive(next.status)) finish(next);
      } catch (err) {
        if (live) setPollError(err instanceof Error ? err.message : 'The run could not be read');
      }
    };
    const timer = setInterval(() => {
      setNow(Date.now());
      void tick();
    }, RUN_POLL_MS);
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

  const p = run.progress ?? {};
  const percent = typeof p.percentComplete === 'number' ? Math.max(0, Math.min(100, p.percentComplete)) : null;
  const started = new Date(run.startedAt ?? run.createdAt).getTime();
  const tokens = p.tokensUsed;
  const step = p.currentStepLabel || (run.status === 'pending' ? 'Waiting to start' : 'Working');

  return (
    <Paper variant="outlined" component="section" aria-labelledby="run-live-title" sx={{ p: { xs: 2, sm: 3 } }}>
      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'flex-start', sm: 'center' }, gap: 1.5, mb: 2 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography id="run-live-title" variant="h6" component="h2">
            This run is still going
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {`Started ${formatDuration(Math.max(0, now - started))} ago. This page follows it; you can leave and come back.`}
          </Typography>
        </Box>
        <StatusChip status={run.status} />
      </Box>

      <Box aria-live="polite">
        <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, mb: 0.5 }}>
          <Typography variant="body2">{step}</Typography>
          {percent !== null && (
            <Typography variant="body2" color="text.secondary">
              {`${percent}%`}
            </Typography>
          )}
        </Box>
        <LinearProgress
          variant={percent !== null ? 'determinate' : 'indeterminate'}
          value={percent ?? undefined}
          aria-label="Progress of the run"
          sx={{ height: 8, borderRadius: 4 }}
        />
      </Box>

      <Box component="dl" sx={{ m: 0, mt: 2, display: 'grid', gridTemplateColumns: { xs: 'auto auto', sm: 'repeat(3, auto auto)' }, rowGap: 0.75, columnGap: 2, justifyContent: 'start' }}>
        {(
          [
            ['Tables', typeof p.totalTables === 'number' ? `${n(p.completedTables ?? 0)} of ${n(p.totalTables)}` : `${n(run.selectedTables.length)} selected`],
            ['Tokens in', tokens ? n(tokens.prompt) : '0'],
            ['Tokens out', tokens ? n(tokens.completion) : '0'],
          ] as const
        ).map(([k, v]) => (
          <Box key={k} sx={{ display: 'contents' }}>
            <Typography component="dt" variant="body2" color="text.secondary">
              {k}
            </Typography>
            <Typography component="dd" variant="body2" sx={{ m: 0, fontVariantNumeric: 'tabular-nums' }}>
              {v}
            </Typography>
          </Box>
        ))}
      </Box>

      {(p.failedTables?.length ?? 0) > 0 && (
        <Alert severity="warning" sx={{ mt: 2 }}>
          {`${p.failedTables!.length} table(s) failed so far: ${p.failedTables!.join(', ')}`}
        </Alert>
      )}
      {pollError && (
        <Alert severity="warning" sx={{ mt: 2 }}>
          {`The progress could not be refreshed: ${pollError}. Trying again.`}
        </Alert>
      )}
      {cancelError && (
        <Alert severity="error" sx={{ mt: 2 }}>
          {cancelError}
        </Alert>
      )}

      {canCancel && (
        <Box sx={{ mt: 2, display: 'flex', justifyContent: 'flex-end' }}>
          <Button
            variant="outlined"
            color="error"
            startIcon={<CancelIcon />}
            onClick={() => void handleCancel()}
            disabled={cancelling}
            sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
          >
            {cancelling ? 'Cancelling…' : 'Cancel run'}
          </Button>
        </Box>
      )}
    </Paper>
  );
}
