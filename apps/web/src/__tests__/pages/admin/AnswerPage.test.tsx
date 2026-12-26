// One answer, opened (ANS.6, #977): in Administration and from the Review tab.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import AnswerPage from '../../../pages/admin/AnswerPage';
import OntologyAnswerPage from '../../../pages/OntologyAnswerPage';
import { ApiError } from '../../../services/http';
import type { AnswerReview, DataChatMessage } from '../../../types';
import type { AnswerDetail } from '../../../types/answers';

// The library cannot be loaded in jsdom
vi.mock('@mui/x-charts', () => ({ BarChart: () => null, LineChart: () => null, PieChart: () => null, ScatterChart: () => null }));
vi.mock('../../../services/answers', () => ({ getOntologyAnswer: vi.fn() }));
vi.mock('../../../services/diagnostics', () => ({ DIAGNOSTICS_PERMISSION: 'data_agent:diagnostics', downloadOntologyMessageDiagnostics: vi.fn() }));
vi.mock('../../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api')>()),
  getOntology: vi.fn(),
  getUsers: vi.fn(),
  getAnswerReview: vi.fn(),
  putAnswerReview: vi.fn(),
  createVerifiedQuery: vi.fn(),
}));
vi.mock('../../../components/ontologies/AnswerReviewDialog', () => ({
  AnswerReviewDialog: ({ item, onSaved }: { item: { messageId: string; sql: string | null }; onSaved: (r: unknown) => void }) => (
    <div role="dialog" aria-label="Record the correct answer">
      <span>{`${item.messageId}: ${item.sql}`}</span>
      <button onClick={() => onSaved({})}>Save the review</button>
    </div>
  ),
}));
vi.mock('../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));

import { getOntologyAnswer } from '../../../services/answers';
import { createVerifiedQuery, getAnswerReview, getOntology } from '../../../services/api';
import { downloadOntologyMessageDiagnostics } from '../../../services/diagnostics';

const SQL = "SELECT s.store_name, SUM(o.gross_amount) FROM sales.orders o WHERE o.order_date >= DATE '2026-11-01' GROUP BY 1";
const QUESTION = 'What was gross revenue by store last month?';
const PERIOD = 'The question says a relative period and the query has fixed dates.';
const FOLLOW_UP = 'This is a follow-up. Rewrite the question so it stands alone.';

const admin: MockUser = { ...mockAdminUser, id: 'me', permissions: ['data_agent:diagnostics', 'ontologies:read', 'ontologies:write'] };
const contributor: MockUser = { ...mockAdminUser, id: 'me', roles: [{ name: 'contributor' }], permissions: ['ontologies:read', 'ontologies:write', 'data_agent:read', 'data_agent:write'] };

type Over = Partial<Omit<AnswerDetail, 'summary' | 'message'>> & { summary?: Partial<AnswerDetail['summary']>; message?: Partial<DataChatMessage> };
const detail = ({ summary, message, ...over }: Over = {}): AnswerDetail => ({
  fullAccess: true,
  summary: {
    messageId: 'm1', chatId: 'c1', userId: 'u-maria', userName: 'María López', createdAt: '2026-12-24T15:16:00Z', question: QUESTION, followUp: false,
    mode: 'standard', outcome: 'answer', status: 'complete', tier: 'simple', durationMs: 6200, llmCalls: 4, tokens: { prompt: 12900, completion: 1300, total: 14200 },
    provider: 'openai', model: 'gpt-5.5', models: ['gpt-5.5'], rating: 'up', reason: null, reviewRequested: false, reviewOpen: false, verified: null, verifiedQueryId: null, signals: [], ...summary,
  },
  question: QUESTION,
  message: {
    id: 'm1', chatId: 'c1', role: 'assistant', content: 'Centro had the most.', status: 'complete', createdAt: '2026-12-24T15:16:00Z',
    metadata: { followUps: [{ kind: 'drill', text: 'And by city?' }], turnSummary: { sql: ['SELECT shown'] } } as unknown as DataChatMessage['metadata'], ...message,
  },
  feedback: [{ userId: 'u-maria', userName: 'María López', rating: 'up', reason: null, comment: null, reviewRequested: false, reviewStatus: 'none', createdAt: '2026-12-24T15:18:00Z' }],
  review: null,
  conversation: [
    { messageId: 'm1', question: QUESTION, outcome: 'answer', rating: 'up', current: true },
    { messageId: 'm2', question: 'Show the same for October', outcome: 'answer', rating: null, current: false },
  ],
  verifiedQuery: null,
  canSaveVerified: { allowed: true, reason: null, sql: SQL },
  ...over,
});
const saved = { id: 'vq1', status: 'active' as const, createdAt: new Date().toISOString(), createdByUserId: 'u-diego', createdByUserName: 'Diego Herrera' };

function Where() {
  const { pathname, search } = useLocation();
  return <div data-testid="where">{pathname + search}</div>;
}
let restore: (() => void) | null = null;
function open(value: AnswerDetail | Error = detail(), { user = admin, route = '/admin/settings/answers/o1/m1', width = 1440 } = {}) {
  if (value instanceof Error) vi.mocked(getOntologyAnswer).mockRejectedValue(value);
  else vi.mocked(getOntologyAnswer).mockResolvedValue(value);
  restore = mockViewportWidth(width);
  render(
    <>
      <Routes>
        <Route path="/admin/settings/answers/:ontologyId/:messageId" element={<AnswerPage />} />
        <Route path="/ontologies/:id/answers/:messageId" element={<OntologyAnswerPage />} />
        <Route path="*" element={null} />
      </Routes>
      <Where />
    </>,
    { wrapperOptions: { route, user } },
  );
  return userEvent.setup();
}
const card = async (name: string | RegExp) => screen.findByRole('region', { name });
const SAVE = { name: 'Save as verified query' };
/** The paragraph whose whole text this is: the time inside it is its own element. */
const wholeText = (text: string) => (_: string, el: Element | null) => el?.tagName === 'P' && el.textContent === text;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getOntology).mockResolvedValue({ id: 'o1', name: 'Retail Sales', semanticModelId: 'sm1' } as Awaited<ReturnType<typeof getOntology>>);
});
afterEach(() => {
  restore?.();
  restore = null;
});

describe('the page', () => {
  it('shows the question, who asked, the answer, the query, the feedback and the run', async () => {
    open();
    expect(await screen.findByRole('heading', { level: 1, name: QUESTION })).toBeInTheDocument();
    expect(screen.getByText('Asked by María López')).toBeInTheDocument();
    expect(await screen.findByText('Ontology: Retail Sales')).toBeInTheDocument();
    expect(within(await card('Answer')).getByText('Centro had the most.')).toBeInTheDocument();
    expect(within(await card('Query')).getByRole('region', { name: 'query' })).toHaveTextContent('s.store_name');
    expect(within(await card('Query')).getByRole('button', { name: 'Copy query' })).toBeInTheDocument();
    expect(await card('Feedback')).toHaveTextContent(/Helpful.*María López/);
    const run = await card('Run');
    for (const text of ['gpt-5.5', '6.2 s', '14,200', '12,900 in · 1,300 out', '4', 'Standard']) expect(run).toHaveTextContent(text);
    expect(document.body.textContent).not.toMatch(/\$|cost/i);
    expect(screen.getByText('Opening this answer is recorded in the audit log.')).toBeInTheDocument();
  });

  it('says "Not recorded" for what the answer did not store, never 0', async () => {
    open(detail({ summary: { model: null, models: [], durationMs: null, tokens: null, llmCalls: null } }));
    expect(within(await card('Run')).getAllByText('Not recorded')).toHaveLength(4);
  });

  it('names every model of an answer that used several', async () => {
    open(detail({ summary: { models: ['claude-haiku-4-5', 'claude-opus-5-6'], model: 'claude-opus-5-6' } }));
    expect(await card('Run')).toHaveTextContent('Modelsclaude-haiku-4-5, claude-opus-5-6');
  });

  it('shows a "Not right" with its reason and comment, and no feedback', async () => {
    open(detail({ feedback: [{ userId: 'u2', userName: 'Andrés Morales', rating: 'down', reason: 'wrong_number', comment: 'Centro is too high', reviewRequested: true, reviewStatus: 'open', createdAt: '2026-12-24T15:18:00Z' }] }));
    const feedback = await card('Feedback');
    for (const text of ['Not right', 'Andrés Morales', 'Reason: Wrong number', '“Centro is too high”', 'Review asked']) expect(feedback).toHaveTextContent(text);
  });

  it('says when there is no feedback, and that the correct answer needs one', async () => {
    open(detail({ feedback: [] }));
    expect(await card('Feedback')).toHaveTextContent('No feedback yet');
    expect(screen.queryByRole('button', { name: 'Record the correct answer' })).not.toBeInTheDocument();
    expect(await card('More')).toHaveTextContent('once the answer has feedback');
  });

  it('shows the last query of an answer that cannot be saved, and says when none ran', async () => {
    open(detail({ canSaveVerified: { allowed: false, reason: 'verification_failed', sql: null } }));
    expect(await card('Query')).toHaveTextContent('SELECT shown');
  });

  it('shows why an answer failed', async () => {
    open(detail({ summary: { outcome: 'error', status: 'failed' }, message: { status: 'failed', content: '', metadata: { error: 'setup_failed' } }, canSaveVerified: { allowed: false, reason: 'not_finished', sql: null } }));
    expect(await card('Answer')).toHaveTextContent('The answer could not be started.');
    expect(await card('Query')).toHaveTextContent('This answer ran no query.');
  });

  it('shows the message without anything that writes, sends or needs the chat', async () => {
    open();
    const answer = await card('Answer');
    expect(within(answer).queryAllByRole('button')).toEqual([]);
    expect(screen.queryByText('And by city?')).not.toBeInTheDocument();
    expect(screen.queryByText('Investigate further')).not.toBeInTheDocument();
  });

  it('is one column on a phone, with the way back', async () => {
    open(detail(), { width: 390 });
    expect(await screen.findByRole('link', { name: /Answers/ })).toBeInTheDocument();
    // jsdom has no layout: the grid's own rules say it
    const className = (await screen.findByTestId('answer-layout')).className.split(' ').find((c) => c.startsWith('css-'))!;
    const css = [...document.styleSheets].flatMap((s) => [...s.cssRules]).map((r) => r.cssText).filter((r) => r.includes(className)).join('\n');
    expect(css).toMatch(/min-width:\s*0px[^@]*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
    expect(css).toMatch(/min-width:\s*900px[^@]*minmax\(0,\s*2\.4fr\)/);
  });
});

describe('the way back and the conversation', () => {
  it('goes back to the list of the ontology, and links the other answers on the same route', async () => {
    open(detail({ summary: { followUp: true } }));
    expect(await screen.findByRole('link', { name: /Answers/ })).toHaveAttribute('href', '/admin/settings/answers?ontology=o1');
    const conversation = await card('Conversation · 2 questions');
    expect(within(conversation).getAllByRole('link')).toHaveLength(1);
    expect(within(conversation).getByRole('link', { name: /Show the same for October/ })).toHaveAttribute('href', '/admin/settings/answers/o1/m2');
    const current = conversation.querySelector('[aria-current="page"]');
    expect(current).toHaveTextContent(/This answer · rated helpful/);
    expect(current).toHaveTextContent('Follow-up');
  });

  it("restores the list's address, also after moving along the conversation", async () => {
    const route = { pathname: '/admin/settings/answers/o1/m1', state: { listSearch: 'ontology=o1&rating=up&page=3' } } as unknown as string;
    const user = open(detail(), { route });
    const back = () => screen.findByRole('link', { name: /Answers/ });
    expect(await back()).toHaveAttribute('href', '/admin/settings/answers?ontology=o1&rating=up&page=3');
    await user.click(await screen.findByRole('link', { name: /Show the same for October/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('/admin/settings/answers/o1/m2');
    await waitFor(() => expect(getOntologyAnswer).toHaveBeenLastCalledWith('o1', 'm2'));
    expect(await back()).toHaveAttribute('href', '/admin/settings/answers?ontology=o1&rating=up&page=3');
  });

  it('gives a contributor the same page from the Review tab, with no link into Administration', async () => {
    open(detail({ fullAccess: false }), { user: contributor, route: '/ontologies/o1/answers/m1' });
    expect(await screen.findByRole('link', { name: /Review/ })).toHaveAttribute('href', '/ontologies/o1?section=review');
    expect(await screen.findByRole('button', SAVE)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Show the same for October/ })).toHaveAttribute('href', '/ontologies/o1/answers/m2');
    for (const link of screen.getAllByRole('link')) expect(link.getAttribute('href')).not.toMatch(/^\/admin/);
    expect(screen.queryByRole('button', { name: 'Download diagnostics' })).not.toBeInTheDocument();
    expect(await card('Conversation')).toHaveTextContent('Only answers with feedback or a review are listed.');
  });

  it('does not take part of a conversation for the whole one when an administrator reads it with Answers off', async () => {
    open(detail({ fullAccess: false }), { user: admin, route: '/ontologies/o1/answers/m1' });
    const conversation = await card('Conversation');
    expect(conversation).toHaveTextContent('Only answers with feedback or a review are listed.');
    expect(conversation).not.toHaveTextContent('1 · ');
    expect(screen.queryByRole('button', { name: 'Download diagnostics' })).not.toBeInTheDocument();
  });

  it('asks nothing of the API without ontologies:write', async () => {
    open(detail({ fullAccess: false }), { user: { ...contributor, permissions: ['ontologies:read'] }, route: '/ontologies/o1/answers/m1' });
    expect(screen.getByText('You need permission to manage this ontology.')).toBeInTheDocument();
    expect(getOntologyAnswer).not.toHaveBeenCalled();
  });
});

describe('an answer that cannot be opened', () => {
  it.each([
    ['403', new ApiError('Forbidden', 403), 'You cannot open this answer'],
    ['404', new ApiError('Not found', 404), 'This answer is not available'],
    ['404 ANSWER_OUTSIDE_HISTORY', new ApiError('Not found', 404, 'ANSWER_OUTSIDE_HISTORY'), 'This answer is older than the history'],
  ])('says so for %s', async (_name, error, title) => {
    open(error);
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Answers/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry|try again/i })).not.toBeInTheDocument();
  });

  it('offers a retry for any other failure', async () => {
    const user = open(new ApiError('Too many requests', 429));
    expect(await screen.findByText('Too many requests')).toBeInTheDocument();
    vi.mocked(getOntologyAnswer).mockResolvedValue(detail());
    await user.click(screen.getByRole('button', { name: /retry|try again/i }));
    expect(await screen.findByRole('heading', { level: 1, name: QUESTION })).toBeInTheDocument();
  });
});

describe('the Verified query card', () => {
  const link = (within_: HTMLElement) => within(within_).getByRole('link', { name: /Verified queries/ });

  it('names who saved an active verified query, and when', async () => {
    open(detail({ verifiedQuery: saved, summary: { verified: 'saved' } }));
    const c = await card('Verified query');
    expect(c).toHaveTextContent('VerifiedSaved by Diego Herrera, just now');
    expect(link(c)).toHaveAttribute('href', '/ontologies/o1?section=verified');
    expect(within(c).queryByRole('button', SAVE)).not.toBeInTheDocument();
  });

  // #1062: the API then says the answer takes no second one
  it('shows an active one as "Verified", with no save and no reason, when the API says already_verified', async () => {
    open(detail({ verifiedQuery: saved, summary: { verified: 'saved' }, canSaveVerified: { allowed: false, reason: 'already_verified', sql: null } }));
    const c = await card('Verified query');
    expect(c).toHaveTextContent('VerifiedSaved by Diego Herrera, just now');
    expect(c).not.toHaveTextContent('already saved');
    expect(within(c).queryByRole('button', SAVE)).not.toBeInTheDocument();
  });

  it('says a disabled one is disabled, without a save', async () => {
    open(detail({ verifiedQuery: { ...saved, status: 'disabled' } }));
    const c = await card('Verified query');
    expect(c).toHaveTextContent('The verified query saved from this answer is disabled.');
    expect(link(c)).toHaveAttribute('href', '/ontologies/o1?section=verified');
    expect(within(c).queryByRole('button', SAVE)).not.toBeInTheDocument();
  });

  it('says when the answer used a verified query', async () => {
    open(detail({ summary: { verified: 'matched' } }));
    const c = await card('Verified query');
    expect(c).toHaveTextContent('This answer used a verified query.');
    expect(link(c)).toBeInTheDocument();
    expect(within(c).queryByRole('button', SAVE)).not.toBeInTheDocument();
  });

  it.each([
    ['no_sql', /ran no query/],
    ['verification_failed', /checks of this answer failed/],
    ['cross_connection', /several connections/],
    ['not_finished', /did not finish/],
    ['already_verified', /A verified query was already saved from this answer\./],
  ] as const)('says why it cannot be saved: %s', async (reason, text) => {
    open(detail({ canSaveVerified: { allowed: false, reason, sql: null } }));
    const c = await card('Verified query');
    expect(c).toHaveTextContent(text);
    expect(within(c).queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([
    ['a Deep research report', { mode: 'deep_research' }, 'no_sql', 'A Deep research report can rest on several queries, so there is no single query to save here.'],
    ['Deep research that could not answer', { mode: 'deep_research', outcome: 'cannot_answer' }, 'no_sql', 'Knecta could not answer this question, so there is no query to save.'],
    ['Deep research that recorded an error', { mode: 'deep_research', outcome: 'error' }, 'no_sql', 'This answer did not finish, so its query cannot be saved.'],
    ['Deep research that failed', { mode: 'deep_research', outcome: 'error', status: 'failed' }, 'not_finished', 'This answer did not finish, so its query cannot be saved.'],
    ['Deep research that was stopped', { mode: 'deep_research', outcome: 'stopped', status: 'cancelled' }, 'not_finished', 'This answer did not finish, so its query cannot be saved.'],
    ['a clarification', { outcome: 'clarification', status: 'clarification_needed' }, 'not_finished', 'Knecta asked a question back instead of answering, so there is no query to save.'],
    ['a clarification of Deep research', { mode: 'deep_research', outcome: 'clarification', status: 'clarification_needed' }, 'not_finished', 'Knecta asked a question back instead of answering, so there is no query to save.'],
    ['a Deep research report that already has one (#1062)', { mode: 'deep_research' }, 'already_verified', 'A verified query was already saved from this answer.'],
    ['a clarification that already has one (#1062)', { outcome: 'clarification', status: 'clarification_needed' }, 'already_verified', 'A verified query was already saved from this answer.'],
  ] as const)('has its own sentence for %s', async (_name, summary, reason, text) => {
    open(detail({ summary, canSaveVerified: { allowed: false, reason, sql: null } }));
    const c = await card('Verified query');
    expect(within(c).getByText(text)).toBeInTheDocument();
    expect(within(c).queryByRole('button')).not.toBeInTheDocument();
  });

  it('needs ontologies:write, which `allowed` does not say', async () => {
    open(detail(), { user: { ...admin, permissions: ['data_agent:diagnostics'] } });
    const c = await card('Verified query');
    expect(c).toHaveTextContent('You need permission to manage this ontology.');
    expect(within(c).queryByRole('button')).not.toBeInTheDocument();
    expect(getOntology).not.toHaveBeenCalled();
  });

  it('warns of the period and of a follow-up in the card and in the dialog, and does not block', async () => {
    const user = open(detail({ summary: { followUp: true } }));
    const c = await card('Verified query');
    expect(c).toHaveTextContent(PERIOD);
    expect(c).toHaveTextContent(FOLLOW_UP);
    await user.click(within(c).getByRole('button', SAVE));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(PERIOD);
    expect(dialog).toHaveTextContent(FOLLOW_UP);
    expect(within(dialog).getByRole('button', { name: 'Save as verified' })).toBeEnabled();
    const question = within(dialog).getByLabelText(/^Question/);
    await user.clear(question);
    await user.type(question, 'Gross revenue by store in November 2026');
    expect(dialog).not.toHaveTextContent(PERIOD);
  });

  it('shows no warning when neither applies', async () => {
    open(detail({ question: 'Gross revenue by store in November 2026' }));
    const c = await card('Verified query');
    expect(within(c).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('saves with the answer as its source, refetches and shows the saved state', async () => {
    const user = open();
    await user.click(await screen.findByRole('button', SAVE));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText(/^Question/)).toHaveValue(QUESTION);
    expect(within(dialog).getByLabelText(/^SQL/)).toHaveValue(SQL);
    vi.mocked(createVerifiedQuery).mockResolvedValue({ id: 'vq1', createdAt: saved.createdAt } as Awaited<ReturnType<typeof createVerifiedQuery>>);
    vi.mocked(getOntologyAnswer).mockResolvedValue(detail({ verifiedQuery: { ...saved, createdByUserId: 'me' }, summary: { verified: 'saved' } }));
    await user.click(within(dialog).getByRole('button', { name: 'Save as verified' }));
    await waitFor(() => expect(createVerifiedQuery).toHaveBeenCalledWith('o1', { question: QUESTION, sql: SQL, notes: null, sourceMessageId: 'm1' }));
    expect(await screen.findByText(wholeText('Saved by you, just now'))).toBeInTheDocument();
    expect(screen.getByText('Saved as a verified query for this ontology')).toBeInTheDocument();
    expect(getOntologyAnswer).toHaveBeenCalledTimes(2);
  });

  it('keeps the saved state, with a notice, when the refresh fails', async () => {
    const user = open();
    await user.click(await screen.findByRole('button', SAVE));
    vi.mocked(createVerifiedQuery).mockResolvedValue({ id: 'vq1', createdAt: saved.createdAt } as Awaited<ReturnType<typeof createVerifiedQuery>>);
    vi.mocked(getOntologyAnswer).mockRejectedValue(new ApiError('Too many requests', 429));
    await user.click(await screen.findByRole('button', { name: 'Save as verified' }));
    expect(await screen.findByText(/could not be refreshed/)).toBeInTheDocument();
    expect(screen.getByText(wholeText('Saved by you, just now'))).toBeInTheDocument();
    expect(screen.queryByRole('button', SAVE)).not.toBeInTheDocument();
  });

  it('says the API\'s sentence when someone saved one meanwhile, and reads the answer again (#1062)', async () => {
    const user = open();
    await user.click(await screen.findByRole('button', SAVE));
    vi.mocked(createVerifiedQuery).mockRejectedValueOnce(new ApiError('A verified query was already saved from this answer', 409, 'ANSWER_ALREADY_VERIFIED', { verifiedQueryId: 'vq0' }));
    vi.mocked(getOntologyAnswer).mockResolvedValue(detail({ verifiedQuery: saved, summary: { verified: 'saved' }, canSaveVerified: { allowed: false, reason: 'already_verified', sql: null } }));
    await user.click(await screen.findByRole('button', { name: 'Save as verified' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('A verified query was already saved from this answer')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText(wholeText('Saved by Diego Herrera, just now'))).toBeInTheDocument();
    expect(screen.queryByRole('button', SAVE)).not.toBeInTheDocument();
    expect(screen.queryByText('Saved as a verified query for this ontology')).not.toBeInTheDocument();
  });

  it('asks which connection to use after a 422, as the chat does', async () => {
    const user = open();
    await user.click(await screen.findByRole('button', SAVE));
    vi.mocked(createVerifiedQuery).mockRejectedValueOnce(new ApiError('Which connection?', 422, 'VERIFIED_QUERY_SOURCE_AMBIGUOUS', { sourceKeys: ['sales', 'support'] }));
    await user.click(await screen.findByRole('button', { name: 'Save as verified' }));
    await user.click(await screen.findByRole('combobox', { name: /Connection/ }));
    await user.click(await screen.findByRole('option', { name: /support/ }));
    vi.mocked(createVerifiedQuery).mockResolvedValue({ id: 'vq1', createdAt: saved.createdAt } as Awaited<ReturnType<typeof createVerifiedQuery>>);
    await user.click(screen.getByRole('button', { name: 'Save as verified' }));
    await waitFor(() => expect(createVerifiedQuery).toHaveBeenLastCalledWith('o1', expect.objectContaining({ sourceKey: 'support', sourceMessageId: 'm1' })));
  });
});

describe('More', () => {
  it('records the correct answer from the latest review, then refetches', async () => {
    const user = open();
    vi.mocked(getAnswerReview).mockResolvedValue(null);
    await user.click(await screen.findByRole('button', { name: 'Record the correct answer' }));
    expect(await screen.findByRole('dialog', { name: 'Record the correct answer' })).toHaveTextContent(`m1: ${SQL}`);
    expect(getAnswerReview).toHaveBeenCalledWith('o1', 'm1');
    const review = { rootCause: 'wrong_dataset', expectedOutcome: null, expectedDatasets: [], expectedConcepts: [], correctedSql: null, note: null, keepTraces: false, updatedBy: null, updatedAt: '2026-12-24T16:00:00Z' } as unknown as AnswerReview;
    vi.mocked(getOntologyAnswer).mockResolvedValue(detail({ review }));
    await user.click(screen.getByRole('button', { name: 'Save the review' }));
    expect(await screen.findByRole('button', { name: 'Edit review' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Recorded review' })).toBeInTheDocument();
    expect(getOntologyAnswer).toHaveBeenCalledTimes(2);
  });

  it('downloads the diagnostics through the administrator route', async () => {
    vi.mocked(downloadOntologyMessageDiagnostics).mockResolvedValue({ blob: new Blob(['x']), filename: 'd.json', truncated: false, count: null, total: null });
    const user = open();
    await user.click(await screen.findByRole('button', { name: 'Download diagnostics' }));
    await user.click(screen.getByRole('menuitem', { name: /JSON/ }));
    expect(downloadOntologyMessageDiagnostics).toHaveBeenCalledWith('o1', 'm1', 'json', 'shareable');
  });

  it('offers no review to someone who cannot manage the ontology', async () => {
    open(detail(), { user: { ...admin, permissions: ['data_agent:diagnostics', 'ontologies:read'] } });
    await card('More');
    expect(screen.queryByRole('button', { name: /Record|Edit review/ })).not.toBeInTheDocument();
  });
});
