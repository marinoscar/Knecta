// "Suggested verified queries" of Administration → Answers → Questions (QU.8, #1059).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { render, mockAdminUser } from '../../utils/test-utils';
import { SuggestedVerifiedQueries } from '../../../components/answers/SuggestedVerifiedQueries';
import { formatDate, formatRelative } from '../../../ui';
import { ApiError } from '../../../services/http';
import type { DismissedSuggestion, DismissedSuggestionsResponse, QuerySuggestion, QuerySuggestionsResponse } from '../../../types/answers';

vi.mock('../../../services/answers', () => ({
  listQuerySuggestions: vi.fn(),
  listDismissedSuggestions: vi.fn(),
  dismissQuerySuggestion: vi.fn(),
  restoreQuerySuggestion: vi.fn(),
}));

import { dismissQuerySuggestion, listDismissedSuggestions, listQuerySuggestions, restoreQuerySuggestion } from '../../../services/answers';
import { EVENING_BEFORE, useFixedZone } from '../../utils/zone';

const suggestion = (over: Partial<QuerySuggestion> = {}): QuerySuggestion => ({
  patternKey: 'k1', label: 'net_sales by category, per month',
  pattern: { v: 1, metrics: ['net_sales'], adaptedMetrics: [], groupBy: [], filters: [], time: null, datasets: ['orders'], relationships: [] },
  answers: 1240, people: 5, helpful: 7, notRight: 0, sqlAgreement: { dominant: 5, total: 7 }, lastAskedAt: '2026-12-22T12:00:00Z',
  answer: { messageId: 'm/1', question: 'What were net sales by category?' }, reasons: ['asked_often', 'rated_helpful', 'several_people', 'same_query_every_time'], ...over,
});
const second = suggestion({ patternKey: 'k2', label: 'freight_ratio by country', answers: 1, people: 1, answer: { messageId: 'm2', question: null }, reasons: ['rated_helpful'], sqlAgreement: { dominant: 0, total: 0 } });
const paged = <T,>(items: T[], over = {}) => ({ items, total: items.length, page: 1, pageSize: 5, totalPages: items.length ? 1 : 0, ...over });
const gone: DismissedSuggestion = { patternKey: 'k9', label: 'quota_rate by quarter', dismissedBy: 'Lucía Fernández', dismissedAt: '2026-12-22T12:00:00Z' };

const suggest = (items: QuerySuggestion[], over = {}) => vi.mocked(listQuerySuggestions).mockResolvedValue(paged(items, over) as QuerySuggestionsResponse);
const dismissed = (items: DismissedSuggestion[]) => vi.mocked(listDismissedSuggestions).mockResolvedValue(paged(items) as DismissedSuggestionsResponse);

const onMissing = vi.fn();
let at = '';
let linkState: unknown;
function Where() {
  const { pathname, search, state } = useLocation();
  at = pathname + search;
  linkState = state;
  return null;
}
function Answer() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>back</button>;
}
const LIST = '/admin/settings/answers?ontology=o1&tab=questions';
function setup({ permissions = ['data_agent:diagnostics', 'ontologies:write'], route = LIST } = {}) {
  render(
    <>
      <Routes>
        <Route path="/admin/settings/answers" element={<SuggestedVerifiedQueries ontologyId="o1" onMissing={onMissing} />} />
        <Route path="*" element={<Answer />} />
      </Routes>
      <Where />
    </>,
    { wrapperOptions: { route, user: { ...mockAdminUser, permissions } } },
  );
  return userEvent.setup();
}
const list = () => screen.findByRole('list', { name: 'Suggested verified queries' });
const row = async (label: string) => within(await list()).getByText(label).closest('li') as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(dismissQuerySuggestion).mockResolvedValue(undefined);
  vi.mocked(restoreQuerySuggestion).mockResolvedValue(undefined);
  suggest([suggestion(), second]);
  dismissed([]);
});

describe('the list', () => {
  it('shows each question with its figures and reasons, over the last 90 days', async () => {
    setup();
    const first = await row('net_sales by category, per month');
    expect(first).toHaveTextContent('“What were net sales by category?”');
    for (const text of ['1,240 answers', '5 people', '7 helpful', 'the same query 5 of 7 times', `last asked ${formatRelative('2026-12-22T12:00:00Z')}`]) expect(first).toHaveTextContent(text);
    const reasons = within(within(first).getByRole('list', { name: 'Why it is suggested' })).getAllByRole('listitem');
    expect(reasons).toHaveLength(4);
    for (const reason of reasons) expect(reason.textContent).not.toMatch(/_/);
    expect(screen.getByText('2 suggestions')).toBeInTheDocument();
    expect(screen.getByText(/Nothing is saved from this list\. Covers the last 90 days\./)).toBeInTheDocument();
    // The route's own default is the 90 days: no period is sent, whatever the tab's says.
    expect(listQuerySuggestions).toHaveBeenCalledExactlyOnceWith('o1', { page: 1, pageSize: 5 });
  });

  it('leaves out what is not known, and counts one as one', async () => {
    setup();
    const other = await row('freight_ratio by country');
    expect(other).toHaveTextContent('No question recorded');
    expect(other).toHaveTextContent('1 answer');
    expect(other).toHaveTextContent('1 person');
    expect(other).not.toHaveTextContent('the same query');
  });

  it('opens the answer, and reads the list again on the way back', async () => {
    const user = setup();
    await user.click(await screen.findByRole('link', { name: 'Review the answer to: What were net sales by category?' }));
    expect(at).toBe('/admin/settings/answers/o1/m%2F1');
    expect(linkState).toEqual({ listSearch: 'ontology=o1&tab=questions' });
    // It was saved as a verified query there.
    suggest([second]);
    await user.click(screen.getByRole('button', { name: 'back' }));
    expect(await screen.findByText('1 suggestion')).toBeInTheDocument();
    expect(screen.queryByText('net_sales by category, per month')).not.toBeInTheDocument();
    expect(listQuerySuggestions).toHaveBeenCalledTimes(2);
  });

  it('keeps the page in the address', async () => {
    suggest([suggestion()], { total: 7, totalPages: 2 });
    const user = setup();
    await list();
    suggest([second], { page: 2, total: 7, totalPages: 2 });
    await user.click(screen.getByRole('button', { name: /next/i }));
    expect(await screen.findByText('freight_ratio by country')).toBeInTheDocument();
    expect(listQuerySuggestions).toHaveBeenLastCalledWith('o1', { page: 2, pageSize: 5 });
    expect(at).toBe(`${LIST}&suggestionsPage=2`);
  });

  it('goes to the last page there is when its own is gone', async () => {
    vi.mocked(listQuerySuggestions).mockResolvedValueOnce(paged([], { page: 2, total: 5, totalPages: 1 }) as QuerySuggestionsResponse);
    setup({ route: `${LIST}&suggestionsPage=2` });
    await row('net_sales by category, per month');
    expect(at).toBe(LIST);
  });
});

describe('without a list', () => {
  it('says when a question appears here', async () => {
    suggest([]);
    setup();
    expect(await screen.findByText('No suggestions yet')).toBeInTheDocument();
    expect(screen.getByText('A question appears here once it is asked again or rated helpful, and has no verified query.')).toBeInTheDocument();
  });

  it('shows neither rows nor the empty text while it loads', () => {
    vi.mocked(listQuerySuggestions).mockReturnValue(new Promise(() => {}));
    setup();
    expect(screen.getByRole('heading', { name: 'Suggested verified queries' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Suggested verified queries' })).not.toBeInTheDocument();
    expect(screen.queryByText('No suggestions yet')).not.toBeInTheDocument();
  });

  it('offers a retry after a failure', async () => {
    vi.mocked(listQuerySuggestions).mockRejectedValueOnce(new ApiError('The server is not answering', 503));
    const user = setup();
    expect(await screen.findByText('The server is not answering')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await list()).toBeInTheDocument();
  });

  it('leaves the tab on a 404', async () => {
    vi.mocked(listQuerySuggestions).mockRejectedValue(new ApiError('Not found', 404));
    setup();
    await waitFor(() => expect(onMissing).toHaveBeenCalled());
  });
});

describe('dismissing', () => {
  const dismissButton = () => screen.findByRole('button', { name: 'Dismiss the suggestion: What were net sales by category?' });

  it('asks first, then the row moves to the dismissed list', async () => {
    const user = setup();
    await user.click(await dismissButton());
    const dialog = await screen.findByRole('dialog', { name: 'Dismiss this suggestion?' });
    expect(dismissQuerySuggestion).not.toHaveBeenCalled();
    suggest([second]);
    dismissed([gone]);
    await user.click(within(dialog).getByRole('button', { name: 'Dismiss' }));
    expect(await screen.findByRole('button', { name: 'Dismissed (1)' })).toBeInTheDocument();
    expect(await screen.findByText('1 suggestion')).toBeInTheDocument();
    expect(dismissQuerySuggestion).toHaveBeenCalledExactlyOnceWith('o1', 'k1');
    expect(screen.getByText('Suggestion dismissed')).toBeInTheDocument();
  });

  it('changes nothing on Cancel', async () => {
    const user = setup();
    await user.click(await dismissButton());
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(dismissQuerySuggestion).not.toHaveBeenCalled();
  });

  it('keeps the row and says why when it fails', async () => {
    vi.mocked(dismissQuerySuggestion).mockRejectedValue(new ApiError('This ontology is being deleted', 409));
    const user = setup();
    await user.click(await dismissButton());
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Dismiss' }));
    expect(await screen.findByText('This ontology is being deleted')).toBeInTheDocument();
    expect(await dismissButton()).toBeEnabled();
  });

  it('restores a dismissed one', async () => {
    dismissed([gone, { ...gone, patternKey: 'k8', label: null, dismissedBy: null }]);
    const user = setup();
    await user.click(await screen.findByRole('button', { name: 'Dismissed (2)' }));
    const rows = within(screen.getByRole('list', { name: 'Dismissed suggestions' })).getAllByRole('listitem');
    const day = formatDate(gone.dismissedAt);
    expect(rows[0]).toHaveTextContent(`quota_rate by quarterDismissed by Lucía Fernández on ${day}`);
    expect(rows[1]).toHaveTextContent(`A question whose answers are no longer recordedDismissed on ${day}`);
    expect(screen.getByText('A dismissed question is not suggested again until someone restores it.')).toBeInTheDocument();
    dismissed([]);
    await user.click(screen.getByRole('button', { name: 'Restore the suggestion: quota_rate by quarter' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Dismissed/ })).not.toBeInTheDocument());
    expect(restoreQuerySuggestion).toHaveBeenCalledExactlyOnceWith('o1', 'k9');
    expect(listQuerySuggestions).toHaveBeenCalledTimes(2);
  });

  it('is not offered without ontologies:write; reading and Review are', async () => {
    dismissed([gone]);
    const user = setup({ permissions: ['data_agent:diagnostics'] });
    await list();
    await user.click(await screen.findByRole('button', { name: 'Dismissed (1)' }));
    expect(screen.getByText('quota_rate by quarter')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /^Review/ })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^(Dismiss|Restore) the/ })).not.toBeInTheDocument();
  });
});

describe('times in the profile zone', () => {
  useFixedZone();

  it('shows when a question was last asked', async () => {
    suggest([suggestion({ lastAskedAt: EVENING_BEFORE })]);
    setup();
    expect(await row('net_sales by category, per month')).toHaveTextContent('last asked Dec 19, 20:00');
  });
});
