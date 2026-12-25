/** Step 2 of "New semantic model" (#643): name, generation context, its size, and what is sent. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import { mockViewportWidth } from '../../../utils/viewport';
import {
  click, fail, goToGenerate, measureAnswer, ok, openWarehouse, ref, renderWizard, retryOf,
  serveCatalog, tableBox, type, type CatalogLog, type FakeOptions,
} from './fixtures';

vi.mock('../../../../components/semantic-models/runs/RunProgressView', () => ({ RunProgressView: () => <div data-testid="run-view" /> }));

const nameField = () => screen.getByRole('textbox', { name: /model name/i });
const descriptionField = () => screen.getByRole('textbox', { name: /short description/i });
const contextField = () => screen.getByRole('textbox', { name: 'Generation context' });
const nextButton = () => screen.getByRole('button', { name: /^(Next: generate|Checking\.\.\.)$/ });
const write = (value: string) => fireEvent.change(contextField(), { target: { value } });
const oneText = (text: string) => [{ kind: 'text', title: '', text }];
const onStepTwo = () => expect(screen.queryByRole('heading', { name: 'Review and Generate' })).not.toBeInTheDocument();
const run = (log: CatalogLog) => log.runs[0] as Record<string, unknown>;

/** Step 2 with "orders" chosen in the list, so its 60 columns are known. */
async function toName(options: FakeOptions = {}) {
  const log = serveCatalog(options);
  renderWizard();
  await openWarehouse();
  fireEvent.click(tableBox('orders'));
  click('Next: name and context');
  return log;
}

/** Step 2 by way of a retried run. */
async function toNameRetried(over: Record<string, unknown>) {
  const log = serveCatalog();
  renderWizard({ state: retryOf([ref('orders')], over) });
  await screen.findByRole('textbox', { name: /model name/i });
  return log;
}

async function startRun(log: CatalogLog) {
  await goToGenerate();
  click('Start Agent');
  await screen.findByTestId('run-view');
  return run(log);
}

const addFiles = async (...files: [string, string][]) => {
  await userEvent.setup().upload(
    screen.getByLabelText('Text files to add') as HTMLInputElement,
    files.map(([name, content]) => new File([content], name)),
  );
  await waitFor(() => expect(within(screen.getByRole('list', { name: 'Added to the context' })).getAllByRole('listitem')).toHaveLength(files.length));
};

describe('the name', () => {
  it('has its own card, before the context, and is required', async () => {
    await toName();
    const sections = screen.getAllByRole('region').map((r) => r.getAttribute('aria-labelledby'));
    expect(sections.indexOf('wizard-name-title')).toBeLessThan(sections.indexOf('wizard-context-title'));
    expect(within(screen.getByRole('region', { name: 'Name' })).getByRole('textbox', { name: /model name/i })).toBeRequired();
    expect(nextButton()).toBeDisabled();
    type('Model name *', '   ');
    expect(nextButton()).toBeDisabled();
    type('Model name *', 'Sales');
    expect(nextButton()).toBeEnabled();
  });

  it('says on blur that a name is taken, in any letter case, and frees Next for another one', async () => {
    const log = await toName({ modelNames: ['Ventas y operaciones', 'Ventas y operaciones 2'] });
    type('Model name *', '  VENTAS Y OPERACIONES ');
    fireEvent.blur(nameField());
    expect(await screen.findByRole('alert')).toHaveTextContent('A semantic model already has this name. Choose another one.');
    expect(log.nameChecks).toEqual(['VENTAS Y OPERACIONES']);
    expect(nameField()).toHaveAttribute('aria-invalid', 'true');
    expect(nextButton()).toBeDisabled();
    // A name that only contains another is free
    type('Model name *', 'Ventas');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await goToGenerate();
  });

  it('checks a name that was never blurred before going on', async () => {
    await toName({ modelNames: ['Sales'] });
    type('Model name *', 'sales');
    fireEvent.click(nextButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('already has this name');
    onStepTwo();
  });

  it('a name check that fails does not block', async () => {
    const log = await toName();
    server.use(http.get('*/api/semantic-models', () => fail(500)));
    type('Model name *', 'Sales');
    fireEvent.blur(nameField());
    expect((await startRun(log)).name).toBe('Sales');
  });

  it('a 409 on submit offers to change the name, with everything kept', async () => {
    await toName();
    server.use(http.post('*/api/semantic-models/runs', () => fail(409, 'SEMANTIC_MODEL_NAME_TAKEN'), { once: true }));
    type('Model name *', 'Sales');
    write('Amounts are in cents.');
    await goToGenerate();
    click('Start Agent');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('A semantic model already has this name. Choose another one, then start again.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Change the name' }));
    expect(nameField()).toHaveValue('Sales');
    expect(contextField()).toHaveValue('Amounts are in cents.');
    type('Model name *', 'Sales 2');
    await goToGenerate();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    click('Start Agent');
    expect(await screen.findByTestId('run-view')).toBeInTheDocument();
  });

  it('after a 409 on submit the name shows as taken at once, until it changes', async () => {
    const log = await toName();
    server.use(http.post('*/api/semantic-models/runs', () => fail(409, 'SEMANTIC_MODEL_NAME_TAKEN'), { once: true }));
    type('Model name *', 'Sales');
    await goToGenerate();
    const asked = log.nameChecks.length;
    click('Start Agent');
    fireEvent.click(await screen.findByRole('button', { name: 'Change the name' }));
    expect(nameField()).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('A semantic model already has this name. Choose another one.');
    expect(nextButton()).toBeDisabled();
    // Known from the refusal, not from another question
    expect(log.nameChecks).toHaveLength(asked);
    type('Model name *', 'Sales 2');
    expect(nameField()).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await goToGenerate();
  });

  it('a size refusal offers to change the context', async () => {
    await toName();
    server.use(http.post('*/api/semantic-models/runs', () => fail(413), { once: true }));
    type('Model name *', 'Sales');
    write('Kept.');
    await goToGenerate();
    click('Start Agent');
    fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Change the context' }));
    expect(contextField()).toHaveValue('Kept.');
  });
});

describe('what is sent', () => {
  it('leaves out a blank description and a blank context', async () => {
    const log = await toName();
    type('Model name *', 'Sales');
    fireEvent.change(descriptionField(), { target: { value: '   ' } });
    write('  \n\n ');
    const body = await startRun(log);
    expect(Object.keys(body).sort()).toEqual(['name', 'selection']);
  });

  it('sends the trimmed description, the text and the files as parts', async () => {
    const log = await toName();
    type('Model name *', 'Sales');
    fireEvent.change(descriptionField(), { target: { value: '  Sales and stock  ' } });
    write('Amounts are in cents.');
    await addFiles(['glossary.md', 'Net sales: after discounts.'], ['rules.txt', 'Fiscal year starts in July.']);
    const body = await startRun(log);
    expect(body.description).toBe('Sales and stock');
    expect(body.contextParts).toStrictEqual([
      { kind: 'text', title: '', text: 'Amounts are in cents.' },
      { kind: 'file', title: 'glossary.md', text: 'Net sales: after discounts.' },
      { kind: 'file', title: 'rules.txt', text: 'Fiscal year starts in July.' },
    ]);
    expect(body).not.toHaveProperty('instructions');
  });

  const stored = [
    { id: 'p-1', kind: 'text', title: '', text: 'Retried context.', addedBy: { id: 'u', name: 'María López' }, addedAt: '2026-12-01T00:00:00.000Z' },
    { id: 'p-2', kind: 'file', title: 'glossary.md', text: '# Glossary', addedBy: null, addedAt: '2026-12-01T00:00:00.000Z' },
  ];

  it('retries with the parts of the run, files still files, and sends no part ids', async () => {
    const log = await toNameRetried({ contextParts: stored, instructions: 'Retried context.\n\n### File: glossary.md\n# Glossary' });
    expect(contextField()).toHaveValue('Retried context.');
    expect(screen.getByRole('list', { name: 'Added to the context' })).toHaveTextContent('glossary.md');
    expect((await startRun(log)).contextParts).toStrictEqual([
      { kind: 'text', title: '', text: 'Retried context.' },
      { kind: 'file', title: 'glossary.md', text: '# Glossary' },
    ]);
  });

  it('retries with the instructions of a run that has no parts', async () => {
    const log = await toNameRetried({ contextParts: [], instructions: 'Old instructions.', description: 'Old description' });
    expect(contextField()).toHaveValue('Old instructions.');
    expect(descriptionField()).toHaveValue('Old description');
    const body = await startRun(log);
    expect(body.contextParts).toStrictEqual(oneText('Old instructions.'));
    expect(body.description).toBe('Old description');
  });
});

describe('going back and forth', () => {
  it('keeps the name, description, context and files', async () => {
    await toName();
    type('Model name *', 'Sales');
    fireEvent.change(descriptionField(), { target: { value: 'Short.' } });
    write('Amounts are in cents.');
    await addFiles(['glossary.md', 'words']);
    const kept = () => {
      expect(nameField()).toHaveValue('Sales');
      expect(descriptionField()).toHaveValue('Short.');
      expect(contextField()).toHaveValue('Amounts are in cents.');
      expect(screen.getByRole('list', { name: 'Added to the context' })).toHaveTextContent('glossary.md · 1 word · added by you');
    };
    click('Change tables');
    fireEvent.click(await screen.findByRole('button', { name: 'Next: name and context' }));
    kept();
    click('Back to tables');
    fireEvent.click(await screen.findByRole('button', { name: 'Next: name and context' }));
    kept();
    await goToGenerate();
    click('Back');
    kept();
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
    const log = await toName({ measure: { tokensEstimate: 81934, share: 0.41, perRunCalls: 12, perRunTokensEstimate: 983208 } });
    expect(screen.getByText('No context yet')).toBeInTheDocument();
    write('Text.');
    expect(await screen.findByText('About 81,900 tokens', {}, wait)).toBeInTheDocument();
    expect(screen.getByText('41% of what the selected model can read at once')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Share of what the model can read at once' })).toHaveAttribute('aria-valuetext', '41%');
    expect(screen.getByText(/A run makes about 12 AI calls .* about 983,000 tokens of context in all\./)).toBeInTheDocument();
    expect(log.measures).toEqual([{ parts: oneText('Text.'), tables: 1, columns: 60 }]);
  });

  it('says it cannot tell the run cost when the columns are not known', async () => {
    const log = await toNameRetried({ instructions: 'Text.' });
    expect(await screen.findByText(/How many calls it makes is not known/, {}, wait)).toBeInTheDocument();
    expect(log.measures).toEqual([{ parts: oneText('Text.') }]);
  });

  it('over the window: says why with the numbers and disables Next until it fits', async () => {
    await toName();
    measureByText();
    type('Model name *', 'Sales');
    write('HUGE');
    const banner = await screen.findByText(/The context is too large for the AI model: about 300,000 tokens, and the model reads at most 200,000 in one call/, {}, wait);
    expect(banner).toHaveTextContent('Shorten the text or remove a file to go on.');
    expect(screen.getByText('150% of what the selected model can read at once')).toBeInTheDocument();
    expect(nextButton()).toBeDisabled();
    expect(nextButton()).toHaveAccessibleDescription(/The context is too large/);
    write('small');
    await waitFor(() => expect(nextButton()).toBeEnabled(), wait);
    expect(screen.queryByText(/The context is too large/)).not.toBeInTheDocument();
  });

  it('does not go on when Next is pressed before an oversized text was measured', async () => {
    await toName();
    measureByText();
    type('Model name *', 'Sales');
    write('HUGE');
    fireEvent.click(nextButton());
    expect(await screen.findByText(/The context is too large/, {}, wait)).toBeInTheDocument();
    onStepTwo();
  });

  it('a failed measure does not block', async () => {
    const log = await toName();
    server.use(http.post('*/api/semantic-models/context/measure', () => fail(500)));
    type('Model name *', 'Sales');
    write('Text.');
    expect(await screen.findByText(/The size of the context could not be checked/, {}, wait)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();
    expect((await startRun(log)).contextParts).toStrictEqual(oneText('Text.'));
  });

  it('an unknown window blocks nothing and says so', async () => {
    await toName({ measure: { modelWindowTokens: null, share: null, fitsOneCall: null } });
    type('Model name *', 'Sales');
    write('Text.');
    expect(await screen.findByText('How much the selected model can read at once is not known', {}, wait)).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(nextButton()).toBeEnabled();
  });

  it('takes 300,000 characters pasted, previewed and submitted whole, with no counter or limit', async () => {
    const log = await toName();
    type('Model name *', 'Sales');
    const long = `${'Amounts are stored in cents, never in euros.\n\n'.repeat(6600)}END OF CONTEXT`;
    expect(long.length).toBeGreaterThan(300_000);
    expect(contextField()).not.toHaveAttribute('maxlength');
    write(long);
    expect(screen.queryByText(/characters|[\d,]+\s*\/\s*[\d,]+/i)).not.toBeInTheDocument();
    click('Preview');
    const preview = screen.getByRole('region', { name: 'Preview of the context' });
    expect(within(preview).getByRole('button', { name: /Show more of the text/ })).toBeInTheDocument();
    click('Write');
    expect(contextField()).toHaveValue(long);
    const parts = (await startRun(log)).contextParts as { text: string }[];
    expect(parts).toHaveLength(1);
    // Compared by length and value apart: a failed toEqual would print the whole text
    expect(parts[0].text.length).toBe(long.length);
    expect(parts[0].text === long).toBe(true);
  }, 60_000);
});

describe('phone layout of step 2', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  it('closes the help panels under the editor and keeps touch targets at 44 px', async () => {
    restore = mockViewportWidth(390);
    const log = serveCatalog();
    renderWizard({ state: retryOf([ref('orders')], { instructions: 'Text.' }) });
    await screen.findByRole('textbox', { name: /model name/i });
    for (const title of ['Your selection', 'What to write', 'Where it is used']) {
      const summary = screen.getByRole('button', { name: title });
      expect(summary).toHaveAttribute('aria-expanded', 'false');
      expect(contextField().compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    for (const name of ['Add text file', 'Insert outline', 'Back to tables', 'Next: generate']) {
      expect(screen.getByRole('button', { name })).toHaveStyle({ minHeight: '44px' });
    }
    for (const name of ['Write', 'Preview']) expect(screen.getByRole('button', { name })).toHaveStyle({ height: '44px' });
    await addFiles(['a.md', 'words']);
    expect(screen.getByRole('button', { name: 'Remove a.md' })).toHaveStyle({ width: '44px', height: '44px' });

    fireEvent.click(screen.getByRole('button', { name: 'Your selection' }));
    expect(screen.getByRole('button', { name: 'Your selection' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Change tables' })).toHaveStyle({ minHeight: '44px' });
    expect((await startRun(log)).contextParts).toHaveLength(2);
  });
});
