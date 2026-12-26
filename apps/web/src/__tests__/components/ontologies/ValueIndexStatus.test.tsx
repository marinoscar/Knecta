import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { heldAnswer, stateChangesDuring } from '../../helpers/lateAnswer';
import { render } from '../../utils/test-utils';
import type { JobProgressView } from '../../../types/jobProgress';
import * as api from '../../../services/api';
import { POLL_MS } from '../../../hooks/usePolling';
import { IDLE_POLL_MS, ValueIndexStatus, connectionProblems } from '../../../components/ontologies/ValueIndexStatus';

const API = '*/api/ontologies/onto-1/values';

const status = (overrides: Record<string, unknown> = {}) => ({
  ontologyId: 'onto-1',
  enabled: true,
  state: 'idle',
  progress: null,
  refresh: null,
  lastRefreshedAt: new Date().toISOString(),
  fieldsIndexed: 4,
  fieldsSkipped: 6,
  valuesStored: 120,
  fields: [],
  ...overrides,
});

const refresh = (overrides: Partial<JobProgressView> = {}, done: number | null = 3, total: number | null = 20): JobProgressView => ({
  kind: 'value_refresh',
  status: 'running',
  percent: 15,
  stepIndex: 1,
  stepCount: 1,
  steps: [{ key: 'index_fields', state: 'running', done, total, errorCode: null }],
  startedAt: new Date().toISOString(),
  finishedAt: null,
  updatedAt: new Date().toISOString(),
  startedBy: null,
  errorCode: null,
  canCancel: false,
  canRetry: false,
  ...overrides,
});
const failed = (errorCode: string | null = 'interrupted') => refresh({ status: 'failed', errorCode, canRetry: true, finishedAt: new Date().toISOString() });
const refreshingConflict = () => HttpResponse.json({ code: 'VALUE_INDEX_REFRESHING', message: 'The value index of this ontology is already being refreshed' }, { status: 409 });

describe('ValueIndexStatus', () => {
  it('changes no state when its request settles after it is gone', async () => {
    const request = heldAnswer();
    const asked = vi.fn();
    server.use(
      http.get(API, () => {
        asked();
        return request.held;
      }),
    );
    const { unmount } = render(<ValueIndexStatus ontologyId="onto-1" canRefresh={false} />);
    await waitFor(() => expect(asked).toHaveBeenCalled());
    unmount();
    expect(await stateChangesDuring(() => request.answer(HttpResponse.json({ data: status() })))).toBe(0);
  });

  it('shows the indexed field count and last refresh', async () => {
    server.use(http.get(API, () => HttpResponse.json({ data: status() })));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh={false} />);
    expect(await screen.findByText('Values: 4 fields · just now')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh values' })).not.toBeInTheDocument();
  });

  it('shows how far a refresh is, beside what is stored now', async () => {
    server.use(http.get(API, () => HttpResponse.json({ data: status({ refresh: refresh() }) })));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    expect(await screen.findByText('Indexing values · 3 of 20 fields')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Progress of the indexing of the values' })).toHaveAttribute('aria-valuenow', '15');
    expect(screen.getByText('Values: 4 fields · just now')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh values' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('shows no share until the fields are counted', async () => {
    server.use(http.get(API, () => HttpResponse.json({ data: status({ refresh: refresh({ percent: 0 }, null, null) }) })));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    expect(await screen.findByText('Indexing values · counting the fields')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
  });

  it('uses `refresh` only, not the fields kept for older clients', async () => {
    server.use(http.get(API, () => HttpResponse.json({ data: status({ state: 'running', progress: { fieldsDone: 3, fieldsTotal: 10, startedAt: new Date().toISOString() } }) })));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    await screen.findByText('Values: 4 fields · just now');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('starts a refresh for a writer', async () => {
    const refreshed = vi.fn();
    server.use(
      http.get(API, () => HttpResponse.json({ data: status() })),
      http.post(`${API}/refresh`, () => {
        refreshed();
        return HttpResponse.json({ data: status({ refresh: refresh({}, 0) }) }, { status: 202 });
      }),
    );
    const user = userEvent.setup();
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    await user.click(await screen.findByRole('button', { name: 'Refresh values' }));
    expect(await screen.findByText('Indexing values · 0 of 20 fields')).toBeInTheDocument();
    expect(refreshed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['interrupted', 'The server restarted while the values were being indexed'],
    ['model_source_missing', 'The semantic model has no connection to read the values from'],
    ['internal', 'Something went wrong on the server'],
    ['a_code_of_a_newer_api', 'Something went wrong on the server'],
  ])('says why a refresh failed (%s), never with the code', async (code, sentence) => {
    server.use(http.get(API, () => HttpResponse.json({ data: status({ refresh: failed(code) }) })));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    const group = await screen.findByRole('group', { name: 'Refresh of the stored values' });
    expect(group).toHaveTextContent('Failed');
    expect(group).toHaveTextContent(`The values could not be indexed. ${sentence}`);
    expect(group.textContent).not.toContain(code);
    expect(within(group).queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('tries a failed refresh again and keeps the focus', async () => {
    server.use(
      http.get(API, () => HttpResponse.json({ data: status({ refresh: failed() }) })),
      http.post(`${API}/refresh`, () => HttpResponse.json({ data: status({ refresh: refresh({}, null, null) }) }, { status: 202 })),
    );
    const user = userEvent.setup();
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByRole('button', { name: 'Refresh values' })).not.toBeInTheDocument();
    await user.click(retry);
    expect(await screen.findByText('Indexing values · counting the fields')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Refresh of the stored values' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('shows a failure without "Try again" to someone who cannot write', async () => {
    server.use(http.get(API, () => HttpResponse.json({ data: status({ refresh: failed() }) })));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh={false} />);
    expect(await screen.findByText(/^The values could not be indexed/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('follows the refresh that already runs instead of an error', async () => {
    const onError = vi.fn();
    let started = false;
    server.use(
      http.get(API, () => HttpResponse.json({ data: status({ refresh: started ? refresh() : null }) })),
      http.post(`${API}/refresh`, () => {
        started = true;
        return refreshingConflict();
      }),
    );
    const user = userEvent.setup();
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh onError={onError} />);
    await user.click(await screen.findByRole('button', { name: 'Refresh values' }));
    expect(await screen.findByText('Indexing values · 3 of 20 fields')).toBeInTheDocument();
    expect(onError).not.toHaveBeenCalled();
  });

  it('tells another refusal as an error', async () => {
    const onError = vi.fn();
    server.use(
      http.get(API, () => HttpResponse.json({ data: status() })),
      http.post(`${API}/refresh`, () => HttpResponse.json({ code: 'BAD_REQUEST', message: 'Ontology must be in ready status' }, { status: 400 })),
    );
    const user = userEvent.setup();
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh onError={onError} />);
    await user.click(await screen.findByRole('button', { name: 'Refresh values' }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith('Ontology must be in ready status'));
  });

  it.each(['completed', 'cancelled'] as const)('shows only the chip after a %s refresh', async (ended) => {
    server.use(http.get(API, () => HttpResponse.json({ data: status({ refresh: refresh({ status: ended, percent: 100 }, 20) }) })));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    await screen.findByText('Values: 4 fields · just now');
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh values' })).toBeEnabled();
  });

  it('says when the index is switched off and offers no refresh', async () => {
    server.use(http.get(API, () => HttpResponse.json({ data: status({ enabled: false, lastRefreshedAt: null }) })));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    expect(await screen.findByText('Values: off')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh values' })).not.toBeInTheDocument();
  });
});

describe('ValueIndexStatus over several connections (#648)', () => {
  const skipped = (dataset: string, field: string, reasonSkipped: string) => ({ dataset, field, indexed: false, distinctCount: null, reasonSkipped, refreshedAt: new Date().toISOString() });
  const fields = [
    skipped('invoices', 'status', 'source_unavailable'),
    skipped('invoices', 'region', 'source_unavailable'),
    skipped('stores', 'city', 'source_unresolved'),
    skipped('orders', 'code', 'too_many_values'),
  ];

  it('names the connection that could not be opened and the dataset without one', async () => {
    server.use(http.get(API, () => HttpResponse.json({ data: status({ fields }) })));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh connectionOf={(d) => (d === 'invoices' ? 'Billing lake' : null)} />);
    const list = await screen.findByRole('list', { name: 'Values that are not indexed' });
    expect(list).toHaveTextContent('The connection Billing lake could not be opened, so the values of 2 fields are not indexed.');
    expect(list).toHaveTextContent('does not say which connection the dataset stores is on, so the values of 1 field are not indexed.');
  });

  it('still says so when the name is not known', async () => {
    server.use(http.get(API, () => HttpResponse.json({ data: status({ fields }) })));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    expect(await screen.findByText(/^A connection of the semantic model could not be opened/)).toBeInTheDocument();
  });

  it('says when a table a query over several connections reads is over the row limit (#676)', async () => {
    const large = [skipped('customers_360', 'stage', 'input_too_large'), skipped('customers_360', 'owner', 'input_too_large')];
    server.use(http.get(API, () => HttpResponse.json({ data: status({ fields: [...large, fields[3]] }) })));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    const list = await screen.findByRole('list', { name: 'Values that are not indexed' });
    expect(list).toHaveTextContent(
      'The dataset customers_360 has a query over several connections, and a table its query reads is over the row limit, so the values of 2 fields are not indexed.',
    );
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
  });

  it('says it once for several datasets', () => {
    const one = (dataset: string) => skipped(dataset, 'stage', 'input_too_large');
    expect(connectionProblems(status({ fields: [one('b_set'), one('a_set')] }) as never)).toEqual([
      'The datasets a_set and b_set have queries over several connections, and a table their queries read is over the row limit, so the values of 2 fields are not indexed.',
    ]);
  });

  it('says when a column of such a table cannot be carried into the join, and what to do (#676)', () => {
    const one = (dataset: string, f: string) => skipped(dataset, f, 'input_type_not_supported');
    expect(connectionProblems(status({ fields: [one('customers_360', 'stage'), one('customers_360', 'owner')] }) as never)).toEqual([
      'The dataset customers_360 has a query over several connections, and a column of a table its query reads has a type or a value that Knecta cannot carry exactly into the join, so the values of 2 fields are not indexed. Leave the column out of the query, or create a view in that database that casts it.',
    ]);
    expect(connectionProblems(status({ fields: [one('b_set', 'stage'), one('a_set', 'stage')] }) as never)[0]).toMatch(
      /^The datasets a_set and b_set have queries over several connections, and a column of a table their queries read has a type/,
    );
  });

  it('shows only the chip for the other reasons', async () => {
    server.use(http.get(API, () => HttpResponse.json({ data: status({ fields: [fields[3]] }) })));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    await screen.findByText('Values: 4 fields · just now');
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });
});

describe('ValueIndexStatus when a poll fails (#814)', () => {
  const running = status({ refresh: refresh() });
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps the chip and goes on polling, shows the notice after 3 failures and clears it', async () => {
    const read = vi.spyOn(api, 'getOntologyValueIndex').mockResolvedValueOnce(running as never).mockRejectedValue(new Error('down'));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    await advance(0);
    expect(screen.getByText('Indexing values · 3 of 20 fields')).toBeInTheDocument();

    await advance(POLL_MS);
    await advance(POLL_MS * 2);
    expect(read).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Indexing values · 3 of 20 fields')).toBeInTheDocument();
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();

    await advance(POLL_MS * 4);
    expect(screen.getByText('Indexing values · 3 of 20 fields')).toBeInTheDocument();
    expect(screen.getByText('Connection lost.').closest('[role="status"]')).toHaveTextContent('This does not stop the indexing of the values.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    read.mockResolvedValue(status() as never);
    await advance(15_000);
    expect(screen.getByText('Values: 4 fields · just now')).toBeInTheDocument();
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    expect(screen.queryByText(/^Indexing values/)).not.toBeInTheDocument();
  });

  it('picks up a refresh that a build or another person started, and then asks more often', async () => {
    const read = vi.spyOn(api, 'getOntologyValueIndex').mockResolvedValueOnce(status() as never).mockResolvedValue(running as never);
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    await advance(0);
    await advance(IDLE_POLL_MS);
    expect(screen.getByText('Indexing values · 3 of 20 fields')).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(2);
    await advance(POLL_MS);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('reads again at once when the reload key changes', async () => {
    const read = vi.spyOn(api, 'getOntologyValueIndex').mockResolvedValue(status() as never);
    const { rerender } = render(<ValueIndexStatus ontologyId="onto-1" canRefresh reloadKey="a" />);
    await advance(0);
    read.mockResolvedValue(running as never);
    rerender(<ValueIndexStatus ontologyId="onto-1" canRefresh reloadKey="b" />);
    await advance(0);
    expect(screen.getByText('Indexing values · 3 of 20 fields')).toBeInTheDocument();
  });

  it('says nothing about the connection while no refresh runs', async () => {
    vi.spyOn(api, 'getOntologyValueIndex').mockResolvedValueOnce(status() as never).mockRejectedValue(new Error('down'));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    await advance(0);
    await advance(IDLE_POLL_MS * 5);
    expect(screen.getByText(/^Values: 4 fields/)).toBeInTheDocument();
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
  });

  it('does not ask while the index is off', async () => {
    const read = vi.spyOn(api, 'getOntologyValueIndex').mockResolvedValue(status({ enabled: false, refresh: refresh({ status: 'cancelled' }) }) as never);
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    await advance(0);
    await advance(IDLE_POLL_MS * 2);
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Values: off')).toBeInTheDocument();
  });
});
