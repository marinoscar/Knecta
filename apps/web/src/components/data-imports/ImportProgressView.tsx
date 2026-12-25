import { useMemo, useState, useEffect } from 'react';
import {
  Alert,
  Box,
  Typography,
  LinearProgress,
  Chip,
  Paper,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
} from '@mui/material';
import {
  CheckCircle as CheckIcon,
  Error as ErrorIcon,
  HourglassTop as PendingIcon,
  Loop as ProcessingIcon,
  Timer as TimerIcon,
} from '@mui/icons-material';
import type { DataImportStreamEvent, DataImportProgress, DataImportRun } from '../../types';
import { ErrorBanner } from '../../ui';

interface ImportProgressViewProps {
  events: DataImportStreamEvent[];
  /** The run as last read. It tells the phase and the end also when there are no events. */
  run?: DataImportRun | null;
  progress: DataImportProgress | null;
  /** The run has not ended. */
  isStreaming: boolean;
  startTime?: number | null;
  /** "Try again" on a failed run. */
  onTryAgain?: () => void;
}

const PHASE_LABELS: Record<string, string> = {
  parsing: 'Parsing File',
  converting: 'Converting to Parquet',
  uploading: 'Uploading to Storage',
  connecting: 'Creating Connection',
};

const PHASE_ORDER = ['parsing', 'converting', 'uploading', 'connecting'];
/** Phases that go through the tables one by one. */
const COUNTED_PHASES = ['parsing', 'converting', 'uploading'];

type PhaseStatus = 'pending' | 'active' | 'complete' | 'error';

/** The phases as the stored run tells them. */
function phasesOfRun(run: DataImportRun | null | undefined): Record<string, PhaseStatus> {
  const done = run?.status === 'completed';
  const at = PHASE_ORDER.indexOf(run?.progress?.phase ?? run?.currentPhase ?? run?.status ?? '');
  const here: PhaseStatus = run?.status === 'failed' ? 'error' : run?.status === 'cancelled' ? 'pending' : 'active';
  return Object.fromEntries(PHASE_ORDER.map((phase, i) => [phase, done || i < at ? 'complete' : i === at ? here : 'pending']));
}

const RANK: Record<PhaseStatus, number> = { pending: 0, active: 1, complete: 2, error: 3 };

function formatElapsed(ms: number): string {
  // The server's clock can be ahead of this one
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, '0')}`;
}

export function ImportProgressView({
  events,
  run,
  progress,
  isStreaming,
  startTime,
  onTryAgain,
}: ImportProgressViewProps) {
  const [elapsed, setElapsed] = useState('0:00');

  useEffect(() => {
    if (!isStreaming || !startTime) return;
    const tick = () => setElapsed(formatElapsed(Date.now() - startTime));
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [isStreaming, startTime]);

  const phaseStatus = useMemo(() => {
    const status: Record<string, PhaseStatus> = {};
    PHASE_ORDER.forEach((p) => (status[p] = 'pending'));

    for (const event of events) {
      if (event.type === 'phase_start') {
        const phase = event.data?.phase as string | undefined;
        if (phase && status[phase] !== undefined) status[phase] = 'active';
      }
      if (event.type === 'phase_complete') {
        const phase = event.data?.phase as string | undefined;
        if (phase && status[phase] !== undefined) status[phase] = 'complete';
      }
      if (event.type === 'run_error') {
        for (const p of PHASE_ORDER) {
          if (status[p] === 'active') status[p] = 'error';
        }
      }
    }
    const stored = phasesOfRun(run);
    // A cancelled phase did not fail
    if (run?.status === 'cancelled') return stored;
    // Whichever is further: the events are quicker, the run also knows what the page missed
    return Object.fromEntries(PHASE_ORDER.map((p) => [p, RANK[stored[p]] > RANK[status[p]] ? stored[p] : status[p]]));
  }, [events, run]);

  const recentEvents = useMemo(() => {
    return events
      .filter((e) =>
        ['table_start', 'table_complete', 'table_error', 'phase_start', 'phase_complete'].includes(
          e.type,
        ),
      )
      .slice(-20);
  }, [events]);

  const getPhaseIcon = (status: string) => {
    switch (status) {
      case 'complete':
        return <CheckIcon color="success" fontSize="small" />;
      case 'active':
        return (
          <ProcessingIcon
            color="primary"
            fontSize="small"
            sx={{
              animation: 'spin 1s linear infinite',
              '@keyframes spin': {
                '0%': { transform: 'rotate(0deg)' },
                '100%': { transform: 'rotate(360deg)' },
              },
            }}
          />
        );
      case 'error':
        return <ErrorIcon color="error" fontSize="small" />;
      default:
        return <PendingIcon color="disabled" fontSize="small" />;
    }
  };

  const getEventMessage = (event: DataImportStreamEvent): string => {
    const data = event.data;
    switch (event.type) {
      case 'phase_start':
        return `Starting phase: ${PHASE_LABELS[data?.phase as string] || data?.phase}`;
      case 'phase_complete':
        return `Completed: ${PHASE_LABELS[data?.phase as string] || data?.phase}`;
      case 'table_start':
        return `Processing table: ${data?.tableName || ''}`;
      case 'table_complete':
        return `Table complete: ${data?.tableName || ''} (${data?.rowCount?.toLocaleString() || '?'} rows)`;
      case 'table_error':
        return `Table error: ${data?.tableName || ''} — ${data?.error || 'Unknown error'}`;
      default:
        return (data?.message as string) || event.type;
    }
  };

  const { tablesDone, tablesTotal, rowsDone } = progress ?? {};
  const phase = progress?.phase ?? run?.currentPhase ?? undefined;
  const counted = phase !== undefined && COUNTED_PHASES.includes(phase) && tablesDone != null && Boolean(tablesTotal);

  const runError = events.find((e) => e.type === 'run_error');
  const isCancelled = run?.status === 'cancelled';
  const isComplete = run ? run.status === 'completed' : events.some((e) => e.type === 'run_complete');
  const nothingImported = isComplete && tablesDone === 0 && Boolean(tablesTotal);
  const isPartial =
    isComplete && (events.some((e) => e.type === 'table_error') || (tablesDone != null && tablesTotal != null && tablesDone < tablesTotal));
  const isFailed = run ? run.status === 'failed' : Boolean(runError) && !isComplete;
  const failure = nothingImported
    ? 'None of the tables could be imported.'
    : isFailed
      ? run?.errorMessage || (runError?.data?.message as string | undefined) || 'The import failed.'
      : null;
  const endTime = run?.completedAt ? new Date(run.completedAt).getTime() : null;

  return (
    <Box>
      {/* Progress bar */}
      {isStreaming && (
        <Box sx={{ mb: 3 }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            {(phase && PHASE_LABELS[phase]) || (run?.status === 'pending' ? 'Waiting to start' : 'Processing...')}
          </Typography>
          <LinearProgress
            aria-label="Import progress"
            {...(counted && { variant: 'determinate' as const, value: Math.min(100, ((tablesDone ?? 0) / (tablesTotal || 1)) * 100) })}
            sx={{ height: 8, borderRadius: 4 }}
          />
          {counted && (
            <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
              {tablesDone} / {tablesTotal} tables{rowsDone ? ` · ${rowsDone.toLocaleString()} rows` : ''}
            </Typography>
          )}
        </Box>
      )}

      {/* Timer */}
      {(isStreaming || events.length > 0) && (
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, mb: 2 }}>
          <Chip
            size="small"
            variant="outlined"
            icon={<TimerIcon />}
            label={elapsed}
            sx={{ fontFamily: 'monospace', fontSize: '0.75rem' }}
          />
        </Box>
      )}

      {/* Phase chips */}
      <Box sx={{ display: 'flex', gap: 1, mb: 3, flexWrap: 'wrap' }}>
        {PHASE_ORDER.map((phase) => (
          <Chip
            key={phase}
            icon={getPhaseIcon(phaseStatus[phase])}
            label={PHASE_LABELS[phase]}
            variant={phaseStatus[phase] === 'active' ? 'filled' : 'outlined'}
            color={
              phaseStatus[phase] === 'complete'
                ? 'success'
                : phaseStatus[phase] === 'active'
                  ? 'primary'
                  : phaseStatus[phase] === 'error'
                    ? 'error'
                    : 'default'
            }
            size="small"
          />
        ))}
      </Box>

      {/* Event log */}
      {recentEvents.length > 0 && (
        <Paper variant="outlined" sx={{ maxHeight: 300, overflow: 'auto' }}>
          <List dense>
            {recentEvents.map((event, index) => (
              <ListItem key={index}>
                <ListItemIcon sx={{ minWidth: 32 }}>
                  {event.type.includes('error')
                    ? <ErrorIcon color="error" fontSize="small" />
                    : event.type.includes('complete')
                      ? <CheckIcon color="success" fontSize="small" />
                      : <ProcessingIcon color="primary" fontSize="small" />}
                </ListItemIcon>
                <ListItemText
                  primary={getEventMessage(event)}
                  primaryTypographyProps={{ variant: 'body2' }}
                />
              </ListItem>
            ))}
          </List>
        </Paper>
      )}

      {/* How it ended */}
      {!isStreaming && isCancelled && (
        <Alert severity="info" sx={{ mt: 2 }}>
          The import was cancelled.
        </Alert>
      )}
      {!isStreaming && failure && (
        <Box sx={{ mt: 2 }}>
          <ErrorBanner error={failure} onRetry={onTryAgain} retryLabel="Try again" />
        </Box>
      )}
      {!isStreaming && isComplete && !failure && (
        <Alert severity={isPartial ? 'warning' : 'success'} sx={{ mt: 2 }}>
          {isPartial ? 'Import completed with some errors' : 'Import completed successfully'}
          {startTime && endTime && <> in {Math.max(0, Math.floor((endTime - startTime) / 1000))} seconds</>}
        </Alert>
      )}
    </Box>
  );
}
