import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { ModelContextButton } from '../ModelContextButton';
import { useRegenerationFlow } from '../../regeneration/useRegenerationFlow';
import type { RegenerationTarget } from '../../regeneration/RegenerateDialog';
import { STALE_VERSION_MESSAGE } from '../../../../services/semanticModelElements';

vi.mock('../../AgentLog', () => ({ AgentLog: () => <div data-testid="agent-log" /> }));

const MODEL = 'model-1';
const VERSION = 9;
const CONTEXT = {
  semanticModelId: MODEL,
  context: 'Business domain. Retail sales warehouse for the EMEA team.',
  parts: [
    {
      id: 'p-1',
      kind: 'text',
      title: '',
      text: 'Business domain. Retail sales warehouse for the EMEA team.',
      addedBy: { id: 'u-1', name: 'María López' },
      addedAt: '2026-12-18T10:00:00.000Z',
    },
  ],
  length: 58,
  createdBy: { id: 'u-1', name: 'María López' },
  updatedBy: { id: 'u-2', name: 'Javier Castillo' },
  updatedAt: '2026-12-18T10:00:00.000Z',
  modelVersion: VERSION,
};

const part = (over: Record<string, unknown>) => ({ ...CONTEXT.parts[0], ...over });

/** Over 100,000 characters; set on the box directly, never typed. */
const LONG = `${'Amounts are in cents.\n'.repeat(5000)}END OF CONTEXT`;

let puts: { body: unknown; ifMatch: string | null }[] = [];
let runs: { body: unknown; ifMatch: string | null }[] = [];

function serve(
  put: () => Response = () => HttpResponse.json({ data: { ...CONTEXT, context: 'New text', length: 8, modelVersion: VERSION + 1, changed: true } }),
  read: object = CONTEXT,
) {
  puts = [];
  runs = [];
  server.use(
    http.get('*/api/semantic-models/:id/context', () => HttpResponse.json({ data: read })),
    http.put('*/api/semantic-models/:id/context', async ({ request }) => {
      puts.push({ body: await request.json(), ifMatch: request.headers.get('if-match') });
      return put();
    }),
    http.post('*/api/semantic-models/:id/runs', async ({ request }) => {
      runs.push({ body: await request.json(), ifMatch: request.headers.get('if-match') });
      return HttpResponse.json({ data: { id: 'run-9', status: 'pending' } }, { status: 201 });
    }),
    http.get('*/api/semantic-models/runs/:runId', () => HttpResponse.json({ data: { id: 'run-9', status: 'pending' } })),
  );
}

describe('model Context button (mock 04)', () => {
  beforeEach(() => serve());

  it('opens in read mode with the text, authors and length; Edit saves with If-Match', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(<ModelContextButton modelId={MODEL} modelName="Sales and customers" modelVersion={VERSION} canWrite onSaved={onSaved} onReload={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Context' }));
    const dialog = await screen.findByRole('dialog', { name: /Generation context/ });
    expect(within(dialog).getByText(/Sales and customers · sent with generation runs and suggestions/)).toBeInTheDocument();
    expect(await within(dialog).findByTestId('context-text')).toHaveTextContent('Retail sales warehouse for the EMEA team.');
    expect(within(dialog).getByText('Saved by María López')).toBeInTheDocument();
    expect(within(dialog).getByText('Edited by Javier Castillo · 18 Dec 2026')).toBeInTheDocument();
    expect(within(dialog).getByText('58 characters')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Edit' }));
    // From the header there is no "for this request" choice: Edit saves the model's context
    expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument();
    const box = within(dialog).getByRole('textbox', { name: 'Context' });
    await user.clear(box);
    await user.type(box, 'New text');
    expect(within(dialog).getByText('8 characters')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ body: { context: 'New text' }, ifMatch: `"${VERSION}"` });
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ modelVersion: VERSION + 1, context: 'New text' }));
    // Back to read mode with the stored text
    expect(await within(dialog).findByTestId('context-text')).toHaveTextContent('New text');
  });

  it('shows the shared stale-version message on 409 MODEL_VERSION_STALE', async () => {
    serve(() => HttpResponse.json({ statusCode: 409, code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 }));
    const user = userEvent.setup();
    const onReload = vi.fn();
    render(<ModelContextButton modelId={MODEL} modelName="Sales" modelVersion={VERSION - 1} canWrite onSaved={vi.fn()} onReload={onReload} />);
    await user.click(screen.getByRole('button', { name: 'Context' }));
    const dialog = await screen.findByRole('dialog', { name: /Generation context/ });
    await within(dialog).findByTestId('context-text');
    await user.click(within(dialog).getByRole('button', { name: 'Edit' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Context' }), ' More.');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(STALE_VERSION_MESSAGE);
    expect(puts[0].ifMatch).toBe(`"${VERSION - 1}"`);
    await user.click(within(alert).getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalled();
  });

  it('without write access the context is read only', async () => {
    const user = userEvent.setup();
    render(<ModelContextButton modelId={MODEL} modelName="Sales" modelVersion={VERSION} canWrite={false} onSaved={vi.fn()} onReload={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Context' }));
    const dialog = await screen.findByRole('dialog', { name: /Generation context/ });
    await within(dialog).findByTestId('context-text');
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  async function openModelDialog(user: ReturnType<typeof userEvent.setup>) {
    render(<ModelContextButton modelId={MODEL} modelName="Sales" modelVersion={VERSION} canWrite onSaved={vi.fn()} onReload={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Context' }));
    const dialog = await screen.findByRole('dialog', { name: /Generation context/ });
    await within(dialog).findByTestId('context-text');
    return dialog;
  }

  it('saves a context of over 100,000 characters whole, with no length limit on the box', async () => {
    const user = userEvent.setup();
    const dialog = await openModelDialog(user);
    await user.click(within(dialog).getByRole('button', { name: 'Edit' }));
    const box = within(dialog).getByRole('textbox', { name: 'Context' });
    expect(box).not.toHaveAttribute('maxlength');
    fireEvent.change(box, { target: { value: LONG } });
    expect(within(dialog).getByText(`${LONG.length.toLocaleString('en-US')} characters`)).toBeInTheDocument();
    expect(box).not.toHaveAttribute('aria-invalid', 'true');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(LONG.length).toBeGreaterThan(100_000);
    expect(puts[0].body).toEqual({ context: LONG });
  });

  it.each([
    [
      'several parts',
      [part({}), part({ id: 'p-2', text: 'Second part.' })],
      'This context has 2 parts, so it cannot be edited here: saving it as one text would lose them.',
    ],
    [
      'one file part',
      [part({ kind: 'file', title: 'glossary.md' })],
      'This context has a named part or a file, so it cannot be edited here: saving it as one text would lose its name.',
    ],
    [
      'one titled text part',
      [part({ title: 'Glossary' })],
      'This context has a named part or a file, so it cannot be edited here: saving it as one text would lose its name.',
    ],
  ])('is read only for a context of %s, and says why', async (_name, parts, message) => {
    serve(undefined, { ...CONTEXT, context: 'Joined text of the parts.', length: 25, parts });
    const user = userEvent.setup();
    const dialog = await openModelDialog(user);
    expect(within(dialog).getByTestId('context-text')).toHaveTextContent('Joined text of the parts.');
    expect(within(dialog).getByText('25 characters')).toBeInTheDocument();
    expect(within(dialog).getByRole('alert')).toHaveTextContent(message);
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('an answer without parts holds one text and can be edited', async () => {
    const { parts: _parts, ...withoutParts } = CONTEXT;
    serve(undefined, withoutParts);
    const user = userEvent.setup();
    const dialog = await openModelDialog(user);
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Edit' }));
    expect(within(dialog).getByRole('textbox', { name: 'Context' })).toHaveValue(CONTEXT.context);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body).toEqual({ context: CONTEXT.context });
  });

  it.each([
    ['413 with a proxy HTML page', () => new HttpResponse('<html><body>413 Request Entity Too Large</body></html>', { status: 413, headers: { 'Content-Type': 'text/html' } }), /too large to send in one request \(the limit is 20 MB\), so nothing was saved or started/],
    [
      '422 CONTEXT_EXCEEDS_MODEL_WINDOW',
      () => HttpResponse.json({ code: 'CONTEXT_EXCEEDS_MODEL_WINDOW', message: 'too big', details: { modelWindowTokens: 200000 } }, { status: 422 }),
      /does not fit the AI model, which reads at most 200,000 tokens in one call\. Knecta never cuts it/,
    ],
  ])('a save refused with %s says so and keeps the text', async (_name, respond, words) => {
    serve(respond);
    const user = userEvent.setup();
    const dialog = await openModelDialog(user);
    await user.click(within(dialog).getByRole('button', { name: 'Edit' }));
    const box = within(dialog).getByRole('textbox', { name: 'Context' });
    fireEvent.change(box, { target: { value: LONG } });
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(words);
    expect(box).toHaveValue(LONG);
  });
});

function Harness({ target }: { target: RegenerationTarget }) {
  const flow = useRegenerationFlow({ modelId: MODEL, modelVersion: VERSION, failedTables: [], onFinished: vi.fn() });
  return (
    <>
      <button onClick={() => flow.start(target)}>open</button>
      {flow.dialogs}
    </>
  );
}

describe('regenerate with context (mock 05)', () => {
  beforeEach(() => serve());

  it("names the model's context and sends no context fields when it is kept", async () => {
    const user = userEvent.setup();
    render(<Harness target={{ scope: 'datasets', datasets: ['orders'] }} />);
    await user.click(screen.getByRole('button', { name: 'open' }));
    const dialog = await screen.findByRole('dialog', { name: 'Regenerate orders' });
    await waitFor(() =>
      expect(within(dialog).getByTestId('regenerate-context-line')).toHaveTextContent("Model's context · edited by Javier Castillo, 18 Dec 2026"),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].body).toEqual({ scope: 'datasets', datasets: ['orders'], includeMetrics: false });
  });

  it('an override for this run sends contextMode override with the text', async () => {
    const user = userEvent.setup();
    render(<Harness target={{ scope: 'datasets', datasets: ['orders'] }} />);
    await user.click(screen.getByRole('button', { name: 'open' }));
    const dialog = await screen.findByRole('dialog', { name: 'Regenerate orders' });
    await user.click(within(dialog).getByRole('button', { name: 'Context' }));
    const ctxDialog = await screen.findByRole('dialog', { name: /Generation context/ });
    await within(ctxDialog).findByTestId('context-text');
    await user.click(within(ctxDialog).getByRole('button', { name: 'Edit' }));
    const box = within(ctxDialog).getByRole('textbox', { name: 'Context' });
    await user.clear(box);
    await user.type(box, 'Amounts are in cents.');
    await user.click(within(ctxDialog).getByRole('button', { name: 'Use for this request' }));

    expect(await within(dialog).findByRole('button', { name: 'Context, changed for this request' })).toBeInTheDocument();
    expect(within(dialog).getByTestId('regenerate-context-line')).toHaveTextContent('Your context for this request');
    await user.click(within(dialog).getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].body).toEqual({ scope: 'datasets', datasets: ['orders'], includeMetrics: false, contextMode: 'override', context: 'Amounts are in cents.' });
    expect(runs[0].ifMatch).toBe(`"${VERSION}"`);
    expect(puts).toHaveLength(0);
  });

  it("\"Save as the model's context\" sends saveContext with the run (no separate PUT)", async () => {
    const user = userEvent.setup();
    render(<Harness target={{ scope: 'datasets', datasets: ['orders'] }} />);
    await user.click(screen.getByRole('button', { name: 'open' }));
    const dialog = await screen.findByRole('dialog', { name: 'Regenerate orders' });
    await user.click(within(dialog).getByRole('button', { name: 'Context' }));
    const ctxDialog = await screen.findByRole('dialog', { name: /Generation context/ });
    await within(ctxDialog).findByTestId('context-text');
    await user.click(within(ctxDialog).getByRole('button', { name: 'Edit' }));
    await user.type(within(ctxDialog).getByRole('textbox', { name: 'Context' }), ' Status codes follow the order lifecycle.');
    await user.click(within(ctxDialog).getByRole('radio', { name: /Save as the model's context/ }));
    await user.click(within(ctxDialog).getByRole('button', { name: 'Save and use for this run' }));

    await within(dialog).findByRole('button', { name: 'Context, changed for this request' });
    await user.click(within(dialog).getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].body).toEqual({
      scope: 'datasets',
      datasets: ['orders'],
      includeMetrics: false,
      contextMode: 'override',
      context: `${CONTEXT.context} Status codes follow the order lifecycle.`,
      saveContext: true,
    });
    expect(puts).toHaveLength(0);
  });

  it('reset returns to the saved context, which runs as the model context', async () => {
    const user = userEvent.setup();
    render(<Harness target={{ scope: 'datasets', datasets: ['orders'] }} />);
    await user.click(screen.getByRole('button', { name: 'open' }));
    const dialog = await screen.findByRole('dialog', { name: 'Regenerate orders' });
    await user.click(within(dialog).getByRole('button', { name: 'Context' }));
    const ctxDialog = await screen.findByRole('dialog', { name: /Generation context/ });
    await within(ctxDialog).findByTestId('context-text');
    await user.click(within(ctxDialog).getByRole('button', { name: 'Edit' }));
    await user.type(within(ctxDialog).getByRole('textbox', { name: 'Context' }), ' x');
    await user.click(within(ctxDialog).getByRole('button', { name: /Reset to the saved context/ }));
    expect(within(ctxDialog).getByRole('textbox', { name: 'Context' })).toHaveValue(CONTEXT.context);
    await user.click(within(ctxDialog).getByRole('button', { name: 'Use for this request' }));
    expect(await within(dialog).findByRole('button', { name: 'Context' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].body).toEqual({ scope: 'datasets', datasets: ['orders'], includeMetrics: false });
  });

  async function openRequestContext(user: ReturnType<typeof userEvent.setup>) {
    render(<Harness target={{ scope: 'datasets', datasets: ['orders'] }} />);
    await user.click(screen.getByRole('button', { name: 'open' }));
    const dialog = await screen.findByRole('dialog', { name: 'Regenerate orders' });
    await user.click(within(dialog).getByRole('button', { name: 'Context' }));
    const ctxDialog = await screen.findByRole('dialog', { name: /Generation context/ });
    await within(ctxDialog).findByTestId('context-text');
    await user.click(within(ctxDialog).getByRole('button', { name: 'Edit' }));
    return { dialog, ctxDialog };
  }

  it('sends an override of over 100,000 characters whole', async () => {
    const user = userEvent.setup();
    const { dialog, ctxDialog } = await openRequestContext(user);
    fireEvent.change(within(ctxDialog).getByRole('textbox', { name: 'Context' }), { target: { value: LONG } });
    await user.click(within(ctxDialog).getByRole('button', { name: 'Use for this request' }));
    await within(dialog).findByRole('button', { name: 'Context, changed for this request' });
    await user.click(within(dialog).getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].body).toEqual({ scope: 'datasets', datasets: ['orders'], includeMetrics: false, contextMode: 'override', context: LONG });
  });

  it.each([
    ['several parts', [part({}), part({ id: 'p-2' })]],
    ['one file part', [part({ kind: 'file', title: 'glossary.md' })]],
    ['one titled part', [part({ title: 'Glossary' })]],
  ])('does not offer to save over a context of %s; the override for this run still works', async (_name, parts) => {
    serve(undefined, { ...CONTEXT, parts });
    const user = userEvent.setup();
    const { dialog, ctxDialog } = await openRequestContext(user);
    expect(within(ctxDialog).getByRole('radio', { name: /Save as the model's context/ })).toBeDisabled();
    expect(within(ctxDialog).getByText(/Not offered here: the saved context has parts or files/)).toBeInTheDocument();
    expect(within(ctxDialog).getByRole('radio', { name: /Use for this request only/ })).toBeChecked();
    await user.type(within(ctxDialog).getByRole('textbox', { name: 'Context' }), ' Extra.');
    await user.click(within(ctxDialog).getByRole('button', { name: 'Use for this request' }));
    await within(dialog).findByRole('button', { name: 'Context, changed for this request' });
    await user.click(within(dialog).getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].body).toEqual({
      scope: 'datasets',
      datasets: ['orders'],
      includeMetrics: false,
      contextMode: 'override',
      context: `${CONTEXT.context} Extra.`,
    });
    expect(puts).toHaveLength(0);
  });
});
