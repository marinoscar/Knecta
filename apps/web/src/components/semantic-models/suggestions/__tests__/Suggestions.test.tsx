import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

// CodeMirror measures text, which jsdom cannot: an editable textarea stands in.
vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { FieldPanel } from '../../review/FieldPanel';
import { DatasetEditor } from '../../authoring/dataset';
import { ModelContextInfoProvider, type ModelContextInfo } from '../../context/modelContextInfo';
import type { ModelElement } from '../../../../services/semanticModelElements';

const MODEL = 'model-1';
const VERSION = 7;
const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });

function makeDocument() {
  return {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'retail_sales',
        datasets: [
          {
            name: 'orders',
            source: 'retail.public.orders',
            primary_key: ['order_id'],
            description: 'One row per customer order.',
            ai_context: { synonyms: ['purchases'] },
            fields: [
              { name: 'order_id', expression: expr('order_id'), label: 'Order id' },
              {
                name: 'net_amt',
                expression: expr('net_amt'),
                label: 'Net amount',
                description: 'Order total after discounts, before tax.',
                ai_context: { synonyms: ['net amount'] },
              },
            ],
          },
        ],
      },
    ],
  };
}

const FIELD: ModelElement = {
  id: 'el-net',
  kind: 'field',
  key: 'orders.net_amt',
  name: 'net_amt',
  dataset: 'orders',
  summary: {},
  origin: 'generated',
  reviewStatus: 'needs_review',
  checkStatus: 'not_checked',
  reasonCode: null,
  evidence: {},
  inModel: true,
  editedByUser: false,
  decidedByUserId: null,
  decidedAt: null,
  runId: 'run-1',
  updatedAt: '2026-12-18T10:00:00.000Z',
};

const SYNONYMS = {
  suggestions: [
    { text: 'revenue', kind: 'grounded', reason: 'From the column comment "net revenue per order".' },
    { text: 'net sales', kind: 'grounded', reason: 'Matches the description.' },
    { text: 'sales amount', kind: 'creative', reason: 'Wording finance teams use.' },
    { text: 'gross sales', kind: 'grounded', reason: 'A sales word.', conflict: { kind: 'field', name: 'orders.gross_amt', matchedOn: 'synonym' } },
  ],
  contextUsed: 'model',
  traceId: 't-1',
};

const DESCRIPTIONS = {
  suggestions: [
    { text: 'Order total in EUR after line discounts and before tax.', kind: 'grounded', reason: 'From the column comment.' },
    { text: 'Net value of the order in EUR.', kind: 'grounded', reason: 'From the name and datatype.' },
    { text: 'The money an order brings in once discounts are taken off.', kind: 'creative', reason: 'Says more than the data shows.' },
  ],
  contextUsed: 'none',
  traceId: 't-2',
};

const SAVED_CONTEXT = {
  semanticModelId: MODEL,
  context: 'Retail sales warehouse for the EMEA team. Amounts are in EUR.',
  length: 61,
  createdBy: { id: 'u-1', name: 'María López' },
  updatedBy: { id: 'u-2', name: 'Javier Castillo' },
  updatedAt: '2026-12-18T10:00:00.000Z',
  modelVersion: VERSION,
};

let suggestionBodies: Record<string, unknown>[] = [];
let patches: number;
let puts: { body: unknown; ifMatch: string | null }[] = [];

function serve(opts: { suggest?: () => Response } = {}) {
  suggestionBodies = [];
  patches = 0;
  puts = [];
  server.use(
    http.post('*/api/semantic-models/:id/elements/:elementId/suggestions', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      suggestionBodies.push(body);
      if (opts.suggest) return opts.suggest();
      return HttpResponse.json({ data: body.target === 'description' ? DESCRIPTIONS : SYNONYMS });
    }),
    http.patch('*/api/semantic-models/:id', () => {
      patches += 1;
      return HttpResponse.json({ data: { id: MODEL, modelVersion: VERSION + 1 } });
    }),
    http.get('*/api/semantic-models/:id/context', () => HttpResponse.json({ data: SAVED_CONTEXT })),
    http.put('*/api/semantic-models/:id/context', async ({ request }) => {
      const body = (await request.json()) as { parts: { text: string }[] };
      puts.push({ body, ifMatch: request.headers.get('if-match') });
      const context = body.parts.map((p) => p.text).join('\n\n');
      return HttpResponse.json({
        data: { ...SAVED_CONTEXT, context, length: context.length, updatedBy: { id: 'u-3', name: 'Ana Ruiz' }, modelVersion: VERSION + 1, changed: true },
      });
    }),
  );
}

const onContextSaved = vi.fn();
const INFO: ModelContextInfo = { modelId: MODEL, modelName: 'Sales and customers', modelVersion: VERSION, hasContext: true, canWrite: true, onContextSaved };

function renderPanel() {
  return render(
    <ModelContextInfoProvider value={INFO}>
      <FieldPanel
        modelId={MODEL}
        document={makeDocument()}
        modelVersion={VERSION}
        field={FIELD}
        canWrite
        onSaved={vi.fn()}
        onReload={vi.fn()}
        onClose={vi.fn()}
        onDirtyChange={vi.fn()}
      />
    </ModelContextInfoProvider>,
  );
}

describe('field suggestions (SMS.3)', () => {
  beforeEach(() => {
    serve();
    onContextSaved.mockReset();
  });

  it('suggests synonyms: tags, a disabled conflict, and "Add selected" fills the form without saving', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Suggest synonyms' }));

    const panel = await screen.findByRole('region', { name: 'Suggested synonyms' });
    await within(panel).findByText('revenue');
    expect(suggestionBodies[0]).toEqual({ target: 'synonyms', mode: 'grounded' });

    // Creative tag on the creative one (copper), Grounded on the others
    const creativeRow = within(panel).getByText('sales amount').closest('li')!;
    expect(within(creativeRow).getByText('Creative')).toBeInTheDocument();
    expect(within(within(panel).getByText('revenue').closest('li')!).getByText('Grounded')).toBeInTheDocument();

    // Conflict: disabled, with who uses it
    const conflictRow = within(panel).getByText('gross sales').closest('li')!;
    expect(within(conflictRow).getByRole('checkbox')).toBeDisabled();
    expect(within(conflictRow).getByText(/Used by/)).toHaveTextContent('Used by orders.gross_amt as its synonym');

    const addButton = within(panel).getByRole('button', { name: 'Add selected (0)' });
    expect(addButton).toBeDisabled();
    await user.click(within(within(panel).getByText('revenue').closest('li')!).getByRole('checkbox'));
    await user.click(within(creativeRow).getByRole('checkbox'));
    await user.click(within(panel).getByRole('button', { name: 'Add selected (2)' }));

    // In the form as chips; the panel closes; nothing was written
    expect(screen.queryByRole('region', { name: 'Suggested synonyms' })).not.toBeInTheDocument();
    const form = screen.getByRole('form', { name: 'Edit orders.net_amt' });
    expect(within(form).getByText('revenue')).toBeInTheDocument();
    expect(within(form).getByText('sales amount')).toBeInTheDocument();
    expect(within(form).getByText('net amount')).toBeInTheDocument();
    expect(patches).toBe(0);
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('asks again in Creative mode when the switch changes', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Suggest synonyms' }));
    const panel = await screen.findByRole('region', { name: 'Suggested synonyms' });
    await within(panel).findByText('revenue');
    await user.click(within(panel).getByRole('button', { name: /Creative/ }));
    await waitFor(() => expect(suggestionBodies).toHaveLength(2));
    expect(suggestionBodies[1]).toEqual({ target: 'synonyms', mode: 'creative' });
  });

  it('suggests descriptions: choose one, edit it, and "Use this description" fills the form', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Suggest a description' }));
    const panel = await screen.findByRole('region', { name: 'Suggested descriptions' });
    await within(panel).findByText('Net value of the order in EUR.');
    expect(suggestionBodies[0]).toEqual({ target: 'description', mode: 'grounded' });
    expect(within(panel).getByText('Current description')).toBeInTheDocument();

    await user.click(within(panel).getByRole('radio', { name: 'Option 2' }));
    const box = within(panel).getByRole('textbox', { name: 'Description option 2' });
    await user.clear(box);
    await user.type(box, 'Net value of the order in EUR, before VAT.');
    expect(within(panel).getByText('Edited by you')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Use this description' }));

    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('Net value of the order in EUR, before VAT.');
    expect(patches).toBe(0);
  });

  it('shows the wait time after too many requests (429) and offers "Suggest again"', async () => {
    serve({
      suggest: () =>
        HttpResponse.json({ statusCode: 429, code: 'TOO_MANY_REQUESTS', message: 'Too many suggestion requests', details: { retryAfterSeconds: 42 } }, { status: 429 }),
    });
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Suggest synonyms' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Too many suggestion requests. Try again in 42 seconds.');
    await user.click(within(alert).getByRole('button', { name: 'Suggest again' }));
    await waitFor(() => expect(suggestionBodies).toHaveLength(2));
  });

  it('shows an error banner when the AI cannot be reached (502)', async () => {
    serve({ suggest: () => HttpResponse.json({ statusCode: 502, code: 'SUGGESTIONS_FAILED', message: 'failed' }, { status: 502 }) });
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Suggest a description' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The AI could not be reached for suggestions');
  });

  it('context for this request only: sends it as an override and marks the Context button', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Suggest synonyms' }));
    const panel = await screen.findByRole('region', { name: 'Suggested synonyms' });
    await within(panel).findByText('revenue');

    await user.click(within(panel).getByRole('button', { name: 'Context' }));
    const dialog = await screen.findByRole('dialog', { name: /Generation context/ });
    // Read mode first: the text and who saved and edited it
    expect(await within(dialog).findByText(/Retail sales warehouse/)).toBeInTheDocument();
    expect(within(dialog).getByText('Saved by María López')).toBeInTheDocument();
    expect(within(dialog).getByText(/Edited by Javier Castillo · Dec 18, 2026/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Edit' }));
    expect(within(dialog).getByRole('radio', { name: /Use for this request only/ })).toBeChecked();
    const box = within(dialog).getByRole('textbox', { name: 'Context' });
    await user.clear(box);
    await user.type(box, 'UK stores say turnover.');
    await user.click(within(dialog).getByRole('button', { name: 'Use for this request' }));

    await waitFor(() => expect(suggestionBodies).toHaveLength(2));
    expect(suggestionBodies[1]).toEqual({ target: 'synonyms', mode: 'grounded', context: 'UK stores say turnover.' });
    expect(puts).toHaveLength(0);
    // The dialog's closing transition hides the page from the accessibility tree for a moment
    expect(await within(panel).findByRole('button', { name: 'Context, changed for this request' })).toBeInTheDocument();
    expect(within(panel).getByTestId('context-override-dot')).toBeInTheDocument();
  });

  it("context saved as the model's: PUT with If-Match, then suggestions read the model's context", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Suggest synonyms' }));
    const panel = await screen.findByRole('region', { name: 'Suggested synonyms' });
    await within(panel).findByText('revenue');

    await user.click(within(panel).getByRole('button', { name: 'Context' }));
    const dialog = await screen.findByRole('dialog', { name: /Generation context/ });
    await within(dialog).findByText(/Retail sales warehouse/);
    await user.click(within(dialog).getByRole('button', { name: 'Edit' }));
    const box = within(dialog).getByRole('textbox', { name: 'Context' });
    await user.type(box, ' Net means after discounts.');
    await user.click(within(dialog).getByRole('radio', { name: /Save as the model's context/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Save and use' }));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].ifMatch).toBe(`"${VERSION}"`);
    expect(puts[0].body).toEqual({ parts: [{ kind: 'text', title: '', text: `${SAVED_CONTEXT.context} Net means after discounts.` }] });
    expect(onContextSaved).toHaveBeenCalledWith(expect.objectContaining({ modelVersion: VERSION + 1 }));
    await waitFor(() => expect(suggestionBodies).toHaveLength(2));
    expect(suggestionBodies[1]).toEqual({ target: 'synonyms', mode: 'grounded' });
    expect(await within(panel).findByRole('button', { name: 'Context' })).toBeInTheDocument();
  });

  it('dataset editor: suggested synonyms are added as chips', async () => {
    const user = userEvent.setup();
    render(
      <DatasetEditor
        modelId={MODEL}
        modelVersion={VERSION}
        document={makeDocument()}
        source={null}
        opened={{
          element: { id: 'el-orders', kind: 'dataset', key: 'orders', name: 'orders', reviewStatus: 'needs_review', checkStatus: 'not_checked', inModel: true } as ModelElement,
          fragment: makeDocument().semantic_model[0].datasets[0],
        }}
        canWrite
        onClose={vi.fn()}
        onSaved={vi.fn()}
        onReload={vi.fn()}
      />,
    );
    await user.click(await screen.findByRole('button', { name: 'Suggest synonyms' }));
    const panel = await screen.findByRole('region', { name: 'Suggested synonyms' });
    await user.click(within((await within(panel).findByText('net sales')).closest('li')!).getByRole('checkbox'));
    await user.click(within(panel).getByRole('button', { name: 'Add selected (1)' }));
    for (const name of ['purchases', 'net sales']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(patches).toBe(0);
  });

  describe('on a phone', () => {
    let restore: () => void;
    beforeEach(() => {
      restore = mockViewportWidth(390);
    });
    afterEach(() => restore());

    it('shows the suggestions in a bottom sheet', async () => {
      const user = userEvent.setup();
      renderPanel();
      await user.click(screen.getByRole('button', { name: 'Suggest synonyms' }));
      await screen.findByText('revenue');
      const sheet = document.querySelector('.MuiDrawer-paperAnchorBottom') as HTMLElement;
      expect(sheet).not.toBeNull();
      expect(within(sheet).getByText('Suggested synonyms')).toBeInTheDocument();
      expect(within(sheet).getByRole('button', { name: 'Add selected (0)' })).toBeInTheDocument();
      expect(within(sheet).getByRole('button', { name: 'Context' })).toBeInTheDocument();
    });
  });
});
