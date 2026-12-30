// Administration → Answers → Insights (ANS.8, #979), and what it derives from the counts.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import AnswersPage from '../../../pages/admin/AnswersPage';
import { chartWeeks, helpfulRate, largeNumberText, listLink, nextSteps, topicText, weakestDataset, weekText } from '../../../components/answers/insightsView';
import { UNANSWERED_REASON_TEXT } from '../../../components/data-agent/researchView';
import type { AnswerInsights, InsightsDataset } from '../../../types/answers';

vi.mock('../../../services/diagnostics', () => ({ DIAGNOSTICS_EXPORT_MAX: 500, exportOntologyDiagnostics: vi.fn() }));
vi.mock('../../../services/answers', () => ({
  ANSWERS_EXPORT_MAX: 10_000,
  getOntologyAnswers: vi.fn(() => new Promise(() => {})),
  getAnswersSummary: vi.fn(() => new Promise(() => {})),
  getAnswerInsights: vi.fn(),
  exportOntologyAnswers: vi.fn(),
}));
vi.mock('../../../services/api', () => ({ getOntologies: vi.fn(), getUsers: vi.fn(async () => ({ items: [] })), getDataAgentFeatures: vi.fn(async () => ({ webSearch: { enabled: false }, suggestions: { enabled: true }, diagnostics: { enabled: true } })) }));
vi.mock('../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));
// The chart draws nothing without a layout; what it is given is checked instead
vi.mock('../../../components/answers/RatingsPerWeekChart', () => ({
  default: ({ weeks }: { weeks: unknown[] }) => <div data-testid="chart">{weeks.length} columns</div>,
}));

import { exportOntologyAnswers, getAnswerInsights } from '../../../services/answers';
import { getOntologies } from '../../../services/api';
import { saveBlob } from '../../../utils/saveBlob';
import { useFixedZone } from '../../utils/zone';
import { setPreferredTimeZone } from '../../../ui/timeZone';

const viewer: MockUser = { ...mockAdminUser, permissions: ['data_agent:diagnostics'] };

const dataset = (name: string, rated: number, helpful: number, over: Partial<InsightsDataset> = {}): InsightsDataset => ({
  dataset: name, answers: rated * 3, rated, helpful, verifiedQueries: 2, ...over,
});

const TOTALS: AnswerInsights['totals'] = {
  answers: 412, rated: 96, helpful: 75, notRight: 21, openReviews: 5, toVerify: 34, verifiedQueries: 11,
  medianDurationMs: 6800, tokensPerAnswer: 17900, tokensTotal: 7_374_800,
};
const insights = ({ totals, ...over }: Partial<Omit<AnswerInsights, 'totals'>> & { totals?: Partial<AnswerInsights['totals']> } = {}): AnswerInsights => ({
  period: { from: '2026-11-26T12:00:00Z', to: '2026-12-26T12:00:00Z' },
  timeZone: 'UTC',
  truncated: false,
  totals: { ...TOTALS, ...totals },
  outcomes: { answer: 370, clarification: 14, cannot_answer: 19, error: 6, stopped: 3 },
  weekly: [
    { weekStart: '2026-12-14', helpful: 17, notRight: 3 },
    { weekStart: '2026-12-21', helpful: 0, notRight: 0 },
  ],
  reasons: [
    { reason: 'wrong_number', count: 9 },
    { reason: 'misunderstood', count: 6 },
    { reason: 'wrong_data', count: 3 },
    { reason: 'incomplete', count: 0 },
    { reason: 'other', count: 0 },
  ],
  datasets: [dataset('orders', 52, 44, { answers: 188, verifiedQueries: 6 }), dataset('inventory', 8, 4, { answers: 53, verifiedQueries: 0 }), dataset('suppliers', 3, 1, { answers: 11, verifiedQueries: null })],
  models: [
    { provider: 'openai', model: 'gpt-5.5', answers: 268, rated: 60, helpful: 45, medianDurationMs: 7400, tokensPerAnswer: 18400 },
    { provider: null, model: null, answers: 4, rated: 1, helpful: 1, medianDurationMs: null, tokensPerAnswer: null },
  ],
  cannotAnswer: [
    { topic: 'no_join_path', kind: 'reason', questions: 8, people: 5 },
    { topic: 'Returns', kind: 'concept', questions: 7, people: 4 },
  ],
  ...over,
});

let location = '';
function Where() {
  const { pathname, search } = useLocation();
  location = pathname + search;
  return null;
}

let restore: (() => void) | null = null;
function renderPage(search = '?ontology=o1&tab=insights', width = 1600) {
  restore = mockViewportWidth(width);
  render(
    <>
      <AnswersPage />
      <Where />
    </>,
    { wrapperOptions: { route: `/admin/settings/answers${search}`, user: viewer } },
  );
  return userEvent.setup();
}
const show = async (data: AnswerInsights, search?: string, width?: number) => {
  vi.mocked(getAnswerInsights).mockResolvedValue(data);
  const user = renderPage(search, width);
  await screen.findByRole('group', { name: 'Helpful rate' });
  return user;
};
const tile = (name: string) => screen.getByRole('group', { name }).textContent;
const region = (name: string) => screen.getByRole('region', { name });
/** The cells of a table, header row included. */
const rows = (name: string) => within(screen.getByRole('table', { name })).getAllByRole('row').map((r) => [...r.children].map((c) => c.textContent));
const target = (link: HTMLElement) => {
  const url = new URL(link.getAttribute('href')!, 'http://knecta.test');
  return { path: url.pathname, query: Object.fromEntries(url.searchParams) };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getOntologies).mockResolvedValue({ items: [{ id: 'o1', name: 'Ventas', semanticModelId: 'sm-1' }] } as Awaited<ReturnType<typeof getOntologies>>);
  vi.mocked(getAnswerInsights).mockResolvedValue(insights());
});
afterEach(() => {
  restore?.();
  restore = null;
});

describe('insightsView', () => {
  it('divides the counts, and shows them instead of a rate below five rated answers', () => {
    expect(helpfulRate({ rated: 96, helpful: 75 })).toEqual({ text: '78%', note: null });
    expect(helpfulRate({ rated: 5, helpful: 0 })).toEqual({ text: '0%', note: null });
    expect(helpfulRate({ rated: 4, helpful: 3 })).toEqual({ text: '3 of 4', note: 'too few to judge' });
    expect(helpfulRate({ rated: 0, helpful: 0 })).toEqual({ text: 'No ratings', note: null });
  });

  it('finds the weakest dataset among those with at least five rated answers', () => {
    const name = (...d: InsightsDataset[]) => weakestDataset(d)?.dataset ?? null;
    expect(name(dataset('orders', 52, 44), dataset('inventory', 8, 4), dataset('suppliers', 4, 0))).toBe('inventory');
    expect(name(dataset('a', 6, 3), dataset('b', 12, 6))).toBe('b');
    expect(name(dataset('a', 5, 4))).toBe('a');
    expect(name(dataset('a', 5, 5), dataset('b', 4, 0))).toBeNull();
    expect(name()).toBeNull();
  });

  it('writes a topic in words, also one it does not know', () => {
    expect(topicText({ topic: 'Returns', kind: 'concept' })).toBe('Returns');
    expect(topicText({ topic: 'no_join_path', kind: 'reason' })).toBe('The datasets are not joined by a relationship');
    expect(topicText({ topic: 'several_connections', kind: 'reason' })).toBe('The data is in several connections');
    expect(topicText({ topic: 'brand_new_code', kind: 'reason' })).toBe('Brand new code');
    expect(topicText({ topic: 'someNewCap', kind: 'reason' })).toBe('Some new cap');
    expect(topicText({ topic: 'constructor', kind: 'reason' })).toBe('Constructor');
    expect(topicText({ topic: 'budgetUsd', kind: 'reason' })).not.toMatch(/usd|cost|spend/i);
  });

  // Every code `refusalTopics` of the API can return: `cannotAnswer.reason` in both modes, `reasonCode` and the caps of a run (#1027)
  it.each([
    'no_matching_data', 'no_data_yet', 'no_data_for_period', 'no_datasets', 'no_join_path', 'join_check_failed', 'sql_generation_failed',
    'source_changed', 'read_only', 'llm_timeout', 'other',
    'several_connections', 'connections_not_related', 'connection_link_not_checked', 'connection_unknown', 'cross_source_metric',
    'input_truncated', 'combine_failed', 'dataset_query_refused',
    'no_tool_call', 'tool_budget_exhausted', 'cannot_combine', 'dependency_failed', 'dependency_not_run', 'no_result', 'not_run',
    'clarification_not_available', 'enough_evidence', 'refused', 'user',
    'maxSubQuestions', 'maxQueries', 'maxLlmCalls', 'maxDurationSeconds', 'maxConceptToolCalls', 'budgetUsd',
  ])('has a plain phrase for the reason %s, with no word of a price', (topic) => {
    const text = topicText({ topic, kind: 'reason' });
    const bare = (s: string) => s.replace(/[^a-z]/gi, '').toLowerCase();
    // The code itself, spaced out, is what an unknown code shows
    expect(bare(text)).not.toBe(bare(topic));
    expect(text).toMatch(/^[A-Z]/);
    expect(text).not.toMatch(/_|usd|cost|spen[dt]|price|money|budget/i);
  });

  it('has a phrase for every reason the Deep research report words', () => {
    // `budget` is the reason of one check, never of a refusal
    const unknown = Object.keys(UNANSWERED_REASON_TEXT).filter((code) => code !== 'budget' && topicText({ topic: code, kind: 'reason' }) === topicText({ topic: `${code}_`, kind: 'reason' }));
    expect(unknown).toEqual([]);
    expect(topicText({ topic: 'no_tool_call', kind: 'reason' })).toBe('The model did not take a step');
    expect(topicText({ topic: 'maxQueries', kind: 'reason' })).toBe('The query limit was reached');
  });

  it('keeps the UTC day of a week, and the newest 52 weeks', () => {
    expect(weekText('2026-12-21')).toMatch(/21/);
    const weekly = Array.from({ length: 60 }, (_, i) => ({ weekStart: `w${i}`, helpful: 0, notRight: 0 }));
    expect(chartWeeks(weekly)).toHaveLength(52);
    expect(chartWeeks(weekly)[51].weekStart).toBe('w59');
  });

  it('shortens a large number', () => {
    expect(largeNumberText(7_374_800)).toBe('7.4 million');
    expect(largeNumberText(9_800)).toBe('9,800');
  });

  it('links to the list with its own filters, on the same ontology and period', () => {
    const params = new URLSearchParams('ontology=o1&period=custom&from=2026-12-01&to=2026-12-20&tab=insights&page=3&model=gpt-5.5&outcome=error');
    const url = new URL(listLink(params, { rating: 'down' }), 'http://knecta.test');
    expect(url.pathname).toBe('/admin/settings/answers');
    expect(Object.fromEntries(url.searchParams)).toEqual({ ontology: 'o1', period: 'custom', from: '2026-12-01', to: '2026-12-20', tab: 'answers', rating: 'down' });
  });

  it('leaves out each next step whose number is zero', () => {
    const at = { params: new URLSearchParams('ontology=o1'), ontologyId: 'o1', semanticModelId: 'sm-1' };
    const keys = (data: AnswerInsights) => nextSteps(data, at).map((s) => s.key);
    expect(keys(insights())).toEqual(['verify', 'reviews', 'weakest', 'topic']);
    expect(keys(insights({ totals: { toVerify: 0 } }))).toEqual(['reviews', 'weakest', 'topic']);
    expect(keys(insights({ totals: { openReviews: 0 } }))).toEqual(['verify', 'weakest', 'topic']);
    expect(keys(insights({ datasets: [dataset('orders', 4, 0)] }))).toEqual(['verify', 'reviews', 'topic']);
    // A reason names no data to add
    expect(keys(insights({ cannotAnswer: [{ topic: 'no_join_path', kind: 'reason', questions: 8, people: 5 }] }))).toEqual(['verify', 'reviews', 'weakest']);
    expect(keys(insights({ totals: { toVerify: 0, openReviews: 0 }, datasets: [], cannotAnswer: [] }))).toEqual([]);
  });

  it('says what the weakest dataset has, and nothing when it cannot be told', () => {
    const detail = (verifiedQueries: number | null) =>
      nextSteps(insights({ datasets: [dataset('inventory', 8, 4, { verifiedQueries })] }), { params: new URLSearchParams(), ontologyId: 'o1' }).find((s) => s.key === 'weakest')!.detail;
    expect(detail(0)).toBe('4 of its 8 rated answers were not right, and it has no verified query.');
    expect(detail(1)).toBe('4 of its 8 rated answers were not right, and it has 1 verified query.');
    expect(detail(null)).toBe('4 of its 8 rated answers were not right.');
  });

  it('opens the glossary for a missing topic when the semantic model is not known', () => {
    const step = nextSteps(insights(), { params: new URLSearchParams(), ontologyId: 'o1' }).find((s) => s.key === 'topic')!;
    expect(step.link.to).toBe('/ontologies/o1?section=glossary');
  });
});

describe('the Insights tab', () => {
  it('asks again when the display zone changes', async () => {
    await show(insights(), '?ontology=o1&tab=insights&from=2026-12-01&to=2026-12-20');
    act(() => setPreferredTimeZone('Asia/Kolkata'));
    await waitFor(() => expect(getAnswerInsights).toHaveBeenLastCalledWith('o1', { from: '2026-12-01', to: '2026-12-20', timeZone: 'Asia/Kolkata' }));
    act(() => setPreferredTimeZone(null));
  });

  it('asks for the ontology and period of the address', async () => {
    await show(insights(), '?ontology=o1&tab=insights&from=2026-12-01&to=2026-12-20');
    expect(getAnswerInsights).toHaveBeenCalledWith('o1', { from: '2026-12-01', to: '2026-12-20', timeZone: 'UTC' });
    expect(screen.getByRole('tabpanel', { name: 'Insights' })).toBeInTheDocument();
  });

  it('shows the six figures, with rates computed from the counts', async () => {
    await show(insights());
    expect(tile('Helpful rate')).toBe('Helpful rate78%75 of 96 rated answers');
    expect(tile('Answers rated')).toBe('Answers rated23%96 of 412 answers');
    expect(tile('Could not answer')).toBe('Could not answer195% of answers');
    expect(tile('Verified queries')).toBe('Verified queries1134 helpful answers to verify');
    expect(tile('Median duration')).toBe('Median duration6.8 sper answer');
    expect(tile('Tokens per answer')).toBe('Tokens per answer17,9007.4 million in the last 30 days');
  });

  it('says too few to judge, and Not recorded for a figure without a value', async () => {
    await show(insights({ totals: { rated: 4, helpful: 3, notRight: 1, medianDurationMs: null, tokensPerAnswer: null, tokensTotal: 0 } }));
    expect(tile('Helpful rate')).toBe('Helpful rate3 of 4rated answers, too few to judge');
    expect(tile('Median duration')).toContain('Not recorded');
    expect(tile('Tokens per answer')).toBe('Tokens per answerNot recorded');
  });

  it('describes the chart with a table of the same numbers, and a legend', async () => {
    const user = await show(insights());
    expect(await screen.findByTestId('chart')).toHaveTextContent('2 columns');
    const chart = screen.getByRole('img', { name: /Rated answers per week/ });
    expect(within(screen.getByRole('list', { name: 'Legend' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Helpful', 'Not right']);
    await user.click(screen.getByRole('button', { name: 'Ratings per week as a table' }));
    expect(rows('Rated answers per week')).toEqual([
      ['Week of', 'Helpful', 'Not right', 'Total'],
      [weekText('2026-12-14'), '17', '3', '20'],
      [weekText('2026-12-21'), '0', '0', '0'],
    ]);
    expect(chart).toHaveAttribute('aria-describedby', screen.getByRole('table', { name: 'Rated answers per week' }).id);
  });

  it('lists the reasons in words with their counts, and links to the answers that were not right', async () => {
    await show(insights(), '?ontology=o1&tab=insights&period=90&verified=yes');
    const why = region('Why answers were not right');
    expect(within(why).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Wrong number9', 'Misunderstood the question6', 'Wrong data3', 'Incomplete0', 'Something else0']);
    expect(screen.getByTestId('reason-bar-wrong_number')).toHaveStyle({ width: '100%' });
    expect(why).toHaveTextContent('3 without a reason.');
    expect(target(within(why).getByRole('link', { name: 'Open the 21 answers' }))).toEqual({
      path: '/admin/settings/answers',
      query: { ontology: 'o1', period: '90', tab: 'answers', rating: 'down' },
    });
  });

  it('shows quality by dataset: one Weakest, too few to judge, and no 0 for an unknown number', async () => {
    await show(insights());
    expect(rows('Quality by dataset')).toEqual([
      ['Dataset', 'Answers', 'Rated', 'Helpful rate', 'Verified queries'],
      ['orders', '188', '52', '85%', '6'],
      ['inventoryWeakest', '53', '8', '50%', '0'],
      ['suppliers', '11', '3', '1 of 3too few to judge', 'Not recorded'],
    ]);
    expect(screen.getByText(/counts under each dataset it read/)).toBeInTheDocument();
  });

  it('shows ten rows, the weakest among them, until all are asked for', async () => {
    const many = Array.from({ length: 12 }, (_, i) => dataset(`d${i}`, 10, i === 11 ? 1 : 9));
    const user = await show(insights({ datasets: many }));
    expect(rows('Quality by dataset').slice(1).map((r) => r[0])).toEqual([...many.slice(0, 10).map((d) => d.dataset), 'd11Weakest']);
    await user.click(screen.getByRole('button', { name: 'Show all 12' }));
    expect(rows('Quality by dataset')).toHaveLength(13);
  });

  it('shows the models, one without a name, and how many ratings each rate stands on', async () => {
    await show(insights());
    expect(rows('By AI model')).toEqual([
      ['Model', 'Answers', 'Helpful rate', 'Median duration', 'Tokens per answer'],
      ['gpt-5.5', '268', '75%', '7.4 s', '18,400'],
      ['Not recorded', '4', '1 of 1too few to judge', 'Not recorded', 'Not recorded'],
    ]);
    expect(region('By AI model')).toHaveTextContent('Helpful rate counts rated answers only: 60 for gpt-5.5 and 1 for answers without a model.');
  });

  it('names the provider when two offer the same model', async () => {
    const model = insights().models[0];
    await show(insights({ models: [model, { ...model, provider: 'azure' }] }));
    expect(rows('By AI model').slice(1).map((r) => r[0])).toEqual(['gpt-5.5 (openai)', 'gpt-5.5 (azure)']);
  });

  it('names a registered model by its display name, and tells two of one name apart (#1395)', async () => {
    const model = { ...insights().models[0], modelName: 'Main model' };
    await show(insights({ models: [model, { ...model, model: 'gpt-small' }, { ...model, modelName: 'House large', provider: 'openai_compatible', model: 'house-70b' }] }));
    expect(rows('By AI model').slice(1).map((r) => r[0])).toEqual(['Main model (gpt-5.5)', 'Main model (gpt-small)', 'House large']);
    expect(region('By AI model')).toHaveTextContent('60 for House large');
  });

  it('lists what could not be answered, a reason in words', async () => {
    await show(insights());
    expect(rows('What Knecta could not answer')).toEqual([
      ['Missing topic', 'Questions', 'People'],
      ['The datasets are not joined by a relationshipno topic recorded', '8', '5'],
      ['Returns', '7', '4'],
    ]);
  });

  it('says what to do next, each line with its link', async () => {
    const user = await show(insights());
    await waitFor(() => expect(within(region('What to do next')).getByRole('link', { name: 'Open the semantic model' })).toBeInTheDocument());
    const next = within(region('What to do next'));
    expect(next.getAllByRole('listitem').map((li) => li.firstChild!.textContent)).toEqual(['Verify 34 helpful answers', 'Review 5 open requests', 'Add verified queries for inventory', 'Add data for “Returns”']);
    expect(next.getAllByRole('link').map((a) => target(a))).toEqual([
      { path: '/admin/settings/answers', query: { ontology: 'o1', tab: 'answers', outcome: 'answer', rating: 'up', verified: 'no', savable: 'yes' } },
      { path: '/ontologies/o1', query: { section: 'review' } },
      { path: '/ontologies/o1', query: { section: 'verified' } },
      { path: '/semantic-models/sm-1/datasets', query: {} },
    ]);
    await user.click(next.getByRole('link', { name: 'Open the list' }));
    expect(location).toBe('/admin/settings/answers?ontology=o1&tab=answers&outcome=answer&rating=up&verified=no&savable=yes');
    expect(screen.getByRole('tabpanel', { name: 'Answers' })).toBeInTheDocument();
  });

  it('shows no block empty when nothing was rated or refused', async () => {
    await show(
      insights({
        totals: { rated: 0, helpful: 0, notRight: 0, openReviews: 0, toVerify: 0 },
        weekly: [{ weekStart: '2026-12-21', helpful: 0, notRight: 0 }],
        datasets: [],
        cannotAnswer: [],
      }),
    );
    expect(tile('Helpful rate')).toContain('No answer rated yet');
    expect(screen.queryByRole('img', { name: /per week/ })).not.toBeInTheDocument();
    expect(screen.getByText('No answer was rated in this period.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Open the/ })).not.toBeInTheDocument();
    expect(screen.getByText('Nothing waits for you in this period.')).toBeInTheDocument();
  });

  it('downloads the answers of the period, as a spreadsheet only', async () => {
    vi.mocked(exportOntologyAnswers).mockResolvedValue({ blob: new Blob(['x']), filename: 'answers.csv', truncated: false, count: 412, total: 412 });
    const user = await show(insights(), '?ontology=o1&tab=insights&from=2026-12-01&to=2026-12-20&rating=down');
    await user.click(screen.getByRole('button', { name: 'Download data' }));
    expect(screen.getAllByRole('menuitem')).toHaveLength(2);
    expect(screen.getByRole('menuitem', { name: /^Excel/ })).toHaveTextContent('The 412 answers of the period');
    await user.click(screen.getByRole('menuitem', { name: /^CSV/ }));
    expect(exportOntologyAnswers).toHaveBeenCalledWith('o1', { from: '2026-12-01', to: '2026-12-20', timeZone: 'UTC' }, 'csv');
    await waitFor(() => expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), 'answers.csv'));
  });

  it('says when the figures are of the newest answers only', async () => {
    await show(insights({ truncated: true, totals: { answers: 50_000 } }));
    expect(screen.getByText(/figures are of the newest 50,000/)).toBeInTheDocument();
  });

  it('waits with a skeleton, shows a failure and tries again', async () => {
    vi.mocked(getAnswerInsights).mockRejectedValueOnce(new Error('The figures could not be read'));
    const user = renderPage();
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    expect(await screen.findByText('The figures could not be read')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /retry|try again/i }));
    await screen.findByRole('group', { name: 'Helpful rate' });
    expect(getAnswerInsights).toHaveBeenCalledTimes(2);
  });

  it('says when the period has no answer, and offers all time', async () => {
    vi.mocked(getAnswerInsights).mockResolvedValue(insights({ totals: { answers: 0, rated: 0, helpful: 0 } }));
    const user = renderPage();
    expect(await screen.findByText('No answers in this period')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show all time' }));
    expect(await screen.findByText('No answers yet')).toBeInTheDocument();
    expect(getAnswerInsights).toHaveBeenLastCalledWith('o1', { from: undefined, to: undefined, timeZone: 'UTC' });
  });

  it.each(['period=all', 'period=custom'])('sends no dates, which asks for all time, for %s', async (period) => {
    await show(insights({ period: { from: '2026-09-02T15:00:00Z', to: '2026-12-26T12:00:00Z' } }), `?ontology=o1&tab=insights&${period}`);
    expect(getAnswerInsights).toHaveBeenCalledExactlyOnceWith('o1', { from: undefined, to: undefined, timeZone: 'UTC' });
    // The header has the days the API counted: from the first answer
    expect(screen.getByText(/2 Sep 2026 to 26 Dec 2026|Sep 2, 2026 to Dec 26, 2026/)).toBeInTheDocument();
  });

  it('sends the last day alone when only To is set, and shows the days counted', async () => {
    await show(insights({ period: { from: '2026-09-02T15:00:00Z', to: '2026-12-21T00:00:00Z' } }), '?ontology=o1&tab=insights&period=custom&to=2026-12-20');
    expect(getAnswerInsights).toHaveBeenCalledExactlyOnceWith('o1', { from: undefined, to: '2026-12-20', timeZone: 'UTC' });
    expect(screen.getByText(/2 Sep 2026 to 20 Dec 2026|Sep 2, 2026 to Dec 20, 2026/)).toBeInTheDocument();
  });

  it('requests nothing while the days are the wrong way round', () => {
    renderPage('?ontology=o1&tab=insights&from=2026-12-20&to=2026-12-01');
    expect(getAnswerInsights).not.toHaveBeenCalled();
  });

  it('turns the tables into cards on a phone', async () => {
    await show(insights(), undefined, 390);
    expect(screen.queryByRole('table', { name: 'Quality by dataset' })).not.toBeInTheDocument();
    const cards = within(screen.getByRole('list', { name: 'Quality by dataset' })).getAllByRole('listitem');
    expect(cards[1]).toHaveTextContent('inventoryWeakestAnswers53Rated8Helpful rate50%Verified queries0');
  });

  it('shows no cost, whatever the API sends', async () => {
    await show({ ...insights({ cannotAnswer: [{ topic: 'budgetUsd', kind: 'reason', questions: 1, people: 1 }] }), costUsd: 3.21 } as AnswerInsights);
    expect(document.body.textContent).not.toMatch(/cost|\$|usd|price|spend|3\.21/i);
  });

  it('writes no colour by hand in its components', () => {
    for (const file of ['InsightsTab.tsx', 'RatingsPerWeekChart.tsx', 'insightsView.ts']) {
      expect(readFileSync(resolve(process.cwd(), 'src/components/answers', file), 'utf8').replace(/#\d+\)/g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    }
  });
});

describe('insights weeks, west of UTC', () => {
  useFixedZone();

  it('labels a week by its Monday, not converted', () => {
    expect(weekText('2026-12-21')).toBe('Dec 21');
  });
});
