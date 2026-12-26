// Administration → Answers → Questions (QU.7, #1058), rendered by its page: the
// tab bar, the address and the switch are the page's.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import AnswersPage from '../../../pages/admin/AnswersPage';
import { tokensByTier } from '../../../components/answers/QuestionsTab';
import { usedText } from '../../../components/answers/ElementsUsed';
import { ELEMENT_WORDS, gapText, patternStatusText, roleText, suggestionReasonText } from '../../../components/answers/usageText';
import { ApiError } from '../../../services/http';
import type { UsageElementsResponse, UsagePatternGroup, UsagePatternsResponse, UsageSummary } from '../../../types/answers';

vi.mock('../../../services/diagnostics', () => ({ DIAGNOSTICS_EXPORT_MAX: 500, exportOntologyDiagnostics: vi.fn() }));
vi.mock('../../../services/answers', () => ({
  ANSWERS_EXPORT_MAX: 10_000,
  USAGE_EXPORT_MAX: 50_000,
  getOntologyAnswers: vi.fn(() => new Promise(() => {})),
  getAnswersSummary: vi.fn(() => new Promise(() => {})),
  getUsageSummary: vi.fn(),
  listUsagePatterns: vi.fn(),
  listUsageElements: vi.fn(),
  exportUsage: vi.fn(),
}));
// The first block has its own tests.
vi.mock('../../../components/answers/SuggestedVerifiedQueries', () => ({ SuggestedVerifiedQueries: () => null }));
vi.mock('../../../services/api', () => ({ getOntologies: vi.fn(), getUsers: vi.fn(async () => ({ items: [] })), getDataAgentFeatures: vi.fn() }));
vi.mock('../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));

import { exportUsage, getUsageSummary, listUsageElements, listUsagePatterns } from '../../../services/answers';
import { getDataAgentFeatures, getOntologies } from '../../../services/api';
import { saveBlob } from '../../../utils/saveBlob';
import { EVENING_BEFORE, useFixedZone } from '../../utils/zone';

const viewer: MockUser = { ...mockAdminUser, permissions: ['data_agent:diagnostics'] };
const switches = (usage: boolean | undefined, diagnostics = true) =>
  ({ webSearch: { enabled: false }, suggestions: { enabled: true }, diagnostics: { enabled: diagnostics }, ...(usage === undefined ? {} : { usage: { enabled: usage } }) }) as Awaited<ReturnType<typeof getDataAgentFeatures>>;

const summary = (over: Partial<UsageSummary> = {}): UsageSummary => ({
  period: { from: '2026-11-26T12:00:00Z', to: '2026-12-26T12:00:00Z' },
  answers: 412, dataAnswers: 372,
  patterns: { complete: 268, partial: 98, none: 12, distinct: 190 },
  repeated: { answers: 247, patterns: 54 },
  gaps: [{ code: 'no_model_metric', answers: 100 }, { code: 'extra_calculation', answers: 21 }],
  nearVerified: { matched: 58, high: 47, medium: 96, low: 0, none: 171 },
  byTier: [
    { tier: 'simple', answers: 200, tokensTotal: 2_000_000, answersWithTokens: 200, llmCalls: 800, medianDurationMs: 5000 },
    { tier: 'analytical', answers: 100, tokensTotal: 3_000_000, answersWithTokens: 100, llmCalls: 900, medianDurationMs: 9000 },
    { tier: 'information', answers: 100, tokensTotal: 500_000, answersWithTokens: 50, llmCalls: 100, medianDurationMs: 3000 },
    { tier: null, answers: 12, tokensTotal: 0, answersWithTokens: 0, llmCalls: 0, medianDurationMs: null },
  ],
  periodKinds: [{ kind: 'stated', answers: 412 }],
  ...over,
});
const group = (over: Partial<UsagePatternGroup> = {}): UsagePatternGroup => ({
  patternKey: 'k1', pattern: { v: 1, metrics: ['net_sales'], adaptedMetrics: [], groupBy: [], filters: [], time: null, datasets: ['orders'], relationships: [] },
  patternStatus: 'complete', gaps: [], label: 'net_sales by category, per month', answers: 1240, people: 9, helpful: 11, notRight: 1, verified: 0, tokensPerAnswer: 11200,
  medianDurationMs: 6800, sqlFingerprints: 1, firstAskedAt: '2026-12-01T12:00:00Z', lastAskedAt: '2026-12-20T12:00:00Z', example: { messageId: 'm/1', question: 'What were net sales by category?' }, ...over,
});
const patterns = (items: UsagePatternGroup[], over: Partial<UsagePatternsResponse> = {}): UsagePatternsResponse => ({ items, total: items.length, page: 1, pageSize: 10, totalPages: items.length ? 1 : 0, ...over });
const elements = (items: UsageElementsResponse['items'], over: Partial<UsageElementsResponse> = {}): UsageElementsResponse => ({ items, total: items.length, page: 1, pageSize: 10, totalPages: items.length ? 1 : 0, modelTotal: 12, usedInModel: 10, untracked: 0, ...over });
const USED = [
  { name: 'net_sales', role: 'verbatim', answers: 142, people: 14, lastUsedAt: '2026-12-20T12:00:00Z' },
  { name: 'net_sales', role: 'adapted', answers: 11, people: 5, lastUsedAt: '2026-12-18T12:00:00Z' },
];

let location = '';
function Where() {
  const { pathname, search } = useLocation();
  location = pathname + search;
  return null;
}
const query = () => Object.fromEntries(new URLSearchParams(location.split('?')[1]));

let restore: (() => void) | null = null;
function renderPage(search = '?ontology=o1&tab=questions', { width = 1600, user = viewer }: { width?: number; user?: MockUser } = {}) {
  restore = mockViewportWidth(width);
  render(
    <>
      <AnswersPage />
      <Where />
    </>,
    { wrapperOptions: { route: `/admin/settings/answers${search}`, user } },
  );
  return userEvent.setup();
}
const region = (name: string) => screen.findByRole('region', { name });
const tile = async (name: string) => (await screen.findByRole('group', { name })).textContent;
const rows = (name: string) => within(screen.getByRole('table', { name })).getAllByRole('row').map((r) => [...r.children].map((c) => c.textContent));
const never = () => new Promise<never>(() => {});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getOntologies).mockResolvedValue({ items: [{ id: 'o1', name: 'Ventas', semanticModelId: 'sm-1' }] } as Awaited<ReturnType<typeof getOntologies>>);
  vi.mocked(getDataAgentFeatures).mockResolvedValue(switches(true));
  vi.mocked(getUsageSummary).mockResolvedValue(summary());
  vi.mocked(listUsagePatterns).mockResolvedValue(patterns([group()]));
  vi.mocked(listUsageElements).mockResolvedValue(elements(USED));
});
afterEach(() => restore?.());

describe('the tab', () => {
  it('stands between Insights and Settings', async () => {
    renderPage(undefined, { user: { ...viewer, permissions: [...viewer.permissions, 'system_settings:read'] } });
    await region('What people ask');
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Answers', 'Insights', 'Questions', 'Settings']);
  });

  it.each([['off', false], ['not known to an older API', undefined]])('is hidden while question usage is %s, and its address shows Answers', async (_, usage) => {
    vi.mocked(getDataAgentFeatures).mockResolvedValue(switches(usage));
    renderPage();
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Questions' })).not.toBeInTheDocument());
    expect(screen.getByRole('tab', { name: 'Answers' })).toHaveAttribute('aria-selected', 'true');
    expect(getUsageSummary).not.toHaveBeenCalled();
  });

  it('goes back to Answers when a route answers 404', async () => {
    vi.mocked(listUsageElements).mockRejectedValue(new ApiError('Not found', 404));
    renderPage();
    await waitFor(() => expect(query()).toEqual({ ontology: 'o1' }));
    expect(screen.getByRole('tab', { name: 'Answers' })).toHaveAttribute('aria-selected', 'true');
  });

  it('is gone after that 404 when question usage was turned off meanwhile', async () => {
    vi.mocked(listUsageElements).mockRejectedValue(new ApiError('Not found', 404));
    vi.mocked(getDataAgentFeatures).mockResolvedValueOnce(switches(true)).mockResolvedValue(switches(false));
    renderPage();
    await waitFor(() => expect(query()).toEqual({ ontology: 'o1' }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Questions' })).not.toBeInTheDocument());
  });

  it('gives way to "Answers is off" when all of Answers was turned off meanwhile', async () => {
    vi.mocked(listUsageElements).mockRejectedValue(new ApiError('Not found', 404));
    vi.mocked(getDataAgentFeatures).mockResolvedValueOnce(switches(true)).mockResolvedValue(switches(false, false));
    renderPage();
    expect(await screen.findByText('Answers is off')).toBeInTheDocument();
  });
});

describe('the figures', () => {
  it('divides the counts and says what they count', async () => {
    renderPage();
    expect(await tile('Repeated questions')).toContain('60%247 of 412 answers were for a question asked at least twice');
    expect(await tile('Answers with a complete pattern')).toContain('72%268 of 372 answers with data');
    expect(await tile('Close to a verified query')).toContain('28%105 of 372: 58 matched one, 47 scored high');
    const tokens = await tile('Tokens per answer');
    expect(tokens).toContain('15,714350 of 412 answers recorded tokens');
    expect(tokens).toMatch(/Simple \(200\)10,000.*Analytical \(100\)30,000.*Other \(112\)10,000/);
  });

  it('leaves out answers without tokens, and has no figure when none recorded any', () => {
    const none = tokensByTier([{ tier: 'simple', answers: 3, tokensTotal: 0, answersWithTokens: 0, llmCalls: 0, medianDurationMs: null }]);
    expect(none.all.perAnswer).toBeNull();
    expect(none.tiers.map((t) => t.label)).toEqual(['Simple']);
  });

  it('waits for them, then says when they cannot be read, and reads them again', async () => {
    vi.mocked(getUsageSummary).mockRejectedValueOnce(new Error('The figures failed')).mockResolvedValue(summary());
    const user = renderPage();
    expect(await screen.findByText('The figures failed')).toBeInTheDocument();
    // What does not need them is still there.
    expect(await region('What people ask')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Download' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await tile('Repeated questions')).toContain('60%');
  });

  it('shows nothing but a skeleton while they load', async () => {
    vi.mocked(getUsageSummary).mockImplementation(never);
    renderPage();
    await waitFor(() => expect(getUsageSummary).toHaveBeenCalledWith('o1', { from: expect.any(String), to: undefined, timeZone: 'UTC' }));
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(listUsagePatterns).not.toHaveBeenCalled();
  });

  it('says how older answers appear when the period has none', async () => {
    vi.mocked(getUsageSummary).mockResolvedValue(summary({ answers: 0 }));
    const user = renderPage();
    expect(await screen.findByText('No answers recorded in this period')).toBeInTheDocument();
    expect(screen.getByText('Rebuild usage').closest('p')).toHaveTextContent('Older answers appear after Rebuild usage in Settings.');
    // Someone who cannot open Settings gets no link to it, and no list is read (it is audited).
    expect(screen.queryByRole('link', { name: 'Open Settings' })).not.toBeInTheDocument();
    expect(listUsagePatterns).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Show all time' }));
    await waitFor(() => expect(getUsageSummary).toHaveBeenLastCalledWith('o1', { from: undefined, to: undefined, timeZone: 'UTC' }));
  });
});

describe('what people ask', () => {
  it('lists the groups, and a row opens its example answer', async () => {
    vi.mocked(listUsagePatterns).mockResolvedValue(patterns([group(), group({ patternKey: 'k2', label: 'rows of reviews', patternStatus: 'partial', tokensPerAnswer: null, example: null })]));
    const user = renderPage();
    await region('What people ask');
    await screen.findByRole('table', { name: 'What people ask' });
    const [, first, second] = rows('What people ask');
    expect(first.slice(0, 5)).toEqual(['net_sales by category, per month“What were net sales by category?”', '1,240', '9', '11 / 1', '11,200']);
    expect(first[6]).toBe('Complete');
    expect(second[0]).toContain('No answer to open');
    expect(second[4]).toBe('Not recorded');
    expect(second[6]).toBe('Partial');
    const open = screen.getAllByRole('link', { name: /^Open the latest answer/ });
    expect(open).toHaveLength(1);
    await user.click(open[0]);
    expect(location).toBe('/admin/settings/answers/o1/m%2F1');
  });

  it('sorts and pages on the server, and a new order starts at the first page', async () => {
    vi.mocked(listUsagePatterns).mockImplementation(async (_, q) => patterns([group()], { total: 11, totalPages: 2, page: q?.page }));
    const user = renderPage();
    await region('What people ask');
    expect(await screen.findByText('Page 1 of 2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next questions' }));
    expect(await screen.findByText('Showing 11 to 11 of 11')).toBeInTheDocument();
    expect(listUsagePatterns).toHaveBeenLastCalledWith('o1', expect.objectContaining({ sort: 'answers', page: 2, pageSize: 10 }));
    expect(screen.getByRole('button', { name: 'Next questions' })).toBeDisabled();
    await user.click(screen.getByRole('combobox', { name: 'Sort by' }));
    await user.click(await screen.findByRole('option', { name: 'Most tokens' }));
    await waitFor(() => expect(listUsagePatterns).toHaveBeenLastCalledWith('o1', expect.objectContaining({ sort: 'tokens', page: 1 })));
    expect(query()).toEqual({ ontology: 'o1', tab: 'questions', sort: 'tokens' });
  });

  it('goes back to the first page from one past the end', async () => {
    vi.mocked(listUsagePatterns).mockImplementation(async (_, q) => (q?.page === 1 ? patterns([group()]) : patterns([], { total: 1, page: q?.page })));
    renderPage('?ontology=o1&tab=questions&page=9');
    expect(await screen.findByText('net_sales by category, per month')).toBeInTheDocument();
    expect(query()).not.toHaveProperty('page');
  });

  it('has its own empty and error state', async () => {
    vi.mocked(listUsagePatterns).mockRejectedValueOnce(new Error('The questions failed')).mockResolvedValue(patterns([]));
    const user = renderPage();
    const block = await region('What people ask');
    expect(await within(block).findByText('The questions failed')).toBeInTheDocument();
    await user.click(within(block).getByRole('button', { name: 'Retry' }));
    expect(await within(block).findByText(/No answer of this period has a pattern/)).toBeInTheDocument();
    expect(await screen.findByRole('table', { name: 'Metrics that were used' })).toBeInTheDocument();
  });

  it('is cards on a phone', async () => {
    renderPage(undefined, { width: 390 });
    const block = await region('What people ask');
    expect(await within(block).findByText('net_sales by category, per month')).toBeInTheDocument();
    expect(within(block).queryByRole('table')).not.toBeInTheDocument();
    expect(block).toHaveTextContent('1,240 answers9 people11 helpful1 not right11,200 tokens per answer');
  });
});

describe('what is used', () => {
  it('lists the metrics first, one row per way of use', async () => {
    renderPage();
    const block = await region('What is used');
    await screen.findByRole('table', { name: 'Metrics that were used' });
    expect(rows('Metrics that were used').slice(1).map((r) => r.slice(0, 4))).toEqual([['net_sales', 'As defined', '142', '14'], ['net_sales', 'Adapted', '11', '5']]);
    expect(block).toHaveTextContent('10 of the 12 metrics in the semantic model were used in this period.');
    expect(listUsageElements).toHaveBeenCalledWith('o1', expect.objectContaining({ kind: 'metric', used: true, page: 1 }));
  });

  it('changes the kind and lists what was never used, with the cut said', async () => {
    const user = renderPage('?ontology=o1&tab=questions&page=1&elementsPage=1');
    await screen.findByRole('table', { name: 'Metrics that were used' });
    vi.mocked(listUsageElements).mockResolvedValue(elements([{ name: 'orders.comment' }], { total: 2000, totalPages: 67, modelTotal: 2614, usedInModel: 96, truncated: true }));
    await user.click(screen.getByRole('button', { name: 'Fields' }));
    await user.click(screen.getByRole('button', { name: 'Never used' }));
    const list = await screen.findByRole('list', { name: 'Fields that were never used' });
    expect(within(list).getByText('orders.comment')).toBeInTheDocument();
    expect(listUsageElements).toHaveBeenLastCalledWith('o1', expect.objectContaining({ kind: 'field', used: false, page: 1 }));
    expect(query()).toMatchObject({ kind: 'field', used: 'no' });
    expect(screen.getByRole('alert')).toHaveTextContent('This list is cut. It shows the first 2,000 of 2,518 fields, by name.');
    expect(await region('What is used')).toHaveTextContent('96 of the 2,614 fields in the semantic model were used in this period. 2,518 were not.');
    // Its pages are its own.
    await user.click(screen.getByRole('button', { name: 'Next fields' }));
    await waitFor(() => expect(query()).toMatchObject({ elementsPage: '2' }));
    expect(listUsagePatterns).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['&kind=relationship', elements([]), 'No answer of this period used a join.'],
    ['&kind=dataset&used=no', elements([], { usedInModel: 12 }), 'Every dataset was used in this period.'],
    ['&kind=concept&used=no', elements([], { modelTotal: null, usedInModel: null }), 'The business ontology could not be read, so it is not known which concepts were never used.'],
  ])('says why the list is empty (%s)', async (search, answer, text) => {
    vi.mocked(listUsageElements).mockResolvedValue(answer);
    renderPage(`?ontology=o1&tab=questions${search}`);
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it.each([['', USED], ['&used=no', [{ name: 'orders.comment' }]]])('says how many fields it cannot tell the use of (%s)', async (search, items) => {
    vi.mocked(listUsageElements).mockResolvedValue(elements(items, { untracked: 3 }));
    renderPage(`?ontology=o1&tab=questions&kind=field${search}`);
    expect(await screen.findByText(/3 more fields are not counted: they are calculated, or share a column with another field, so their use cannot be told\.$/)).toBeInTheDocument();
  });

  it('says nothing about them when there are none', async () => {
    renderPage('?ontology=o1&tab=questions&kind=field');
    expect(await region('What is used')).toHaveTextContent('were used in this period.');
    expect(screen.queryByText(/not counted/)).not.toBeInTheDocument();
  });

  it('does not say that every field was used when the use of some cannot be told', async () => {
    vi.mocked(listUsageElements).mockResolvedValue(elements([], { usedInModel: 12, untracked: 1 }));
    renderPage('?ontology=o1&tab=questions&kind=field&used=no');
    expect(await screen.findByText('Every field that is counted was used in this period.')).toBeInTheDocument();
    expect(screen.getByText(/1 more field is not counted: it is calculated, or shares a column with another field, so its use cannot be told\.$/)).toBeInTheDocument();
  });

  it('shows its own error with a retry', async () => {
    vi.mocked(listUsageElements).mockRejectedValue(new Error('The elements failed'));
    renderPage();
    expect(await within(await region('What is used')).findByText('The elements failed')).toBeInTheDocument();
  });

  it('counts one as one', () => {
    expect(usedText({ modelTotal: 12, usedInModel: 11, untracked: 0 }, ELEMENT_WORDS.metric, false)).toMatch(/1 was not\.$/);
    expect(usedText({ modelTotal: 0, usedInModel: 0, untracked: 0 }, ELEMENT_WORDS.concept, true)).toBe('There are no concepts in the business ontology.');
    expect(usedText({ modelTotal: 0, usedInModel: 0, untracked: 2 }, ELEMENT_WORDS.field, true)).toMatch(/^2 fields are not counted: /);
  });
});

describe('why an answer has no complete pattern', () => {
  it('gives each reason in words, and says when the rows overlap', async () => {
    renderPage();
    const block = await region('Why an answer has no complete pattern');
    expect(block).toHaveTextContent('110 of 378 questions that got an answer');
    expect(rows('Why an answer has no complete pattern').slice(1)).toEqual([['The calculation is not a metric of the semantic model', '100'], ['It calculates more than the metrics of the semantic model', '21']]);
    expect(block).toHaveTextContent('An answer can have several reasons, so the rows add up to more than 110.');
  });

  it('says so when every answer has one', async () => {
    vi.mocked(getUsageSummary).mockResolvedValue(summary({ gaps: [], patterns: { complete: 4, partial: 0, none: 0, distinct: 2 } }));
    renderPage();
    expect(await screen.findByText('Every answer of this period has a complete pattern.')).toBeInTheDocument();
  });
});

it('downloads the period and says when the file is cut', async () => {
  vi.mocked(exportUsage).mockResolvedValue({ blob: new Blob(['x']), filename: 'question-usage-ventas.jsonl', truncated: true, count: null, total: null });
  const user = renderPage();
  await user.click(await screen.findByRole('button', { name: 'Download JSON lines' }));
  await waitFor(() => expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), 'question-usage-ventas.jsonl'));
  expect(exportUsage).toHaveBeenCalledWith('o1', { from: expect.any(String), to: undefined, timeZone: 'UTC' }, 'jsonl');
  expect(await screen.findByText(/50,000/)).toBeInTheDocument();
});

it('gives every code its sentence, and an unknown one its own words', () => {
  expect(patternStatusText('partial')).toBe('Only part of what this answer computed is described.');
  expect(gapText('grain_untyped')).toBe('The time step (day, month, year) could not be read');
  expect(gapText('repeated_dataset')).toBe('It reads the same dataset more than once');
  expect(gapText('brand_new_code')).toBe('Brand new code');
  expect(roleText('group_by')).toBe('Used to group results');
  expect(suggestionReasonText('asked_often')).toBe('Asked often');
});

describe('times in the profile zone', () => {
  useFixedZone();

  it('shows when questions were last asked and elements last used', async () => {
    vi.mocked(listUsagePatterns).mockResolvedValue(patterns([group({ lastAskedAt: EVENING_BEFORE })]));
    vi.mocked(listUsageElements).mockResolvedValue(elements([{ ...USED[0], lastUsedAt: '2026-12-18T02:00:00Z' }]));
    renderPage();
    expect(await screen.findByText('Dec 19, 20:00')).toBeInTheDocument();
    expect(await screen.findByText('Dec 17, 20:00')).toBeInTheDocument();
  });
});
