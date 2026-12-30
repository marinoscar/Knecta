/**
 * The context on the model page (#1341): the card, the editor, what a change
 * affects and what each choice sends, the run that follows, and the versions
 * that wait to be compared.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';
import { fakeOwner, fileStatus } from '../../components/semantic-models/context/__tests__/fileFixtures';
import SemanticModelDetailPage from '../../pages/SemanticModelDetailPage';
import { STALE_VERSION_MESSAGE } from '../../services/semanticModelElements';
import { ConfirmProvider } from '../../ui';

let mockPermissions: string[] = [];
const mockOwner = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('react-router-dom', async () => ({
  ...(await vi.importActual('react-router-dom')),
  useNavigate: () => vi.fn(),
  useParams: () => ({ id: 'model-1' }),
}));
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (permission: string) => mockPermissions.includes(permission) }),
}));
vi.mock('../../components/semantic-models/runs/RunProgressView', () => ({ RunProgressView: () => <div data-testid="run-view" /> }));
vi.mock('../../services/semanticModelContextFiles', async () => ({
  ...(await vi.importActual('../../services/semanticModelContextFiles')),
  modelContextFiles: () => mockOwner.current,
}));

const ALL = ['semantic_models:read', 'semantic_models:write', 'semantic_models:delete', 'semantic_models:generate', 'ontologies:write'];
const MODEL = {
  id: 'model-1', name: 'Ventas', description: null, connectionId: 'conn-1', databaseName: 'ventas', status: 'ready',
  model: { version: '0.1.1', semantic_model: [{ name: 'ventas', datasets: [{ name: 'orders' }, { name: 'customers' }, { name: 'products' }] }] },
  modelVersion: 7, tableCount: 3, fieldCount: 9, relationshipCount: 1, metricCount: 2, createdByUserId: 'u',
  createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-20T10:00:00.000Z', hasGenerationContext: true,
  connection: { name: 'Almacén', dbType: 'postgresql' }, specVersion: '0.1.1', specValid: true,
};
const AUTHOR = { id: 'u', name: 'María López' };
const note = { id: 'p-1', kind: 'text', title: '', text: 'Amounts are in cents.', addedBy: AUTHOR, addedAt: '2026-12-18T10:00:00.000Z' };
const filePart = (n: number, over: object = {}) => ({
  id: `f-${n}`, kind: 'file', title: `manual-${n}.pdf`, text: 'x', fileName: `manual-${n}.pdf`, readStatus: 'read', pages: 4,
  addedBy: AUTHOR, addedAt: '2026-12-18T10:00:00.000Z', ...over,
});
const context = (parts: object[] = [note], over: object = {}) => ({
  semanticModelId: 'model-1', context: parts.length ? 'Amounts are in cents.' : null, parts, length: parts.length ? 21 : 0,
  createdBy: parts.length ? AUTHOR : null, updatedBy: parts.length ? AUTHOR : null,
  updatedAt: parts.length ? '2026-12-18T10:00:00.000Z' : null, modelVersion: 7, ...over,
});
const IMPACT = {
  changes: [{ kind: 'note_changed', partId: 'p-1', title: '', everything: false, datasets: ['orders'], metrics: ['revenue'] }],
  everything: false, datasets: ['orders'], metrics: ['revenue'], unchanged: false,
};
const refusal = (status: number, code: string, message = code, details?: object) => HttpResponse.json({ statusCode: status, code, message, details }, { status });

interface Sent {
  body: any;
  ifMatch: string | null;
}
let puts: Sent[];
let impacts: any[];
let runs: Sent[];

interface Served {
  stored?: object;
  impact?: () => Response;
  put?: () => Response;
  run?: () => Response;
  history?: object[];
  model?: object;
}

function serve({
  stored = context(),
  impact = () => HttpResponse.json({ data: IMPACT }),
  put = () => HttpResponse.json({ data: { ...context([{ ...note, text: 'Amounts are in colones.' }]), modelVersion: 8, changed: true } }),
  run = () => HttpResponse.json({ data: { id: 'run-9', status: 'pending' } }, { status: 201 }),
  history = [],
  model = MODEL,
}: Served = {}) {
  puts = [];
  impacts = [];
  runs = [];
  const sent = async (request: Request): Promise<Sent> => ({ body: await request.json(), ifMatch: request.headers.get('if-match') });
  server.use(
    http.get('*/api/semantic-models/model-1', () => HttpResponse.json({ data: model })),
    http.get('*/api/semantic-models/model-1/context', () => HttpResponse.json({ data: stored })),
    http.post('*/api/semantic-models/model-1/context/impact', async ({ request }) => {
      impacts.push(await request.json());
      return impact();
    }),
    http.put('*/api/semantic-models/model-1/context', async ({ request }) => {
      puts.push(await sent(request));
      return put();
    }),
    http.get('*/api/semantic-models/model-1/runs', () => HttpResponse.json({ data: history })),
    http.post('*/api/semantic-models/model-1/runs', async ({ request }) => {
      runs.push(await sent(request));
      return run();
    }),
    http.get('*/api/semantic-models/runs/:runId', () => HttpResponse.json({ data: { id: 'run-9', status: 'pending' } })),
  );
}

const open = () =>
  render(
    <ConfirmProvider>
      <SemanticModelDetailPage />
    </ConfirmProvider>,
  );
const card = async () => screen.findByRole('region', { name: 'Context' });

/** Opens the editor from the card, changes the note and saves: what the save does next is the test's. */
async function editAndSave(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Edit context' }));
  const dialog = await screen.findByRole('dialog', { name: /Edit context/ });
  const box = await within(dialog).findByRole('textbox', { name: 'Context' });
  await user.clear(box);
  await user.type(box, 'Amounts are in colones.');
  await user.click(within(dialog).getByRole('button', { name: 'Save' }));
  return dialog;
}
const step = async () => screen.findByRole('dialog', { name: /Save context/ });
const radio = (dialog: HTMLElement, name: RegExp) => within(dialog).getByRole('radio', { name });
const written = { parts: [{ id: 'p-1', kind: 'text', title: '', text: 'Amounts are in colones.' }] };

beforeEach(() => {
  mockPermissions = ALL;
  mockOwner.current = fakeOwner();
});
afterEach(() => vi.restoreAllMocks());

describe('the context card (#1341)', () => {
  it('shows the notes, the files with their state and who edited it, above the instructions', async () => {
    serve({ stored: context([note, filePart(1), filePart(2, { readStatus: 'unreadable', readCode: 'NO_TEXT' })]) });
    open();
    const region = await card();
    expect(await within(region).findByRole('group', { name: 'Your notes' })).toHaveTextContent('Amounts are in cents.');
    const [read, unreadable] = within(within(region).getByRole('list', { name: 'Your files' })).getAllByRole('listitem');
    expect(read).toHaveTextContent('manual-1.pdf · 4 pages');
    expect(within(read).getByText('Read')).toBeInTheDocument();
    expect(within(unreadable).getByText('Cannot be read')).toBeInTheDocument();
    expect(region).toHaveTextContent('Last edited by María López');
    expect(within(region).getByRole('link', { name: 'History' })).toHaveAttribute('href', '/semantic-models/model-1/history');
    expect(screen.getByRole('tabpanel').firstElementChild?.firstElementChild).toBe(region);
    // No run read it yet
    expect(await within(region).findByText(/The next run reads it/)).toBeInTheDocument();
  });

  it('says that the agent used it once a run has read it', async () => {
    serve({ history: [{ id: 'run-1', status: 'completed', createdAt: '2026-12-19T10:00:00.000Z', completedAt: '2026-12-19T10:05:00.000Z', report: null }] });
    open();
    expect(await within(await card()).findByText(/The agent used it to write every description/)).toBeInTheDocument();
  });

  it('empty: offers to add files or a note', async () => {
    serve({ stored: context([]) });
    open();
    const region = await card();
    expect(await within(region).findByText('No context yet.')).toBeInTheDocument();
    expect(region).toHaveTextContent('Knecta will update only the parts it changes');
    expect(within(region).getByRole('button', { name: 'Add files' })).toBeInTheDocument();
    await userEvent.setup().click(within(region).getByRole('button', { name: 'Add context' }));
    expect(await screen.findByRole('dialog', { name: /Edit context/ })).toBeInTheDocument();
  });

  it('shows six of many files until asked for all, and long notes short until asked', async () => {
    const long = Array.from({ length: 40 }, (_, i) => `Rule ${i + 1}: amounts are in cents.`).join('\n');
    serve({ stored: context([{ ...note, text: long }, ...Array.from({ length: 9 }, (_, i) => filePart(i + 1))]) });
    const user = userEvent.setup();
    open();
    const region = await card();
    const files = () => within(within(region).getByRole('list', { name: 'Your files' })).getAllByRole('listitem');
    await within(region).findByRole('list', { name: 'Your files' });
    expect(files()).toHaveLength(6);
    await user.click(within(region).getByRole('button', { name: 'Show all 9 files' }));
    expect(files()).toHaveLength(9);
    await user.click(within(region).getByRole('button', { name: 'Show fewer files' }));
    expect(files()).toHaveLength(6);

    const more = within(region).getByRole('button', { name: `Show all notes (${long.length.toLocaleString('en-US')} characters)` });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await user.click(more);
    expect(within(region).getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('is read only without semantic_models:write', async () => {
    mockPermissions = ['semantic_models:read'];
    serve();
    open();
    const region = await card();
    expect(await within(region).findByRole('group', { name: 'Your notes' })).toBeInTheDocument();
    for (const name of ['Edit context', 'Add files', 'Add context']) {
      expect(within(region).queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('empty and read only: offers nothing', async () => {
    mockPermissions = ['semantic_models:read'];
    serve({ stored: context([]) });
    open();
    const region = await card();
    expect(await within(region).findByText('No context yet.')).toBeInTheDocument();
    expect(within(region).queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('saving a changed context (#1341)', () => {
  it('says what the change affects before anything is written, with three choices', async () => {
    serve();
    const user = userEvent.setup();
    open();
    await editAndSave(user);
    const dialog = await step();
    expect(within(dialog).getByRole('heading', { name: 'Your change affects 1 dataset and 1 metric' })).toHaveFocus();
    expect(within(dialog).getByRole('list', { name: 'What you changed' })).toHaveTextContent('Changed noteorders · revenue');
    expect(within(dialog).getAllByRole('radio')).toHaveLength(3);
    expect(radio(dialog, /Update only what it affects/)).toBeChecked();
    expect(impacts).toEqual([written]);
    expect(puts).toHaveLength(0);
    expect(runs).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('textbox', { name: 'Context' })).toHaveValue('Amounts are in colones.');
  });

  it('"Update only what it affects" saves, then starts context_change on the version of the save', async () => {
    serve();
    const user = userEvent.setup();
    open();
    await editAndSave(user);
    await user.click(within(await step()).getByRole('button', { name: 'Save and update' }));
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(puts).toEqual([{ body: written, ifMatch: '"7"' }]);
    expect(runs).toEqual([{ body: { scope: 'context_change', datasets: ['orders'], includeMetrics: true }, ifMatch: '"8"' }]);
    expect(await screen.findByRole('dialog', { name: /Update what the context affects/ })).toBeInTheDocument();
  });

  it('asks for no metrics when none is affected', async () => {
    serve({ impact: () => HttpResponse.json({ data: { ...IMPACT, metrics: [] } }) });
    const user = userEvent.setup();
    open();
    await editAndSave(user);
    await user.click(within(await step()).getByRole('button', { name: 'Save and update' }));
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].body).toEqual({ scope: 'context_change', datasets: ['orders'], includeMetrics: false });
  });

  it('"Save only" writes the context and starts no run', async () => {
    serve();
    const user = userEvent.setup();
    open();
    await editAndSave(user);
    const dialog = await step();
    await user.click(radio(dialog, /Save only/));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Context saved')).toBeInTheDocument();
    expect(puts).toEqual([{ body: written, ifMatch: '"7"' }]);
    expect(runs).toHaveLength(0);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('"Rebuild the whole model" starts every dataset with the metrics', async () => {
    serve({ impact: () => HttpResponse.json({ data: { ...IMPACT, metrics: [] } }) });
    const user = userEvent.setup();
    open();
    await editAndSave(user);
    const dialog = await step();
    await user.click(radio(dialog, /Rebuild the whole model/));
    await user.click(within(dialog).getByRole('button', { name: 'Save and update' }));
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(puts).toHaveLength(1);
    expect(runs).toEqual([{ body: { scope: 'datasets', datasets: ['orders', 'customers', 'products'], includeMetrics: true }, ifMatch: '"8"' }]);
    expect(await screen.findByRole('dialog', { name: /Rebuild the whole model/ })).toBeInTheDocument();
  });

  it('a change that affects nothing defaults to "Save only" and offers no partial update', async () => {
    serve({ impact: () => HttpResponse.json({ data: { ...IMPACT, datasets: [], metrics: [], changes: [] } }) });
    const user = userEvent.setup();
    open();
    await editAndSave(user);
    const dialog = await step();
    expect(within(dialog).getByRole('heading', { name: 'Your change affects no dataset or metric of this model' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('radio', { name: /Update only/ })).not.toBeInTheDocument();
    expect(radio(dialog, /Save only/)).toBeChecked();
  });

  it('the same text is saved at once, without a step', async () => {
    serve({
      impact: () => HttpResponse.json({ data: { changes: [], everything: false, datasets: [], metrics: [], unchanged: true } }),
      put: () => HttpResponse.json({ data: { ...context(), changed: false } }),
    });
    const user = userEvent.setup();
    open();
    await editAndSave(user);
    expect(await screen.findByText('The context was already saved')).toBeInTheDocument();
    expect(puts).toHaveLength(1);
    expect(runs).toHaveLength(0);
  });

  it('without semantic_models:generate the context can only be saved', async () => {
    mockPermissions = ['semantic_models:read', 'semantic_models:write'];
    serve();
    const user = userEvent.setup();
    open();
    await editAndSave(user);
    const dialog = await step();
    expect(within(dialog).getAllByRole('radio')).toHaveLength(1);
    expect(radio(dialog, /Save only/)).toBeChecked();
    expect(dialog).toHaveTextContent('needs the permission to generate semantic models');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(runs).toHaveLength(0);
  });

  it('without access to a connection the context can only be saved, and says so beforehand (#1383)', async () => {
    serve({ model: { ...MODEL, access: { level: 'edit', canReadWarehouse: false, missingSources: [{ sourceKey: 'almacen', connectionName: 'Almacén', ownerName: 'José Hernández' }] } } });
    const user = userEvent.setup();
    open();
    await editAndSave(user);
    const dialog = await step();
    expect(within(dialog).getAllByRole('radio')).toHaveLength(1);
    expect(dialog).toHaveTextContent('You can save the context. Updating the model with it');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(runs).toHaveLength(0);
  });

  it('is read only at level use, whatever the role allows (#1383)', async () => {
    serve({ model: { ...MODEL, access: { level: 'use', canReadWarehouse: true } } });
    open();
    const region = await card();
    expect(await within(region).findByRole('group', { name: 'Your notes' })).toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'Edit context' })).not.toBeInTheDocument();
  });

  it('when what it affects cannot be worked out, it can still be saved', async () => {
    serve({ impact: () => refusal(503, 'UNAVAILABLE', 'Try again later') });
    const user = userEvent.setup();
    open();
    const dialog = await editAndSave(user);
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('What your change affects could not be worked out. Try again later');
    expect(puts).toHaveLength(0);
    await user.click(within(alert).getByRole('button', { name: 'Save only' }));
    await waitFor(() => expect(puts).toEqual([{ body: written, ifMatch: '"7"' }]));
    expect(runs).toHaveLength(0);
  });

  it('a refusal that a save would meet too offers no "Save only"', async () => {
    serve({ impact: () => refusal(409, 'CONTEXT_FILE_READING', 'A file of the context is still being read') });
    const user = userEvent.setup();
    open();
    const dialog = await editAndSave(user);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('still being read');
    expect(within(dialog).queryByRole('button', { name: 'Save only' })).not.toBeInTheDocument();
    expect(puts).toHaveLength(0);
  });

  it('a stale version is said, nothing is started, and Reload loads the latest', async () => {
    serve({ put: () => refusal(409, 'MODEL_VERSION_STALE') });
    const user = userEvent.setup();
    open();
    await editAndSave(user);
    const dialog = await step();
    await user.click(within(dialog).getByRole('button', { name: 'Save and update' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(STALE_VERSION_MESSAGE);
    expect(runs).toHaveLength(0);
    await user.click(within(alert).getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('cannot be saved while a file is read', async () => {
    const owner = fakeOwner();
    owner.status.mockImplementation(async (fileId) => fileStatus({ fileId, fileName: 'a.md' }));
    mockOwner.current = owner;
    serve();
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Edit context' }));
    const dialog = await screen.findByRole('dialog', { name: /Edit context/ });
    await user.upload(await within(dialog).findByLabelText('Files to add'), new File(['x'], 'a.md'));
    expect(await within(dialog).findByText('You can save when the file is read.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(impacts).toHaveLength(0);
  });
});

describe('the update after a save (#1341)', () => {
  it('a model with a live run is saved, shows that run and offers the update again, which then starts', async () => {
    let busy = true;
    serve({
      run: () => (busy ? refusal(409, 'RUN_IN_PROGRESS', 'A run works already', { runId: 'run-1' }) : HttpResponse.json({ data: { id: 'run-9' } }, { status: 201 })),
    });
    const user = userEvent.setup();
    open();
    await editAndSave(user);
    await user.click(within(await step()).getByRole('button', { name: 'Save and update' }));
    expect(await screen.findByText('The context is saved, but the update did not start')).toBeInTheDocument();
    expect(await screen.findByText('A regeneration that was already running')).toBeInTheDocument();
    // The live run read the context before the change: its view is not opened as this update
    expect(screen.queryByTestId('run-view')).not.toBeInTheDocument();
    expect(puts).toHaveLength(1);

    busy = false;
    await user.click(await screen.findByRole('button', { name: 'Start the update' }));
    expect(await screen.findByRole('dialog', { name: /Update what the context affects/ })).toBeInTheDocument();
    // The same request again, on the version of the model as it is now; the context is not saved twice
    expect(runs.map((r) => r.body)).toEqual([runs[0].body, runs[0].body]);
    expect(puts).toHaveLength(1);
    expect(screen.queryByText('The context is saved, but the update did not start')).not.toBeInTheDocument();
  });

  it('a run refused for a connection without access keeps the context and names it (#1383)', async () => {
    const sources = [{ key: 'almacen', connectionId: 'conn-1', connectionName: 'Almacén', dbType: 'postgresql', databaseName: 'ventas' }];
    serve({ model: { ...MODEL, sources }, run: () => refusal(403, 'CONNECTION_ACCESS_REQUIRED', 'refused', { sourceKeys: ['almacen'] }) });
    const user = userEvent.setup();
    open();
    await editAndSave(user);
    await user.click(within(await step()).getByRole('button', { name: 'Save and update' }));
    const title = await screen.findByText('The context is saved, but the update did not start');
    expect(title.closest('[role="alert"]')).toHaveTextContent('This needs access to the connection Almacén.');
    expect(puts).toHaveLength(1);
  });

  it('a run refused for another reason says why', async () => {
    serve({ run: () => refusal(429, 'TOKEN_BUDGET_EXCEEDED', 'The daily token budget is used up') });
    const user = userEvent.setup();
    open();
    await editAndSave(user);
    await user.click(within(await step()).getByRole('button', { name: 'Save and update' }));
    const title = await screen.findByText('The context is saved, but the update did not start');
    expect(title.closest('[role="alert"]')).toHaveTextContent(/token|budget/i);
    expect(await screen.findByRole('button', { name: 'Start the update' })).toBeEnabled();
  });
});

describe('new versions that wait (#1341)', () => {
  const element = (key: string) => ({
    id: `el-${key}`, kind: 'field', key, name: key, origin: 'ai', reviewStatus: 'accepted', inModel: true,
    regeneratedProposal: { runId: 'run-5', summary: {} },
  });
  const done = {
    id: 'run-5', status: 'completed', createdAt: '2026-12-19T10:00:00.000Z', completedAt: '2026-12-19T10:05:00.000Z',
    report: { regeneration: { scope: 'context_change', datasets: ['orders'], merge: { proposals: 2 }, items: { proposals: ['field:orders.amount', 'field:orders.status'] } } },
  };

  it('counts them on the card and lists them to compare', async () => {
    serve({ history: [done] });
    server.use(
      http.get('*/api/semantic-models/model-1/elements', () =>
        HttpResponse.json({ data: { items: [element('orders.amount'), element('orders.status')], total: 2, page: 1, pageSize: 100, totalPages: 1, modelVersion: 7 } }),
      ),
    );
    const user = userEvent.setup();
    open();
    const region = await card();
    expect(await within(region).findByText(/2 items have a new version from your change/)).toBeInTheDocument();
    await user.click(within(region).getByRole('button', { name: 'Compare the 2 items' }));
    const dialog = await screen.findByRole('dialog', { name: 'New versions from your change' });
    expect(within(dialog).getByRole('button', { name: 'Compare orders.amount' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Compare orders.status' })).toBeInTheDocument();
  });

  it('says when they cannot be read', async () => {
    serve({ history: [done] });
    server.use(http.get('*/api/semantic-models/model-1/elements', () => refusal(500, 'INTERNAL')));
    open();
    expect(await within(await card()).findByText(/gave 2 items a new version. Which of them still wait/)).toBeInTheDocument();
  });
});

describe('the model page keeps what it had (#1341)', () => {
  it('has every header action, the chips, the Context button, the sources, the review progress and all eight tabs', async () => {
    serve();
    const counts = { total: 4, needs_review: 4, accepted: 0, rejected: 0, checks: { passed: 4, failed: 0, inconclusive: 0, not_checked: 0 } };
    server.use(
      http.get('*/api/semantic-models/model-1/elements/summary', () =>
        HttpResponse.json({ data: { modelVersion: 7, ...counts, byKind: { dataset: counts, field: counts, relationship: counts, metric: counts } } }),
      ),
    );
    open();
    await screen.findByRole('heading', { level: 1, name: 'Ventas' });
    for (const name of [/schema changes/i, /^export/i, /^context$/i]) {
      expect(screen.getAllByRole('button', { name }).length).toBeGreaterThan(0);
    }
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    for (const name of [/^validate/i, /^import/i, /^delete/i]) expect(await screen.findByRole('menuitem', { name })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    for (const chip of ['Ready', 'Ossie 0.1.1', 'Valid against the Ossie schema', 'Version 7']) expect(screen.getByText(chip)).toBeInTheDocument();
    expect(screen.getByText('Source: Almacén (PostgreSQL)')).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Review progress' })).toBeInTheDocument();
    const tabs = within(screen.getByRole('tablist', { name: 'Semantic model sections' })).getAllByRole('tab');
    expect(tabs.map((t) => t.getAttribute('href'))).toEqual(
      ['overview', 'datasets', 'domains', 'relationships', 'metrics', 'history', 'run-report', 'yaml'].map((t) =>
        t === 'overview' ? expect.stringMatching(/^\/semantic-models\/model-1(\/overview)?$/) : `/semantic-models/model-1/${t}`,
      ),
    );
  });
});
