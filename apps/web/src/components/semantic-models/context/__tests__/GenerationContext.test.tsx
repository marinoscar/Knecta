import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { ModelContextButton } from '../ModelContextButton';
import { GenerationContextDialog } from '../GenerationContextDialog';
import { useRegenerationFlow } from '../../regeneration/useRegenerationFlow';
import type { RegenerationTarget } from '../../regeneration/RegenerateDialog';
import { STALE_VERSION_MESSAGE } from '../../../../services/semanticModelElements';

vi.mock('../../runs/RunProgressView', () => ({ RunProgressView: () => <div data-testid="run-view" /> }));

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
    expect(within(dialog).getByText('Edited by Javier Castillo · Dec 18, 2026')).toBeInTheDocument();
    expect(within(dialog).getByText('58 characters')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Edit' }));
    // From the header there is no "for this request" choice: Edit saves the model's context
    expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument();
    const box = within(dialog).getByRole('textbox', { name: 'Context' });
    await user.clear(box);
    await user.type(box, 'New text');
    // There is no length limit, so nothing counts characters while writing
    expect(within(dialog).queryByText(/characters/i)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ body: { parts: [{ id: 'p-1', kind: 'text', title: '', text: 'New text' }] }, ifMatch: `"${VERSION}"` });
    // With what was stored before, so the page can mark what is new (#1341)
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ modelVersion: VERSION + 1, context: 'New text' }), expect.objectContaining({ modelVersion: VERSION }));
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
    expect(within(dialog).queryByText(/characters/i)).not.toBeInTheDocument();
    expect(box).not.toHaveAttribute('aria-invalid', 'true');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(LONG.length).toBeGreaterThan(100_000);
    expect(puts[0].body).toEqual({ parts: [{ id: 'p-1', kind: 'text', title: '', text: LONG }] });
  });

  // A typed text is sent with its words; a stored file by its id alone
  const sent = (id: string, over: { title?: string; text?: string } = {}) => ({ id, kind: 'text', title: '', text: CONTEXT.context, ...over });

  it.each([
    ['several parts', [part({}), part({ id: 'p-2', text: 'Second part.' })], CONTEXT.context, ['Another text'], [], [sent('p-1'), sent('p-2', { text: 'Second part.' })]],
    ['one file part', [part({ kind: 'file', title: 'glossary.md' })], '', [], ['glossary.md'], [{ id: 'p-1' }]],
    ['one titled text part', [part({ title: 'Glossary' })], '', ['Glossary'], [], [sent('p-1', { title: 'Glossary' })]],
  ])('edits a context of %s and saves every part with its id', async (_name, parts, main, texts, files, saved) => {
    serve(undefined, { ...CONTEXT, context: 'Joined text of the parts.', length: 25, parts });
    const user = userEvent.setup();
    const dialog = await openModelDialog(user);
    expect(within(dialog).getByTestId('context-text')).toHaveTextContent('Joined text of the parts.');
    expect(within(dialog).getByText('25 characters')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Edit' }));
    expect(within(dialog).getByRole('textbox', { name: 'Context' })).toHaveValue(main);
    // Other typed texts are boxes among the notes, files are rows of their own list; both say who added them
    const notes = within(dialog).getByRole('region', { name: 'Your notes' });
    texts.forEach((name) => {
      expect(within(notes).getByRole('textbox', { name })).toBeInTheDocument();
      expect(notes).toHaveTextContent(`${name} · added by María López`);
    });
    const list = within(dialog).queryByRole('list', { name: 'Added to the context' });
    const rows = list ? within(list).getAllByRole('listitem') : [];
    expect(rows).toHaveLength(files.length);
    files.forEach((name, i) => {
      expect(rows[i]).toHaveTextContent(`${name} · `);
      expect(rows[i]).toHaveTextContent('added by María López');
    });
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ body: { parts: saved }, ifMatch: `"${VERSION}"` });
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
    expect(puts[0].body).toEqual({ parts: [{ kind: 'text', title: '', text: CONTEXT.context }] });
  });

  it.each([
    ['413 with a proxy HTML page', () => new HttpResponse('<html><body>413 Request Entity Too Large</body></html>', { status: 413, headers: { 'Content-Type': 'text/html' } }), /too large to send in one request \(the limit is 20 MB\), so nothing was saved or started/],
    [
      '422 CONTEXT_EXCEEDS_MODEL_WINDOW',
      () => HttpResponse.json({ code: 'CONTEXT_EXCEEDS_MODEL_WINDOW', message: 'too big', details: { modelWindowTokens: 200000 } }, { status: 422 }),
      /does not fit the AI model, which reads at most 200,000 tokens in one call, so nothing was sent\. Shorten the context, or ask an administrator for a model that reads more\./,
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

/** One file uploaded to the model and read at once. */
function serveUpload(fileId: string, fileName: string) {
  server.use(
    http.post('*/api/semantic-models/:id/context/files', () => HttpResponse.json({ data: { fileId, jobId: 'job-1', progress: null } }, { status: 202 })),
    http.get('*/api/semantic-models/:id/context/files/:fileId', () =>
      HttpResponse.json({
        data: { fileId, jobId: 'job-1', staged: true, kind: 'file', fileName, mime: 'text/plain', bytes: 6, pages: null, pagesRead: null, pagesWithoutText: null, chars: 6, words: 1, readStatus: 'read', readCode: null, progress: null },
      }),
    ),
  );
}

describe('model Context dialog with files (#643)', () => {
  beforeEach(() => serve());
  const glossary = part({ id: 'p-2', kind: 'file', title: 'glossary.md', text: '# Glossary' });

  async function edit(user: ReturnType<typeof userEvent.setup>) {
    render(<ModelContextButton modelId={MODEL} modelName="Sales" modelVersion={VERSION} canWrite onSaved={vi.fn()} onReload={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Context' }));
    const dialog = await screen.findByRole('dialog', { name: /Generation context/ });
    await within(dialog).findByTestId('context-text');
    await user.click(within(dialog).getByRole('button', { name: 'Edit' }));
    return dialog;
  }

  it('saves the parts it keeps and an uploaded file, each file by its id alone', async () => {
    serve(undefined, { ...CONTEXT, parts: [part({}), glossary, part({ id: 'p-3', kind: 'file', title: 'codes.csv', text: 'a,b' })] });
    serveUpload('p-9', 'rules.txt');
    const user = userEvent.setup();
    const dialog = await edit(user);
    await user.upload(within(dialog).getByLabelText('Files to add') as HTMLInputElement, new File(['Cents.'], 'rules.txt'));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled(), { timeout: 4000 });
    await user.click(within(dialog).getByRole('button', { name: 'Remove glossary.md' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body).toEqual({ parts: [{ id: 'p-1', kind: 'text', title: '', text: CONTEXT.context }, { id: 'p-3' }, { id: 'p-9' }] });
  });

  it('cannot be saved while a file is read, and Cancel takes the uploaded file back', async () => {
    const removed: string[] = [];
    serveUpload('p-9', 'manual.pdf');
    let done = false;
    server.use(
      http.get('*/api/semantic-models/:id/context/files/:fileId', () =>
        HttpResponse.json({
          data: { fileId: 'p-9', jobId: 'job-1', staged: true, kind: 'file', fileName: 'manual.pdf', mime: 'application/pdf', bytes: 6, pages: 3, pagesRead: 1, pagesWithoutText: null, chars: null, words: null, readStatus: done ? 'read' : null, readCode: null, progress: null },
        }),
      ),
      http.delete('*/api/semantic-models/:id/context/files/:fileId', ({ params }) => {
        removed.push(String(params.fileId));
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    const dialog = await edit(user);
    await user.upload(within(dialog).getByLabelText('Files to add') as HTMLInputElement, new File(['%PDF'], 'manual.pdf'));
    const save = within(dialog).getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    expect(save).toHaveAccessibleDescription('You can save when the file is read.');
    await within(dialog).findByText('Reading page 1 of 3', {}, { timeout: 4000 });
    expect(save).toBeDisabled();
    done = true;
    await waitFor(() => expect(save).toBeEnabled(), { timeout: 4000 });
    expect(within(dialog).queryByText(/You can save when/)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(removed).toEqual(['p-9']));
    expect(puts).toHaveLength(0);
  });

  it('over the window it says so, and the model context can still be saved', async () => {
    server.use(
      http.post('*/api/semantic-models/context/measure', () =>
        HttpResponse.json({ data: { characters: 9, tokensEstimate: 300000, estimateMethod: 'characters_per_4', modelWindowTokens: 200000, share: 1.5, fitsOneCall: false, perRunCalls: null, perRunTokensEstimate: null } }),
      ),
    );
    const user = userEvent.setup();
    const dialog = await edit(user);
    expect(await within(dialog).findByText(/too large for the AI model.*You can save it, but AI runs and suggestions are refused/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
  });

  it('a request that saves at once (suggestions) keeps files as files', async () => {
    const onApply = vi.fn();
    const user = userEvent.setup();
    render(<GenerationContextDialog open modelId={MODEL} purpose="request" saveNow canEdit onClose={vi.fn()} onApply={onApply} />);
    const dialog = await screen.findByRole('dialog', { name: /Generation context/ });
    await within(dialog).findByTestId('context-text');
    await user.click(within(dialog).getByRole('button', { name: 'Edit' }));
    await user.upload(within(dialog).getByLabelText('Text files to add') as HTMLInputElement, new File(['Cents.'], 'rules.txt'));
    await within(dialog).findByRole('button', { name: 'Remove rules.txt' });
    await user.click(within(dialog).getByRole('radio', { name: /Save as the model's context/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Save and use' }));
    await waitFor(() => expect(onApply).toHaveBeenCalledWith({ override: null, save: true }));
    expect(puts[0].body).toEqual({
      parts: [
        { id: 'p-1', kind: 'text', title: '', text: CONTEXT.context },
        { kind: 'file', title: 'rules.txt', text: 'Cents.' },
      ],
    });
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
      expect(within(dialog).getByTestId('regenerate-context-line')).toHaveTextContent("Model's context · edited by Javier Castillo, Dec 18, 2026"),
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

  it('joins an added file into the override, and does not offer to save it', async () => {
    const user = userEvent.setup();
    const { dialog, ctxDialog } = await openRequestContext(user);
    await user.click(within(ctxDialog).getByRole('radio', { name: /Save as the model's context/ }));
    await user.upload(within(ctxDialog).getByLabelText('Text files to add') as HTMLInputElement, new File(['Cents.'], 'rules.txt'));
    await within(ctxDialog).findByRole('button', { name: 'Remove rules.txt' });
    expect(within(ctxDialog).getByRole('radio', { name: /Save as the model's context/ })).toBeDisabled();
    expect(within(ctxDialog).getByRole('radio', { name: /Use for this request only/ })).toBeChecked();
    expect(within(ctxDialog).getByText(/Not offered here with files: a run saves one text/)).toBeInTheDocument();
    await user.click(within(ctxDialog).getByRole('button', { name: 'Use for this request' }));
    await within(dialog).findByRole('button', { name: 'Context, changed for this request' });

    // Edited again, the file is still a file
    await user.click(within(dialog).getByRole('button', { name: 'Context, changed for this request' }));
    const again = await screen.findByRole('dialog', { name: /Generation context/ });
    await user.click(await within(again).findByRole('button', { name: 'Edit' }));
    expect(within(again).getByRole('textbox', { name: 'Context' })).toHaveValue(CONTEXT.context);
    expect(within(again).getByRole('button', { name: 'Remove rules.txt' })).toBeInTheDocument();
    await user.click(within(again).getByRole('button', { name: 'Use for this request' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Generation context/ })).not.toBeInTheDocument());

    await user.click(within(dialog).getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].body).toEqual({
      scope: 'datasets',
      datasets: ['orders'],
      includeMetrics: false,
      contextMode: 'override',
      context: `${CONTEXT.context}\n\n### File: rules.txt\nCents.`,
    });
    expect(puts).toHaveLength(0);
  });

  it.each([
    // The override is one text: the parts joined, a file under a line with its name
    ['several parts', [part({}), part({ id: 'p-2' })], `${CONTEXT.context} Extra.\n\n${CONTEXT.context}`],
    ['one file part', [part({ kind: 'file', title: 'glossary.md' })], ` Extra.\n\n### File: glossary.md\n${CONTEXT.context}`],
    ['one titled part', [part({ title: 'Glossary' })], ` Extra.\n\n${CONTEXT.context}`],
  ])('does not offer to save over a context of %s; the override for this run still works', async (_name, parts, joined) => {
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
      context: joined,
    });
    expect(puts).toHaveLength(0);
  });
});
