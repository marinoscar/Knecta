import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type React from 'react';
import { render } from '../../utils/test-utils';
import { ChatMessage } from '../../../components/data-agent/ChatMessage';
import { ResearchBriefCard } from '../../../components/data-agent/ResearchBriefCard';
import { ResearchRunPanel } from '../../../components/data-agent/ResearchRunPanel';
import {
  buildResearchRun,
  canInvestigateFurther,
  researchReportOf,
  splitReportText,
  stoppedByText,
} from '../../../components/data-agent/researchView';
import type { DataChatMessage, MessageResearchMetadata } from '../../../types';
import {
  brief,
  finding2,
  research,
  researchMessage,
  runningEvents,
  sharedResearchMessage,
} from '../../fixtures/researchMessage';

vi.mock('@mui/x-charts', () => ({
  BarChart: () => <div data-testid="bar-chart" />,
  LineChart: () => <div data-testid="line-chart" />,
  PieChart: () => <div data-testid="pie-chart" />,
  ScatterChart: () => <div data-testid="scatter-chart" />,
}));
vi.mock('react-syntax-highlighter', () => ({
  Prism: ({ children }: { children?: React.ReactNode }) => <pre>{children}</pre>,
}));
vi.mock('react-syntax-highlighter/dist/esm/styles/prism', () => ({
  oneDark: {},
}));

// The chart panel draws with a canvas library; the report's layout is under test here.
vi.mock('../../../components/data-agent/ChartPanel', () => ({
  ChartPanel: () => <div data-testid="chart-panel" />,
}));

describe('researchView (DA4.16)', () => {
  it('builds the live run from the stream: brief, states, findings, queries against the cap', () => {
    const run = buildResearchRun(runningEvents);
    expect(run.isResearch).toBe(true);
    expect(run.brief?.interpretation).toBe(brief.interpretation);
    expect(run.subQuestions.map((s) => [s.id, s.state])).toEqual([
      ['sq1', 'done'],
      ['sq2', 'running'],
      ['sq3', 'waiting'],
    ]);
    expect(run.subQuestions[0].status).toBe('confirmed');
    expect(run.queries).toBe(1);
    expect(run.maxQueries).toBe(20);
    expect(run.stopped).toBeNull();
  });

  it('a finding event brings the checked status and statement', () => {
    const run = buildResearchRun([
      ...runningEvents,
      { type: 'research_stopped', cap: 'user', message: 'Stopped at your request.' },
      { type: 'finding', subQuestionId: 'sq2', finding: finding2 },
    ]);
    const sq2 = run.subQuestions.find((s) => s.id === 'sq2')!;
    expect(sq2.state).toBe('done');
    expect(sq2.status).toBe('inconclusive');
    expect(sq2.finding?.statement).toBe(finding2.statement);
    expect(run.stopped?.message).toBe('Stopped at your request.');
  });

  it('splits the report text: the direct answer without the stopped line, and outside context', () => {
    const { lead, outsideContext } = splitReportText(
      '> Stopped at the query limit.\n\nCost rose.\n\n## What we found\n\nx\n\n## Outside context\n\nPrices rose too.',
    );
    expect(lead).toBe('Cost rose.');
    expect(outsideContext).toBe('Prices rose too.');
  });

  it('reads the owner and the shared report the same way', () => {
    const owner = researchReportOf(researchMessage.metadata)!;
    const shared = researchReportOf(sharedResearchMessage.metadata as { research: MessageResearchMetadata })!;
    expect(owner.lead).toBe(shared.lead);
    expect(owner.findings.map((f) => [f.statement, f.status])).toEqual(shared.findings.map((f) => [f.statement, f.status]));
    expect(owner.findings[1].queryCount).toBe(2);
    expect(owner.findings[1].subQuestionText).toBe('Which regions drive the rise?');
    expect(shared.findings[0].id).toBeNull();
    expect(owner.totals).toEqual({ queries: 5, llmCalls: 12, durationMs: 130000 });
  });

  it('names the stop only when the run stopped early', () => {
    expect(stoppedByText(null)).toBeNull();
    expect(stoppedByText('enough_evidence')).toBeNull();
    expect(stoppedByText('user')).toMatch(/your request/);
    expect(stoppedByText('maxQueries')).toMatch(/query limit/);
  });

  it('offers "Investigate further" on a completed Standard data answer only', () => {
    const standard: DataChatMessage = {
      id: 'a-0',
      chatId: 'c',
      role: 'assistant',
      content: 'West leads.',
      status: 'complete',
      createdAt: '',
      metadata: { evidence: research.report!.findings[0].evidence },
    };
    expect(canInvestigateFurther(standard)).toBe(true);
    expect(canInvestigateFurther(researchMessage)).toBe(false);
    expect(canInvestigateFurther({ ...standard, metadata: { plan: { complexity: 'conversational', intent: '', steps: [] } } })).toBe(false);
    expect(canInvestigateFurther({ ...standard, status: 'generating' })).toBe(false);
  });
});

describe('ResearchBriefCard', () => {
  it('shows the interpretation, concepts with status chips, sub-questions and No data yet', () => {
    render(
      <ResearchBriefCard
        brief={{ ...brief, concepts: brief.concepts, subQuestions: brief.subQuestions }}
      />,
    );
    const card = screen.getByTestId('research-brief');
    expect(within(card).getByRole('heading', { name: 'Research brief' })).toBeInTheDocument();
    expect(within(card).getByText(brief.interpretation)).toBeInTheDocument();
    const concepts = within(card).getAllByTestId('brief-concept');
    expect(concepts).toHaveLength(3);
    expect(within(concepts[0]).getByText('Data mapped')).toBeInTheDocument();
    expect(within(concepts[1]).getByText('Partly mapped')).toBeInTheDocument();
    expect(within(concepts[2]).getByText('No data yet')).toBeInTheDocument();
    expect(within(card).getByText('Which regions drive the rise?')).toBeInTheDocument();
    expect(within(card).getByTestId('brief-no-data')).toHaveTextContent('Contract rate: No data yet');
  });
});

describe('ResearchRunPanel', () => {
  it('shows the brief, one row per sub-question with its state, and the query count against the cap', () => {
    render(<ResearchRunPanel events={runningEvents} isStreaming messageStatus="generating" onAnswerNow={vi.fn()} />);
    expect(screen.getByTestId('research-brief')).toBeInTheDocument();
    const rows = screen.getAllByTestId('research-finding-row');
    expect(rows.map((r) => r.getAttribute('data-state'))).toEqual(['done', 'running', 'waiting']);
    expect(within(rows[0]).getByText('Confirmed')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Running')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Waiting')).toBeInTheDocument();
    expect(screen.getByTestId('research-budget')).toHaveTextContent('1 of 20 queries');
  });

  it('adds each finding as it arrives', () => {
    render(
      <ResearchRunPanel
        events={[...runningEvents, { type: 'finding', subQuestionId: 'sq2', finding: finding2 }]}
        isStreaming
        messageStatus="generating"
      />,
    );
    const rows = screen.getAllByTestId('research-finding-row');
    expect(within(rows[1]).getByText('Inconclusive')).toBeInTheDocument();
    expect(within(rows[1]).getByTestId('research-finding-statement')).toHaveTextContent(finding2.statement);
  });

  it('"Answer now" calls back and is disabled once pressed', async () => {
    const user = userEvent.setup();
    const onAnswerNow = vi.fn();
    const { rerender } = render(
      <ResearchRunPanel events={runningEvents} isStreaming messageStatus="generating" onAnswerNow={onAnswerNow} />,
    );
    await user.click(screen.getByRole('button', { name: 'Answer now' }));
    expect(onAnswerNow).toHaveBeenCalledTimes(1);
    rerender(
      <ResearchRunPanel events={runningEvents} isStreaming messageStatus="generating" onAnswerNow={onAnswerNow} answerNowState="stopping" />,
    );
    expect(screen.getByTestId('answer-now')).toBeDisabled();
    expect(screen.getByTestId('answer-now')).toHaveTextContent('Writing the report');
  });

  it('folds away once the run has ended', () => {
    render(<ResearchRunPanel events={runningEvents} isStreaming={false} messageStatus="complete" />);
    expect(screen.queryByTestId('research-run')).not.toBeInTheDocument();
  });
});

describe('Research report in ChatMessage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders the label, stop notice, answer, findings, unanswered, assumptions and limitations', () => {
    render(<ChatMessage message={researchMessage} />);
    const report = screen.getByTestId('research-report');
    expect(within(report).getByTestId('research-label')).toHaveTextContent('Deep research');
    expect(within(report).getByTestId('research-label')).toHaveTextContent('2 min 10 s · 5 queries · 12 model calls');
    expect(within(report).getByTestId('research-stopped-by')).toHaveTextContent('Stopped at your request');
    expect(within(report).getByTestId('research-lead')).toHaveTextContent('Maintenance cost rose 18% in Q3, mostly in Permian.');
    expect(within(report).getByTestId('research-lead')).not.toHaveTextContent('What we found');

    const findings = within(report).getAllByTestId('report-finding');
    expect(findings).toHaveLength(2);
    expect(within(findings[0]).getByText('Confirmed')).toBeInTheDocument();
    expect(within(findings[1]).getByText('Inconclusive')).toBeInTheDocument();
    expect(within(report).getByTestId('report-unanswered')).toHaveTextContent('Which contractors?');
    expect(within(report).getByTestId('report-assumptions')).toHaveTextContent('Cost means approved work order cost');
    expect(screen.getByTestId('answer-limitations')).toHaveTextContent('The run stopped before the contractors were checked.');
  });

  it('opens a finding for its evidence and links to its queries in Insights', async () => {
    const user = userEvent.setup();
    const onViewFindingQueries = vi.fn();
    render(<ChatMessage message={researchMessage} onViewFindingQueries={onViewFindingQueries} />);
    const second = screen.getAllByTestId('report-finding')[1];
    await user.click(within(second).getByText(finding2.statement));
    expect(within(second).getByText(/Why: The regional deltas/)).toBeInTheDocument();
    expect(within(second).getByTestId('evidence-receipt')).toBeInTheDocument();
    await user.click(within(second).getByRole('button', { name: 'View queries (2)' }));
    expect(onViewFindingQueries).toHaveBeenCalledWith('f2');
  });

  it('shows the same report from the shared shape, read-only', () => {
    const shared: DataChatMessage = {
      id: 'shared-1',
      chatId: 'shared',
      role: 'assistant',
      content: sharedResearchMessage.content,
      status: 'complete',
      createdAt: sharedResearchMessage.createdAt,
      metadata: {
        mode: 'deep_research',
        caveats: sharedResearchMessage.metadata!.caveats,
        durationMs: sharedResearchMessage.metadata!.durationMs,
        research: sharedResearchMessage.metadata!.research as unknown as MessageResearchMetadata,
      },
    };
    render(<ChatMessage message={shared} />);
    const report = screen.getByTestId('research-report');
    expect(within(report).getByTestId('research-label')).toHaveTextContent('2 min 10 s');
    expect(within(report).getAllByTestId('report-finding')).toHaveLength(2);
    expect(within(report).getByTestId('research-lead')).toHaveTextContent('Maintenance cost rose 18% in Q3');
    expect(screen.queryByTestId('report-finding-queries')).not.toBeInTheDocument();
  });
});

describe('focusInsightsFinding', () => {
  it('opens the finding group in the Insights panel and scrolls to it', async () => {
    const { focusInsightsFinding } = await import('../../../components/data-agent/insightsFocus');
    document.body.innerHTML = `
      <div data-insights-finding="f1"><div class="MuiAccordionSummary-root" aria-expanded="false"></div></div>
      <div data-insights-finding="f2"><div class="MuiAccordionSummary-root" aria-expanded="false"></div></div>`;
    const target = document.querySelector<HTMLElement>('[data-insights-finding="f2"]')!;
    const summary = target.querySelector<HTMLElement>('.MuiAccordionSummary-root')!;
    const click = vi.fn();
    summary.addEventListener('click', click);
    target.scrollIntoView = vi.fn();
    focusInsightsFinding('f2');
    await new Promise((r) => setTimeout(r, 10));
    expect(click).toHaveBeenCalledTimes(1);
    expect(target.scrollIntoView).toHaveBeenCalled();
    document.body.innerHTML = '';
  });
});
