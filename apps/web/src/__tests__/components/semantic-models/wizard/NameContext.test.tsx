/** The steps "Name" and "Context" of "New semantic model" (#643, #1340): the name and its check, the notes, their size, and what is saved. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import { mockViewportWidth } from '../../../utils/viewport';
import {
  DRAFT_ID, click, draftOf, draftStub, fail, findStep, goToGenerate, measureAnswer, ok, openWarehouse, ref, renderWizard, serveCatalog, stepGroup,
  tableBox, type, type CatalogLog, type FakeOptions, type SeededDraft,
} from './fixtures';

vi.mock('../../../../components/semantic-models/runs/RunProgressView', () => ({ RunProgressView: () => <div data-testid="run-view" /> }));

const nameField = () => screen.getByRole('textbox', { name: /model name/i });
const descriptionField = () => screen.getByRole('textbox', { name: /short description/i });
const notes = () => screen.getByRole('textbox', { name: 'Your notes' });
const write = (value: string) => fireEvent.change(notes(), { target: { value } });
const oneText = (text: string) => [{ kind: 'text', title: '', text }];
const nextFromName = () => screen.getByRole('button', { name: /^(Next: context|Checking\.\.\.|Saving\.\.\.)$/ });
const nextFromContext = () => screen.getByRole('button', { name: /^(Next: connections|Checking\.\.\.)$/ });
/** What the server has last of the notes. */
const savedText = (log: CatalogLog) => (log.contexts.at(-1) as { text?: string }[] | undefined)?.map((p) => p.text).join();

async function atName(options: FakeOptions = {}) {
  const log = serveCatalog(options);
  renderWizard({ draft: null });
  await findStep('Name');
  return log;
}

async function atContext(options: FakeOptions = {}, draft: SeededDraft = {}) {
  const log = serveCatalog(options);
  renderWizard({ draft: { step: 'context', ...draft } });
  await findStep('Context');
  return log;
}

describe('the step "Name"', () => {
  it('requires a name, and makes no draft before the step is left', async () => {
    const log = await atName();
    expect(nameField()).toBeRequired();
    expect(nextFromName()).toBeDisabled();
    type('Model name *', '   ');
    expect(nextFromName()).toBeDisabled();
    type('Model name *', 'Sales');
    expect(nextFromName()).toBeEnabled();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(log.made).toEqual([]);
  });

  it('makes the draft when it is left, trimmed, then goes to "Context"', async () => {
    const log = await atName();
    type('Model name *', '  Sales  ');
    fireEvent.change(descriptionField(), { target: { value: '  Sales and stock ' } });
    fireEvent.click(nextFromName());
    await findStep('Context');
    expect(log.made).toStrictEqual([{ name: 'Sales', description: 'Sales and stock', step: 'context' }]);
    await waitFor(() => expect(stepGroup('Context')).toHaveFocus());
    // Going back shows what the draft holds, and leaving again makes no other
    click('Back');
    expect(nameField()).toHaveValue('Sales');
    expect(descriptionField()).toHaveValue('Sales and stock');
    fireEvent.click(nextFromName());
    await findStep('Context');
    expect(log.made).toHaveLength(1);
  });

  it('says on blur that a name is taken, in any letter case, and frees Next for another one', async () => {
    const log = await atName({ modelNames: ['Ventas y operaciones', 'Ventas y operaciones 2'] });
    type('Model name *', '  VENTAS Y OPERACIONES ');
    fireEvent.blur(nameField());
    expect(await screen.findByRole('alert')).toHaveTextContent('A semantic model already has this name. Choose another one.');
    expect(log.nameChecks).toEqual(['VENTAS Y OPERACIONES']);
    expect(nameField()).toHaveAttribute('aria-invalid', 'true');
    expect(nextFromName()).toBeDisabled();
    // A name that only contains another is free
    type('Model name *', 'Ventas');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(nextFromName());
    await findStep('Context');
  });

  it('checks a name that was never blurred before going on', async () => {
    const log = await atName({ modelNames: ['Sales'] });
    type('Model name *', 'sales');
    fireEvent.click(nextFromName());
    expect(await screen.findByRole('alert')).toHaveTextContent('already has this name');
    stepGroup('Name');
    expect(log.made).toEqual([]);
  });

  it('a name check that fails does not block', async () => {
    const log = await atName();
    server.use(http.get('*/api/semantic-models', () => fail(500)));
    type('Model name *', 'Sales');
    fireEvent.click(nextFromName());
    await findStep('Context');
    expect(log.made).toHaveLength(1);
  });

  it('takes a name the draft is refused for as taken', async () => {
    const log = await atName();
    server.use(http.post('*/api/semantic-models/drafts', () => fail(409, 'SEMANTIC_MODEL_NAME_TAKEN'), { once: true }));
    type('Model name *', 'Sales');
    fireEvent.click(nextFromName());
    expect(await screen.findByRole('alert')).toHaveTextContent('already has this name');
    stepGroup('Name');
    expect(nextFromName()).toBeDisabled();
    type('Model name *', 'Sales 2');
    fireEvent.click(nextFromName());
    await findStep('Context');
    expect(log.made).toEqual([{ name: 'Sales 2', description: '', step: 'context' }]);
  });

  it('says why the draft could not be made, and tries again on Next', async () => {
    await atName();
    server.use(http.post('*/api/semantic-models/drafts', () => fail(500, undefined, undefined, 'The server is busy'), { once: true }));
    type('Model name *', 'Sales');
    fireEvent.click(nextFromName());
    expect(await screen.findByRole('alert')).toHaveTextContent('The server is busy');
    expect(nameField()).toHaveValue('Sales');
    fireEvent.click(nextFromName());
    await findStep('Context');
  });

  it('after a 409 on the start of the run the name shows as taken at once, with everything kept', async () => {
    const log = serveCatalog();
    renderWizard({ draft: draftOf([ref('orders')], { name: 'Sales', step: 'generate', parts: [{ id: 'p-1', kind: 'text', title: '', text: 'Amounts are in cents.' }] }) });
    server.use(http.post('*/api/semantic-models/runs', () => fail(409, 'SEMANTIC_MODEL_NAME_TAKEN'), { once: true }));
    await findStep('Generate');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Generate' })).toBeEnabled());
    click('Generate');
    await findStep('Name');
    expect(nameField()).toHaveValue('Sales');
    expect(nameField()).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('A semantic model already has this name. Choose another one.');
    expect(nextFromName()).toBeDisabled();
    // Known from the refusal, not from another question
    expect(log.nameChecks).toEqual([]);
    type('Model name *', 'Sales 2');
    expect(nameField()).toHaveAttribute('aria-invalid', 'false');
    fireEvent.click(nextFromName());
    await findStep('Context');
    expect(notes()).toHaveValue('Amounts are in cents.');
    await waitFor(() => expect(log.drafts.get(DRAFT_ID)?.draft.name).toBe('Sales 2'));
  });
});

describe('the step "Context"', () => {
  it('saves the notes in the draft as they are typed, and leaves out a blank text', async () => {
    const log = await atContext();
    write('Amounts are in cents.');
    await waitFor(() => expect(log.contexts.at(-1)).toStrictEqual(oneText('Amounts are in cents.')), { timeout: 4000 });
    write('  \n\n ');
    await waitFor(() => expect(log.contexts.at(-1)).toStrictEqual([]), { timeout: 4000 });
  });

  it('can be skipped, and keeps the notes on the way back', async () => {
    await atContext();
    click('Skip for now');
    await findStep('Connections');
    click('Back');
    await findStep('Context');
    write('Kept.');
    fireEvent.click(nextFromContext());
    await findStep('Connections');
    click('Back');
    await findStep('Context');
    expect(notes()).toHaveValue('Kept.');
  });
});

describe('the size of the context', () => {
  const big = { tokensEstimate: 300000, share: 1.5, fitsOneCall: false };
  /** Over the window when the text says HUGE. */
  const measureByText = () =>
    server.use(
      http.post('*/api/semantic-models/context/measure', async ({ request }) => {
        const body = (await request.json()) as { parts: { text: string }[] };
        return ok(measureAnswer(body.parts.some((p) => p.text.includes('HUGE')) ? big : {}));
      }),
    );
  const wait = { timeout: 4000 };

  it('shows tokens, share and the estimate of a run', async () => {
    const log = serveCatalog({ measure: { tokensEstimate: 81934, share: 0.41, perRunCalls: 12, perRunTokensEstimate: 983208 } });
    renderWizard();
    // Its columns are known once it was listed
    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    click('Back');
    await findStep('Connections');
    click('Back');
    await findStep('Context');
    expect(screen.getByText('No context yet')).toBeInTheDocument();
    write('Text.');
    expect(await screen.findByText('About 81,900 tokens', {}, wait)).toBeInTheDocument();
    expect(screen.getByText('41% of what the selected model can read at once')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Share of what the model can read at once' })).toHaveAttribute('aria-valuetext', '41%');
    expect(screen.getByText(/A run makes about 12 AI calls .* about 983,000 tokens of context in all\./)).toBeInTheDocument();
    expect(log.measures).toEqual([{ parts: oneText('Text.'), tables: 1, columns: 60 }]);
  });

  it('says it cannot tell the run cost when the columns are not known', async () => {
    const log = await atContext({}, draftOf([ref('orders')], { step: 'context' }));
    write('Text.');
    expect(await screen.findByText(/How many calls it makes is not known/, {}, wait)).toBeInTheDocument();
    expect(log.measures).toEqual([{ parts: oneText('Text.') }]);
  });

  it('over the window: says why with the numbers and disables Next until it fits', async () => {
    await atContext();
    measureByText();
    write('HUGE');
    const banner = await screen.findByText(/The context is too large for the AI model: about 300,000 tokens, and the model reads at most 200,000 in one call/, {}, wait);
    expect(banner).toHaveTextContent('Shorten the text or remove a file to go on.');
    expect(screen.getByText('150% of what the selected model can read at once')).toBeInTheDocument();
    expect(nextFromContext()).toBeDisabled();
    expect(nextFromContext()).toHaveAccessibleDescription(/The context is too large/);
    write('small');
    await waitFor(() => expect(nextFromContext()).toBeEnabled(), wait);
    expect(screen.queryByText(/The context is too large/)).not.toBeInTheDocument();
  });

  it('does not go on when Next is pressed before an oversized text was measured', async () => {
    await atContext();
    measureByText();
    write('HUGE');
    fireEvent.click(nextFromContext());
    expect(await screen.findByText(/The context is too large/, {}, wait)).toBeInTheDocument();
    stepGroup('Context');
  });

  it('a failed measure does not block', async () => {
    await atContext();
    server.use(http.post('*/api/semantic-models/context/measure', () => fail(500)));
    write('Text.');
    expect(await screen.findByText(/The size of the context could not be checked/, {}, wait)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();
    fireEvent.click(nextFromContext());
    await findStep('Connections');
  });

  it('an unknown window blocks nothing and says so', async () => {
    await atContext({ measure: { modelWindowTokens: null, share: null, fitsOneCall: null } });
    write('Text.');
    expect(await screen.findByText('How much the selected model can read at once is not known', {}, wait)).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(nextFromContext()).toBeEnabled();
  });

  /** #1339: `limits` as the API answers them; whole up to 50,000 tokens, at most 80,000 of a context in one call. */
  const limits = (windowKnown = true) => ({ windowTokens: 200000, windowKnown, wholeTokens: 50000, callTokens: 80000 });
  const inParts = 'It is large, so each step reads your notes, the general parts and the parts about its tables.';
  /** 80,001 tokens of typed text. */
  const longNotes = 'a'.repeat(320_004);

  it('says that every step reads all of a small context', async () => {
    await atContext({ measure: { mode: 'whole', limits: limits() } });
    write('Text.');
    expect(await screen.findByText('Every step reads all of it.', {}, wait)).toBeInTheDocument();
  });

  it('lets a context larger than the window go on when it is read in parts', async () => {
    await atContext({ measure: { ...big, mode: 'selected', limits: limits(), perRunCalls: 12, perRunTokensEstimate: 960000 } });
    write('Text.');
    expect(await screen.findByText(inParts, {}, wait)).toBeInTheDocument();
    expect(screen.getByText('A run makes about 12 AI calls.')).toBeInTheDocument();
    expect(screen.queryByText(/is too large for the AI model/)).not.toBeInTheDocument();
    expect(nextFromContext()).toBeEnabled();
    fireEvent.click(nextFromContext());
    await findStep('Connections');
  });

  it('disables Next when the typed text alone passes what one call may take, and says the numbers', async () => {
    await atContext({ measure: { mode: 'selected', tokensEstimate: 80001, share: 0.4, limits: limits() } });
    write(longNotes);
    const banner = await screen.findByText(/The text you wrote is too large for the AI model/, {}, wait);
    expect(banner).toHaveTextContent(
      'The text you wrote is too large for the AI model: about 80,001 tokens, and the context may take at most 80,000 of the 200,000 the model reads in one call. Every step reads all of what you write. Shorten it, or put reference text in a file. Until then, AI runs and suggestions are refused.',
    );
    expect(nextFromContext()).toBeDisabled();
  }, 60_000);

  it('only warns about long notes when the window is assumed', async () => {
    await atContext({ measure: { mode: null, tokensEstimate: 80001, modelWindowTokens: null, share: null, fitsOneCall: null, limits: limits(false) } });
    write(longNotes);
    expect(await screen.findByText(/The text you wrote is long: about 80,001 tokens/, {}, wait)).toHaveTextContent('it may not fit. You can go on');
    expect(screen.getByText(/Which applies here is not known, because the limit of the model is not known\./)).toBeInTheDocument();
    expect(nextFromContext()).toBeEnabled();
  }, 60_000);

  describe('at the step "Generate"', () => {
    const atGenerate = async (measure: Record<string, unknown>, text = 'Text.') => {
      serveCatalog({ measure });
      renderWizard({ draft: draftOf([ref('orders')], { step: 'context' }) });
      await findStep('Context');
      write(text);
      await waitFor(() => expect(nextFromContext()).toBeEnabled(), wait);
      fireEvent.click(nextFromContext());
      await findStep('Connections');
      click('Next: tables');
      await goToGenerate();
    };
    const tokens = () => screen.getByText('Tokens of the context, estimated').nextElementSibling;
    const generate = () => screen.getByRole('button', { name: 'Generate' });

    it.each([
      ['is disabled when the typed text alone passes what one call may take', true],
      ['stays enabled for the same text when the window is only assumed', false],
    ])('%s', async (_name, known) => {
      serveCatalog({ measure: { mode: 'selected', tokensEstimate: 80001, limits: limits(known) } });
      renderWizard({ draft: draftOf([ref('orders')], { step: 'generate', parts: [{ id: 'p-1', kind: 'text', title: '', text: longNotes }] }) });
      await findStep('Generate');
      await waitFor(() => expect(tokens()).toHaveTextContent('about 80,000'), wait);
      if (known) {
        expect(screen.getByText('The text you wrote is too large for the AI model. Shorten it, or put reference text in a file.')).toBeInTheDocument();
        expect(generate()).toBeDisabled();
      } else {
        await waitFor(() => expect(generate()).toBeEnabled());
        expect(screen.queryByText(/is too large for the AI model/)).not.toBeInTheDocument();
      }
    }, 60_000);

    it('says that a large context is read in parts', async () => {
      await atGenerate({ mode: 'selected', tokensEstimate: 90000, limits: limits() });
      await waitFor(() => expect(tokens()).toHaveTextContent(/^about 90,000, read in parts$/), wait);
      await waitFor(() => expect(generate()).toBeEnabled());
    });

    it('says the most a run reads of a large context when the calls are known', async () => {
      await atGenerate({ mode: 'selected', tokensEstimate: 90000, perRunCalls: 12, perRunTokensEstimate: 960000, limits: limits() });
      // The columns of a resumed draft are read before the calls can be counted
      await waitFor(() => expect(tokens()).toHaveTextContent(/^at most 960,000 in about 12 AI calls$/), wait);
    });

    it('does not say "in parts" of a whole context', async () => {
      await atGenerate({ mode: 'whole', tokensEstimate: 900, perRunCalls: 12, perRunTokensEstimate: 10800, limits: limits() });
      await waitFor(() => expect(tokens()).toHaveTextContent(/^about 10,800 in about 12 AI calls$/), wait);
    });
  });

  it('takes 300,000 characters pasted, previewed and saved whole, with no counter or limit', async () => {
    const log = await atContext({}, draftOf([ref('orders')], { step: 'context' }));
    const long = `${'Amounts are stored in cents, never in euros.\n\n'.repeat(6600)}END OF CONTEXT`;
    expect(long.length).toBeGreaterThan(300_000);
    expect(notes()).not.toHaveAttribute('maxlength');
    write(long);
    expect(screen.queryByText(/characters|[\d,]+\s*\/\s*[\d,]+/i)).not.toBeInTheDocument();
    click('Preview');
    const preview = screen.getByRole('region', { name: 'Preview of the context' });
    expect(within(preview).getByRole('button', { name: /Show more of the text/ })).toBeInTheDocument();
    click('Write');
    expect(notes()).toHaveValue(long);
    await waitFor(() => expect(savedText(log)?.length).toBe(long.length), { timeout: 10000 });
    // Compared by length and value apart: a failed toEqual would print the whole text
    expect(savedText(log) === long).toBe(true);
  }, 60_000);
});

describe('phone layout of the step "Context"', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  it('closes the help panels under the editor and keeps touch targets at 44 px', async () => {
    restore = mockViewportWidth(390);
    serveCatalog();
    renderWizard({ draft: draftStub({ step: 'context' }) });
    await findStep('Context');
    for (const title of ['Context is optional', 'What to write']) {
      const summary = screen.getByRole('button', { name: title });
      expect(summary).toHaveAttribute('aria-expanded', 'false');
      expect(notes().compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    for (const name of ['Add files', 'Insert outline', 'Back', 'Skip for now', 'Next: connections']) {
      expect(screen.getByRole('button', { name })).toHaveStyle({ minHeight: '44px' });
    }
    for (const name of ['Write', 'Preview']) expect(screen.getByRole('button', { name })).toHaveStyle({ height: '44px' });
    fireEvent.click(screen.getByRole('button', { name: 'What to write' }));
    expect(screen.getByRole('button', { name: 'What to write' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps the notes when the run is started from the last step', async () => {
    const log = serveCatalog();
    renderWizard({ draft: draftOf([ref('orders')], { step: 'context' }) });
    await findStep('Context');
    write('Amounts are in cents.');
    fireEvent.click(nextFromContext());
    await findStep('Connections');
    click('Next: tables');
    await goToGenerate();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Generate' })).toBeEnabled());
    click('Generate');
    await screen.findByTestId('run-view');
    expect(log.contexts.at(-1)).toStrictEqual(oneText('Amounts are in cents.'));
    expect(log.runs).toStrictEqual([{ draftId: DRAFT_ID }]);
  });
});
