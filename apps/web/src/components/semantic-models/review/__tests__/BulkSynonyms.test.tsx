/**
 * SMS.4 (#463) bulk synonyms on the Datasets tab: the banner (permission and
 * count from the document), the suggestion request (mode, context), results
 * grouped by dataset, conflicts disabled, select all / none, the save body
 * with If-Match, the stale 409, the 429 and 502 messages, skipped and
 * truncated, and the full-screen dialog on a phone. The background job (#827):
 * progress, closing and reopening, a job that runs already, stopping, a job
 * that ended early, a lost connection, and what the banner says.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { alpha, createTheme } from '@mui/material';

import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { aiBudget, serveBudget } from '../../../../__tests__/helpers/aiBudget';
import { DatasetsReviewTab } from '../DatasetsReviewTab';
import { BulkSynonymsDialog } from '../BulkSynonymsDialog';
import { synonymCoverage } from '../synonymCoverage';
import { useSynonymJob } from '../useSynonymJob';
import type { BulkSynonymsJob, BulkSynonymsResult } from '../../../../services/semanticModelBulkSynonyms';
import type { JobProgressView } from '../../../../types/jobProgress';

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

/** A job that is asking the model: 2 of 3 fields. */
function progress(over: Partial<JobProgressView> = {}): JobProgressView {
  return {
    kind: 'suggest_synonyms',
    status: 'running',
    percent: 65,
    stepIndex: 2,
    stepCount: 3,
    steps: [
      { key: 'read_fields', state: 'done', done: null, total: null, errorCode: null },
      { key: 'ask_model', state: 'running', done: 2, total: 3, errorCode: null },
      { key: 'check_suggestions', state: 'waiting', done: null, total: null, errorCode: null },
    ],
    startedAt: '2026-12-25T10:00:00Z',
    finishedAt: null,
    updatedAt: '2026-12-25T10:00:10Z',
    startedBy: { id: 'u-1', name: 'María López' },
    errorCode: null,
    canCancel: true,
    canRetry: false,
    ...over,
  };
}

const runningJob = (over: Partial<BulkSynonymsJob> = {}): BulkSynonymsJob => ({ jobId: 'job-1', mode: 'grounded', progress: progress(), result: null, ...over });
const endedJob = (over: Partial<JobProgressView> = {}, result: BulkSynonymsResult | null = answer()): BulkSynonymsJob =>
  runningJob({ progress: progress({ status: 'completed', percent: 100, canCancel: false, ...over }), result });

let suggestCalls: Record<string, unknown>[];
let bulkCalls: { body: Record<string, unknown>; ifMatch: string | null }[];
let suggestReply: () => Response;
let saveReply: () => Response;
/** The job of the request, ended. */
let jobReply: () => Promise<unknown>;
/** The latest job on the model; null: 404. */
let latestJob: BulkSynonymsJob | null;
let cancelCalls: number;

function serve() {
  suggestCalls = [];
  bulkCalls = [];
  latestJob = null;
  cancelCalls = 0;
  suggestReply = () => HttpResponse.json({ data: answer() });
  jobReply = async () => ({ ...endedJob(), mode: suggestCalls.at(-1)?.mode ?? 'grounded', result: (await suggestReply().json()).data });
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
      return HttpResponse.json({ data: { jobId: 'job-1', progress: progress() } }, { status: 202 });
    }),
    http.get('*/api/semantic-models/:id/suggestions/synonyms/latest', () =>
      latestJob ? HttpResponse.json({ data: latestJob }) : HttpResponse.json({ code: 'SUGGESTIONS_NOT_FOUND', message: 'none' }, { status: 404 }),
    ),
    http.post('*/api/semantic-models/:id/suggestions/synonyms/job-1/cancel', () => {
      cancelCalls += 1;
      return HttpResponse.json({ data: { jobId: 'job-1', progress: progress({ canCancel: false }) } }, { status: 202 });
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

/** The dialog with the job that the tab holds. */
function DialogWithJob(props: Omit<React.ComponentProps<typeof BulkSynonymsDialog>, 'jobs'>) {
  return <BulkSynonymsDialog {...props} jobs={useSynonymJob(props.modelId, true)} />;
}

function renderDialog(props: Partial<React.ComponentProps<typeof DialogWithJob>> = {}) {
  const onSaved = vi.fn();
  const onReload = vi.fn();
  const onClose = vi.fn();
  render(
    <DialogWithJob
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
    localStorage.clear();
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
    jobReply = async () => endedJob({ status: 'failed', errorCode: 'suggestions_failed' }, answer({ items: [] }));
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

  describe('as a background job (#827)', () => {
    /** Lets the next poll happen now. */
    const showTabAgain = () => act(async () => void document.dispatchEvent(new Event('visibilitychange')));

    it('shows the steps while it runs, then the suggestions', async () => {
      jobReply = async () => runningJob();
      renderDialog();
      const card = await screen.findByRole('region', { name: 'Synonym suggestions' });
      expect(within(card).getByText('65%')).toBeInTheDocument();
      expect(within(card).getByRole('status')).toHaveTextContent('Step 2 of 3: Ask the AI model');
      expect(within(card).getByText('2 of 3 fields')).toBeInTheDocument();
      expect(within(card).getByText(/You can close this window: the suggestions are kept/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Save/ })).not.toBeInTheDocument();

      jobReply = async () => endedJob();
      await showTabAgain();
      expect(await screen.findByRole('region', { name: 'Dataset orders' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save 4 synonyms' })).toBeEnabled();
    });

    it('goes on when the dialog is closed; the banner says so, and opening it again asks nothing', async () => {
      const user = userEvent.setup();
      jobReply = async () => runningJob();
      renderTab();
      await user.click(await screen.findByRole('button', { name: 'Suggest synonyms' }));
      latestJob = runningJob();
      const card = await screen.findByRole('region', { name: 'Synonym suggestions' });
      await user.click(within(card).getByRole('button', { name: 'Close' }));
      const banner = await screen.findByRole('region', { name: 'Synonym suggestions in progress' });
      expect(within(banner).getByText(/Suggesting synonyms · Step 2 of 3 · Ask the AI model/)).toBeInTheDocument();
      await user.click(within(banner).getByRole('button', { name: 'See progress' }));
      expect(await screen.findByRole('region', { name: 'Synonym suggestions' })).toBeInTheDocument();
      expect(cancelCalls).toBe(0);
      expect(suggestCalls).toHaveLength(1);
    });

    it('finds suggestions made earlier or in another browser, in their own mode', async () => {
      const user = userEvent.setup();
      latestJob = { ...endedJob(), mode: 'creative' };
      renderTab();
      const banner = await screen.findByRole('region', { name: 'Synonym suggestions waiting' });
      expect(within(banner).getByText('Synonyms for 3 fields are waiting for your review')).toBeInTheDocument();
      await user.click(within(banner).getByRole('button', { name: 'Review suggestions' }));
      expect(await screen.findByRole('region', { name: 'Dataset orders' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Creative' })).toHaveAttribute('aria-pressed', 'true');
      expect(suggestCalls).toHaveLength(0);

      await user.click(screen.getByRole('button', { name: 'Ask again' }));
      await waitFor(() => expect(suggestCalls).toEqual([{ mode: 'creative' }]));
    });

    it('asks for new ones once the suggestions were saved, though the API still has the job', async () => {
      const user = userEvent.setup();
      latestJob = endedJob();
      renderTab();
      await user.click(await screen.findByRole('button', { name: 'Review suggestions' }));
      await user.click(await screen.findByRole('button', { name: 'Save 4 synonyms' }));
      const banner = await screen.findByRole('region', { name: 'Fields without synonyms' });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(suggestCalls).toHaveLength(0);
      await user.click(within(banner).getByRole('button', { name: 'Suggest synonyms' }));
      await waitFor(() => expect(suggestCalls).toHaveLength(1));
    });

    it('does not count fields that got synonyms elsewhere as waiting', async () => {
      const doc = makeDocument();
      const [orders, customers] = doc.semantic_model[0].datasets;
      (orders.fields as Record<string, unknown>[])[0].ai_context = { synonyms: ['order date'] };
      (customers.fields as Record<string, unknown>[])[0].ai_context = { synonyms: ['client name'] };
      latestJob = endedJob();
      renderTab({ document: doc });
      expect(await screen.findByText('Synonyms for 1 field are waiting for your review')).toBeInTheDocument();
    });

    it('leaves out a field that is no longer in the model, so the save is not refused', async () => {
      const user = userEvent.setup();
      const doc = makeDocument();
      doc.semantic_model[0].datasets[1].fields = [];
      latestJob = endedJob();
      renderDialog({ document: doc });
      const gone = await screen.findByRole('region', { name: 'Fields not covered' });
      expect(within(gone).getByText('customers.cust_nm')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Save 3 synonyms' }));
      await waitFor(() => expect(bulkCalls).toHaveLength(1));
      expect((bulkCalls[0].body.items as { elementId: string }[]).map((i) => i.elementId)).toEqual(['f-1', 'f-3']);
    });

    it('remembers a hidden "waiting" banner, and keeps the suggestions', async () => {
      const user = userEvent.setup();
      latestJob = endedJob();
      const first = render(<DatasetsReviewTab modelId={MODEL} document={makeDocument()} modelVersion={VERSION} canWrite onChanged={vi.fn()} onReload={vi.fn()} />);
      const banner = await screen.findByRole('region', { name: 'Synonym suggestions waiting' });
      await user.click(within(banner).getByRole('button', { name: 'Hide for now' }));
      expect(screen.queryByRole('region', { name: /synonym/i })).not.toBeInTheDocument();
      first.unmount();

      renderTab();
      await user.click(await screen.findByRole('button', { name: 'Suggest synonyms' }));
      expect(await screen.findByRole('region', { name: 'Dataset orders' })).toBeInTheDocument();
      expect(suggestCalls).toHaveLength(0);
    });

    it('follows the job that runs already on SUGGESTIONS_RUNNING, and never cancels it', async () => {
      suggestReply = () => HttpResponse.json({ code: 'SUGGESTIONS_RUNNING', message: 'busy', details: { jobId: 'job-1' } }, { status: 409 });
      jobReply = async () => runningJob();
      renderDialog();
      expect(await screen.findByRole('region', { name: 'Synonym suggestions' })).toBeInTheDocument();
      expect(screen.getByText(/Suggestions you asked for before are still being made/)).toBeInTheDocument();
      expect(suggestCalls).toHaveLength(1);
      expect(cancelCalls).toBe(0);
    });

    it('looks for the job before asking again when the request got no answer', async () => {
      const user = userEvent.setup();
      suggestReply = () => HttpResponse.error() as unknown as Response;
      renderDialog();
      await screen.findByText(/Knecta could not be reached/);
      latestJob = endedJob();
      await user.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByRole('region', { name: 'Dataset orders' })).toBeInTheDocument();
      expect(suggestCalls).toHaveLength(1);
    });

    it('keeps the suggestions on screen when asking in the other mode is refused', async () => {
      const user = userEvent.setup();
      latestJob = endedJob();
      renderDialog();
      await screen.findByRole('region', { name: 'Dataset orders' });
      suggestReply = () => HttpResponse.json({ code: 'TOO_MANY_REQUESTS', message: 'slow down', details: { retryAfterSeconds: 42 } }, { status: 429 });
      await user.click(screen.getByRole('button', { name: 'Creative' }));
      expect(await screen.findByText(/Try again in 42 seconds/)).toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Dataset orders' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Grounded' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('asks before stopping, then shows what was answered and what was not asked about', async () => {
      const user = userEvent.setup();
      latestJob = runningJob();
      jobReply = async () => runningJob();
      renderDialog();
      await user.click(await screen.findByRole('button', { name: 'Stop' }));
      await user.click(within(await screen.findByRole('dialog', { name: 'Stop suggesting synonyms?' })).getByRole('button', { name: 'Keep going' }));
      expect(cancelCalls).toBe(0);

      jobReply = async () => endedJob({ status: 'cancelled', percent: 65 }, answer({ items: answer().items.slice(0, 1) }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stop suggesting synonyms?' })).not.toBeInTheDocument());
      await user.click(screen.getByRole('button', { name: 'Stop' }));
      await user.click(within(await screen.findByRole('dialog', { name: 'Stop suggesting synonyms?' })).getByRole('button', { name: 'Stop' }));
      expect(await screen.findByText(/You stopped this request\. The suggestions made before that are below\. 2 fields were not asked about/)).toBeInTheDocument();
      expect(cancelCalls).toBe(1);
      // By then the question has closed
      expect(await screen.findByRole('button', { name: 'Save 2 synonyms' })).toBeEnabled();
    });

    it('shows the suggestions of a job that failed on the way', async () => {
      latestJob = endedJob(
        { status: 'failed', errorCode: 'interrupted' },
        answer({ items: answer().items.slice(0, 1), skipped: [{ elementId: 'f-3', dataset: 'orders', field: 'cust_seg_cd', reason: 'llm_timeout' }] }),
      );
      renderDialog();
      expect(await screen.findByText(/Knecta restarted while it worked on these suggestions.*1 field was not asked about/)).toBeInTheDocument();
      expect(screen.getByText(/took too long for this batch/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save 2 synonyms' })).toBeEnabled();
      expect(suggestCalls).toHaveLength(0);
    });

    it('says on the tab that a job failed with nothing, and does not ask again by itself', async () => {
      const user = userEvent.setup();
      latestJob = endedJob({ status: 'failed', errorCode: 'llm_timeout' }, null);
      renderTab();
      const banner = await screen.findByRole('region', { name: 'Synonym suggestions failed' });
      expect(within(banner).getByText('The AI model took too long for every batch.')).toBeInTheDocument();
      await user.click(within(banner).getByRole('button', { name: 'Open' }));
      const dialog = await screen.findByRole('dialog');
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('Nothing was changed. Try again.');
      expect(suggestCalls).toHaveLength(0);
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(await screen.findByRole('region', { name: 'Fields without synonyms' })).toBeInTheDocument();
    });

    it('says that the connection is lost, and that the job goes on', async () => {
      latestJob = runningJob();
      renderDialog();
      await screen.findByRole('region', { name: 'Synonym suggestions' });
      server.use(http.get('*/api/semantic-models/:id/suggestions/synonyms/job-1', () => HttpResponse.json({ message: 'down' }, { status: 503 })));
      for (let i = 0; i < 3; i += 1) {
        await showTabAgain();
        await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
      }
      expect(await screen.findByText(/This does not stop the suggestions/)).toBeInTheDocument();
      expect(screen.getByText('2 of 3 fields')).toBeInTheDocument();
    });
  });
});

describe('Bulk synonyms at the daily AI budget (#998)', () => {
  beforeEach(() => {
    localStorage.clear();
    serve();
  });
  const STOPPED = { status: 'failed', errorCode: 'TOKEN_BUDGET_EXCEEDED' } as const;
  const stopCard = () => screen.findByRole('region', { name: 'Synonym suggestions' });

  it('says "Stopped" and why, with the retry off while the budget is used up', async () => {
    serveBudget(aiBudget());
    latestJob = endedJob(STOPPED, null);
    render(<DialogWithJob open modelId={MODEL} modelVersion={VERSION} document={makeDocument()} fieldCount={3} onClose={vi.fn()} onSaved={vi.fn()} onReload={vi.fn()} />);
    const card = await stopCard();
    expect(within(card).getByRole('status')).toHaveTextContent(
      "Stopped. It stopped because you reached today's AI budget. You can retry at 12:00 AM UTC. Nothing was changed.",
    );
    const retry = within(card).getByRole('button', { name: 'Retry' });
    await waitFor(() => expect(retry).toBeDisabled());
    expect(retry).toHaveAccessibleDescription('You can retry at 12:00 AM UTC.');
  });

  it('draws the card in the warning tone', async () => {
    serveBudget(aiBudget());
    latestJob = endedJob(STOPPED, null);
    render(<DialogWithJob open modelId={MODEL} modelVersion={VERSION} document={makeDocument()} fieldCount={3} onClose={vi.fn()} onSaved={vi.fn()} onReload={vi.fn()} />);
    // The tone colours the border: the warning colour of the theme (the wrapper has MUI's own), half through.
    expect(await stopCard()).toHaveStyle({ borderColor: alpha(createTheme().palette.warning.main, 0.5) });
  });

  it('keeps the suggestions of the answered fields, and asks again once the budget is open', async () => {
    const user = userEvent.setup();
    serveBudget(aiBudget({ state: 'ok', used: 0 }));
    latestJob = endedJob(STOPPED, answer());
    renderDialog();
    const card = await stopCard();
    expect(screen.getByText('booking date')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Ask again' })).toHaveLength(1);
    await user.click(within(card).getByRole('button', { name: 'Ask again' }));
    await waitFor(() => expect(suggestCalls).toHaveLength(1));
  });
});
