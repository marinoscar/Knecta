/** #1350: "Review first" on the Overview tab. */
import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import type { ModelElement } from '../../../../services/semanticModelElements';
import { ReviewFirstCard } from '../ReviewFirstCard';

function element(over: Partial<ModelElement>): ModelElement {
  return {
    id: over.key ?? 'x', kind: 'metric', key: 'x', name: 'x', dataset: null, summary: {}, origin: 'generated', reviewStatus: 'needs_review', checkStatus: 'not_checked',
    reasonCode: null, evidence: {}, inModel: true, editedByUser: false, decidedByUserId: null, decidedAt: null, runId: 'run-1', updatedAt: '2026-12-20T10:00:00Z', ...over,
  };
}

const RELATIONSHIP = element({
  kind: 'relationship', key: 'orders_to_stores', name: 'orders_to_stores', checkStatus: 'passed', provenance: [{ kind: 'query_history', statements: 14 }],
  summary: { from: 'orders', to: 'stores', fromColumns: ['store_code'], toColumns: ['code'] }, review: { rank: 'high', reasons: ['inferred'], uses: 14 },
});
const METRIC = element({ key: 'total_revenue', name: 'total_revenue', provenance: null, review: { rank: 'high', reasons: ['not_checked'], uses: null } });
const DATASET = element({ kind: 'dataset', key: 'orders', name: 'orders', dataset: 'orders' });
const FIELD = element({ kind: 'field', key: 'orders.order date', name: 'order date', dataset: 'orders', provenance: [{ kind: 'sql_file', partId: 'part-1', statements: 9 }] });
const SCOPED = element({ key: 'orders::sum_amount', name: 'sum_amount', dataset: 'orders' });

let calls: URLSearchParams[] = [];
function serve(answer: () => Response | Promise<Response>) {
  calls = [];
  server.use(
    http.get('*/api/semantic-models/model-1/elements', ({ request }) => {
      calls.push(new URL(request.url).searchParams);
      return answer();
    }),
  );
}
const rows = (items: ModelElement[]) => HttpResponse.json({ data: { items, total: items.length, page: 1, pageSize: 5, totalPages: 1, modelVersion: 7 } });
const card = () => render(<ReviewFirstCard modelId="model-1" modelVersion={7} canWrite />);
const region = () => screen.getByRole('region', { name: 'Review first' });

describe('ReviewFirstCard', () => {
  it('asks for what needs a review, in review order, and shows five rows at most, each with its line and link', async () => {
    serve(() => rows([RELATIONSHIP, METRIC, DATASET, FIELD, SCOPED, element({ key: 'sixth', name: 'sixth' })]));
    server.use(http.get('*/api/semantic-models/model-1/context', () => HttpResponse.json({ data: { parts: [{ id: 'part-1', fileName: 'consultas.sql', title: '' }] } })));
    card();
    const list = await screen.findByRole('list', { name: 'Review first' });
    expect(Object.fromEntries(calls[0])).toEqual({ status: 'needs_review', sort: 'review', pageSize: '5' });

    const items = within(list).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'orders.store_code → stores.codeSeen in 14 queries · proven on the data · not declared in the database',
      'total_revenueFrom names only · not checked on the data',
      // No review and no provenance field: the name alone
      'orders',
      'orders.order dateSeen in 9 statements of consultas.sql',
      'sum_amount',
    ]);
    expect(items.map((i) => within(i).getByRole('link').getAttribute('href'))).toEqual([
      '/semantic-models/model-1/relationships?element=orders_to_stores',
      '/semantic-models/model-1/metrics?element=total_revenue',
      '/semantic-models/model-1/datasets?dataset=orders',
      '/semantic-models/model-1/datasets?dataset=orders&field=orders.order%20date',
      '/semantic-models/model-1/metrics?element=orders%3A%3Asum_amount',
    ]);
    expect(within(region()).getByRole('link', { name: 'Start the review' })).toHaveAttribute('href', '/semantic-models/model-1/relationships');
  });

  it.each([
    [METRIC, 'metrics'],
    [FIELD, 'datasets'],
  ])('starts the review in the tab of the first element', async (first, tab) => {
    serve(() => rows([first]));
    server.use(http.get('*/api/semantic-models/model-1/context', () => HttpResponse.json({}, { status: 500 })));
    card();
    expect(await screen.findByRole('link', { name: 'Start the review' })).toHaveAttribute('href', `/semantic-models/model-1/${tab}`);
  });

  it('shows that it is loading', () => {
    serve(() => new Promise<Response>(() => undefined));
    card();
    expect(within(region()).getByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('says when nothing waits', async () => {
    serve(() => rows([]));
    card();
    expect(await screen.findByText('Nothing is waiting for a review.')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows the error and loads again on Retry', async () => {
    const user = userEvent.setup();
    let fail = true;
    serve(() => (fail ? HttpResponse.json({ message: 'no' }, { status: 500 }) : rows([METRIC])));
    card();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('link', { name: 'total_revenue' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('loads again when the model has a new version', async () => {
    let items = [METRIC];
    serve(() => rows(items));
    const { rerender } = card();
    await screen.findByRole('link', { name: 'total_revenue' });
    items = [DATASET];
    rerender(<ReviewFirstCard modelId="model-1" modelVersion={8} canWrite />);
    expect(await screen.findByRole('link', { name: 'orders' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'total_revenue' })).not.toBeInTheDocument();
    expect(calls).toHaveLength(2);
  });

  it('offers no review to a person who can only read, and still lists what waits (#1383)', async () => {
    serve(() => rows([METRIC]));
    render(<ReviewFirstCard modelId="model-1" modelVersion={7} canWrite={false} />);
    expect(await screen.findByRole('link', { name: 'total_revenue' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Start the review' })).not.toBeInTheDocument();
  });
});
