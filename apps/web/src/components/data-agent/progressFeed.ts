// The progress feed of an answer (DA4.23, #357): the steps the stream says ran,
// in plain language, timed from the arrival of their events. Pure functions,
// so the feed and the research progress view (#349) read the same steps.
import type { DataAgentStreamEvent } from '../../types';

/**
 * Plain-language step of each phase key. Phases that share a label are one
 * step (router and planner both read the question; the legacy navigator found
 * the data like grounding does). A phase not listed here is not shown.
 */
export const PROGRESS_STEP_LABELS: Record<string, string> = {
  router: 'Understanding the question',
  planner: 'Understanding the question',
  grounding: 'Finding the data',
  // Runs stored before DA2.7
  navigator: 'Finding the data',
  sql_builder: 'Writing the query',
  // Fast path checks of the query before it runs (DA2.13)
  validate: 'Writing the query',
  executor: 'Running the query',
  verifier: 'Checking the result',
  explainer: 'Writing the answer',
  // Deep research stages outside a sub-run (docs/specs/DATA_AGENT_RESEARCH.md §9)
  research_scope: 'Exploring the business concepts',
  research_reflect: 'Reviewing the findings so far',
  research_corroborate: 'Cross-checking the findings',
  research_report: 'Writing the report',
};

export type ProgressStepStatus = 'running' | 'done' | 'failed';

export interface ProgressStep {
  /** The label for a phase step, `sq:<id>` for a research sub-question. */
  key: string;
  label: string;
  /** A second line: the sub-question's place and outcome. */
  detail?: string;
  status: ProgressStepStatus;
  /** Time spent in finished segments, in ms; null when the events carry no times. */
  elapsedMs: number | null;
  /** Arrival time of the running segment's start event. */
  runningSince?: number;
}

export interface ProgressFeed {
  steps: ProgressStep[];
  /** First event's arrival, for the total when the message has no duration. */
  startedAt?: number;
  /** Arrival of `message_complete` or `message_error`. */
  endedAt?: number;
  /** `research_stopped`: the run stopped at a cap or "Answer now". */
  stoppedMessage?: string;
}

const FINDING_DETAIL: Record<string, string> = {
  confirmed: 'Finding ready',
  inconclusive: 'Finding ready, not confirmed',
  not_answerable: 'Could not be answered',
};

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Builds the feed's steps from the stream events of one answer. */
export function buildProgressFeed(events: DataAgentStreamEvent[]): ProgressFeed {
  const steps: ProgressStep[] = [];
  const byKey = new Map<string, ProgressStep>();
  const feed: ProgressFeed = { steps };

  const get = (key: string, label: string): ProgressStep => {
    let step = byKey.get(key);
    if (!step) {
      step = { key, label, status: 'running', elapsedMs: null };
      byKey.set(key, step);
      steps.push(step);
    }
    return step;
  };
  const start = (step: ProgressStep, at: number | undefined) => {
    step.status = 'running';
    step.runningSince = at;
  };
  const finish = (step: ProgressStep, at: number | undefined, status: ProgressStepStatus = 'done') => {
    if (step.status === 'running' && step.runningSince !== undefined && at !== undefined) {
      step.elapsedMs = (step.elapsedMs ?? 0) + Math.max(0, at - step.runningSince);
    }
    step.status = status;
    step.runningSince = undefined;
  };

  for (const e of events) {
    const at = e.receivedAt;
    if (feed.startedAt === undefined && at !== undefined) feed.startedAt = at;

    switch (e.type) {
      case 'phase_start':
      case 'phase_complete': {
        // A sub-run's phases belong to its sub-question's step
        if (!e.phase || e.subQuestionId) break;
        const label = PROGRESS_STEP_LABELS[e.phase];
        if (!label) break;
        const isNew = !byKey.has(label);
        const step = get(label, label);
        if (e.type === 'phase_start') {
          if (isNew || step.status !== 'running') start(step, at);
        } else if (isNew) {
          // Completed with no start seen: shown as done, untimed
          step.status = 'done';
        } else {
          finish(step, at);
        }
        break;
      }
      case 'sub_question_start': {
        if (!e.subQuestionId) break;
        const step = get(`sq:${e.subQuestionId}`, e.text?.trim() || 'Investigating a sub-question');
        if (e.index && e.total) step.detail = `Question ${e.index} of ${e.total}`;
        start(step, at);
        break;
      }
      case 'sub_question_complete': {
        if (!e.subQuestionId) break;
        const key = `sq:${e.subQuestionId}`;
        const isNew = !byKey.has(key);
        const step = get(key, isNew ? 'Investigating a sub-question' : byKey.get(key)!.label);
        finish(step, at);
        // The server's own duration wins over arrival times
        if (typeof e.durationMs === 'number') step.elapsedMs = e.durationMs;
        const outcome = FINDING_DETAIL[e.status ?? ''] ?? 'Finished';
        step.detail = typeof e.queries === 'number' && e.queries > 0 ? `${outcome} · ${plural(e.queries, 'query')}` : outcome;
        break;
      }
      case 'research_stopped':
        feed.stoppedMessage = e.message || 'The research stopped early.';
        break;
      case 'message_complete':
        feed.endedAt = at;
        for (const s of steps) if (s.status === 'running') finish(s, at);
        break;
      case 'message_error':
        feed.endedAt = at;
        for (const s of steps) if (s.status === 'running') finish(s, at, 'failed');
        break;
      default:
        break;
    }
  }
  return feed;
}

/** Time spent in a step so far: its finished segments plus the running one. */
export function stepElapsedMs(step: ProgressStep, now: number): number | null {
  if (step.status === 'running' && step.runningSince !== undefined) {
    return (step.elapsedMs ?? 0) + Math.max(0, now - step.runningSince);
  }
  return step.elapsedMs;
}

/** "0.4 s", "6.9 s", "12 s", "2 min 10 s". */
export function formatStepDuration(ms: number): string {
  if (ms < 100) return '< 0.1 s';
  if (ms < 10_000) return `${(Math.round(ms / 100) / 10).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

/** Elapsed seconds of a running step: whole seconds, so it ticks once a second. */
export function formatRunningSeconds(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? `${seconds} s` : formatStepDuration(seconds * 1000);
}

/** The collapsed line: "Answered in 6.9 s, 5 steps". */
export function summarizeFeed(
  feed: ProgressFeed,
  outcome: 'answered' | 'failed' | 'clarification' | 'stopped',
  totalMs: number | null,
): string {
  const count = plural(feed.steps.length, 'step');
  const time = totalMs !== null ? formatStepDuration(totalMs) : null;
  switch (outcome) {
    case 'failed':
      return time ? `Stopped after ${time}, ${count}` : `Stopped, ${count}`;
    case 'clarification':
      return time ? `Asked for clarification after ${time}, ${count}` : `Asked for clarification, ${count}`;
    case 'stopped':
      return time ? `Ended after ${time}, ${count}` : `Ended, ${count}`;
    default:
      return time ? `Answered in ${time}, ${count}` : `Answered, ${count}`;
  }
}
