/** The investigation loop of Deep research on the screen (#860): steps, exploration, counts, codes. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type React from 'react';
import { render } from '../../utils/test-utils';
import { AgentInsightsPanel } from '../../../components/data-agent/AgentInsightsPanel';
import { ChatMessage } from '../../../components/data-agent/ChatMessage';
import { ResearchRunPanel } from '../../../components/data-agent/ResearchRunPanel';
import { INVESTIGATION_CODE_TEXT, INVESTIGATION_FALLBACK_NOTE, investigationView } from '../../../components/data-agent/investigation';
import { buildProgressFeed } from '../../../components/data-agent/progressFeed';
import { researchReportOf, unansweredReasonText } from '../../../components/data-agent/researchView';
import { signalLabel } from '../../../components/diagnostics/signals';
import type { DataAgentActivityKind, DataAgentStreamEvent, DataChatMessage, ResearchInvestigation } from '../../../types';
import { researchMessage, runningEvents } from '../../fixtures/researchMessage';
import { PROBE_PURPOSE, PROBE_SQL, investigatedMessage, sharedInvestigatedMessage } from '../../fixtures/investigationMessage';

vi.mock('react-syntax-highlighter', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  Prism: ({ children, customStyle }: { children?: React.ReactNode; customStyle?: React.CSSProperties }) => <pre style={customStyle}>{children}</pre>,
}));
vi.mock('@mui/x-charts', () => ({ BarChart: () => <div />, LineChart: () => <div />, PieChart: () => <div />, ScatterChart: () => <div /> }));
vi.mock('../../../services/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getMessageTraces: vi.fn().mockResolvedValue([]),
}));

const step = (kind: DataAgentActivityKind, detail?: Record<string, unknown>, subQuestionId = 'sq2'): DataAgentStreamEvent => ({
  type: 'activity', kind, detail, phase: 'research_investigate', subQuestionId, atMs: 40_000, clientMessageId: 'a-1',
});
const stepOf = (event: DataAgentStreamEvent) => {
  const row = buildProgressFeed([...runningEvents, event]).activity.at(-1)!;
  return [row.main, row.detail];
};

describe('the steps in the activity log', () => {
  it.each<[string, DataAgentActivityKind, Record<string, unknown> | undefined, [string, string | undefined]]>([
    ['datasets added', 'retrieve_done', { datasetsAdded: 2 }, ['Looked for more data', '2 datasets added']],
    ['one dataset', 'retrieve_done', { datasetsAdded: 1 }, ['Looked for more data', '1 dataset added']],
    ['nothing new', 'retrieve_done', { datasetsAdded: 0 }, ['Looked for more data', 'no new datasets']],
    ['a probe', 'probe_done', { rowCount: 37 }, ['Checked a sample', '37 rows']],
    ['a probe with no result', 'probe_done', { rowCount: null }, ['Checked a sample', 'no result']],
    ['accepted', 'submit_checked', { accepted: true }, ['Statement accepted', undefined]],
    ['rejected', 'submit_checked', { accepted: false, code: 'join_not_declared' }, ['Statement not accepted', 'join not declared']],
    ['refusal for a period the question did not name', 'submit_checked', { accepted: false, code: 'period_not_asked' }, ['Statement not accepted', 'the question names no period, so all the data is used']],
    ['rejected with an unknown code', 'submit_checked', { accepted: false, code: 'toString' }, ['Statement not accepted', undefined]],
    ['no detail at all', 'retrieve_done', undefined, ['Looked for more data', undefined]],
  ])('%s', (_name, kind, detail, expected) => {
    expect(stepOf(step(kind, detail))).toEqual(expected);
  });

  it('puts one line per step under its sub-question, also for two in the same millisecond', () => {
    const feed = buildProgressFeed([...runningEvents, step('probe_done', { rowCount: 3 }), step('probe_done', { rowCount: 3 }), step('submit_checked', { accepted: true })]);
    const rows = feed.activity.filter((e) => e.parentId === 'sq:sq2');
    expect(rows.map((r) => r.main)).toEqual(['Checked a sample', 'Checked a sample', 'Statement accepted']);
    expect(rows.every((r) => r.status === 'done')).toBe(true);
    expect(new Set(rows.map((r) => r.id)).size).toBe(3);
  });

  it('has words for every code of the spec, and never shows a code', () => {
    const codes = [
      'not_read_only', 'not_a_dataset', 'cross_connection', 'join_not_declared', 'join_not_checked', 'fan_out', 'metric_adapted', 'dry_run_failed',
      'execution_failed', 'empty_filter', 'look_again_first', 'period_not_asked', 'limit_reached', 'too_generic', 'no_tool_call', 'tool_budget_exhausted',
    ];
    expect(Object.keys(INVESTIGATION_CODE_TEXT).sort()).toEqual([...codes].sort());
    for (const text of Object.values(INVESTIGATION_CODE_TEXT)) expect(text).not.toMatch(/_/);
  });
});

it('the running finding shows its latest step, and nothing without one', () => {
  const panel = (events: DataAgentStreamEvent[]) => <ResearchRunPanel events={events} isStreaming messageStatus="generating" />;
  const { rerender } = render(panel(runningEvents));
  expect(screen.queryByTestId('research-finding-step')).not.toBeInTheDocument();
  rerender(panel([...runningEvents, step('retrieve_done', { datasetsAdded: 2 }), step('submit_checked', { accepted: false, code: 'join_not_declared' })]));
  expect(screen.getByTestId('research-finding-step')).toHaveTextContent('Statement not accepted: join not declared');
});

describe('exploration in the report', () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  beforeEach(() => writeText.mockClear());

  const openFinding2 = async (user: ReturnType<typeof userEvent.setup>) => {
    const finding = screen.getAllByTestId('report-finding')[1];
    await user.click(within(finding).getByText(/^Permian accounts/));
    return finding;
  };

  it('is a closed list under the evidence; Copy copies the probe SQL; the purpose is plain text', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<ChatMessage message={investigatedMessage} isStreaming={false} />);
    const finding = await openFinding2(user);
    const list = within(finding).getByTestId('exploration-list');
    expect(within(finding).getByTestId('evidence-receipt').compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    const toggle = within(list).getByRole('button', { name: 'Exploration (2)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(list).queryByTestId('exploration-entry')).not.toBeInTheDocument();

    await user.click(toggle);
    expect(within(list).getByText(/Exploration, not part of the answer/)).toBeInTheDocument();
    const [first, second] = within(list).getAllByTestId('exploration-entry');
    expect(first).toHaveTextContent(PROBE_PURPOSE);
    expect(first.querySelector('b')).toBeNull();
    expect(first).toHaveTextContent('37 rows');
    expect(second).toHaveTextContent('2. Exploration query');
    expect(second).toHaveTextContent('The query failed: unknown column');
    await user.click(within(first).getByRole('button', { name: `Copy SQL: ${PROBE_PURPOSE}` }));
    expect(writeText).toHaveBeenCalledWith(PROBE_SQL);
  });

  it('lists the exploration of a sub-question without a finding on its own', async () => {
    const view = researchReportOf(investigatedMessage.metadata)!;
    expect(view.findings.map((f) => f.exploration.length)).toEqual([0, 2]);
    expect(view.otherExploration).toMatchObject([{ subQuestionText: 'Which contractors?', entries: [{ label: 'Look for contract rates' }] }]);
  });

  it('shows all of it in one list for a shared message, which has no ids', async () => {
    const user = userEvent.setup();
    render(<ChatMessage message={{ ...sharedInvestigatedMessage, id: 's-1', chatId: 'shared' } as unknown as DataChatMessage} isStreaming={false} />);
    await user.click(screen.getByRole('button', { name: 'Exploration (3)' }));
    expect(screen.getAllByTestId('exploration-entry')).toHaveLength(3);
    expect(screen.getByText(/Check how/)).toBeInTheDocument();
  });

  it('at 360 px the list scrolls in its own box and Copy keeps its touch size', async () => {
    window.innerWidth = 360;
    const user = userEvent.setup();
    render(<ChatMessage message={investigatedMessage} isStreaming={false} />);
    const finding = await openFinding2(user);
    await user.click(within(finding).getByRole('button', { name: 'Exploration (2)' }));
    expect(within(finding).getByTestId('exploration-scroll')).toHaveStyle({ overflowY: 'auto', maxHeight: '480px' });
    for (const button of within(finding).getAllByRole('button', { name: /^Copy SQL: / })) expect(button).toHaveStyle({ width: '44px', height: '44px' });
  });

  it('shows none of it for a message of before', () => {
    render(<ChatMessage message={researchMessage} isStreaming={false} />);
    expect(screen.queryByTestId('exploration-list')).not.toBeInTheDocument();
  });
});

describe('the counts in the Insights panel', () => {
  const panel = (message: DataChatMessage) => render(<AgentInsightsPanel messages={[message]} streamEvents={[]} isStreaming={false} onClose={vi.fn()} />);
  const only = (investigation: Partial<ResearchInvestigation>) =>
    investigationView({ brief: null, subQuestions: [{ subQuestionId: 'sq9', investigation: investigation as ResearchInvestigation }] });

  it('counts searches, probes, statements and those not accepted, per sub-question', () => {
    panel(investigatedMessage);
    const items = within(screen.getByTestId('insights-investigation')).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'How much did cost rise?0 searches · 0 probes · 1 statement submitted',
      'Which regions drive the rise?1 search · 2 probes · 4 statements submitted · 3 not accepted (2 × join not declared, dry run failed)',
      'Which contractors?1 search · 1 probe · 1 statement submitted · 1 not accepted',
    ]);
    expect(screen.queryByText(INVESTIGATION_FALLBACK_NOTE)).not.toBeInTheDocument();
  });

  it('says when the model could not search again', () => {
    const base = investigatedMessage.metadata!;
    panel({ ...investigatedMessage, metadata: { ...base, research: { ...base.research!, subQuestions: [{ subQuestionId: 'sq1', investigation: { mode: 'pipeline', toolCalls: 0, retrieves: 0, probes: 0, submits: 0, rejected: [], fallback: 'pipeline' } }] } } });
    expect(screen.getByTestId('insights-investigation')).toHaveTextContent(INVESTIGATION_FALLBACK_NOTE);
  });

  it('is absent without the fields, in the one-pass mode, and never breaks on missing ones', () => {
    panel(researchMessage);
    expect(screen.queryByTestId('insights-investigation')).not.toBeInTheDocument();
    expect(investigationView(undefined)).toBeNull();
    expect(investigationView({ subQuestions: [null, {}] as never })).toBeNull();
    expect(only({ mode: 'pipeline' })).toBeNull();
    expect(only({ mode: 'tools' })?.rows[0]).toMatchObject({ text: 'Sub-question 1', summary: '0 searches · 0 probes · 0 statements submitted' });
    expect(only({ mode: 'pipeline', crossSource: 'pipeline' })?.rows[0].summary).toMatch(/more than one connection/);
  });
});

it('words the new reasons and the new signal', () => {
  expect(unansweredReasonText('tool_budget_exhausted')).toBe('the agent used all its steps without an accepted statement');
  expect(unansweredReasonText('no_data_for_period')).not.toMatch(/_/);
  expect(signalLabel('submit_rejected')).toBe('Statement not accepted');
});
