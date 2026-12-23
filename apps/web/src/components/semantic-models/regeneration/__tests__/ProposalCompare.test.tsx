import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { ProposalNotice } from '../ProposalCompare';
import type { ModelElement } from '../../../../services/semanticModelElements';

const FIELD: ModelElement = {
  id: 'f-1',
  kind: 'field',
  key: 'orders.status',
  name: 'status',
  dataset: 'orders',
  summary: {},
  origin: 'generated',
  reviewStatus: 'accepted',
  checkStatus: 'passed',
  reasonCode: null,
  evidence: {},
  inModel: true,
  editedByUser: true,
  decidedByUserId: 'u-1',
  decidedAt: '2026-12-20T10:00:00Z',
  runId: 'run-1',
  updatedAt: '2026-12-20T10:00:00Z',
  regeneratedProposal: { runId: 'run-9', summary: { description: 'Stage of the order' } },
};

const DETAIL = {
  ...FIELD,
  fragment: { name: 'status', description: 'Order stage, edited by a person', label: 'Status' },
  regeneratedProposal: { runId: 'run-9', fragment: { name: 'status', description: 'Stage of the order', label: 'Status' } },
  modelVersion: 9,
};

let posts: { body: unknown; ifMatch: string | null }[] = [];

function serve(answer: () => Response = () => HttpResponse.json({ data: { action: 'apply', modelVersion: 10, element: {} } })) {
  posts = [];
  server.use(
    http.get('*/api/semantic-models/:id/elements/:elementId', () => HttpResponse.json({ data: DETAIL })),
    http.post('*/api/semantic-models/:id/elements/:elementId/proposal', async ({ request }) => {
      posts.push({ body: await request.json(), ifMatch: request.headers.get('if-match') });
      return answer();
    }),
  );
}

function renderNotice(over: Partial<React.ComponentProps<typeof ProposalNotice>> = {}) {
  const onResolved = vi.fn();
  const onReload = vi.fn();
  render(<ProposalNotice modelId="model-1" element={FIELD} modelVersion={8} canWrite onResolved={onResolved} onReload={onReload} {...over} />);
  return { onResolved, onReload };
}

describe('ProposalNotice and compare', () => {
  beforeEach(() => serve());

  it('shows nothing without a regenerated version', () => {
    render(<ProposalNotice modelId="model-1" element={{ ...FIELD, regeneratedProposal: null }} modelVersion={8} canWrite onResolved={vi.fn()} onReload={vi.fn()} />);
    expect(screen.queryByText('New version available')).not.toBeInTheDocument();
  });

  it('compares the two versions side by side, marking changed lines, and applies with If-Match', async () => {
    const user = userEvent.setup();
    const { onResolved } = renderNotice();
    expect(screen.getByText('New version available')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Compare' }));

    const dialog = await screen.findByRole('dialog', { name: /Compare versions of orders.status/ });
    const current = await within(dialog).findByLabelText('Current (in the model)', { selector: 'pre' });
    const next = within(dialog).getByLabelText('New version', { selector: 'pre' });
    expect(current.querySelector('[data-diff="removed"]')).toHaveTextContent('description: Order stage, edited by a person');
    expect(next.querySelector('[data-diff="added"]')).toHaveTextContent('description: Stage of the order');
    expect(current.querySelectorAll('[data-diff="removed"]')).toHaveLength(1);
    expect(within(dialog).getByText(/1 line differs in yours, 1 in the new one/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Apply new version' }));
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('orders.status: new version applied'));
    expect(posts[0]).toEqual({ body: { action: 'apply' }, ifMatch: '"9"' });
  });

  it('keeps the current version on dismiss', async () => {
    serve(() => HttpResponse.json({ data: { action: 'dismiss', modelVersion: 10, element: {} } }));
    const user = userEvent.setup();
    const { onResolved } = renderNotice();
    await user.click(screen.getByRole('button', { name: 'Compare' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Keep current' }));
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('orders.status: kept your version'));
    expect(posts[0].body).toEqual({ action: 'dismiss' });
  });

  it('offers Reload on a stale model version', async () => {
    serve(() => HttpResponse.json({ message: 'stale', code: 'MODEL_VERSION_STALE' }, { status: 409 }));
    const user = userEvent.setup();
    const { onReload, onResolved } = renderNotice();
    await user.click(screen.getByRole('button', { name: 'Compare' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Apply new version' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Someone changed this model since you opened it');
    await user.click(within(alert).getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalled();
    expect(onResolved).not.toHaveBeenCalled();
  });

  it('lists the problems when the new version would make the model invalid', async () => {
    serve(() => HttpResponse.json({ message: 'invalid', code: 'OSSIE_SCHEMA_INVALID', details: { problems: [{ pointer: '/semantic_model/0/datasets/0', message: 'must have required property name' }] } }, { status: 422 }));
    const user = userEvent.setup();
    renderNotice();
    await user.click(screen.getByRole('button', { name: 'Compare' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Apply new version' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('would make the model invalid');
    expect(alert).toHaveTextContent('/semantic_model/0/datasets/0: must have required property name');
  });

  it('says why when the regenerated formula does not run on the data source (#563)', async () => {
    serve(() => HttpResponse.json({ message: 'refused', code: 'METRIC_DOES_NOT_RUN', details: { keys: ['paid_orders'] } }, { status: 409 }));
    const user = userEvent.setup();
    const { onResolved } = renderNotice();
    await user.click(screen.getByRole('button', { name: 'Compare' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Apply new version' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'The formula of paid_orders does not run on the data source, so it cannot be used. Check it again, or regenerate its dataset.',
    );
    expect(onResolved).not.toHaveBeenCalled();
  });

  it('is read-only without the write permission', async () => {
    const user = userEvent.setup();
    renderNotice({ canWrite: false });
    await user.click(screen.getByRole('button', { name: 'Compare' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/needs the semantic model write permission/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Apply new version' })).not.toBeInTheDocument();
  });
});

describe('ProposalCompare and an unproven relationship (#624)', () => {
  it('says the data does not support the join, so it cannot be applied', async () => {
    serve(() => HttpResponse.json({ message: 'no', code: 'RELATIONSHIP_NOT_PROVEN', details: { keys: ['a_to_b'] } }, { status: 409 }));
    const user = userEvent.setup();
    const { onResolved } = renderNotice();
    await user.click(screen.getByRole('button', { name: 'Compare' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Apply new version' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('the data does not support it, so it cannot be applied. Keep the current version');
    expect(onResolved).not.toHaveBeenCalled();
  });

  it('does not list a structural problem twice', async () => {
    serve(() =>
      HttpResponse.json(
        { message: 'invalid', code: 'MODEL_INVALID', details: { problems: [{ pointer: '/a', message: 'dup', code: 'structural' }], fatalIssues: ['dup'] } },
        { status: 422 },
      ),
    );
    const user = userEvent.setup();
    renderNotice();
    await user.click(screen.getByRole('button', { name: 'Compare' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Apply new version' }));
    const alert = await within(dialog).findByRole('alert');
    expect(within(alert).getAllByText(/dup/)).toHaveLength(1);
  });
});
