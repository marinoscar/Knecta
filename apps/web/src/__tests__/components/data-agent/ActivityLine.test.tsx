// The activity line and its log (DA5.2, #472): running, log open, slow call
// with Stop, timeout error, finished summary, keyboard toggle, the remembered
// choice, the rebuild from metadata and Deep research. Invented, generic data.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act as rtlAct, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { AgentProgressFeed } from '../../../components/data-agent/AgentProgressFeed';
import { ResearchRunPanel } from '../../../components/data-agent/ResearchRunPanel';
import {
  ACTIVITY_LOG_STORAGE_KEY,
  useActivityLogPreference,
} from '../../../hooks/useActivityLogPreference';
import type { DataAgentActivityKind, DataAgentStreamEvent, UserSettings } from '../../../types';

const T0 = Date.now() - 9000;
const act = (
  atMs: number,
  kind: DataAgentActivityKind,
  detail: Record<string, unknown> = {},
  phase = 'router',
  subQuestionId?: string,
): DataAgentStreamEvent => ({ type: 'activity', kind, detail, atMs, phase, subQuestionId, receivedAt: T0 + atMs });
const ev = (ms: number, e: DataAgentStreamEvent): DataAgentStreamEvent => ({ ...e, receivedAt: T0 + ms });

const LIVE: DataAgentStreamEvent[] = [
  ev(0, { type: 'message_start' }),
  ev(0, { type: 'phase_start', phase: 'router' }),
  act(100, 'context_read', { followUp: true }),
  act(300, 'datasets_found', { count: 12 }, 'grounding'),
  act(500, 'joins_resolved', { count: 3 }, 'grounding'),
  act(600, 'llm_sent', { callIndex: 0, model: 'model-a', effort: 'medium', promptTokens: 8400 }),
  act(900, 'llm_first_token', { callIndex: 0 }),
  act(3200, 'llm_thinking', { callIndex: 0, text: 'Territory is the closest match for location' }),
  act(6800, 'llm_field', { callIndex: 0, field: 'route', summary: 'simple' }),
  act(7400, 'llm_field', { callIndex: 0, field: 'datasets', summary: { names: ['territory', 'orders', 'order_lines', 'product'] } }),
  act(9000, 'llm_field', { callIndex: 1, field: 'sql', summary: { lines: 14 } }, 'sql_builder'),
];

const SLOW: DataAgentStreamEvent[] = [
  ev(0, { type: 'message_start' }),
  act(100, 'context_read', { followUp: true }),
  act(600, 'llm_sent', { callIndex: 0, model: 'model-a' }),
  act(30_600, 'llm_slow', { callIndex: 0, waitedMs: 30_000 }),
  act(60_600, 'llm_retry', { callIndex: 0, attempt: 2, maxAttempts: 2, reason: 'timeout' }),
];

beforeEach(() => window.localStorage.clear());

describe('the line while an answer runs', () => {
  it('is one button naming what the agent does now, with a spinner and the elapsed time', () => {
    render(<AgentProgressFeed events={LIVE} isStreaming messageStatus="generating" />);
    const line = screen.getByRole('button', { name: /Model is writing the query · 14 lines so far/ });
    expect(line).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('activity-spinner')).toBeInTheDocument();
    expect(screen.getByTestId('activity-line-elapsed').textContent).toMatch(/^\d+(\.\d)? s$/);
    expect(screen.getByTestId('agent-progress-feed')).toHaveAttribute('data-state', 'running');
    // The old multi-row progress card is gone
    expect(screen.queryByText('Progress')).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('opens the log under the line, the current row marked, and closes it again', async () => {
    const user = userEvent.setup();
    render(<AgentProgressFeed events={LIVE} isStreaming messageStatus="generating" />);
    const line = screen.getByRole('button', { name: /Activity log/ });
    await user.click(line);
    expect(line).toHaveAttribute('aria-expanded', 'true');
    const log = screen.getByRole('list', { name: 'Activity' });
    const rows = within(log).getAllByTestId('activity-entry');
    expect(rows.map((r) => r.textContent?.replace(/ \((in progress|done)\)$/, ''))).toEqual([
      '0.1 sReading the conversation · follow-up of your last question',
      '0.3 sSearching the ontology · 12 datasets match',
      '0.5 sResolving joins · 3 join paths between them',
      '0.6 sSent to the model · model-a · medium effort · 8,400 tokens of context',
      '0.9 sModel is replying',
      '3.2 sModel is thinking · “Territory is the closest match for location”',
      '6.8 sModel decided · one query answers this',
      '7.4 sModel picked the data · territory, orders, order_lines, product',
      '9.0 sModel is writing the query · 14 lines so far',
    ]);
    expect(rows.at(-1)).toHaveAttribute('data-current', 'true');
    expect(rows.at(-1)).toHaveAttribute('data-status', 'running');
    expect(rows[0]).toHaveAttribute('data-status', 'done');
    await user.click(line);
    expect(line).toHaveAttribute('aria-expanded', 'false');
  });

  it('toggles from the keyboard, with aria-expanded', async () => {
    const user = userEvent.setup();
    render(<AgentProgressFeed events={LIVE} isStreaming messageStatus="generating" />);
    await user.tab();
    const line = screen.getByRole('button', { name: /Activity log/ });
    expect(line).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(line).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard(' ');
    expect(line).toHaveAttribute('aria-expanded', 'false');
  });

  it('follows the remembered choice and reports a change', async () => {
    const user = userEvent.setup();
    const onLogOpenChange = vi.fn();
    render(<AgentProgressFeed events={LIVE} isStreaming messageStatus="generating" logOpen onLogOpenChange={onLogOpenChange} />);
    expect(screen.getByRole('list', { name: 'Activity' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Activity log/ }));
    expect(onLogOpenChange).toHaveBeenCalledWith(false);
  });

  it('says "waiting for the first reply" until the model sends something', () => {
    render(<AgentProgressFeed events={LIVE.slice(0, 6)} isStreaming messageStatus="generating" />);
    expect(screen.getByTestId('activity-line-text')).toHaveTextContent('Sent to the model · waiting for the first reply');
  });

  it('a slow call turns the line to the warning tone and offers Stop', async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();
    render(<AgentProgressFeed events={SLOW} isStreaming messageStatus="generating" onStop={onStop} />);
    const feed = screen.getByTestId('agent-progress-feed');
    expect(feed).toHaveAttribute('data-tone', 'warning');
    expect(screen.getByTestId('activity-line-text')).toHaveTextContent('Asking the model again · attempt 2 of 2');
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('offers no Stop while the model replies', () => {
    render(<AgentProgressFeed events={LIVE} isStreaming messageStatus="generating" onStop={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
  });

  it('a timeout ends in the error tone with the message, and the log stays available', async () => {
    const user = userEvent.setup();
    const events = [
      ...SLOW,
      act(120_600, 'llm_timeout', { callIndex: 0, limitMs: 120_000 }),
      ev(120_700, { type: 'message_error', message: 'The model did not reply within 120 s while understanding the question.' }),
    ];
    render(<AgentProgressFeed events={events} isStreaming={false} messageStatus="failed" />);
    const feed = screen.getByTestId('agent-progress-feed');
    expect(feed).toHaveAttribute('data-tone', 'error');
    expect(feed).toHaveAttribute('data-state', 'failed');
    expect(screen.getByTestId('activity-line-text')).toHaveTextContent('The model did not reply within 120 s while understanding the question.');
    await user.click(screen.getByRole('button', { name: /Activity log/ }));
    const rows = screen.getAllByTestId('activity-entry');
    expect(rows.at(-1)).toHaveAttribute('data-tone', 'error');
  });

  it('announces changes politely, at most every 5 s', () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<AgentProgressFeed events={LIVE.slice(0, 3)} isStreaming={false} messageStatus="generating" />);
      const region = screen.getByTestId('activity-announcement');
      expect(region).toHaveAttribute('aria-live', 'polite');
      expect(region).toHaveTextContent('Reading the conversation');
      rerender(<AgentProgressFeed events={LIVE.slice(0, 4)} isStreaming={false} messageStatus="generating" />);
      // The first change goes out at once, the next waits
      expect(region).toHaveTextContent('Searching the ontology');
      rerender(<AgentProgressFeed events={LIVE.slice(0, 5)} isStreaming={false} messageStatus="generating" />);
      expect(region).toHaveTextContent('Searching the ontology');
      rtlAct(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(region).toHaveTextContent('Resolving joins');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('after the answer', () => {
  it('reads as a summary with steps and model calls, the log closed', () => {
    const events = [
      ...LIVE,
      ev(9900, { type: 'phase_start', phase: 'executor' }),
      ev(12_000, { type: 'message_complete' }),
    ];
    render(<AgentProgressFeed events={events} isStreaming={false} messageStatus="complete" totalMs={12_000} logOpen />);
    const line = screen.getByRole('button', { name: /Answered in 12 s · 10 steps · 1 model call/ });
    expect(line).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('agent-progress-feed')).toHaveAttribute('data-state', 'done');
    expect(screen.getByTestId('CheckCircleIcon')).toBeInTheDocument();
    expect(screen.queryByTestId('BlockIcon')).not.toBeInTheDocument();
    expect(screen.queryByTestId('activity-line-elapsed')).not.toBeInTheDocument();
  });

  it('says that the person stopped the answer, without the success icon', () => {
    render(<AgentProgressFeed events={LIVE} isStreaming={false} messageStatus="cancelled" totalMs={17_000} />);
    expect(screen.getByRole('button', { name: /^Stopped after 17 s · / })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('agent-progress-feed')).toHaveAttribute('data-state', 'stopped');
    expect(screen.getByTestId('BlockIcon')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByTestId('CheckCircleIcon')).not.toBeInTheDocument();
    expect(screen.queryByTestId('activity-spinner')).not.toBeInTheDocument();
    expect(screen.queryByTestId('activity-line-elapsed')).not.toBeInTheDocument();
  });

  it('rebuilds the log from metadata.activity after a reload', async () => {
    const user = userEvent.setup();
    render(
      <AgentProgressFeed
        events={[]}
        storedActivity={[
          { phase: 'router', kind: 'context_read', detail: { followUp: false }, atMs: 100 },
          { phase: 'router', kind: 'llm_sent', detail: { callIndex: 0, model: 'model-a' }, atMs: 600 },
          { phase: 'sql_builder', kind: 'llm_sent', detail: { callIndex: 1, model: 'model-a' }, atMs: 5000 },
        ]}
        isStreaming={false}
        messageStatus="complete"
        totalMs={8000}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Answered in 8\.0 s · 3 steps · 2 model calls/ }));
    const rows = screen.getAllByTestId('activity-entry');
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.getAttribute('data-status') === 'done')).toBe(true);
  });

  it('renders nothing without events or stored activity', () => {
    const { container } = render(<AgentProgressFeed events={[]} isStreaming={false} messageStatus="complete" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the remembered choice (user settings, browser fallback)', () => {
  const settings = (activityLogOpen?: boolean): UserSettings => ({
    theme: 'dark',
    profile: { useProviderImage: true },
    ...(activityLogOpen === undefined ? {} : { dataAgent: { activityLogOpen } }),
    updatedAt: '',
    version: 1,
  });

  it('is closed the first time', () => {
    const { result } = renderHook(() => useActivityLogPreference(null));
    expect(result.current[0]).toBe(false);
  });

  it('reads the user setting, else the browser copy', () => {
    window.localStorage.setItem(ACTIVITY_LOG_STORAGE_KEY, 'true');
    expect(renderHook(() => useActivityLogPreference(null)).result.current[0]).toBe(true);
    expect(renderHook(() => useActivityLogPreference(settings(false))).result.current[0]).toBe(false);
  });

  it('saves a change to user settings and the browser', async () => {
    const update = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useActivityLogPreference(settings(), update));
    rtlAct(() => result.current[1](true));
    expect(result.current[0]).toBe(true);
    expect(update).toHaveBeenCalledWith({ dataAgent: { activityLogOpen: true } });
    expect(window.localStorage.getItem(ACTIVITY_LOG_STORAGE_KEY)).toBe('true');
  });

  it('keeps the choice when the save fails', async () => {
    const update = vi.fn().mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useActivityLogPreference(settings(), update));
    rtlAct(() => result.current[1](true));
    expect(result.current[0]).toBe(true);
  });
});

describe('Deep research on the same line', () => {
  const budget = {
    subQuestions: 4,
    maxSubQuestions: 8,
    queries: 6,
    maxQueries: 20,
    llmCalls: 6,
    maxLlmCalls: 40,
    elapsedSeconds: 30,
    costUsd: 0.31,
    costKnown: true,
    budgetUsd: 2,
  };
  const RESEARCH: DataAgentStreamEvent[] = [
    ev(0, { type: 'phase_start', phase: 'research_scope' }),
    act(400, 'concept_lookup', { concept: 'Sales', used: 6, limit: 15 }, 'research_scope'),
    ev(9000, { type: 'research_brief', brief: { interpretation: 'Why sales fell', concepts: [], subQuestions: [], noData: [] } as never }),
    act(11_000, 'data_located', { datasets: 5, concepts: 3, unmapped: 0 }, 'research_locate'),
    ev(12_000, { type: 'sub_question_start', subQuestionId: 'sq1', text: 'sales by territory and quarter', index: 1, total: 4 }),
    ev(12_100, { type: 'sub_question_start', subQuestionId: 'sq2', text: 'sales by product line', index: 2, total: 4 }),
    act(12_500, 'llm_sent', { callIndex: 0 }, 'router', 'sq1'),
    act(12_600, 'llm_sent', { callIndex: 0 }, 'router', 'sq2'),
    ev(31_000, { type: 'sub_question_complete', subQuestionId: 'sq1', status: 'confirmed', queries: 2, budget }),
    ev(33_000, { type: 'sub_question_start', subQuestionId: 'sq3', text: 'returns and discounts', index: 3, total: 4 }),
    act(58_000, 'llm_field', { callIndex: 1, field: 'sql', summary: { lines: 22 } }, 'sql_builder', 'sq2'),
  ];

  it('names two running sub-questions with the budget, and offers Answer now on the line', async () => {
    const user = userEvent.setup();
    const onAnswerNow = vi.fn();
    render(<ResearchRunPanel events={RESEARCH} isStreaming messageStatus="generating" onAnswerNow={onAnswerNow} />);
    expect(screen.getByTestId('activity-line-text')).toHaveTextContent(
      '2 sub-questions running · 1 of 4 done · 6 of 20 queries · $0.31 of $2.00',
    );
    const line = screen.getByTestId('activity-line');
    await user.click(within(line).getByRole('button', { name: 'Answer now' }));
    expect(onAnswerNow).toHaveBeenCalledTimes(1);
    // No Stop next to it: Answer now is the stop action of a research run
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    // Brief and findings keep their own views
    expect(screen.getByTestId('research-brief')).toBeInTheDocument();
    expect(screen.getByTestId('research-findings-card')).toBeInTheDocument();
  });

  it('groups the log by sub-question', async () => {
    const user = userEvent.setup();
    render(<ResearchRunPanel events={RESEARCH} isStreaming messageStatus="generating" onAnswerNow={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /Activity log/ }));
    const rows = screen.getAllByTestId('activity-entry');
    const groups = rows.filter((r) => r.getAttribute('data-group') === 'true');
    expect(groups.map((g) => g.textContent)).toEqual([
      expect.stringContaining('Sub-question 1 of 4 · sales by territory and quarter'),
      expect.stringContaining('Sub-question 2 of 4 · sales by product line'),
      expect.stringContaining('Sub-question 3 of 4 · returns and discounts'),
    ]);
    expect(groups.map((g) => g.getAttribute('data-status'))).toEqual(['done', 'running', 'running']);
    // The row right after sub-question 2 is its own query step
    const i = rows.indexOf(groups[1]);
    expect(rows[i + 2]).toHaveTextContent('Model is writing the query · 22 lines so far');
  });

  it('sums the finished run up on one line', () => {
    render(
      <AgentProgressFeed
        events={[...RESEARCH, ev(65_000, { type: 'message_complete' })]}
        isStreaming={false}
        messageStatus="complete"
        totalMs={65_000}
      />,
    );
    expect(screen.getByTestId('activity-line-text')).toHaveTextContent('Researched in 1 min 5 s · 3 sub-questions · 6 queries · $0.31');
  });
});

afterEach(() => vi.useRealTimers());
