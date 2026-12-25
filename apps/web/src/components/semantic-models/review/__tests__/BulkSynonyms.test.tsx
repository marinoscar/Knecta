/**
 * SMS.4 (#463) bulk synonyms on the Datasets tab: the banner (permission and
 * count from the document), the suggestion request (mode, context), results
 * grouped by dataset, conflicts disabled, select all / none, the save body
 * with If-Match, the stale 409, the 429 and 502 messages, skipped and
 * truncated, and the full-screen dialog on a phone.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { DatasetsReviewTab } from '../DatasetsReviewTab';
import { BulkSynonymsDialog } from '../BulkSynonymsDialog';
import { synonymCoverage } from '../synonymCoverage';
import type { BulkSynonymsResult } from '../../../../services/semanticModelBulkSynonyms';

const MODEL = 'model-1';
const VERSION = 9;
const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });

function makeDocument() {
  return {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'sales',
        datasets: [
          {
            name: 'orders',
            source: 'sales.public.orders',
            fields: [
              { name: 'ord_dt', label: 'Order date', expression: expr('ord_dt') },
              { name: 'tax_amt', label: 'Tax amount', expression: expr('tax_amt'), ai_context: { synonyms: ['tax'] } },
              { name: 'cust_seg_cd', expression: expr('cust_seg_cd') },
            ],
          },
          { name: 'customers', source: 'sales.public.customers', fields: [{ name: 'cust_nm', label: 'Customer name', expression: expr('cust_nm') }] },
        ],
      },
    ],
  };
}

function answer(over: Partial<BulkSynonymsResult> = {}): BulkSynonymsResult {
  return {
    items: [
      {
        elementId: 'f-1',
        dataset: 'orders',
        field: 'ord_dt',
        suggestions: [
          { text: 'order date', kind: 'grounded', reason: 'The label says order date.' },
          { text: 'purchase date', kind: 'grounded', reason: 'Common term.' },
          { text: 'booking date', kind: 'creative', reason: 'Used in travel retail.' },
        ],
      },
      {
        elementId: 'f-3',
        dataset: 'orders',
        field: 'cust_seg_cd',
        suggestions: [
          { text: 'segment', kind: 'grounded', reason: 'The name ends in seg.' },
          { text: 'customer name', kind: 'grounded', reason: 'Guess.', conflict: { kind: 'field', name: 'customers.cust_nm', matchedOn: 'label' } },
        ],
      },
      { elementId: 'f-4', dataset: 'customers', field: 'cust_nm', suggestions: [{ text: 'client name', kind: 'grounded', reason: 'Same meaning.' }] },
    ],
    skipped: [],
    contextUsed: 'model',
    traceIds: ['t-1', 't-2'],
    truncated: false,
    batches: 2,
    fieldCount: 3,
    ...over,
  };
}

let suggestCalls: Record<string, unknown>[];
let bulkCalls: { body: Record<string, unknown>; ifMatch: string | null }[];
let suggestReply: () => Response;
let saveReply: () => Response;
/** The job of the request, ended. */
let jobReply: () => Promise<unknown>;

function serve() {
  suggestCalls = [];
  bulkCalls = [];
  suggestReply = () => HttpResponse.json({ data: answer() });
  jobReply = async () => ({ jobId: 'job-1', mode: 'grounded', progress: { status: 'completed', errorCode: null }, result: (await suggestReply().json()).data });
  saveReply = () =>
    HttpResponse.json({
      data: {
        action: 'add_synonyms',
        changed: 3,
        modelVersion: VERSION + 1,
        keys: [],
        counts: { dataset: 0, field: 3, relationship: 0, metric: 0, total: 3 },
        synonyms: { requested: 4, added: 4, duplicates: 0, overCap: 0 },
        fields: [],
      },
    });
  server.use(
    http.get('*/api/semantic-models/:id/elements', () =>
      HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 50, totalPages: 1, modelVersion: VERSION } }),
    ),
    http.get('*/api/semantic-models/:id/context', () =>
      HttpResponse.json({ data: { context: 'Amounts are in colones.', length: 23, createdBy: null, updatedBy: null, updatedAt: '2026-12-20T10:00:00Z', modelVersion: VERSION } }),
    ),
    http.post('*/api/semantic-models/:id/suggestions/synonyms', async ({ request }) => {
      suggestCalls.push((await request.json()) as Record<string, unknown>);
      const reply = suggestReply();
      if (!reply.ok) return reply;
      return HttpResponse.json({ data: { jobId: 'job-1', progress: { status: 'running' } } }, { status: 202 });
    }),
    http.get('*/api/semantic-models/:id/suggestions/synonyms/job-1', async () => HttpResponse.json({ data: await jobReply() })),
    http.post('*/api/semantic-models/:id/elements/bulk', async ({ request }) => {
      bulkCalls.push({ body: (await request.json()) as Record<string, unknown>, ifMatch: request.headers.get('If-Match') });
      return saveReply();
    }),
  );
}

function renderTab(props: Partial<React.ComponentProps<typeof DatasetsReviewTab>> = {}) {
  const onChanged = vi.fn();
  const onReload = vi.fn();
  render(<DatasetsReviewTab modelId={MODEL} document={makeDocument()} modelVersion={VERSION} canWrite onChanged={onChanged} onReload={onReload} {...props} />, {
    route: `/semantic-models/${MODEL}/datasets`,
  });
  return { onChanged, onReload };
}

function renderDialog(props: Partial<React.ComponentProps<typeof BulkSynonymsDialog>> = {}) {
  const onSaved = vi.fn();
  const onReload = vi.fn();
  const onClose = vi.fn();
  render(
    <BulkSynonymsDialog
      open
      modelId={MODEL}
      modelVersion={VERSION}
      document={makeDocument()}
      fieldCount={3}
      onClose={onClose}
      onSaved={onSaved}
      onReload={onReload}
      {...props}
    />,
  );
  return { onSaved, onReload, onClose };
}

const box = (name: RegExp | string) => screen.getByRole('checkbox', { name });

let restoreViewport: (() => void) | null = null;

describe('Bulk synonyms (SMS.4)', () => {
  beforeEach(() => {
    serve();
    restoreViewport = mockViewportWidth(1400);
  });
  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it('counts fields without synonyms from the document', () => {
    const c = synonymCoverage(makeDocument());
    expect(c.fields).toBe(3);
    expect(c.datasets).toBe(2);
    expect(c.byDataset.get('orders')).toBe(2);
    expect(synonymCoverage(null).fields).toBe(0);
  });

  it('shows the banner with the count to a writer, and opens the dialog', async () => {
    const user = userEvent.setup();
    renderTab();
    const banner = await screen.findByRole('region', { name: 'Fields without synonyms' });
    expect(within(banner).getByText('3 fields in 2 datasets have no synonyms')).toBeInTheDocument();
    await user.click(within(banner).getByRole('button', { name: 'Suggest synonyms' }));
    expect(await screen.findByRole('dialog', { name: /Suggest synonyms for 3 fields/ })).toBeInTheDocument();
    await waitFor(() => expect(suggestCalls).toHaveLength(1));
    expect(suggestCalls[0]).toEqual({ mode: 'grounded' });
  });

  it('hides the banner without write permission, when every field has synonyms, and after dismissing it', async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <DatasetsReviewTab modelId={MODEL} document={makeDocument()} modelVersion={VERSION} canWrite={false} onChanged={vi.fn()} onReload={vi.fn()} />,
    );
    await screen.findByText(/You can read this model/);
    expect(screen.queryByRole('region', { name: 'Fields without synonyms' })).not.toBeInTheDocument();
    unmount();

    const doc = makeDocument();
    for (const ds of doc.semantic_model[0].datasets) for (const f of ds.fields as Record<string, unknown>[]) f.ai_context = { synonyms: ['x'] };
    const second = render(<DatasetsReviewTab modelId={MODEL} document={doc} modelVersion={VERSION} canWrite onChanged={vi.fn()} onReload={vi.fn()} />);
    await screen.findByRole('navigation', { name: 'Datasets' });
    expect(screen.queryByRole('region', { name: 'Fields without synonyms' })).not.toBeInTheDocument();
    second.unmount();

    renderTab();
    const banner = await screen.findByRole('region', { name: 'Fields without synonyms' });
    await user.click(within(banner).getByRole('button', { name: 'Hide for now' }));
    expect(screen.queryByRole('region', { name: 'Fields without synonyms' })).not.toBeInTheDocument();
  });

  it('groups results by dataset, preselects grounded, disables conflicts and names the user', async () => {
    renderDialog();
    const orders = await screen.findByRole('region', { name: 'Dataset orders' });
    const customers = screen.getByRole('region', { name: 'Dataset customers' });
    expect(within(orders).getByRole('group', { name: 'orders.ord_dt' })).toBeInTheDocument();
    expect(within(orders).getByRole('group', { name: 'orders.cust_seg_cd' })).toBeInTheDocument();
    expect(within(customers).getByRole('group', { name: 'customers.cust_nm' })).toBeInTheDocument();
    expect(within(orders).getByText('Order date')).toBeInTheDocument();

    expect(box(/^order date/)).toBeChecked();
    expect(box(/^booking date/)).not.toBeChecked();
    expect(within(within(orders).getByRole('group', { name: 'orders.ord_dt' })).getByText('Creative')).toBeInTheDocument();
    expect(box(/^booking date/)).toHaveAccessibleDescription('Used in travel retail.');

    const conflict = box(/^customer name/);
    expect(conflict).toBeDisabled();
    expect(conflict).not.toBeChecked();
    expect(screen.getByText('Used by customers.cust_nm')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save 4 synonyms' })).toBeEnabled();
    expect(screen.getByText(/6 suggested/)).toBeInTheDocument();
  });

  it('selects all and none per field and globally', async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByRole('region', { name: 'Dataset orders' });
    await user.click(screen.getByRole('button', { name: 'Select all for orders.ord_dt' }));
    expect(box(/^booking date/)).toBeChecked();
    expect(screen.getByRole('button', { name: 'Save 5 synonyms' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Select none for orders.ord_dt' }));
    expect(box(/^order date/)).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Save 2 synonyms' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Select none' }));
    expect(screen.getByRole('button', { name: 'Save 0 synonyms' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByRole('button', { name: 'Save 5 synonyms' })).toBeEnabled();
    // Conflicts never get selected
    expect(box(/^customer name/)).not.toBeChecked();
  });

  it('asks again in creative mode and passes the context through', async () => {
    const user = userEvent.setup();
    renderDialog({ context: 'Retail in Costa Rica', contextControl: <button type="button">Context</button> });
    await screen.findByRole('region', { name: 'Dataset orders' });
    expect(screen.getByRole('button', { name: 'Context' })).toBeInTheDocument();
    expect(suggestCalls[0]).toEqual({ mode: 'grounded', context: 'Retail in Costa Rica' });

    await user.click(box(/^booking date/));
    await user.click(screen.getByRole('button', { name: 'Creative' }));
    await waitFor(() => expect(suggestCalls).toHaveLength(2));
    expect(suggestCalls[1]).toEqual({ mode: 'creative', context: 'Retail in Costa Rica' });
    // The choice made before is kept
    expect(await screen.findByRole('checkbox', { name: /^booking date/ })).toBeChecked();
  });

  it('sends no context by default, and the override from the Context button when one is applied', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Suggest synonyms' }));
    const dialog = await screen.findByRole('dialog', { name: /Suggest synonyms for/ });
    await within(dialog).findByRole('region', { name: 'Dataset orders' });
    expect(suggestCalls).toEqual([{ mode: 'grounded' }]);

    await user.click(within(dialog).getByRole('button', { name: 'Context' }));
    const ctxDialog = await screen.findByRole('dialog', { name: /Generation context/ });
    await within(ctxDialog).findByTestId('context-text');
    await user.click(within(ctxDialog).getByRole('button', { name: 'Edit' }));
    await user.type(within(ctxDialog).getByRole('textbox', { name: 'Context' }), ' Codes are in Spanish.');
    await user.click(within(ctxDialog).getByRole('button', { name: 'Use for this request' }));

    expect(await within(dialog).findByRole('button', { name: 'Context, changed for this request' })).toBeInTheDocument();
    expect(within(dialog).getByTestId('context-override-dot')).toBeInTheDocument();
    await waitFor(() => expect(suggestCalls).toHaveLength(2));
    expect(suggestCalls[1]).toEqual({ mode: 'grounded', context: 'Amounts are in colones. Codes are in Spanish.' });
  });

  it('reset to the saved context asks again without a context', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Suggest synonyms' }));
    const dialog = await screen.findByRole('dialog', { name: /Suggest synonyms for/ });
    await within(dialog).findByRole('region', { name: 'Dataset orders' });

    const override = async (open: string) => {
      await user.click(await within(dialog).findByRole('button', { name: open }));
      const ctxDialog = await screen.findByRole('dialog', { name: /Generation context/ });
      await within(ctxDialog).findByTestId('context-text');
      await user.click(within(ctxDialog).getByRole('button', { name: 'Edit' }));
      return ctxDialog;
    };
    let ctxDialog = await override('Context');
    await user.type(within(ctxDialog).getByRole('textbox', { name: 'Context' }), ' x');
    await user.click(within(ctxDialog).getByRole('button', { name: 'Use for this request' }));
    await waitFor(() => expect(suggestCalls).toHaveLength(2));

    ctxDialog = await override('Context, changed for this request');
    await user.click(within(ctxDialog).getByRole('button', { name: /Reset to the saved context/ }));
    await user.click(within(ctxDialog).getByRole('button', { name: 'Use for this request' }));
    expect(await within(dialog).findByRole('button', { name: 'Context' })).toBeInTheDocument();
    await waitFor(() => expect(suggestCalls).toHaveLength(3));
    expect(suggestCalls[2]).toEqual({ mode: 'grounded' });
  });

  it('saves the ticked synonyms in one request with If-Match, then reports and refreshes', async () => {
    const user = userEvent.setup();
    const { onChanged } = renderTab();
    await user.click(await screen.findByRole('button', { name: 'Suggest synonyms' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Save 4 synonyms' }));

    await waitFor(() => expect(bulkCalls).toHaveLength(1));
    expect(bulkCalls[0].ifMatch).toBe(`"${VERSION}"`);
    expect(bulkCalls[0].body).toEqual({
      action: 'add_synonyms',
      items: [
        { elementId: 'f-1', synonyms: ['order date', 'purchase date'] },
        { elementId: 'f-3', synonyms: ['segment'] },
        { elementId: 'f-4', synonyms: ['client name'] },
      ],
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText('4 synonyms added to 3 fields')).toBeInTheDocument();
  });

  it('shows the stale-version message with Reload on a 409', async () => {
    const user = userEvent.setup();
    saveReply = () => HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 });
    const { onSaved, onReload, onClose } = renderDialog();
    await user.click(await screen.findByRole('button', { name: 'Save 4 synonyms' }));
    expect(await screen.findByText(/Someone changed this model since you opened it/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save 4 synonyms' })).toBeDisabled();
    expect(onSaved).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(onClose).toHaveBeenCalled();
    expect(onReload).toHaveBeenCalled();
  });

  it('says how long to wait on a 429, and retries', async () => {
    const user = userEvent.setup();
    suggestReply = () => HttpResponse.json({ code: 'TOO_MANY_REQUESTS', message: 'slow down', details: { retryAfterSeconds: 42 } }, { status: 429 });
    renderDialog();
    expect(await screen.findByText('Too many suggestion requests. Try again in 42 seconds.')).toBeInTheDocument();
    suggestReply = () => HttpResponse.json({ data: answer() });
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('region', { name: 'Dataset orders' })).toBeInTheDocument();
    expect(suggestCalls).toHaveLength(2);
  });

  it('shows an error with Retry when every batch failed', async () => {
    jobReply = async () => ({ jobId: 'job-1', mode: 'grounded', progress: { status: 'failed', errorCode: 'suggestions_failed' }, result: answer({ items: [] }) });
    renderDialog();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('could not suggest synonyms for any batch');
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save 0 synonyms' })).toBeDisabled();
  });

  it('lists skipped fields with a plain reason, fields with no suggestion and the truncated notice', async () => {
    suggestReply = () =>
      HttpResponse.json({
        data: answer({
          items: [{ elementId: 'f-1', dataset: 'orders', field: 'ord_dt', suggestions: [] }],
          skipped: [{ elementId: 'f-9', dataset: 'returns', field: 'ret_cd', reason: 'llm_error' }],
          truncated: true,
          fieldCount: 200,
        }),
      });
    renderDialog();
    expect(await screen.findByText('Showing the first 200 fields without synonyms. Save these, then suggest again for the rest.')).toBeInTheDocument();
    expect(screen.getByText('No suggestion for this field.')).toBeInTheDocument();
    const skipped = screen.getByRole('region', { name: 'Fields not covered' });
    expect(within(skipped).getByText('returns.ret_cd')).toBeInTheDocument();
    expect(within(skipped).getByText(/did not answer for this batch/)).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: /Suggest synonyms for 200 fields/ })).toBeInTheDocument();
  });

  it('is full screen on a phone with 44 px targets', async () => {
    restoreViewport?.();
    restoreViewport = mockViewportWidth(390);
    renderDialog();
    await screen.findByRole('region', { name: 'Dataset orders' });
    const paper = document.querySelector('.MuiDialog-paper');
    expect(paper).toHaveClass('MuiDialog-paperFullScreen');
    expect(screen.getByRole('button', { name: 'Close' })).toHaveStyle({ width: '44px', height: '44px' });
  });
});
