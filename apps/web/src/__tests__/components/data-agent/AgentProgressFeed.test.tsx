import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { AgentProgressFeed } from '../../../components/data-agent/AgentProgressFeed';
import {
  buildProgressFeed,
  formatStepDuration,
  summarizeFeed,
  PROGRESS_STEP_LABELS,
} from '../../../components/data-agent/progressFeed';
import type { DataAgentStreamEvent } from '../../../types';

// Recent, so the running step's elapsed seconds stay small
const T0 = Date.now() - 5000;
/** An event that arrived `ms` after T0. */
const at = (ms: number, e: DataAgentStreamEvent): DataAgentStreamEvent => ({ ...e, receivedAt: T0 + ms });

// A simple-tier answer: router, validate, executor, verifier, explainer
const SIMPLE_RUN: DataAgentStreamEvent[] = [
  at(0, { type: 'message_start', startedAt: T0 }),
  at(0, { type: 'phase_start', phase: 'router' }),
  at(1200, { type: 'phase_complete', phase: 'router' }),
  at(1200, { type: 'phase_start', phase: 'validate' }),
  at(1500, { type: 'phase_complete', phase: 'validate' }),
  at(1500, { type: 'phase_start', phase: 'executor' }),
  at(1900, { type: 'phase_complete', phase: 'executor' }),
  at(1900, { type: 'phase_start', phase: 'verifier' }),
  at(2100, { type: 'phase_complete', phase: 'verifier' }),
  at(2100, { type: 'phase_start', phase: 'explainer' }),
];

describe('buildProgressFeed', () => {
  it('shows only the steps that ran, in plain language, each with its duration', () => {
    const feed = buildProgressFeed([...SIMPLE_RUN, at(6900, { type: 'phase_complete', phase: 'explainer' })]);
    expect(feed.steps.map((s) => s.label)).toEqual([
      'Understanding the question',
      'Writing the query',
      'Running the query',
      'Checking the result',
      'Writing the answer',
    ]);
    expect(feed.steps.map((s) => s.elapsedMs)).toEqual([1200, 300, 400, 200, 4800]);
    expect(feed.steps.every((s) => s.status === 'done')).toBe(true);
  });

  it('merges phases that share a step and leaves the running step open', () => {
    const feed = buildProgressFeed([
      at(0, { type: 'phase_start', phase: 'router' }),
      at(800, { type: 'phase_complete', phase: 'router' }),
      at(800, { type: 'phase_start', phase: 'planner' }),
      at(2000, { type: 'phase_complete', phase: 'planner' }),
      at(2000, { type: 'phase_start', phase: 'grounding' }),
    ]);
    expect(feed.steps).toHaveLength(2);
    expect(feed.steps[0]).toMatchObject({ label: 'Understanding the question', status: 'done', elapsedMs: 2000 });
    expect(feed.steps[1]).toMatchObject({ label: 'Finding the data', status: 'running', runningSince: T0 + 2000 });
  });

  it('ignores unknown phases and phases of a research sub-run', () => {
    const feed = buildProgressFeed([
      at(0, { type: 'phase_start', phase: 'unknown_phase' }),
      at(0, { type: 'phase_start', phase: 'router', subQuestionId: 'sq1' }),
    ]);
    expect(feed.steps).toHaveLength(0);
  });

  it('never labels a step "Navigate"', () => {
    for (const label of Object.values(PROGRESS_STEP_LABELS)) expect(label).not.toMatch(/navigat/i);
  });

  it('marks running steps failed on message_error', () => {
    const feed = buildProgressFeed([...SIMPLE_RUN, at(3000, { type: 'message_error', message: 'boom' })]);
    expect(feed.steps.at(-1)).toMatchObject({ status: 'failed', elapsedMs: 900 });
    expect(feed.endedAt).toBe(T0 + 3000);
  });

  it('understands the research stages and sub-questions (DATA_AGENT_RESEARCH.md §9)', () => {
    const feed = buildProgressFeed([
      at(0, { type: 'phase_start', phase: 'research_scope' }),
      at(12_000, { type: 'phase_complete', phase: 'research_scope' }),
      at(12_000, { type: 'research_brief' }),
      at(12_100, { type: 'sub_question_start', subQuestionId: 'sq1', text: 'How much did cost rise?', index: 1, total: 2 }),
      at(12_200, { type: 'phase_start', phase: 'router', subQuestionId: 'sq1' }),
      at(33_000, { type: 'sub_question_complete', subQuestionId: 'sq1', status: 'confirmed', durationMs: 21_000, queries: 1 }),
      at(33_100, { type: 'sub_question_start', subQuestionId: 'sq2', text: 'Which regions drive it?', index: 2, total: 2 }),
      at(40_000, { type: 'research_stopped', cap: 'maxQueries', message: 'Stopped at the query budget.' }),
    ]);
    expect(feed.steps.map((s) => s.label)).toEqual([
      'Exploring the business concepts',
      'How much did cost rise?',
      'Which regions drive it?',
    ]);
    expect(feed.steps[1]).toMatchObject({ status: 'done', elapsedMs: 21_000, detail: 'Finding ready · 1 query' });
    expect(feed.steps[2]).toMatchObject({ status: 'running', detail: 'Question 2 of 2' });
    expect(feed.stoppedMessage).toBe('Stopped at the query budget.');
  });

  it('formats durations and the summary line', () => {
    expect(formatStepDuration(50)).toBe('< 0.1 s');
    expect(formatStepDuration(6900)).toBe('6.9 s');
    expect(formatStepDuration(12_400)).toBe('12 s');
    expect(formatStepDuration(130_000)).toBe('2 min 10 s');
    const feed = buildProgressFeed([...SIMPLE_RUN, at(6900, { type: 'message_complete' })]);
    expect(summarizeFeed(feed, 'answered', 6900)).toBe('Answered in 6.9 s, 5 steps');
    expect(summarizeFeed(feed, 'failed', null)).toBe('Stopped, 5 steps');
    expect(summarizeFeed(feed, 'stopped', 17_000)).toBe('Stopped after 17 s, 5 steps');
    expect(summarizeFeed(feed, 'stopped', null)).toBe('Stopped, 5 steps');
  });
});

describe('AgentProgressFeed', () => {
  it('renders nothing without phase events', () => {
    const { container } = render(
      <AgentProgressFeed events={[{ type: 'message_start' }]} isStreaming messageStatus="generating" />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shows one line naming the running step, with its log closed (DA5.2)', () => {
    render(<AgentProgressFeed events={SIMPLE_RUN} isStreaming messageStatus="generating" logOpen={false} />);
    const line = screen.getByRole('button', { name: /Writing the answer/ });
    expect(line).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('list', { name: 'Activity' })).not.toBeInTheDocument();
    expect(screen.queryByText(/navigat/i)).not.toBeInTheDocument();
  });

  it('lists the steps in the log, each with its time, the running one last', async () => {
    const user = userEvent.setup();
    render(<AgentProgressFeed events={SIMPLE_RUN} isStreaming messageStatus="generating" />);
    await user.click(screen.getByRole('button', { name: /Writing the answer/ }));
    const items = within(screen.getByRole('list', { name: 'Activity' })).getAllByTestId('activity-entry');
    expect(items.map((i) => i.getAttribute('data-status'))).toEqual(['done', 'done', 'done', 'done', 'running']);
    expect(within(items[0]).getByText('Understanding the question')).toBeInTheDocument();
    expect(within(items[1]).getByTestId('activity-entry-time')).toHaveTextContent('1.2 s');
  });

  it('collapses to a summary line when the answer completes, and opens the log again', async () => {
    const user = userEvent.setup();
    const events = [...SIMPLE_RUN, at(6900, { type: 'message_complete' })];
    render(<AgentProgressFeed events={events} isStreaming={false} messageStatus="complete" totalMs={6900} />);
    const toggle = screen.getByRole('button', { name: /Answered in 6\.9 s · 5 steps/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('agent-progress-feed')).toHaveAttribute('data-collapsed', 'true');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(screen.getByRole('list', { name: 'Activity' })).getAllByTestId('activity-entry')).toHaveLength(5);
  });

  it('falls back to the events span when the message has no duration', () => {
    const events = [...SIMPLE_RUN, at(4000, { type: 'message_complete' })];
    render(<AgentProgressFeed events={events} isStreaming={false} messageStatus="complete" />);
    expect(screen.getByRole('button', { name: /Answered in 4\.0 s · 5 steps/ })).toBeInTheDocument();
  });
});
