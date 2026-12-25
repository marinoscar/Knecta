import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Box, Button, ButtonBase, CircularProgress, Collapse, Typography } from '@mui/material';
import {
  Block as StoppedIcon,
  CheckCircle as DoneIcon,
  ErrorOutline as FailedIcon,
  ExpandMore as ExpandMoreIcon,
  WarningAmber as WarningIcon,
} from '@mui/icons-material';
import type { DataAgentActivityRecord, DataAgentStreamEvent, DataChatMessage } from '../../types';
import { readStoredActivityLogOpen } from '../../hooks/useActivityLogPreference';
import type { AnswerNowState } from './ResearchRunPanel';
import { useConnectionName } from './ConnectionNames';
import {
  activityEventsFromMetadata,
  activityLineText,
  buildProgressFeed,
  formatLogTime,
  formatStepDuration,
  type ActivityEntry,
  type ActivityTone,
  type LineOutcome,
} from './progressFeed';

interface AgentProgressFeedProps {
  /** Stream events of this answer, in arrival order. */
  events: DataAgentStreamEvent[];
  /** True while the stream is open: the elapsed time ticks. */
  isStreaming: boolean;
  /** The answer's status: anything but `generating` shows the summary. */
  messageStatus: DataChatMessage['status'];
  /** `metadata.durationMs` of the finished answer; else the events' own span. */
  totalMs?: number | null;
  /** `metadata.activity`: the log after a reload, when there are no events; it grows while the answer is written. */
  storedActivity?: DataAgentActivityRecord[] | null;
  /** When the running answer started, for the elapsed time of a stored activity (ms). */
  startedAt?: number;
  /** Sub-question texts by id, for a research log rebuilt from `metadata.activity`. */
  subQuestionText?: Record<string, string>;
  /** `metadata.error` of a failed answer, when no `message_error` event is at hand. */
  errorMessage?: string | null;
  /** Stops the running answer (the composer's Stop); offered on the line when a model call is slow. */
  onStop?: () => void;
  /** Deep research: "Answer now" sits on the line in place of Stop. */
  onAnswerNow?: () => void;
  answerNowState?: AnswerNowState;
  /** Whether the log is open while an answer runs: the user's remembered choice. */
  logOpen?: boolean;
  onLogOpenChange?: (open: boolean) => void;
}

/** Re-renders once a second while `active`, for the elapsed time. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return active ? now : Date.now();
}

/** The text a screen reader hears: at most one change every `intervalMs`. */
function useThrottledText(text: string, intervalMs: number): string {
  const [announced, setAnnounced] = useState(text);
  const lastRef = useRef(0);
  useEffect(() => {
    if (text === announced) return;
    const wait = lastRef.current + intervalMs - Date.now();
    if (wait <= 0) {
      lastRef.current = Date.now();
      setAnnounced(text);
      return;
    }
    const id = setTimeout(() => {
      lastRef.current = Date.now();
      setAnnounced(text);
    }, wait);
    return () => clearTimeout(id);
  }, [text, announced, intervalMs]);
  return announced;
}

const TONE_COLOR: Record<ActivityTone, string> = {
  normal: 'divider',
  warning: 'warning.main',
  error: 'error.main',
};

const visuallyHidden = {
  position: 'absolute',
  // px strings: in sx a bare 1 means 100%
  width: '1px',
  height: '1px',
  m: '-1px',
  p: 0,
  border: 0,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

/** The spinner stops turning under `prefers-reduced-motion`. */
const reducedMotion = {
  '@media (prefers-reduced-motion: reduce)': {
    animation: 'none',
    '& .MuiCircularProgress-circle': { animation: 'none', strokeDasharray: '60px, 200px' },
  },
} as const;

type LineState = 'running' | 'done' | 'failed' | 'stopped';

function LineIcon({ state, tone }: { state: LineState; tone: ActivityTone }) {
  if (state === 'failed' || tone === 'error') return <FailedIcon sx={{ fontSize: 22, color: 'error.main' }} aria-hidden />;
  // The person stopped it: the kit's icon for cancelled work, neither success nor failure
  if (state === 'stopped') return <StoppedIcon sx={{ fontSize: 22, color: 'text.secondary' }} aria-hidden />;
  if (state === 'done') {
    return tone === 'warning' ? (
      <WarningIcon sx={{ fontSize: 22, color: 'warning.main' }} aria-hidden />
    ) : (
      <DoneIcon sx={{ fontSize: 22, color: 'success.main' }} aria-hidden />
    );
  }
  return (
    <CircularProgress
      size={18}
      thickness={5}
      aria-hidden
      data-testid="activity-spinner"
      sx={{ color: tone === 'warning' ? 'warning.main' : 'primary.main', ...reducedMotion }}
    />
  );
}

/** The marker of a log row: a ring while it runs, a filled dot once done, by tone. */
function RowMarker({ entry, current }: { entry: ActivityEntry; current: boolean }) {
  if (entry.group) {
    return entry.status === 'running' ? (
      <CircularProgress size={12} thickness={6} aria-hidden sx={{ color: 'primary.main', ...reducedMotion }} />
    ) : (
      <DoneIcon sx={{ fontSize: 14, color: entry.tone === 'warning' ? 'warning.main' : 'success.main' }} aria-hidden />
    );
  }
  const color =
    entry.tone === 'error' ? 'error.main' : entry.tone === 'warning' ? 'warning.main' : current || entry.status === 'running' ? 'primary.main' : 'success.main';
  const ring = entry.status === 'running';
  return (
    <Box
      aria-hidden
      sx={{
        width: 8,
        height: 8,
        borderRadius: '50%',
        boxSizing: 'border-box',
        // Running rows are a ring, finished ones a filled dot: not hue alone
        border: 2,
        borderColor: color,
        bgcolor: ring ? 'transparent' : color,
      }}
    />
  );
}

function LogRow({ entry, current }: { entry: ActivityEntry; current: boolean }) {
  const textColor = entry.tone === 'error' ? 'error.main' : entry.tone === 'warning' ? 'warning.main' : 'text.primary';
  return (
    <Box
      component="li"
      data-testid="activity-entry"
      data-status={entry.status}
      data-tone={entry.tone}
      data-group={entry.group ? 'true' : undefined}
      data-current={current ? 'true' : undefined}
      sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.25, py: 0.375, minWidth: 0 }}
    >
      <Typography
        component="span"
        data-testid="activity-entry-time"
        sx={{
          fontSize: '0.8125rem',
          lineHeight: 1.5,
          color: 'text.secondary',
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
          flexShrink: 0,
          minWidth: '4.75em',
          textAlign: 'right',
        }}
      >
        {formatLogTime(entry.atMs)}
      </Typography>
      <Box sx={{ width: 14, height: '1.21875rem', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <RowMarker entry={entry} current={current} />
      </Box>
      <Typography
        component="span"
        sx={{
          flex: 1,
          minWidth: 0,
          pl: entry.parentId ? 2.5 : 0,
          fontSize: '0.8125rem',
          lineHeight: 1.5,
          color: textColor,
          overflow: 'hidden',
          overflowWrap: 'anywhere',
          // Phone: at most two lines; wider: one line with an ellipsis
          display: '-webkit-box',
          WebkitBoxOrient: 'vertical',
          WebkitLineClamp: { xs: 2, sm: 1 },
        }}
      >
        <Box component="span" sx={{ fontWeight: 600 }}>
          {entry.main}
        </Box>
        {entry.detail && (
          <Box component="span" sx={{ color: entry.tone === 'normal' ? 'text.secondary' : 'inherit' }}>
            {' · '}
            {entry.detail}
          </Box>
        )}
        <Box component="span" sx={visuallyHidden}>
          {entry.status === 'running' ? ' (in progress)' : ' (done)'}
        </Box>
      </Typography>
    </Box>
  );
}

/**
 * The activity line of one answer (DA5.2, #472): one 44 px row that names
 * what the agent is doing now, with the elapsed time, and a compact log of
 * every step under it, opened and closed by pressing the line. Everything it
 * says comes from an event the stream sent (or, after a reload, from the
 * stored `metadata.activity`). A slow model call turns the line amber and
 * offers Stop; a Deep research run offers "Answer now" on the same line.
 * Once the answer ends the line is a one-line summary, its log closed.
 */
export function AgentProgressFeed({
  events,
  isStreaming,
  messageStatus,
  totalMs,
  storedActivity,
  startedAt,
  subQuestionText,
  errorMessage,
  onStop,
  onAnswerNow,
  answerNowState = 'idle',
  logOpen,
  onLogOpenChange,
}: AgentProgressFeedProps) {
  const finished = messageStatus !== 'generating';
  const connectionName = useConnectionName();
  const useStored = events.length === 0 && Array.isArray(storedActivity) && storedActivity.length > 0;
  const feed = useMemo(
    () =>
      useStored
        ? buildProgressFeed(activityEventsFromMetadata(storedActivity), { ended: finished, subQuestionText, connectionName })
        : buildProgressFeed(events, { ended: finished, subQuestionText, connectionName }),
    [useStored, storedActivity, events, finished, subQuestionText, connectionName],
  );
  const live = isStreaming && !finished;
  const now = useNow(live);
  const logId = useId();
  const logRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  // The live line follows the user's remembered choice; a finished one starts closed
  const [ownLiveOpen, setOwnLiveOpen] = useState<boolean>(() => readStoredActivityLogOpen() ?? false);
  const [finishedOpen, setFinishedOpen] = useState(false);
  const liveOpen = logOpen ?? ownLiveOpen;
  const open = finished ? finishedOpen : liveOpen;
  const toggle = () => {
    if (finished) {
      setFinishedOpen(!open);
    } else if (onLogOpenChange) {
      onLogOpenChange(!open);
    } else {
      setOwnLiveOpen(!open);
    }
  };

  const outcome: LineOutcome = !finished
    ? 'running'
    : messageStatus === 'failed'
      ? 'failed'
      : messageStatus === 'clarification_needed'
        ? 'clarification'
        : messageStatus === 'cancelled'
          ? 'stopped'
          : 'answered';
  const spanMs = totalMs ?? feed.line.spanMs;
  const lineText = activityLineText(
    outcome === 'failed' && !feed.line.error && errorMessage ? { ...feed, line: { ...feed.line, error: errorMessage } } : feed,
    outcome,
    spanMs ?? null,
  );
  // A research run keeps "Answer now" in reach from its first event
  const text =
    lineText ??
    (!finished && onAnswerNow ? { main: 'Starting the research', detail: undefined, tone: 'normal' as ActivityTone } : null);
  const announcement = useThrottledText(text ? `Agent activity: ${text.main}${text.detail ? `, ${text.detail}` : ''}` : '', 5000);

  // Keep the newest row in view while the log is open, unless the person scrolled up
  const lastEntry = feed.activity[feed.activity.length - 1];
  useEffect(() => {
    const el = logRef.current;
    if (!el || !open || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [open, feed.activity.length, lastEntry?.detail]);

  if (!text || (feed.activity.length === 0 && !(onAnswerNow && !finished))) return null;

  const state: LineState = outcome === 'running' || outcome === 'failed' || outcome === 'stopped' ? outcome : 'done';
  const tone: ActivityTone = text.tone;
  const runningSince = feed.line.startedAt ?? startedAt;
  const elapsedMs = outcome === 'running' && runningSince !== undefined ? Math.max(0, now - runningSince) : null;
  const elapsed = elapsedMs !== null ? formatStepDuration(Math.floor(elapsedMs / 1000) * 1000) : null;
  const currentId = outcome === 'running' ? feed.current?.id : undefined;

  const research = feed.line.research !== null;
  const showAnswerNow = outcome === 'running' && Boolean(onAnswerNow);
  const showStop = outcome === 'running' && !showAnswerNow && feed.line.slow && Boolean(onStop);
  const answerNowPressed = answerNowState !== 'idle';
  const answerNowLabel = answerNowState === 'pending' || answerNowState === 'stopping' ? 'Writing the report…' : 'Answer now';

  return (
    <Box
      data-testid="agent-progress-feed"
      data-state={state}
      data-tone={tone}
      data-collapsed={!open}
      data-research={research ? 'true' : undefined}
      sx={{ position: 'relative', mb: 2, minWidth: 0 }}
    >
      <Box
        data-testid="activity-line"
        sx={{
          display: 'flex',
          alignItems: 'stretch',
          minHeight: 44,
          border: 1,
          borderColor: TONE_COLOR[tone],
          borderRadius: 1,
          bgcolor: 'background.paper',
          overflow: 'hidden',
          minWidth: 0,
        }}
      >
        <ButtonBase
          onClick={(e) => {
            // The line sits inside a selectable message: opening the log does not select it
            e.stopPropagation();
            toggle();
          }}
          aria-expanded={open}
          aria-controls={open ? logId : undefined}
          aria-label={`${text.main}${text.detail ? ` · ${text.detail}` : ''}. Activity log`}
          sx={{
            flex: 1,
            minWidth: 0,
            minHeight: 44,
            px: { xs: 1.25, sm: 1.75 },
            gap: { xs: 1, sm: 1.25 },
            justifyContent: 'flex-start',
            textAlign: 'left',
            '&:hover': { bgcolor: 'action.hover' },
            '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main', outlineStyle: 'solid', outlineOffset: -2 },
          }}
        >
          <Box sx={{ width: 22, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <LineIcon state={state} tone={tone} />
          </Box>
          <Box
            component="span"
            data-testid="activity-line-text"
            sx={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', overflow: 'hidden', whiteSpace: 'nowrap' }}
          >
            <Typography
              component="span"
              variant="body2"
              sx={{ fontWeight: 500, color: 'text.primary', minWidth: 0, flexShrink: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}
            >
              {text.main}
            </Typography>
            {text.detail && (
              <Typography
                component="span"
                variant="body2"
                data-testid="activity-line-detail"
                // The detail gives way first on a narrow screen
                sx={{ color: 'text.secondary', minWidth: 0, flexShrink: 10000, overflow: 'hidden', textOverflow: 'ellipsis' }}
              >
                &nbsp;·&nbsp;{text.detail}
              </Typography>
            )}
          </Box>
          {elapsed && (
            <Typography
              component="span"
              variant="body2"
              data-testid="activity-line-elapsed"
              sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', flexShrink: 0 }}
            >
              {elapsed}
            </Typography>
          )}
          <ExpandMoreIcon
            aria-hidden
            sx={{
              fontSize: 22,
              flexShrink: 0,
              color: 'text.secondary',
              transition: 'transform 0.2s',
              transform: open ? 'rotate(180deg)' : 'none',
              '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
            }}
          />
        </ButtonBase>
        {(showAnswerNow || showStop) && (
          <Button
            variant="text"
            color="primary"
            onClick={(e) => {
              e.stopPropagation();
              if (showAnswerNow) onAnswerNow?.();
              else onStop?.();
            }}
            disabled={showAnswerNow && answerNowPressed}
            data-testid={showAnswerNow ? 'answer-now' : 'activity-stop'}
            sx={{
              minHeight: 44,
              minWidth: 44,
              px: { xs: 1.25, sm: 2.5 },
              borderRadius: 0,
              borderLeft: 1,
              borderColor: 'divider',
              whiteSpace: 'nowrap',
              flexShrink: 0,
              fontWeight: 600,
            }}
          >
            {showAnswerNow ? answerNowLabel : 'Stop'}
          </Button>
        )}
      </Box>
      <Box component="span" role="status" aria-live="polite" sx={visuallyHidden} data-testid="activity-announcement">
        {announcement}
      </Box>
      {showAnswerNow && answerNowState === 'not_running' && (
        <Typography variant="caption" color="text.secondary" role="status" sx={{ display: 'block', mt: 0.5 }}>
          The research is no longer running here; its report is on its way.
        </Typography>
      )}
      {showAnswerNow && answerNowState === 'error' && (
        <Typography variant="caption" color="error" role="status" sx={{ display: 'block', mt: 0.5 }}>
          Could not stop the research. Use Stop to end it.
        </Typography>
      )}
      <Collapse in={open} timeout={{ enter: 150, exit: 150 }} unmountOnExit>
        <Box
          ref={logRef}
          id={logId}
          data-testid="activity-log"
          onScroll={(e) => {
            const el = e.currentTarget;
            stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
          sx={{
            mt: 1,
            px: { xs: 1, sm: 1.5 },
            py: 1,
            maxHeight: 240,
            overflowY: 'auto',
            overflowX: 'hidden',
            border: 1,
            borderColor: 'divider',
            borderRadius: 1,
            bgcolor: 'background.paper',
          }}
        >
          <Box component="ol" aria-label="Activity" sx={{ listStyle: 'none', m: 0, p: 0 }}>
            {feed.activity.map((entry) => (
              <LogRow key={entry.id} entry={entry} current={entry.id === currentId} />
            ))}
          </Box>
        </Box>
      </Collapse>
    </Box>
  );
}
