import { useId, useMemo } from 'react';
import { Box, Button, LinearProgress, Paper, Typography } from '@mui/material';
import { FastForward as AnswerNowIcon } from '@mui/icons-material';
import type { DataAgentStreamEvent, DataChatMessage } from '../../types';
import { StatusChip } from '../../ui';
import { useElapsedTimer } from '../../hooks/useElapsedTimer';
import { AgentProgressFeed } from './AgentProgressFeed';
import { ResearchBriefCard } from './ResearchBriefCard';
import {
  FINDING_STATUS_CHIP,
  SUB_QUESTION_STATE_CHIP,
  buildResearchRun,
  type LiveSubQuestion,
} from './researchView';

/** State of the "Answer now" request of the running message. */
export type AnswerNowState = 'idle' | 'pending' | 'stopping' | 'not_running' | 'error';

interface ResearchRunPanelProps {
  events: DataAgentStreamEvent[];
  isStreaming: boolean;
  messageStatus: DataChatMessage['status'];
  totalMs?: number | null;
  /** Stops the run; the report is written from what it found. Hidden without it. */
  onAnswerNow?: () => void;
  answerNowState?: AnswerNowState;
}

function FindingRow({ item, index }: { item: LiveSubQuestion; index: number }) {
  const state = SUB_QUESTION_STATE_CHIP[item.state];
  const status = item.status ? FINDING_STATUS_CHIP[item.status] : null;
  return (
    <Box
      component="li"
      data-testid="research-finding-row"
      data-state={item.state}
      sx={{ py: 1.25, borderTop: index === 0 ? 0 : 1, borderColor: 'divider', minWidth: 0 }}
    >
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, flexWrap: 'wrap' }}>
        <Typography variant="body2" sx={{ flex: '1 1 240px', minWidth: 0, fontWeight: 500, overflowWrap: 'anywhere' }}>
          {index + 1}. {item.text}
        </Typography>
        <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap' }}>
          {status ? <StatusChip status={status.status} label={status.label} /> : <StatusChip status={state.status} label={state.label} />}
        </Box>
      </Box>
      {item.finding?.statement && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, overflowWrap: 'anywhere' }} data-testid="research-finding-statement">
          {item.finding.statement}
        </Typography>
      )}
    </Box>
  );
}

/**
 * A Deep research run while it streams (DA4.16, #349): the brief, the
 * progress feed of #357, one row per sub-question with its state and, once
 * checked, its finding, then the elapsed time, the query count against the
 * cap and "Answer now".
 */
export function ResearchRunPanel({
  events,
  isStreaming,
  messageStatus,
  totalMs,
  onAnswerNow,
  answerNowState = 'idle',
}: ResearchRunPanelProps) {
  const run = useMemo(() => buildResearchRun(events), [events]);
  const live = isStreaming && messageStatus === 'generating';
  const elapsed = useElapsedTimer(run.startedAt, live);
  const titleId = useId();

  if (!live) {
    // Once the run ends the report takes over; the progress folds to one line
    return <AgentProgressFeed events={events} isStreaming={isStreaming} messageStatus={messageStatus} totalMs={totalMs} />;
  }

  const pressed = answerNowState !== 'idle';
  const answerNowLabel =
    answerNowState === 'pending' || answerNowState === 'stopping' || run.stopped
      ? 'Writing the report…'
      : 'Answer now';
  const queriesText =
    run.maxQueries !== null ? `${run.queries} of ${run.maxQueries} queries` : `${run.queries} ${run.queries === 1 ? 'query' : 'queries'}`;
  const progress = run.maxQueries ? Math.min(100, (run.queries / run.maxQueries) * 100) : null;

  return (
    <Box data-testid="research-run" sx={{ mb: 2 }}>
      {run.brief && (
        <ResearchBriefCard
          brief={{
            interpretation: run.brief.interpretation,
            concepts: run.brief.concepts,
            subQuestions: run.brief.subQuestions,
            noData: run.brief.noData,
            population: run.brief.population,
            timeScope: run.brief.timeScope,
          }}
          hideSubQuestions
        />
      )}
      <AgentProgressFeed events={events} isStreaming={isStreaming} messageStatus={messageStatus} totalMs={totalMs} />
      <Paper
        variant="outlined"
        component="section"
        aria-labelledby={titleId}
        data-testid="research-findings-card"
        sx={{ px: { xs: 1.5, sm: 2.5 }, py: { xs: 1.5, sm: 2 }, borderRadius: 2 }}
      >
        <Typography id={titleId} variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
          Findings
        </Typography>
        {run.subQuestions.length === 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
            Reading the question and the business concepts…
          </Typography>
        ) : (
          <Box component="ol" aria-label="Findings" sx={{ listStyle: 'none', m: 0, p: 0 }} data-testid="research-findings">
            {run.subQuestions.map((item, i) => (
              <FindingRow key={item.id} item={item} index={i} />
            ))}
          </Box>
        )}
        {run.stopped && (
          <Typography variant="body2" color="text.secondary" role="status" sx={{ mt: 1 }} data-testid="research-stopped">
            {run.stopped.message}
          </Typography>
        )}
        <Box
          sx={{
            mt: 1.5,
            pt: 1.5,
            borderTop: 1,
            borderColor: 'divider',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 1.5,
          }}
        >
          <Typography variant="body2" color="text.secondary" data-testid="research-budget" sx={{ fontVariantNumeric: 'tabular-nums' }}>
            {elapsed} elapsed · {queriesText}
          </Typography>
          <Box sx={{ flex: 1 }} />
          {onAnswerNow && (
            <Button
              variant="contained"
              startIcon={<AnswerNowIcon />}
              onClick={(e) => {
                e.stopPropagation();
                onAnswerNow();
              }}
              disabled={pressed || Boolean(run.stopped)}
              sx={{ minHeight: 44 }}
              data-testid="answer-now"
            >
              {answerNowLabel}
            </Button>
          )}
        </Box>
        {answerNowState === 'not_running' && (
          <Typography variant="caption" color="text.secondary" role="status" sx={{ display: 'block', mt: 0.5 }}>
            The research is no longer running here; its report is on its way.
          </Typography>
        )}
        {answerNowState === 'error' && (
          <Typography variant="caption" color="error" role="status" sx={{ display: 'block', mt: 0.5 }}>
            Could not stop the research. Use Stop to end it.
          </Typography>
        )}
        {progress !== null && (
          <LinearProgress
            variant="determinate"
            value={progress}
            aria-label="Queries used"
            sx={{ mt: 1.25, height: 6, borderRadius: 3 }}
          />
        )}
      </Paper>
    </Box>
  );
}
