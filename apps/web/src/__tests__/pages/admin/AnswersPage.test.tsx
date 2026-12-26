// Administration → Answers (ANS.5, #976).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import AnswersPage from '../../../pages/admin/AnswersPage';
import { filtersFromParams, periodFromParams } from '../../../components/answers/useAnswersAddress';
import type { AnswersListResponse, AnswerSummary } from '../../../types/answers';

vi.mock('../../../services/diagnostics', () => ({ DIAGNOSTICS_EXPORT_MAX: 500, exportOntologyDiagnostics: vi.fn() }));
vi.mock('../../../services/answers', () => ({
  ANSWERS_EXPORT_MAX: 10_000,
  getOntologyAnswers: vi.fn(),
  getAnswersSummary: vi.fn(),
  exportOntologyAnswers: vi.fn(),
}));
vi.mock('../../../services/api', () => ({ getOntologies: vi.fn(), getUsers: vi.fn(), getDataAgentFeatures: vi.fn() }));
// The Settings tab has its own tests.
vi.mock('../../../components/answers/AnswersSettingsTab', () => ({
  AnswersSettingsTab: ({ onSwitchesChanged }: { onSwitchesChanged: () => void }) => (
    <>
      <p>the settings</p>
      <button onClick={onSwitchesChanged}>saved</button>
    </>
  ),
}));
vi.mock('../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));

import { exportOntologyDiagnostics } from '../../../services/diagnostics';
import { exportOntologyAnswers, getAnswersSummary, getOntologyAnswers } from '../../../services/answers';
import { getDataAgentFeatures, getOntologies, getUsers } from '../../../services/api';
import { saveBlob } from '../../../utils/saveBlob';
import { EVENING_BEFORE, useFixedZone } from '../../utils/zone';

const viewer: MockUser = { ...mockAdminUser, permissions: ['data_agent:diagnostics'] };
const MARIA = 'a1b2c3d4-0000-0000-0000-000000000001';
const JAVIER = 'ffee0011-0000-0000-0000-000000000002';

const row = (over: Partial<AnswerSummary> = {}): AnswerSummary => ({
  messageId: 'm1',
  chatId: 'c1',
  userId: MARIA,
  userName: 'María López',
  createdAt: '2026-12-20T15:00:00Z',
  question: '¿Cuál fue la venta por tienda?',
  followUp: false,
  mode: 'standard',
  outcome: 'answer',
  status: 'complete',
  tier: 'simple',
  durationMs: 6200,
  llmCalls: 3,
  tokens: { prompt: 12000, completion: 2200, total: 14200 },
  provider: 'openai',
  model: 'gpt-5.5',
  models: ['gpt-5.5'],
  rating: null,
  reason: null,
  reviewRequested: false,
  reviewOpen: false,
  verified: null,
  verifiedQueryId: null,
  signals: ['repair_used'],
  ...over,
});

const list = (items: AnswerSummary[] = [row()], total = items.length, over: Partial<AnswersListResponse> = {}): AnswersListResponse => ({
  items, total, page: 1, pageSize: 25, totalPages: Math.ceil(total / 25), ...over,
});
const file = (over = {}) => ({ blob: new Blob(['x']), filename: 'answers.xlsx', truncated: false, count: null, total: null, ...over });

let location = '';
function Where() {
  location = useLocation().search;
  return null;
}
const query = () => Object.fromEntries(new URLSearchParams(location));

let restore: (() => void) | null = null;
function renderPage(search = '?ontology=o1&period=all', { user = viewer, width = 1600 }: { user?: MockUser; width?: number } = {}) {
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

const lastQuery = () => vi.mocked(getOntologyAnswers).mock.lastCall![1]!;
const button = (name: string | RegExp) => screen.getByRole('button', { name });
/** The cells of the only row, by column. */
async function cells(answer: AnswerSummary) {
  vi.mocked(getOntologyAnswers).mockResolvedValue(list([answer]));
  renderPage();
  const table = await screen.findByRole('table', { name: 'Answers' });
  const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent);
  const found = within(within(table).getAllByRole('row')[1]).getAllByRole('cell');
  return (name: string) => found[headers.indexOf(name)];
}
async function choose(user: ReturnType<typeof userEvent.setup>, filter: string, option: string) {
  await user.click(button(filter));
  await user.click(await screen.findByRole('menuitem', { name: option }));
}

const features = (diagnostics?: { enabled: boolean }) => ({ webSearch: { enabled: false }, suggestions: { enabled: true }, ...(diagnostics && { diagnostics }) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDataAgentFeatures).mockResolvedValue(features({ enabled: true }));
  vi.mocked(getOntologies).mockResolvedValue({ items: [{ id: 'o1', name: 'Ventas' }, { id: 'o2', name: 'Vieja', status: 'deleting' }] } as Awaited<ReturnType<typeof getOntologies>>);
  vi.mocked(getUsers).mockResolvedValue({ items: [{ id: JAVIER, displayName: null, providerDisplayName: 'Javier Castillo', email: 'javier@example.com' }] } as unknown as Awaited<ReturnType<typeof getUsers>>);
  vi.mocked(getOntologyAnswers).mockResolvedValue(list());
  vi.mocked(getAnswersSummary).mockResolvedValue({ answers: 412, rated: 96, helpful: 75, notRight: 21, openReviews: 5, cannotAnswer: 12, toVerify: 34 });
  vi.mocked(exportOntologyAnswers).mockResolvedValue(file());
  vi.mocked(exportOntologyDiagnostics).mockResolvedValue(file({ filename: 'export.jsonl' }));
});
afterEach(() => {
  restore?.();
  restore = null;
});

describe('the page', () => {
  it('asks for an ontology first, and puts the chosen one in the address', async () => {
    const user = renderPage('');
    expect(screen.getByRole('heading', { level: 1, name: 'Answers' })).toBeInTheDocument();
    expect(await screen.findByText('Choose an ontology')).toBeInTheDocument();
    expect(getOntologyAnswers).not.toHaveBeenCalled();
    const picker = screen.getByRole('combobox', { name: /^Ontology/ });
    await waitFor(() => expect(picker).not.toHaveAttribute('aria-disabled', 'true'));
    await user.click(picker);
    expect(screen.queryByRole('option', { name: 'Vieja' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Ventas' }));
    expect(query()).toEqual({ ontology: 'o1' });
    await screen.findByRole('table');
  });

  it('draws the tabs, and falls back to Answers for one it does not know', async () => {
    renderPage('?ontology=o1&tab=unknown');
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Answers', 'Insights']);
    expect(screen.getByRole('tabpanel', { name: 'Answers' })).toBeInTheDocument();
    await screen.findByRole('table');
  });

  it('shows Questions once question usage was switched on in Settings', async () => {
    const user = renderPage('?ontology=o1&tab=settings', { user: { ...viewer, permissions: ['data_agent:diagnostics', 'system_settings:read'] } });
    expect(screen.queryByRole('tab', { name: 'Questions' })).not.toBeInTheDocument();
    vi.mocked(getDataAgentFeatures).mockResolvedValue({ ...features({ enabled: true }), usage: { enabled: true } });
    await user.click(screen.getByRole('button', { name: 'saved' }));
    expect(await screen.findByRole('tab', { name: 'Questions' })).toBeInTheDocument();
    expect(screen.getByText('the settings')).toBeInTheDocument();
  });

  it('adds Settings for someone who may read the system settings', async () => {
    const user = renderPage('?ontology=o1', { user: { ...viewer, permissions: ['data_agent:diagnostics', 'system_settings:read'] } });
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Answers', 'Insights', 'Settings']);
    await user.click(screen.getByRole('tab', { name: 'Settings' }));
    expect(query()).toEqual({ ontology: 'o1', tab: 'settings' });
    expect(screen.getByText('the settings')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /^Ontology/ })).not.toBeInTheDocument();
  });

  it('falls back to Answers for a link to Settings without that permission', async () => {
    renderPage('?ontology=o1&tab=settings');
    expect(screen.queryByText('the settings')).not.toBeInTheDocument();
    await screen.findByRole('table');
  });

  it('shows no cost', async () => {
    vi.mocked(getOntologyAnswers).mockResolvedValue(list([{ ...row({ mode: 'deep_research' }), costUsd: 0.42 } as AnswerSummary]));
    renderPage();
    await screen.findByRole('table');
    await screen.findByText('412');
    expect(document.body.textContent).not.toMatch(/cost|\$|usd|0\.42/i);
  });
});

describe('while Answers is off', () => {
  const administrator: MockUser = { ...viewer, permissions: ['data_agent:diagnostics', 'system_settings:read'] };

  it('says so, asks for nothing and links to Settings, which still opens', async () => {
    vi.mocked(getDataAgentFeatures).mockResolvedValue(features({ enabled: false }));
    const user = renderPage('?ontology=o1', { user: administrator });
    await screen.findByText('Answers is off');
    expect(getOntologyAnswers).not.toHaveBeenCalled();
    expect(getAnswersSummary).not.toHaveBeenCalled();
    expect(screen.queryByRole('combobox', { name: /^Ontology/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Open Settings' }));
    expect(screen.getByText('the settings')).toBeInTheDocument();
    // Turned on there, the list shows on the way back.
    vi.mocked(getDataAgentFeatures).mockResolvedValue(features({ enabled: true }));
    await user.click(screen.getByRole('tab', { name: 'Answers' }));
    expect(await screen.findByText('Choose an ontology')).toBeInTheDocument();
  });

  it('has no link for someone who cannot open Settings', async () => {
    vi.mocked(getDataAgentFeatures).mockResolvedValue(features({ enabled: false }));
    renderPage();
    await screen.findByText('Answers is off');
    expect(screen.queryByRole('link', { name: 'Open Settings' })).not.toBeInTheDocument();
  });

  it.each([
    ['an API that does not say', () => Promise.resolve(features())],
    ['a failure to read it', () => Promise.reject(new Error('offline'))],
  ])('reads %s as on', async (_name, answer) => {
    vi.mocked(getDataAgentFeatures).mockImplementation(answer);
    renderPage();
    await screen.findByRole('table');
  });

  it('does not take the 404 of an unknown ontology for the switch', async () => {
    vi.mocked(getOntologyAnswers).mockRejectedValue(new Error('Ontology not found'));
    renderPage();
    expect(await screen.findByText('Ontology not found')).toBeInTheDocument();
    expect(screen.queryByText('Answers is off')).not.toBeInTheDocument();
  });
});

describe('the figures', () => {
  it('shows the four tiles', async () => {
    renderPage('?ontology=o1');
    await screen.findByText('412');
    const tile = (name: string) => screen.getByRole('group', { name });
    expect(tile('Answers')).toHaveTextContent('412in the last 30 days');
    expect(tile('Helpful')).toHaveTextContent('78%75 of 96 rated answers');
    expect(tile('Not right')).toHaveTextContent('215 with a review open');
    expect(tile('To verify')).toHaveTextContent('34helpful, not verified yet, can be saved');
  });

  it('shows no percent when nothing was rated', async () => {
    vi.mocked(getAnswersSummary).mockResolvedValue({ answers: 3, rated: 0, helpful: 0, notRight: 0, openReviews: 0, cannotAnswer: 0, toVerify: 0 });
    renderPage();
    await screen.findByText('No answer rated yet');
    expect(screen.getByRole('group', { name: 'Helpful' })).toHaveTextContent('—');
  });

  it('To verify sets outcome, rating, verified and savable, clears the other filters, and a second press removes them', async () => {
    const user = renderPage('?ontology=o1&period=all&outcome=error&page=2');
    await screen.findByText('34');
    const shortcut = within(screen.getByRole('group', { name: 'To verify' })).getByRole('button');
    await user.click(shortcut);
    expect(query()).toEqual({ ontology: 'o1', period: 'all', outcome: 'answer', rating: 'up', verified: 'no', savable: 'yes' });
    expect(shortcut).toHaveAttribute('aria-pressed', 'true');
    expect(shortcut).toHaveTextContent('shown below');
    await waitFor(() => expect(lastQuery()).toMatchObject({ outcome: 'answer', rating: 'up', verified: 'no', savable: 'yes', page: 1 }));
    // The fourth filter has no menu, but it is shown while it is set.
    expect(button('Can be saved: Yes, remove filter')).toBeInTheDocument();
    // The figures are of the period, not of the filters.
    expect(getAnswersSummary).toHaveBeenCalledTimes(1);
    await user.click(shortcut);
    expect(query()).toEqual({ ontology: 'o1', period: 'all' });
  });

  it('To verify is not pressed for a list that also holds other outcomes', async () => {
    renderPage('?ontology=o1&period=all&rating=up&verified=no');
    await screen.findByText('34');
    expect(within(screen.getByRole('group', { name: 'To verify' })).getByRole('button')).toHaveAttribute('aria-pressed', 'false');
  });

  it('To verify is not pressed for an older link without savable, and a press sets the four filters', async () => {
    const user = renderPage('?ontology=o1&period=all&outcome=answer&rating=up&verified=no');
    await screen.findByText('34');
    const shortcut = within(screen.getByRole('group', { name: 'To verify' })).getByRole('button');
    expect(shortcut).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(lastQuery()).toMatchObject({ outcome: 'answer', rating: 'up', verified: 'no' }));
    expect(lastQuery().savable).toBeUndefined();
    await user.click(shortcut);
    expect(query()).toEqual({ ontology: 'o1', period: 'all', outcome: 'answer', rating: 'up', verified: 'no', savable: 'yes' });
    expect(shortcut).toHaveAttribute('aria-pressed', 'true');
  });

  it('To verify is not pressed once a fifth filter is added', async () => {
    renderPage('?ontology=o1&period=all&outcome=answer&rating=up&verified=no&savable=yes&mode=standard');
    await screen.findByText('34');
    expect(within(screen.getByRole('group', { name: 'To verify' })).getByRole('button')).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps the list when only the figures fail', async () => {
    vi.mocked(getAnswersSummary).mockRejectedValue(new Error('No figures'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('No figures');
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });
});

describe('the columns', () => {
  it('shows the question with who asked and when, and Follow-up', async () => {
    const cell = await cells(row({ followUp: true }));
    expect(cell('Question')).toHaveTextContent('¿Cuál fue la venta por tienda?');
    expect(cell('Question')).toHaveTextContent(/María López · .*Dec/);
    expect(within(cell('Question')).getByText('Follow-up')).toBeInTheDocument();
  });

  it('says when no question was recorded', async () => {
    const cell = await cells(row({ question: null }));
    expect(cell('Question')).toHaveTextContent('No question recorded');
  });

  it('shows outcome, tokens and duration, and no signals', async () => {
    const cell = await cells(row());
    expect(cell('Outcome')).toHaveTextContent('Answered');
    expect(cell('Tokens')).toHaveTextContent('14,200');
    expect(cell('Duration')).toHaveTextContent('6.2 s');
    expect(screen.queryByRole('columnheader', { name: 'Signals' })).not.toBeInTheDocument();
  });

  it('shows Not recorded for a missing model, tokens or duration, never 0', async () => {
    const cell = await cells(row({ model: null, models: [], provider: null, tokens: null, durationMs: null }));
    for (const name of ['Model', 'Tokens', 'Duration']) expect(cell(name)).toHaveTextContent(/^Not recorded$/);
  });

  it('shows +N with the other models', async () => {
    const cell = await cells(row({ models: ['claude-sonnet-5-6', 'gpt-5.5', 'gpt-5.5-mini'] }));
    expect(cell('Model')).toHaveTextContent('gpt-5.5+2');
    await userEvent.hover(within(cell('Model')).getByText('+2'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('claude-sonnet-5-6, gpt-5.5, gpt-5.5-mini');
  });

  it('shows the reason and the review under a Not right', async () => {
    const cell = await cells(row({ rating: 'down', reason: 'wrong_number', reviewRequested: true }));
    expect(cell('Rating')).toHaveTextContent('Not rightWrong number · review asked');
  });

  it('shows Helpful alone', async () => {
    const cell = await cells(row({ rating: 'up' }));
    expect(cell('Rating')).toHaveTextContent(/^Helpful$/);
  });
  it('shows a dash for no rating', async () => {
    const cell = await cells(row());
    expect(within(cell('Rating')).getByLabelText('Not rated')).toHaveTextContent('—');
  });

  it.each([
    [{ verified: 'saved' as const }, 'Verified'],
    [{ verified: 'matched' as const }, 'Verified'],
    [{ verified: null }, 'Not yet'],
    [{ outcome: 'cannot_answer' as const }, '—'],
  ])('Verified of %o is %s', async (over, text) => {
    const cell = await cells(row(over));
    expect(cell('Verified').textContent).toBe(text);
  });

  it('links Open to the answer page, and says that opening is recorded', async () => {
    const cell = await cells(row());
    expect(within(cell('Open')).getByRole('link')).toHaveAttribute('href', '/admin/settings/answers/o1/m1');
    expect(screen.getByText('Opening an answer is recorded in the audit log.')).toBeInTheDocument();
  });

  it('names a person from the users list, else by the start of the id', async () => {
    vi.mocked(getOntologyAnswers).mockResolvedValue(list([row({ userId: JAVIER, userName: null }), row({ messageId: 'm2', userName: null })]));
    renderPage(undefined, { user: { ...viewer, permissions: ['data_agent:diagnostics', 'users:read'] } });
    expect(await screen.findByText(/^Javier Castillo ·/)).toBeInTheDocument();
    expect(screen.getByText(/^User a1b2c3d4 ·/)).toBeInTheDocument();
  });
});

describe('filters', () => {
  it('reads every filter of the address and ignores unknown values', () => {
    const read = (q: string) => filtersFromParams(new URLSearchParams(q));
    expect(read('outcome=error&mode=deep_research&rating=down&verified=yes&savable=yes&signal=slow_call&userId=u1&model=gpt-5.5')).toEqual({
      outcome: 'error', mode: 'deep_research', rating: 'down', verified: 'yes', savable: 'yes', signal: 'slow_call', userId: 'u1', model: 'gpt-5.5',
    });
    expect(read('savable=no').savable).toBe('no');
    expect(Object.values(read('outcome=x&mode=y&rating=z&verified=maybe&savable=maybe')).every((v) => v === undefined)).toBe(true);
  });

  it('reads the period: 30 days by default, an older link with days as chosen days', () => {
    const read = (q: string) => periodFromParams(new URLSearchParams(q), 'America/Mexico_City', new Date('2026-12-25T12:00:00Z'));
    expect(read('')).toMatchObject({ key: '30', from: '2026-11-26' });
    expect(read('period=7')).toMatchObject({ key: '7', from: '2026-12-19' });
    expect(read('period=all').from).toBeUndefined();
    expect(read('from=2026-12-01&to=2026-12-03')).toMatchObject({ key: 'custom', from: '2026-12-01', to: '2026-12-03', error: null });
    expect(read('from=2026-12-04&to=2026-12-03').error).toBe('On or after the first day');
  });

  it('puts a choice in the address, back on page 1, and a click on it removes it', async () => {
    const user = renderPage('?ontology=o1&period=all&page=2');
    await screen.findByRole('table');
    await choose(user, 'Verified', 'Not yet');
    expect(query()).toEqual({ ontology: 'o1', period: 'all', verified: 'no' });
    await waitFor(() => expect(lastQuery()).toMatchObject({ verified: 'no', page: 1 }));
    await user.click(button('Verified: Not yet, remove filter'));
    expect(query()).toEqual({ ontology: 'o1', period: 'all' });
  });

  it('offers no way to choose savable', async () => {
    renderPage('?ontology=o1&period=all');
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: /^Can be saved/ })).not.toBeInTheDocument();
  });

  it('shows savable while the address holds it, and a click on it removes it alone', async () => {
    const user = renderPage('?ontology=o1&period=all&outcome=answer&rating=up&verified=no&savable=yes');
    await screen.findByRole('table');
    await user.click(button('Can be saved: Yes, remove filter'));
    expect(query()).toEqual({ ontology: 'o1', period: 'all', outcome: 'answer', rating: 'up', verified: 'no' });
    await waitFor(() => expect(lastQuery().savable).toBeUndefined());
    expect(screen.queryByRole('button', { name: /^Can be saved/ })).not.toBeInTheDocument();
  });

  it('Clear filters removes savable with the others', async () => {
    const user = renderPage('?ontology=o1&period=all&outcome=answer&rating=up&verified=no&savable=yes');
    await screen.findByRole('table');
    await user.click(button('Clear filters'));
    expect(query()).toEqual({ ontology: 'o1', period: 'all' });
  });

  it('shows savable on a phone without opening Filters', async () => {
    renderPage('?ontology=o1&period=all&savable=yes', { width: 390 });
    expect(await screen.findByRole('button', { name: 'Can be saved: Yes, remove filter' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Outcome' })).not.toBeInTheDocument();
  });

  it('counts savable alone as a filter: an empty list offers to clear it', async () => {
    vi.mocked(getOntologyAnswers).mockResolvedValue(list([]));
    const user = renderPage('?ontology=o1&period=all&savable=no');
    expect(await screen.findByText('No answers match')).toBeInTheDocument();
    expect(lastQuery()).toMatchObject({ savable: 'no' });
    expect(button('Can be saved: No, remove filter')).toBeInTheDocument();
    await user.click(button('Clear filters'));
    expect(query()).toEqual({ ontology: 'o1', period: 'all' });
  });

  it('offers the people of the list, and any model name', async () => {
    const user = renderPage();
    await screen.findByRole('table');
    await choose(user, 'Asked by', 'María López');
    expect(query().userId).toBe(MARIA);
    await user.click(button('Model'));
    await user.type(await screen.findByRole('combobox', { name: 'Model' }), 'claude-opus-5-6{Enter}');
    expect(query().model).toBe('claude-opus-5-6');
  });

  it('offers no pending invitation under Asked by', async () => {
    vi.mocked(getUsers).mockResolvedValue({
      items: [
        { id: JAVIER, displayName: null, providerDisplayName: 'Javier Castillo', email: 'javier@example.com', status: 'active' },
        { id: 'invite:al1', displayName: null, providerDisplayName: null, email: 'lucia@example.com', status: 'invited' },
      ],
    } as unknown as Awaited<ReturnType<typeof getUsers>>);
    const user = renderPage(undefined, { user: { ...viewer, permissions: ['data_agent:diagnostics', 'users:read'] } });
    await screen.findByRole('table');
    await user.click(button('Asked by'));
    expect(await screen.findByRole('menuitem', { name: 'Javier Castillo' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'lucia@example.com' })).not.toBeInTheDocument();
  });

  it('asks for nothing while the days are the wrong way round', async () => {
    renderPage('?ontology=o1&from=2026-12-04&to=2026-12-03');
    expect(screen.getByText('On or after the first day')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Download' })).toBeDisabled();
    expect(getOntologyAnswers).not.toHaveBeenCalled();
    expect(getAnswersSummary).not.toHaveBeenCalled();
  });

  it('tells an empty period from filters that match nothing', async () => {
    vi.mocked(getOntologyAnswers).mockResolvedValue(list([]));
    const user = renderPage('?ontology=o1&rating=down');
    expect(await screen.findByText('No answers match')).toBeInTheDocument();
    await user.click(button('Clear filters'));
    expect(await screen.findByText('No answers in this period')).toBeInTheDocument();
    await user.click(button('Show all time'));
    expect(await screen.findByText('No answers yet')).toBeInTheDocument();
  });

  it('shows where the history starts only when the API says so', async () => {
    vi.mocked(getOntologyAnswers).mockResolvedValue(list([row()], 1, { historyFrom: '2026-09-26T12:00:00Z' }));
    renderPage();
    expect(await screen.findByText(/^History starts on/)).toHaveTextContent('History starts on Sep 26, 2026');
  });
  it('shows no history line without historyFrom', async () => {
    renderPage();
    await screen.findByRole('table');
    expect(screen.queryByText(/History starts/)).not.toBeInTheDocument();
  });

  it('goes back to the first page from a page past the end', async () => {
    vi.mocked(getOntologyAnswers).mockResolvedValueOnce(list([], 3));
    renderPage('?ontology=o1&period=all&page=9');
    await screen.findByRole('table');
    expect(query().page).toBeUndefined();
  });

  it('shows a failed load with Retry', async () => {
    vi.mocked(getOntologyAnswers).mockRejectedValueOnce(new Error('Not now'));
    const user = renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Not now');
    await user.click(button('Retry'));
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });
});

describe('on a phone', () => {
  it('shows cards, and the filters behind a button', async () => {
    vi.mocked(getOntologyAnswers).mockResolvedValue(list([row({ rating: 'up' }), row({ messageId: 'm2', model: null, models: [], tokens: null, durationMs: null, outcome: 'cannot_answer' })]));
    const user = renderPage('?ontology=o1&period=all&rating=up', { width: 390 });
    const [first, second] = within(await screen.findByRole('list', { name: 'Answers' })).getAllByRole('listitem');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    for (const text of ['Answered', 'Helpful', 'Not verified yet']) expect(within(first).getByText(text)).toBeInTheDocument();
    expect(first).toHaveTextContent('gpt-5.5 · 14,200 tokens · 6.2 s');
    expect(second).toHaveTextContent('Model not recorded · tokens not recorded · duration not recorded');
    expect(button('Rating: Helpful, remove filter')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Outcome' })).not.toBeInTheDocument();
    await user.click(button('Filters'));
    expect(button('Outcome')).toBeInTheDocument();
  });
});

describe('the Download menu', () => {
  it('says how many answers the file holds and sends the filters', async () => {
    vi.mocked(getOntologyAnswers).mockResolvedValue(list([row()], 34));
    const user = renderPage('?ontology=o1&period=all&rating=up&verified=no&savable=yes');
    await screen.findByRole('table');
    await user.click(button('Download'));
    await user.click(screen.getByRole('menuitem', { name: /^Excel \(\.xlsx\).*34 answers.*one row each/ }));
    expect(exportOntologyAnswers).toHaveBeenCalledWith('o1', expect.objectContaining({ rating: 'up', verified: 'no', savable: 'yes' }), 'xlsx');
    await waitFor(() => expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), 'answers.xlsx'));
    expect(await screen.findByText('Answers downloaded')).toBeInTheDocument();
    expect(screen.queryByText(/^Exported the newest/)).not.toBeInTheDocument();
  });

  it('names the limits, and shows the truncation notice from the headers', async () => {
    vi.mocked(getOntologyAnswers).mockResolvedValue(list([row()], 12480));
    vi.mocked(exportOntologyAnswers).mockResolvedValue(file({ truncated: true, count: 10000, total: 12480 }));
    const user = renderPage();
    await screen.findByRole('table');
    await user.click(button('Download'));
    expect(screen.getByRole('menu')).toHaveTextContent('The newest 10,000 of 12,480 answers, one row each');
    expect(screen.getByRole('menu')).toHaveTextContent('The newest 500 of 12,480 answers, with');
    await user.click(screen.getByRole('menuitem', { name: /^CSV/ }));
    expect(exportOntologyAnswers).toHaveBeenCalledWith('o1', expect.anything(), 'csv');
    expect(await screen.findByText('Exported the newest 10,000 of 12,480 answers.')).toBeInTheDocument();
  });

  it('keeps the diagnostics export with its choice of contents', async () => {
    const user = renderPage('?ontology=o1&period=all&outcome=error&verified=no&savable=no');
    await screen.findByRole('table');
    await user.click(button('Download'));
    expect(screen.getByRole('menu')).toHaveTextContent('The Verified, Can be saved and Model filters do not apply');
    await user.click(screen.getByRole('menuitem', { name: 'Diagnostics (JSONL)' }));
    const [id, sent, format, level] = vi.mocked(exportOntologyDiagnostics).mock.lastCall!;
    expect([id, format, level]).toEqual(['o1', 'jsonl', 'shareable']);
    expect(sent).toMatchObject({ outcome: 'error' });
    expect(sent).not.toHaveProperty('verified');
    expect(sent).not.toHaveProperty('savable');
    await screen.findByText('Diagnostics downloaded');
    await user.click(button('Download'));
    await user.click(screen.getByRole('menuitemradio', { name: /^Full/ }));
    expect(screen.getByText(/can hold data values/)).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Diagnostics (Markdown)' }));
    expect(vi.mocked(exportOntologyDiagnostics).mock.lastCall!.slice(2)).toEqual(['md', 'full']);
  });

  it.each([['no first day', 'period=all'], ['an earlier first day', 'from=2026-01-05']])('starts the diagnostics files where the history starts, with %s', async (_name, period) => {
    const historyFrom = '2026-09-26T12:00:00.000Z';
    vi.mocked(getOntologyAnswers).mockResolvedValue(list([row()], 34, { historyFrom }));
    const user = renderPage(`?ontology=o1&${period}`);
    await screen.findByRole('table');
    await user.click(button('Download'));
    expect(screen.getByRole('menuitem', { name: /^Excel/ })).toHaveTextContent('The 34 answers listed');
    expect(screen.getByRole('menu')).toHaveTextContent(/The answers since .*2026, when the history starts, at most 500, with the technical record of each\./);
    expect(screen.getByRole('menu')).not.toHaveTextContent('34 answers listed, with');
    await user.click(screen.getByRole('menuitem', { name: 'Diagnostics (JSONL)' }));
    expect(vi.mocked(exportOntologyDiagnostics).mock.lastCall![1].from).toBe(historyFrom);
    // The API applies the history to the spreadsheets, and keeps the marked ones.
    await user.click(await screen.findByRole('button', { name: 'Download' }));
    await user.click(screen.getByRole('menuitem', { name: /^CSV/ }));
    expect(vi.mocked(exportOntologyAnswers).mock.lastCall![1].from).not.toBe(historyFrom);
  });

  it('sends the first day of a period inside the history', async () => {
    const user = renderPage('?ontology=o1&from=2026-12-05');
    await screen.findByRole('table');
    await user.click(button('Download'));
    await user.click(screen.getByRole('menuitem', { name: 'Diagnostics (Markdown)' }));
    expect(vi.mocked(exportOntologyDiagnostics).mock.lastCall![1].from).toBe('2026-12-05');
  });

  it('does not offer the diagnostics files while the start of the history is not known', async () => {
    vi.mocked(getOntologyAnswers).mockReturnValue(new Promise(() => undefined));
    const user = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Download' }));
    expect(screen.getByRole('menuitem', { name: 'Diagnostics (JSONL)' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: /^CSV/ })).not.toHaveAttribute('aria-disabled');
  });

  it('shows the rate-limit message of a 429', async () => {
    vi.mocked(exportOntologyAnswers).mockRejectedValue(new Error('Too many downloads. Try again in 30 seconds.'));
    const user = renderPage();
    await screen.findByRole('table');
    await user.click(button('Download'));
    await user.click(screen.getByRole('menuitem', { name: /^CSV/ }));
    expect(await screen.findByText('Too many downloads. Try again in 30 seconds.')).toBeInTheDocument();
  });
});

describe('times in the profile zone', () => {
  useFixedZone();

  it('shows when an answer was asked, and names the zone', async () => {
    const cell = await cells(row({ createdAt: EVENING_BEFORE }));
    expect(cell('Question')).toHaveTextContent('María López · Dec 19, 20:00');
    expect(screen.getByRole('link', { name: 'Change time zone' })).toBeInTheDocument();
  });
});
