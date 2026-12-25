import { useCallback, useState, useEffect, useRef, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Box,
  Paper,
  Typography,
  CircularProgress,
  Alert,
  Button,
  Chip,
  LinearProgress,
} from '@mui/material';
import {
  CheckCircle as CheckCircleIcon,
  Error as ErrorIcon,
  Replay as ReplayIcon,
  ArrowBack as ArrowBackIcon,
  ArrowForward as ArrowForwardIcon,
  Timer as TimerIcon,
  StopCircleOutlined as CancelIcon,
  Block as CancelledIcon,
} from '@mui/icons-material';
import Markdown from 'react-markdown';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import type { CheckedRelationship } from '../../services/semanticModelRunProgress';
import type { RunWithReport } from '../../services/semanticModelRuns';
import { api } from '../../services/api';
import { ApiError, errorFromResponse, fetchWithSession, isTemporaryFailure, readBody } from '../../services/http';
import { useNotifications } from '../../contexts/NotificationContext';
import { CATCHES_UP, ConnectionNotice } from '../../ui';
import { useCancelRun } from './runs/useCancelRun';
import { RUN_POLL_MS, runFailureText, useFollowRun, type RunEnd } from './runs/useFollowRun';
import { RunTableName, failedCountWords, runTableName, runTableWords } from './queryEntries';

/** Where a run with a model ends: the model's Run report tab (SMQ.14). */
export function runReportPathOf(semanticModelId: string): string {
  return `/semantic-models/${semanticModelId}/run-report`;
}

/** While the stream is open the run is read less often: only for a connection that is cut without a word. */
const STREAMING_POLL_MS = 15_000;

interface AgentLogProps {
  /** One run for the life of the component: give it `key={runId}`. */
  runId: string;
  /** The run as it was read before (a reload of the wizard); one that has ended is shown, not followed. */
  run?: RunWithReport | null;
  /** Offered only for a run that failed or was cancelled, never while it may still work. */
  onRetry?: () => void;
  onExit?: () => void;
  /** Replaces "View Semantic Model" navigation (a regeneration run shown on the model's own page, SMQ.16). */
  onViewModel?: () => void;
  /** Label of the button that opens the model. */
  viewModelLabel?: string;
  /** Called once when the run ends, whether the stream or the polled run says so. */
  onFinished?: (outcome: 'completed' | 'error' | 'cancelled') => void;
  /** Every event of the stream, as it arrives (#646). */
  onEvent?: (event: { type: string }) => void;
  /** The live run, each time it is read. */
  onRun?: (run: RunWithReport) => void;
  /** Shown in place of the chips, the bar, Cancel and the log, which then waits behind "Show the detailed log" (#646). */
  overview?: (view: AgentLogView) => ReactNode;
}

/** What an `overview` needs to know about the run it follows. */
export interface AgentLogView {
  status: LogStatus;
  canCancel: boolean;
  cancelling: boolean;
  cancelError: string | null;
  onCancel: () => void;
}

type StreamEvent =
  | { type: 'run_start' }
  | { type: 'step_start'; step: string; label: string }
  | { type: 'step_end'; step: string }
  | { type: 'progress'; currentTable: number; totalTables: number; tableName: string; phase: 'discover' | 'generate'; percentComplete: number }
  /** Only for `onEvent`: the log already has a line per table. */
  | { type: 'table_profiled'; tableName: string; sourceKey?: string; profiledTables: number; totalTables: number; percentComplete: number }
  | { type: 'table_complete'; tableName: string; tableIndex: number; totalTables: number; datasetName: string }
  | { type: 'table_error'; tableName: string; error: string }
  | { type: 'relationship_checked'; relationship: CheckedRelationship | null }
  | { type: 'text'; content: string }
  | { type: 'token_update'; tokensUsed: { prompt: number; completion: number; total: number } }
  | { type: 'run_complete'; semanticModelId: string | null; tokensUsed?: { prompt: number; completion: number; total: number }; failedTables?: string[]; duration?: number }
  | { type: 'run_error'; message: string; report?: { outcome?: string } | null }
  | { type: 'run_cancelled'; message?: string };

interface TextEntry {
  type: 'text';
  content: string;
  timestamp: string;
}

interface TableProgressEntry {
  type: 'table_progress';
  tableName: string;
  phase: 'pending' | 'discovering' | 'generating' | 'completed' | 'failed';
  error?: string;
  timestamp: string;
}

type LogEntry = TextEntry | TableProgressEntry;

interface StepSection {
  step: string;
  label: string;
  startTime: string;
  endTime?: string;
  entries: LogEntry[];
  isActive: boolean;
}

type StreamState = 'connecting' | 'open' | 'closed';
type LogStatus = 'connecting' | 'running' | 'completed' | 'error' | 'cancelled';
const STATUS_OF_END: Record<RunEnd['outcome'], LogStatus> = { completed: 'completed', failed: 'error', gone: 'error', cancelled: 'cancelled' };

export function AgentLog({ runId, run: initialRun, onRetry, onExit, onViewModel, viewModelLabel, onFinished, onEvent, onRun, overview }: AgentLogProps) {
  const navigate = useNavigate();
  const { notify } = useNotifications();
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const [showLog, setShowLog] = useState(false);

  /** The stream only adds log lines and tells the end sooner; closed, the polled run is all there is. */
  const [stream, setStreamState] = useState<StreamState>('connecting');
  /** The latest state at once: a poll can answer before the next render. */
  const streamRef = useRef<StreamState>('connecting');
  const setStream = useCallback((next: StreamState) => {
    streamRef.current = next;
    setStreamState(next);
  }, []);
  const [attempt, setAttempt] = useState({ n: 0, at: 0 });
  /** Why the API refused to start the run. */
  const [refused, setRefused] = useState<string | null>(null);
  const [sections, setSections] = useState<StepSection[]>([]);
  const [tokensUsed, setTokensUsed] = useState<{ prompt: number; completion: number; total: number }>({ prompt: 0, completion: 0, total: 0 });
  const [percentComplete, setPercentComplete] = useState<number>(0);
  const [startTime] = useState(() => (initialRun ? new Date(initialRun.startedAt ?? initialRun.createdAt).getTime() : Date.now()));
  const [elapsed, setElapsed] = useState<string>('0:00');
  const containerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const { canCancel, cancelling, error: cancelError, cancel } = useCancelRun();

  const startStep = (step: string, label: string) => {
    const startTime = new Date().toLocaleTimeString();
    // Mark previous sections as inactive
    setSections((prev) => [...prev.map((s) => ({ ...s, isActive: false })), { step, label, startTime, entries: [], isActive: true }]);
  };

  const showRun = (run: RunWithReport) => {
    onRun?.(run);
    const progress = run.progress;
    setPercentComplete((p) => Math.max(p, progress?.percentComplete ?? 0));
    const tokens = progress?.tokensUsed;
    if (tokens) setTokensUsed((t) => (tokens.total > t.total ? tokens : t));
    if (streamRef.current !== 'closed') return;
    const step = progress?.currentStep;
    if (step && sections[sections.length - 1]?.step !== step) startStep(step, progress.currentStepLabel || step);
    // The request that starts the run never arrived. Only one request can claim a run, so asking again starts no second one
    if (run.status === 'pending' && !refused && Date.now() - attempt.at >= RUN_POLL_MS) {
      setStream('connecting');
      setAttempt((a) => ({ n: a.n + 1, at: Date.now() }));
    }
  };

  const showEnd = (end: RunEnd) => {
    const { outcome, semanticModelId, failedTables, durationMs } = end;
    onFinished?.(outcome === 'completed' || outcome === 'cancelled' ? outcome : 'error');
    if (outcome === 'completed') {
      const tokens = end.run?.progress?.tokensUsed;
      if (tokens) setTokensUsed(tokens);
      if (end.run) setSections((prev) => prev.map((s) => ({ ...s, isActive: false })));
      // SMQ.14: the run ends on the model's Run report tab, not on a success line
      // A regeneration shown in a dialog on the model page (SMQ.16) stays there
      if (semanticModelId && !onViewModel) navigate(runReportPathOf(semanticModelId));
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
      notify({ title: 'Model Generation Failed', body: end.message || 'An error occurred during generation.', module: 'semantic-models', severity: 'error' });
    }
  };

  const { run, end, failing, check, take, finish } = useFollowRun(runId, {
    initial: initialRun,
    intervalMs: stream === 'open' ? STREAMING_POLL_MS : RUN_POLL_MS,
    onRun: showRun,
    onEnded: showEnd,
  });
  const endedAtStart = useRef(end !== null).current;
  const status: LogStatus = end ? STATUS_OF_END[end.outcome] : stream === 'connecting' && attempt.n === 0 ? 'connecting' : 'running';
  const { semanticModelId = null, message: errorMessage = null, failedTables = [], durationMs: duration = 0 } = end ?? {};
  /** The API says so itself: a run it did not end may still work. */
  const canRetry = end?.outcome === 'failed' || end?.outcome === 'cancelled';

  // Elapsed timer
  useEffect(() => {
    if (status !== 'running' && status !== 'connecting') return;
    const interval = setInterval(() => {
      const seconds = Math.floor((Date.now() - startTime) / 1000);
      const mins = Math.floor(seconds / 60);
      const secs = seconds % 60;
      setElapsed(`${mins}:${secs.toString().padStart(2, '0')}`);
    }, 1000);
    return () => clearInterval(interval);
  }, [status, startTime]);

  useEffect(() => {
    if (endedAtStart) return;
    const abortController = new AbortController();

    const connectToStream = async () => {
      try {
        // Delay to handle React StrictMode double-firing: cleanup aborts before fetch starts
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (abortController.signal.aborted) return;
        setAttempt((a) => ({ ...a, at: Date.now() }));

        const response = await fetchWithSession(api, `/semantic-models/runs/${runId}/stream`, {
          method: 'POST',
          signal: abortController.signal,
        });
        if (!response.ok) throw await errorFromResponse(response);

        const reader = response.body!.getReader();
        readerRef.current = reader;
        const decoder = new TextDecoder();
        let buffer = '';

        setStream('open');

        while (true) {
          const { done, value } = await readBody(() => reader.read());
          if (done) break;
          if (abortController.signal.aborted) break;

          buffer += decoder.decode(value, { stream: true });

          // Parse SSE events (separated by \n\n)
          const parts = buffer.split('\n\n');
          buffer = parts.pop() || '';

          for (const part of parts) {
            const line = part.trim();
            if (line.startsWith('data: ')) {
              try {
                const event = JSON.parse(line.slice(6)) as StreamEvent;
                handleEvent(event);
              } catch (err) {
                console.error('Failed to parse SSE event:', err);
              }
            }
          }
        }
      } catch (err) {
        if (abortController.signal.aborted) return;
        // A 409: the run already works. A 404: the check below finds out. A failure that can pass: the polls ask again
        const isAnswer = err instanceof ApiError && !isTemporaryFailure(err) && err.code !== 'RUN_ALREADY_EXECUTING' && err.status !== 404;
        if (isAnswer) setRefused(err.message);
      }
      // Left on purpose (a closed dialog, another page): not a drop
      if (abortController.signal.aborted) return;
      setStream('closed');
      void check();
    };

    const handleEvent = (event: StreamEvent) => {
      const timestamp = new Date().toLocaleTimeString();
      onEventRef.current?.(event);

      switch (event.type) {
        case 'step_start':
          startStep(event.step, event.label);
          break;

        case 'progress':
          setPercentComplete(event.percentComplete);
          setSections((prev) => {
            if (prev.length === 0) return prev;
            const updated = [...prev];
            const current = { ...updated[updated.length - 1] };
            updated[updated.length - 1] = current;
            const entries = [...current.entries];
            current.entries = entries;

            // Find existing entry for this table or create new one
            const existingIdx = entries.findIndex(
              (e) => e.type === 'table_progress' && e.tableName === event.tableName,
            );
            const phase = event.phase === 'discover' ? 'discovering' : 'generating';
            if (existingIdx >= 0) {
              entries[existingIdx] = { ...entries[existingIdx] as TableProgressEntry, phase, timestamp };
            } else {
              entries.push({
                type: 'table_progress',
                tableName: event.tableName,
                phase,
                timestamp,
              });
            }
            return updated;
          });
          break;

        case 'table_complete':
          setSections((prev) => {
            if (prev.length === 0) return prev;
            const updated = [...prev];
            const current = { ...updated[updated.length - 1] };
            updated[updated.length - 1] = current;
            const entries = [...current.entries];
            current.entries = entries;

            const existingIdx = entries.findIndex(
              (e) => e.type === 'table_progress' && e.tableName === event.tableName,
            );
            if (existingIdx >= 0) {
              entries[existingIdx] = { ...entries[existingIdx] as TableProgressEntry, phase: 'completed', timestamp };
            }
            return updated;
          });
          break;

        case 'table_error':
          setSections((prev) => {
            if (prev.length === 0) return prev;
            const updated = [...prev];
            const current = { ...updated[updated.length - 1] };
            updated[updated.length - 1] = current;
            const entries = [...current.entries];
            current.entries = entries;

            const existingIdx = entries.findIndex(
              (e) => e.type === 'table_progress' && e.tableName === event.tableName,
            );
            if (existingIdx >= 0) {
              entries[existingIdx] = { ...entries[existingIdx] as TableProgressEntry, phase: 'failed', error: event.error, timestamp };
            }
            return updated;
          });
          break;

        case 'text':
          setSections((prev) => {
            if (prev.length === 0) return prev;
            const updated = [...prev];
            const current = updated[updated.length - 1];
            current.entries.push({
              type: 'text',
              content: event.content,
              timestamp,
            });
            return updated;
          });
          break;

        case 'step_end':
          setSections((prev) => {
            const updated = [...prev];
            const current = updated.find((s) => s.step === event.step && s.isActive);
            if (current) {
              current.endTime = timestamp;
              current.isActive = false;
            }
            return updated;
          });
          break;

        case 'token_update':
          setTokensUsed(event.tokensUsed);
          break;

        case 'run_complete':
          if (event.tokensUsed) setTokensUsed(event.tokensUsed);
          finish({ outcome: 'completed', semanticModelId: event.semanticModelId, message: null, failedTables: event.failedTables ?? [], durationMs: event.duration ?? 0, run: null });
          break;

        case 'run_cancelled':
          finish({ outcome: 'cancelled', semanticModelId: null, message: null, failedTables: [], durationMs: 0, run: null });
          break;

        case 'run_error':
          finish({ outcome: 'failed', semanticModelId: null, message: runFailureText(event.report?.outcome, event.message), failedTables: [], durationMs: 0, run: null });
          break;
      }
    };

    connectToStream();

    return () => {
      abortController.abort();
      if (readerRef.current) {
        readerRef.current.cancel().catch(() => {
          // Ignore cancellation errors
        });
      }
    };
  }, [runId, attempt.n, endedAtStart, check, finish, setStream]);

  // Auto-scroll to bottom when new entries arrive; under an overview it would pull the page away from it
  const hasOverview = overview !== undefined;
  useEffect(() => {
    if (!hasOverview && sentinelRef.current) {
      sentinelRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [sections, status, hasOverview]);

  const handleViewModel = () => {
    if (onViewModel) {
      onViewModel();
      return;
    }
    if (semanticModelId) {
      navigate(runReportPathOf(semanticModelId));
    }
  };

  const handleCancel = async () => {
    const cancelled = await cancel(runId);
    if (cancelled) take(cancelled);
  };

  const own = !overview;
  const notice = failing && <ConnectionNotice>This does not stop the run. {CATCHES_UP}</ConnectionNotice>;
  const log = (
    <Paper
      ref={containerRef}
      elevation={own ? 1 : 0}
      sx={own ? { p: 2, maxHeight: '60vh', overflow: 'auto', bgcolor: 'background.default' } : { bgcolor: 'transparent' }}
    >
      {own && notice}
      {status === 'running' && refused && (!run || run.status === 'pending') && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {`The run could not be started: ${refused}`}
        </Alert>
      )}
      {own && (status === 'running' || status === 'completed') && (
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, mb: 1 }}>
          <Chip
            size="small"
            variant="outlined"
            icon={<TimerIcon />}
            label={elapsed}
            sx={{ fontFamily: 'monospace', fontSize: '0.75rem' }}
          />
          {tokensUsed.total > 0 && (
            <Chip
              size="small"
              variant="outlined"
              label={`${tokensUsed.prompt.toLocaleString('en-US')} in · ${tokensUsed.completion.toLocaleString('en-US')} out`}
              aria-label={`Tokens: ${tokensUsed.prompt.toLocaleString('en-US')} in, ${tokensUsed.completion.toLocaleString('en-US')} out`}
              sx={{ fontFamily: 'monospace', fontSize: '0.75rem' }}
            />
          )}
        </Box>
      )}

      {own && status === 'running' && (
        <Box sx={{ mb: 2 }}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
            <Typography variant="body2" color="text.secondary">
              Overall Progress
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {percentComplete}%
            </Typography>
          </Box>
          <LinearProgress
            variant="determinate"
            value={percentComplete}
            sx={{ height: 8, borderRadius: 4 }}
          />
        </Box>
      )}

      {own && status === 'running' && canCancel && (
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', mb: 2 }}>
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
      {own && cancelError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {cancelError}
        </Alert>
      )}

      {own && status === 'connecting' && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, p: 2 }}>
          <CircularProgress size={16} />
          <Typography variant="body2" color="text.secondary">
            Connecting to agent...
          </Typography>
        </Box>
      )}

      {(own || showLog) && sections.map((section, idx) => (
        <Box key={`${section.step}-${idx}`} sx={{ mb: 2 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
            {section.isActive ? (
              <CircularProgress size={16} />
            ) : (
              <CheckCircleIcon color="success" fontSize="small" />
            )}
            <Typography variant="subtitle2" fontWeight="bold">
              {section.label}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ ml: 'auto' }}>
              {section.startTime}
            </Typography>
          </Box>

          <Box sx={{ pl: 3.5 }}>
            {section.entries.map((entry, entryIdx) => {
              if (entry.type === 'text') {
                return (
                  <Typography
                    key={entryIdx}
                    component="div"
                    variant="body2"
                    color="text.secondary"
                    sx={{ mb: 1 }}
                  >
                    <Markdown
                      components={{
                        code({ className, children, ...props }) {
                          const match = /language-(\w+)/.exec(className || '');
                          const inline = !match;
                          return inline ? (
                            <code
                              style={{
                                backgroundColor: 'rgba(0,0,0,0.05)',
                                padding: '2px 4px',
                                borderRadius: 4,
                              }}
                              {...props}
                            >
                              {children}
                            </code>
                          ) : (
                            <SyntaxHighlighter style={oneDark} language={match[1]} PreTag="div">
                              {String(children).replace(/\n$/, '')}
                            </SyntaxHighlighter>
                          );
                        },
                      }}
                    >
                      {entry.content}
                    </Markdown>
                  </Typography>
                );
              } else if (entry.type === 'table_progress') {
                return (
                  <Box
                    key={entryIdx}
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 1,
                      py: 0.5,
                      px: 1,
                      bgcolor: entry.phase === 'failed' ? 'error.50' : 'transparent',
                      borderRadius: 1,
                    }}
                  >
                    {entry.phase === 'completed' ? (
                      <CheckCircleIcon color="success" fontSize="small" />
                    ) : entry.phase === 'failed' ? (
                      <ErrorIcon color="error" fontSize="small" />
                    ) : (
                      <CircularProgress size={14} />
                    )}
                    <Typography variant="body2" fontFamily="monospace" sx={{ flex: 1 }}>
                      <RunTableName name={entry.tableName} />
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {entry.phase === 'discovering' && 'Discovering...'}
                      {entry.phase === 'generating' && 'Generating...'}
                      {entry.phase === 'completed' && 'Complete'}
                      {entry.phase === 'failed' && `Failed: ${entry.error || 'Unknown error'}`}
                      {entry.phase === 'pending' && 'Pending'}
                    </Typography>
                  </Box>
                );
              }
              return null;
            })}
          </Box>
        </Box>
      ))}

      {status === 'completed' && semanticModelId && !onViewModel && (
        <Box sx={{ mt: 2, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1.5 }}>
          <Typography variant="body2" color="text.secondary">
            The model is saved. Opening its run report…
          </Typography>
          <Button variant="contained" onClick={handleViewModel} endIcon={<ArrowForwardIcon />} sx={{ minHeight: 44 }}>
            Open the run report
          </Button>
        </Box>
      )}

      {status === 'completed' && (!semanticModelId || onViewModel) && (
        <Box sx={{ mt: 2 }}>
          {failedTables.length > 0 && (
            <Alert severity="warning" sx={{ mb: 1 }}>
              {failedTables.some((t) => runTableName(t) !== t) ? failedCountWords(failedTables) : `${failedTables.length} table(s)`} failed during generation and {failedTables.length === 1 && failedTables.some((t) => runTableName(t) !== t) ? 'was' : 'were'} skipped:
              <br />
              {failedTables.map(runTableWords).join(', ')}
            </Alert>
          )}
          <Alert severity="success" icon={<CheckCircleIcon />}>
            Model generated successfully
            {duration > 0 && ` in ${Math.floor(duration / 1000)}s`}
          </Alert>
          {onViewModel && (
            <Box sx={{ mt: 2, display: 'flex', justifyContent: 'center' }}>
              <Button variant="contained" onClick={handleViewModel} endIcon={<ArrowForwardIcon />} sx={{ minHeight: 44 }}>
                {viewModelLabel ?? 'View Semantic Model'}
              </Button>
            </Box>
          )}
        </Box>
      )}

      {status === 'cancelled' && (
        <Box sx={{ mt: 2 }}>
          <Alert severity="info" icon={<CancelledIcon />}>
            {onViewModel ? 'The run was cancelled. The model was not changed.' : 'The run was cancelled. No model was saved.'}
          </Alert>
          <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, gap: 2, mt: 2 }}>
            {canRetry && onRetry && (
              <Button variant="contained" startIcon={<ReplayIcon />} onClick={onRetry} sx={{ minHeight: 44 }}>
                Start again
              </Button>
            )}
            {onExit && (
              <Button variant="outlined" startIcon={<ArrowBackIcon />} onClick={onExit} sx={{ minHeight: 44 }}>
                Back to List
              </Button>
            )}
          </Box>
        </Box>
      )}

      {status === 'error' && errorMessage && (
        <Box sx={{ mt: 2 }}>
          <Alert severity="error" icon={<ErrorIcon />}>
            {errorMessage}
          </Alert>
          <Box sx={{ display: 'flex', gap: 2, mt: 2 }}>
            {canRetry && onRetry && (
              <Button variant="contained" startIcon={<ReplayIcon />} onClick={onRetry}>
                Retry
              </Button>
            )}
            {onExit && (
              <Button variant="outlined" startIcon={<ArrowBackIcon />} onClick={onExit}>
                Back to List
              </Button>
            )}
          </Box>
        </Box>
      )}

      <div ref={sentinelRef} />
    </Paper>
  );
  if (!overview) return log;
  // How the run ended comes before the phases it reached; an open log keeps its place below them
  const ended = status === 'completed' || status === 'error' || status === 'cancelled';
  return (
    <Box>
      {notice}
      {ended && !showLog && <Box sx={{ mb: 2 }}>{log}</Box>}
      {overview({ status, canCancel, cancelling, cancelError, onCancel: () => void handleCancel() })}
      {sections.length > 0 && (
        <Button onClick={() => setShowLog((v) => !v)} aria-expanded={showLog} sx={{ mt: 1, minHeight: 44 }}>
          {showLog ? 'Hide the detailed log' : 'Show the detailed log'}
        </Button>
      )}
      {(!ended || showLog) && log}
    </Box>
  );
}
