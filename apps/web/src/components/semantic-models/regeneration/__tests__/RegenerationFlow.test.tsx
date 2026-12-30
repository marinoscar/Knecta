import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { useRegenerationFlow } from '../useRegenerationFlow';
import { RegenerationSummary } from '../RegenerationSummary';
import type { RegenerationTarget } from '../RegenerateDialog';
import type { SemanticModelSource } from '../../../../types';
import type { OutstandingFailedTable, RegenerationReport } from '../../../../services/semanticModelRegeneration';

// The view of the run has its own tests; a stub ends the run on a click.
vi.mock('../../runs/RunProgressView', () => ({
  RunProgressView: ({ runId, onEnded }: { runId: string; onEnded?: (end: unknown) => void }) => (
    <div data-testid="run-view">
      Following {runId}
      <button onClick={() => onEnded?.({ outcome: 'completed', run: { id: runId, status: 'completed', report: { outcome: 'completed', regeneration: REPORT } } })}>finish run</button>
    </div>
  ),
}));

const MODEL = 'model-1';
const FAILED: OutstandingFailedTable[] = [
  { table: 'public.inventory', reasonCode: 'timeout', message: 'timed out', runId: 'r-0' },
  { table: 'public.returns', reasonCode: 'permission_denied', message: 'denied', runId: 'r-0' },
];

const REPORT: RegenerationReport = {
  semanticModelId: MODEL,
  scope: 'datasets',
  datasets: ['orders'],
  tables: ['public.orders'],
  includeMetrics: true,
  baseModelVersion: 7,
  modelVersion: 8,
  merge: { replaced: 3, unchanged: 4, added: 1, keptProtected: 2, proposals: 2, keptRejected: 1, noLongerGenerated: 1, columnMissing: 1, notRegenerated: 0, renamed: 0 },
  items: { proposals: ['field:orders.status', 'dataset:orders'], columnMissing: ['field:orders.legacy_flag'], added: ['field:orders.channel'] },
  renamed: [],
  outOfDateOntologies: [{ id: 'o-1', name: 'Sales graph' }],
};

const SOURCES: SemanticModelSource[] = [
  { key: 'ventas', connectionId: 'c-1', connectionName: 'Ventas Monterrey', dbType: 'postgresql', databaseName: 'ventas' },
  { key: 'inventario', connectionId: 'c-2', connectionName: 'Inventario', dbType: 'postgresql', databaseName: 'inventario' },
];

function Harness({ target, sources, onFinished }: { target: RegenerationTarget; sources?: SemanticModelSource[]; onFinished: () => void }) {
  const flow = useRegenerationFlow({ modelId: MODEL, modelVersion: 7, failedTables: FAILED, sources, onFinished });
  return (
    <>
      <button onClick={() => flow.start(target)}>open</button>
      {flow.dialogs}
    </>
  );
}

let posted: { body: unknown; ifMatch: string | null }[] = [];

function serve(create: () => Response = () => HttpResponse.json({ data: { id: 'run-9', status: 'pending' } }, { status: 201 })) {
  posted = [];
  server.use(
    http.post('*/api/semantic-models/:id/runs', async ({ request }) => {
      posted.push({ body: await request.json(), ifMatch: request.headers.get('if-match') });
      return create();
    }),
    http.get('*/api/semantic-models/:id/runs', () => HttpResponse.json({ data: [] })),
  );
}

describe('regeneration flow', () => {
  beforeEach(() => serve());

  it('regenerates one dataset: explains what is kept, sends the scope with If-Match, streams the run and shows the merge report', async () => {
    const user = userEvent.setup();
    const onFinished = vi.fn();
    render(<Harness target={{ scope: 'datasets', datasets: ['orders'] }} onFinished={onFinished} />);
    await user.click(screen.getByRole('button', { name: 'open' }));

    const dialog = await screen.findByRole('dialog', { name: 'Regenerate orders' });
    expect(within(dialog).getByText(/Elements you accepted or edited are kept as they are/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Other datasets are not changed/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Instructions for this run (optional)'), 'Amounts are in cents');
    await user.click(within(dialog).getByRole('checkbox', { name: /Propose metrics again/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Regenerate' }));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0].body).toEqual({ scope: 'datasets', datasets: ['orders'], instructions: 'Amounts are in cents', includeMetrics: true });
    expect(posted[0].ifMatch).toBe('"7"');

    const run = await screen.findByRole('dialog', { name: 'Regenerate orders' });
    expect(within(run).getByTestId('run-view')).toHaveTextContent('Following run-9');
    expect(within(run).getByRole('button', { name: 'Hide' })).toBeInTheDocument();
    await user.click(within(run).getByRole('button', { name: 'finish run' }));

    const summary = await within(run).findByRole('region', { name: 'Regenerated datasets' });
    expect(within(summary).getByText('Version 7 → 8')).toBeInTheDocument();
    expect(within(summary).getByText('New versions to compare').nextSibling).toHaveTextContent('2');
    expect(within(summary).getByText('Needs your attention')).toBeInTheDocument();
    expect(within(summary).getByRole('link', { name: 'Sales graph' })).toHaveAttribute('href', '/ontologies/o-1');

    await user.click(within(run).getByRole('button', { name: 'Close' }));
    expect(onFinished).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('retries failed tables: lists them ticked, sends only the ticked ones', async () => {
    const user = userEvent.setup();
    render(<Harness target={{ scope: 'failed_tables' }} onFinished={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'open' }));
    const dialog = await screen.findByRole('dialog', { name: 'Retry failed tables' });
    const boxes = within(dialog).getAllByRole('checkbox', { name: /public\./ });
    expect(boxes).toHaveLength(2);
    boxes.forEach((b) => expect(b).toBeChecked());
    expect(within(dialog).getByText('Knecta may not read this table.')).toBeInTheDocument();
    await user.click(boxes[1]);
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0].body).toEqual({ scope: 'failed_tables', tables: ['public.inventory'], includeMetrics: false });
  });

  it('retries one table without a picker', async () => {
    const user = userEvent.setup();
    render(<Harness target={{ scope: 'failed_tables', tables: ['public.returns'] }} onFinished={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'open' }));
    const dialog = await screen.findByRole('dialog', { name: 'Retry public.returns' });
    expect(within(dialog).queryByRole('checkbox', { name: /public\./ })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(posted[0]?.body).toEqual({ scope: 'failed_tables', tables: ['public.returns'], includeMetrics: false }));
  });

  it('shows a refused run in words and keeps the dialog open', async () => {
    serve(() => HttpResponse.json({ message: 'busy', code: 'RUN_IN_PROGRESS' }, { status: 409 }));
    const user = userEvent.setup();
    render(<Harness target={{ scope: 'new_tables', tables: ['public.returns', 'public.refunds'] }} onFinished={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'open' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add 2 new tables' });
    await user.click(within(dialog).getByRole('button', { name: 'Add tables' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Another run of this model is still working');
    expect(posted[0].body).toEqual({ scope: 'new_tables', tables: ['public.returns', 'public.refunds'], includeMetrics: false });
    expect(screen.queryByTestId('run-view')).not.toBeInTheDocument();
  });

  it('names the connection a person has no access to, and keeps the dialog open (#1383)', async () => {
    serve(() => HttpResponse.json({ message: 'refused', code: 'CONNECTION_ACCESS_REQUIRED', details: { sourceKeys: ['ventas'] } }, { status: 403 }));
    const user = userEvent.setup();
    render(<Harness target={{ scope: 'datasets', datasets: ['orders'] }} sources={SOURCES} onFinished={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'open' }));
    const dialog = await screen.findByRole('dialog', { name: 'Regenerate orders' });
    await user.click(within(dialog).getByRole('button', { name: 'Regenerate' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('This needs access to the connection Ventas Monterrey. Ask its owner or an administrator for it.');
    expect(within(dialog).getByRole('button', { name: 'Regenerate' })).toBeEnabled();
  });

  it('follows the run that is already working when the API names it (#821)', async () => {
    serve(() => HttpResponse.json({ message: 'busy', code: 'RUN_IN_PROGRESS', details: { runId: 'r-5' } }, { status: 409 }));
    const user = userEvent.setup();
    render(<Harness target={{ scope: 'new_tables', tables: ['public.returns'] }} onFinished={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'open' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add tables' }));
    expect(await screen.findByRole('dialog', { name: 'A regeneration that was already running' })).toBeInTheDocument();
    expect(screen.getByTestId('run-view')).toHaveTextContent('r-5');
  });

  it('accepts long instructions and sends them whole', async () => {
    const user = userEvent.setup();
    render(<Harness target={{ scope: 'datasets', datasets: ['orders', 'customers'] }} onFinished={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'open' }));
    const dialog = await screen.findByRole('dialog', { name: 'Regenerate 2 datasets' });
    const box = within(dialog).getByLabelText('Instructions for this run (optional)');
    expect(box).not.toHaveAttribute('maxlength');
    const long = `${'x'.repeat(100_000)}END`;
    fireEvent.change(box, { target: { value: long } });
    expect(box).not.toHaveAttribute('aria-invalid', 'true');
    await user.click(within(dialog).getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0].body).toEqual({ scope: 'datasets', datasets: ['orders', 'customers'], instructions: long, includeMetrics: false });
  });

  it('says in words that the context does not fit the model', async () => {
    serve(() => HttpResponse.json({ code: 'CONTEXT_EXCEEDS_MODEL_WINDOW', message: 'too big' }, { status: 422 }));
    const user = userEvent.setup();
    render(<Harness target={{ scope: 'datasets', datasets: ['orders'] }} onFinished={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'open' }));
    const dialog = await screen.findByRole('dialog', { name: 'Regenerate orders' });
    await user.click(within(dialog).getByRole('button', { name: 'Regenerate' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The context does not fit the AI model, so nothing was sent. Shorten the context, or ask an administrator for a model that reads more.');
    expect(screen.queryByTestId('run-view')).not.toBeInTheDocument();
  });
});

/** #647: two connections of the model have the same failed table. */
it('retries the failed table of one connection, not its namesake on the other', async () => {
  serve();
  const sources = [
    { key: 'sales', connectionId: 'c-1', connectionName: 'Sales Postgres', dbType: 'postgresql', databaseName: 'retail' },
    { key: 'ops', connectionId: 'c-2', connectionName: 'Operations Postgres', dbType: 'postgresql', databaseName: 'ops' },
  ];
  const failed: OutstandingFailedTable[] = sources.map((s) => ({ table: 'public.inventory', sourceKey: s.key, reasonCode: 'timeout', message: 'timed out', runId: 'r-0' }));
  function Several() {
    const flow = useRegenerationFlow({ modelId: MODEL, modelVersion: 7, failedTables: failed, sources, onFinished: vi.fn() });
    return (
      <>
        <button onClick={() => flow.start({ scope: 'failed_tables' })}>open</button>
        {flow.dialogs}
      </>
    );
  }
  const user = userEvent.setup();
  render(<Several />);
  await user.click(screen.getByRole('button', { name: 'open' }));
  const dialog = await screen.findByRole('dialog', { name: 'Retry failed tables' });
  await user.click(within(dialog).getByRole('checkbox', { name: /Sales Postgres/ }));
  expect(within(dialog).getByRole('checkbox', { name: /Operations Postgres/ })).toBeChecked();
  await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0].body).toEqual({ scope: 'failed_tables', tables: [{ sourceKey: 'ops', schema: 'public', table: 'inventory' }], includeMetrics: false });
});

describe('ontologies out of date after a regeneration', () => {
  const hidden = /1 ontology you cannot see is out of date too/;

  it('names those the reader can open and counts the others', () => {
    render(<RegenerationSummary report={{ ...REPORT, outOfDateOntologiesHidden: 1 }} />);
    expect(screen.getByRole('link', { name: 'Sales graph' })).toBeInTheDocument();
    expect(screen.getByText(hidden)).toBeInTheDocument();
  });

  it('shows the count when none can be named', () => {
    render(<RegenerationSummary report={{ ...REPORT, outOfDateOntologies: [], outOfDateOntologiesHidden: 1 }} />);
    expect(screen.queryByText('Ontologies now out of date')).not.toBeInTheDocument();
    expect(screen.getByText(hidden)).toBeInTheDocument();
  });

  it('says nothing of others when there are none, also from an older server', () => {
    const { rerender } = render(<RegenerationSummary report={REPORT} />);
    expect(screen.queryByText(/you cannot see/)).not.toBeInTheDocument();
    rerender(<RegenerationSummary report={{ ...REPORT, outOfDateOntologiesHidden: 0 }} />);
    expect(screen.queryByText(/you cannot see/)).not.toBeInTheDocument();
  });
});
