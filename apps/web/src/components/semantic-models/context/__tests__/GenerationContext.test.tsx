import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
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
  length: 58,
  createdBy: { id: 'u-1', name: 'María López' },
  updatedBy: { id: 'u-2', name: 'Javier Castillo' },
  updatedAt: '2026-12-18T10:00:00.000Z',
  modelVersion: VERSION,
};

let puts: { body: unknown; ifMatch: string | null }[] = [];
let runs: { body: unknown; ifMatch: string | null }[] = [];

function serve(put: () => Response = () => HttpResponse.json({ data: { ...CONTEXT, context: 'New text', length: 8, modelVersion: VERSION + 1, changed: true } })) {
  puts = [];
  runs = [];
  server.use(
    http.get('*/api/semantic-models/:id/context', () => HttpResponse.json({ data: CONTEXT })),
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
    expect(within(dialog).getByText('58 / 8,000')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Edit' }));
    // From the header there is no "for this request" choice: Edit saves the model's context
    expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument();
    const box = within(dialog).getByRole('textbox', { name: 'Context' });
    await user.clear(box);
    await user.type(box, 'New text');
    expect(within(dialog).getByText('8 / 8,000')).toBeInTheDocument();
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
});
