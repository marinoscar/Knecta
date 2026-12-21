import { useEffect, useId, useMemo, useState } from 'react';
import { Box, ButtonBase, CircularProgress, Collapse, Typography } from '@mui/material';
import {
  CheckCircle as DoneIcon,
  ErrorOutline as FailedIcon,
  ExpandMore as ExpandMoreIcon,
  Schedule as ClockIcon,
} from '@mui/icons-material';
import type { DataAgentStreamEvent, DataChatMessage } from '../../types';
import {
  buildProgressFeed,
  formatRunningSeconds,
  formatStepDuration,
  stepElapsedMs,
  summarizeFeed,
  type ProgressStep,
} from './progressFeed';

interface AgentProgressFeedProps {
  /** Stream events of this answer, in arrival order. */
  events: DataAgentStreamEvent[];
  /** True while the stream is open: the running step's seconds tick. */
  isStreaming: boolean;
  /** The answer's status: anything but `generating` collapses the feed. */
  messageStatus: DataChatMessage['status'];
  /** `metadata.durationMs` of the finished answer; else the events' own span. */
  totalMs?: number | null;
}

/** Re-renders once a second while `active`, for the running step's seconds. */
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

function StepRow({ step, now, live }: { step: ProgressStep; now: number; live: boolean }) {
  const elapsed = stepElapsedMs(step, now);
  const time =
    elapsed === null
      ? null
      : step.status === 'running'
        ? live
          ? `${formatRunningSeconds(elapsed)}…`
          : null
        : formatStepDuration(elapsed);

  return (
    <Box
      component="li"
      data-testid="progress-step"
      data-status={step.status}
      // Relative: the visually hidden status stays inside the thread's scroll box
      sx={{ position: 'relative', display: 'flex', alignItems: 'flex-start', gap: 1.25, py: 0.75, minWidth: 0 }}
    >
      <Box sx={{ width: 20, height: 20, mt: '1px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {step.status === 'done' && <DoneIcon sx={{ fontSize: 20, color: 'success.main' }} aria-hidden />}
        {step.status === 'failed' && <FailedIcon sx={{ fontSize: 20, color: 'error.main' }} aria-hidden />}
        {step.status === 'running' && <CircularProgress size={16} thickness={5} aria-hidden />}
      </Box>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: step.status === 'running' ? 600 : 400, overflowWrap: 'anywhere' }}>
          {step.label}
          <Box component="span" sx={visuallyHidden}>
            {step.status === 'running' ? ' (in progress)' : step.status === 'failed' ? ' (failed)' : ' (done)'}
          </Box>
        </Typography>
        {step.detail && (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
            {step.detail}
          </Typography>
        )}
      </Box>
      {time && (
        <Typography
          variant="caption"
          color="text.secondary"
          data-testid="progress-step-time"
          sx={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums', mt: '2px' }}
        >
          {time}
        </Typography>
      )}
    </Box>
  );
}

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

/**
 * The steps the agent took for one answer (DA4.23, #357), driven by the phase
 * events the stream actually sent: a step that did not run is not shown. Each
 * finished step shows its duration and the running one its elapsed seconds.
 * Once the answer ends the feed folds to one line that opens it again.
 */
export function AgentProgressFeed({ events, isStreaming, messageStatus, totalMs }: AgentProgressFeedProps) {
  const feed = useMemo(() => buildProgressFeed(events), [events]);
  const finished = messageStatus !== 'generating';
  const live = isStreaming && !finished;
  const now = useNow(live);
  const [expanded, setExpanded] = useState(false);
  const listId = useId();

  if (feed.steps.length === 0) return null;

  const list = (
    <Box component="ul" id={listId} aria-label="Progress" sx={{ listStyle: 'none', m: 0, p: 0 }}>
      {feed.steps.map((step) => (
        <StepRow key={step.key} step={step} now={now} live={live} />
      ))}
    </Box>
  );

  if (!finished) {
    return (
      <Box
        data-testid="agent-progress-feed"
        sx={{
          mb: 2,
          px: 2,
          py: 1,
          border: 1,
          borderColor: 'divider',
          borderRadius: 2,
          bgcolor: 'background.paper',
          maxWidth: 560,
        }}
      >
        <Typography variant="subtitle2" component="p" aria-hidden sx={{ fontWeight: 600, pt: 0.5 }}>
          Progress
        </Typography>
        {list}
        {feed.stoppedMessage && (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', pb: 0.5 }}>
            {feed.stoppedMessage}
          </Typography>
        )}
      </Box>
    );
  }

  const spanMs =
    totalMs ?? (feed.startedAt !== undefined && feed.endedAt !== undefined ? feed.endedAt - feed.startedAt : null);
  const outcome =
    messageStatus === 'failed'
      ? 'failed'
      : messageStatus === 'clarification_needed'
        ? 'clarification'
        : 'answered';
  const summary = summarizeFeed(feed, outcome, spanMs);

  return (
    <Box data-testid="agent-progress-feed" data-collapsed={!expanded} sx={{ mb: 2, maxWidth: 560 }}>
      <ButtonBase
        onClick={(e) => {
          // The row sits inside a selectable message: opening the feed does not select it
          e.stopPropagation();
          setExpanded((v) => !v);
        }}
        aria-expanded={expanded}
        aria-controls={listId}
        sx={{
          minHeight: 44,
          px: 1,
          gap: 1,
          borderRadius: 1,
          color: 'text.secondary',
          justifyContent: 'flex-start',
          textAlign: 'left',
          '&:hover': { bgcolor: 'action.hover' },
          '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main', outlineStyle: 'solid' },
        }}
      >
        <ClockIcon sx={{ fontSize: 18 }} aria-hidden />
        <Typography variant="body2" component="span">
          {summary}
        </Typography>
        <ExpandMoreIcon
          aria-hidden
          sx={{ fontSize: 20, transition: 'transform 0.2s', transform: expanded ? 'rotate(180deg)' : 'none' }}
        />
      </ButtonBase>
      <Collapse in={expanded}>
        <Box sx={{ px: 2, py: 0.5, mt: 0.5, border: 1, borderColor: 'divider', borderRadius: 2, bgcolor: 'background.paper' }}>
          {list}
          {feed.stoppedMessage && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', pb: 0.5 }}>
              {feed.stoppedMessage}
            </Typography>
          )}
        </Box>
      </Collapse>
    </Box>
  );
}
