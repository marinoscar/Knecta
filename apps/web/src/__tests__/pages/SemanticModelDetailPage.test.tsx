import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';
import SemanticModelDetailPage from '../../pages/SemanticModelDetailPage';
import { ConfirmProvider } from '../../ui';
import { POLL_MS } from '../../hooks/usePolling';
import { historyPage, historyVersion } from '../helpers/history';
import { modelDeletion, stoppedModelDeletion } from '../helpers/modelDeletion';

// The YAML tab runs the real CodeMirror (its accessible name comes from an
// extension). It measures text through Range rects, which jsdom lacks: without
// these, a measure after a test ends throws an uncaught error.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  const empty = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  Range.prototype.getClientRects = () => Object.assign([] as DOMRect[], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => empty;
}

const mockNavigate = vi.fn();
let mockCanDelete = true;
let mockCanWrite = true;
let mockCanGenerate = true;
let mockParams: { id: string; tab?: string } = { id: 'model-1' };

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    useParams: () => mockParams,
  };
});

vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (perm: string) =>
      perm === 'semantic_models:delete'
        ? mockCanDelete
        : perm === 'semantic_models:write'
          ? mockCanWrite
          : perm === 'semantic_models:generate'
            ? mockCanGenerate
            : true,
  }),
}));

// The page asks through useConfirm(), which App.tsx provides above the shell.
function renderPage() {
  return render(
    <ConfirmProvider>
      <SemanticModelDetailPage />
    </ConfirmProvider>,
  );
}

/** The lesser actions of the header are in its "More" menu (#1383). */
async function moreAction(user: ReturnType<typeof userEvent.setup>, name: string | RegExp) {
  await user.click(await screen.findByRole('button', { name: 'More' }));
  await user.click(await screen.findByRole('menuitem', { name }));
}

describe('SemanticModelDetailPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCanDelete = true;
    mockCanWrite = true;
    mockCanGenerate = true;
    mockParams = { id: 'model-1' };
  });

  it('shows a loading skeleton, then the model name, status and back link', async () => {
    renderPage();

    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();

    expect(await screen.findByRole('heading', { level: 1, name: 'Test Semantic Model' })).toBeInTheDocument();
    expect(screen.getByText('Test semantic model description')).toBeInTheDocument();
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /semantic models/i })).toHaveAttribute('href', '/semantic-models');
  });

  it('puts a Context button next to the version chip; saving raises the version without reloading the model (SMS.3)', async () => {
    let puts: { body: unknown; ifMatch: string | null }[] = [];
    let modelLoads = 0;
    server.use(
      http.get('*/api/semantic-models/:id', ({ params }) => {
        modelLoads += 1;
        return HttpResponse.json({
          data: {
            id: params.id, name: 'Test Semantic Model', description: null, connectionId: 'conn-1', databaseName: 'testdb', status: 'ready',
            model: { tables: [] }, modelVersion: 1, tableCount: 1, fieldCount: 1, relationshipCount: 0, metricCount: 0,
            createdByUserId: 'u', createdAt: '2026-12-12T00:00:00.000Z', updatedAt: '2026-12-12T00:00:00.000Z', hasGenerationContext: false,
          },
        });
      }),
      // #1341: a save first says what it affects; this model has nothing to update
      http.post('*/api/semantic-models/:id/context/impact', () =>
        HttpResponse.json({ data: { changes: [], everything: true, datasets: [], metrics: [], unchanged: false } }),
      ),
      http.put('*/api/semantic-models/:id/context', async ({ request }) => {
        puts.push({ body: await request.json(), ifMatch: request.headers.get('if-match') });
        return HttpResponse.json({
          data: { semanticModelId: 'model-1', context: 'EMEA retail.', length: 12, createdBy: { id: 'u', name: 'María López' }, updatedBy: { id: 'u', name: 'María López' }, updatedAt: '2026-12-21T00:00:00.000Z', modelVersion: 2, changed: true },
        });
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('heading', { level: 1, name: 'Test Semantic Model' });
    expect(screen.getByText('Version 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Context' }));
    const dialog = await screen.findByRole('dialog', { name: /Generation context/ });
    expect(await within(dialog).findByText(/No context is saved for this model/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Edit' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Context' }), 'EMEA retail.');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('radio', { name: /Save only/ })).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ body: { parts: [{ kind: 'text', title: '', text: 'EMEA retail.' }] }, ifMatch: '"1"' });
    expect(await screen.findByText('Version 2')).toBeInTheDocument();
    expect(modelLoads).toBe(1);
    puts = [];
  });

  it('offers an Export menu (YAML or JSON, Ossie 0.1.1 or 0.3 development) and Delete', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'More' }));
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', { name: /^export/i }));
    for (const label of ['YAML · Ossie 0.1.1', 'JSON · Ossie 0.1.1', 'YAML · Ossie 0.3 (development)', 'JSON · Ossie 0.3 (development)']) {
      expect(screen.getByRole('menuitem', { name: label })).toBeInTheDocument();
    }
  });

  it('exports through the export route and warns about lossy 0.3 mappings from the headers', async () => {
    const user = userEvent.setup();
    const created = vi.fn(() => 'blob:mock');
    global.URL.createObjectURL = created;
    global.URL.revokeObjectURL = vi.fn();
    let query = '';
    server.use(
      http.get('*/api/semantic-models/model-1/export', ({ request }) => {
        query = new URL(request.url).search;
        return new HttpResponse('version: 0.3.0.dev0\n', {
          headers: {
            'Content-Type': 'application/yaml',
            'Content-Disposition': 'attachment; filename="retail_sales.ossie-0.3.yaml"',
            'X-Ossie-Spec-Version': '0.3.0.dev0',
            'X-Ossie-Spec-Status': 'development',
            'X-Ossie-Schema-Valid': 'true',
            'X-Ossie-Lossy-Mappings': '2',
          },
        });
      }),
    );
    renderPage();

    await user.click(await screen.findByRole('button', { name: /^export/i }));
    await user.click(screen.getByRole('menuitem', { name: 'YAML · Ossie 0.3 (development)' }));

    expect(await screen.findByText(/Saved retail_sales\.ossie-0\.3\.yaml/)).toHaveTextContent(
      'Ossie 0.3.0.dev0 is a development version and may still change; 2 mappings could not carry all information portably',
    );
    expect(query).toBe('?format=yaml&spec=0.3');
    expect(created).toHaveBeenCalled();
  });

  it('hides Delete without the delete permission', async () => {
    const user = userEvent.setup();
    mockCanDelete = false;
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'More' }));
    expect(screen.getByRole('menuitem', { name: 'Import' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('deletes after confirmation, stays and shows the progress', async () => {
    const user = userEvent.setup();
    let deleted = false;
    server.use(
      http.delete('*/api/semantic-models/model-1', () => {
        deleted = true;
        return HttpResponse.json({ data: { id: 'model-1', name: 'Test Semantic Model', status: 'deleting', deletion: modelDeletion() } }, { status: 202 });
      }),
    );
    renderPage();

    await moreAction(user, /^delete$/i);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete this semantic model?')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('review state');
    expect(dialog).toHaveTextContent('generation context');
    expect(dialog).not.toHaveTextContent('Ontologies');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    expect(await screen.findByRole('heading', { name: 'Deleting this semantic model' })).toBeInTheDocument();
    expect(deleted).toBe(true);
    expect(mockNavigate).not.toHaveBeenCalled();
    // The button that had the focus is gone: the card has it.
    await waitFor(() => expect(document.activeElement).toContainElement(screen.getByRole('region', { name: 'Semantic model deletion' })));
  });

  describe('Deletion (#826)', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const model = (over: object = {}) => ({
      id: 'model-1', name: 'Upstream operations', description: 'Wells', connectionId: 'c-1', databaseName: 'erp', status: 'deleting', model: { semantic_model: [] }, modelVersion: 1,
      tableCount: 120, fieldCount: 1842, relationshipCount: 3, metricCount: 1, createdByUserId: 'u-1', createdAt: '2026-12-21T00:00:00Z', updatedAt: '2026-12-21T00:00:00Z', deletion: modelDeletion(), ...over,
    });
    const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    const TO_LIST = ['/semantic-models', { replace: true, state: { deletedSemanticModel: 'Upstream operations' } }] as const;
    /** `current` is what the next read answers; null: gone. */
    const serve = (current: { value: object | null }) =>
      server.use(http.get('*/api/semantic-models/model-1', () => (current.value ? HttpResponse.json({ data: current.value }) : HttpResponse.json({ message: 'Not found' }, { status: 404 }))));

    it.each([undefined, 'yaml'])('shows only the deletion: who started it and how far it is (tab %s)', async (tab) => {
      mockParams = { id: 'model-1', tab };
      serve({ value: model() });
      renderPage();
      expect(await screen.findByRole('heading', { name: 'Deleting this semantic model' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1, name: 'Upstream operations' })).toBeInTheDocument();
      expect(screen.getByText('120 datasets · 1,842 fields')).toBeInTheDocument();
      expect(screen.getByText('Deleting')).toBeInTheDocument();
      expect(screen.getByText(/^Started by María López at /)).toBeInTheDocument();
      expect(screen.queryByRole('tab')).not.toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it('follows it to the end, and goes to the list, which says so', async () => {
      const current: { value: object | null } = { value: model() };
      serve(current);
      renderPage();
      await screen.findByText('58%');
      current.value = model({ deletion: modelDeletion({ percent: 90, stepIndex: 4 }) });
      await poll();
      expect(await screen.findByText('90%')).toBeInTheDocument();
      current.value = null;
      await poll();
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(...TO_LIST));
      expect(screen.queryByText('Not found')).not.toBeInTheDocument();
    });

    it('keeps the last progress when it cannot reach Knecta, and says so', async () => {
      let calls = 0;
      server.use(http.get('*/api/semantic-models/model-1', () => { calls += 1; return calls === 1 ? HttpResponse.json({ data: model() }) : new HttpResponse(null, { status: 503 }); }));
      renderPage();
      await screen.findByText('58%');
      for (const failed of [2, 3, 4]) {
        await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS * 4); });
        await waitFor(() => expect(calls).toBeGreaterThanOrEqual(failed));
      }
      expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
      expect(screen.getByText('58%')).toBeInTheDocument();
    });

    it('continues one that stopped', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const current = { value: model({ deletion: stoppedModelDeletion() }) };
      serve(current);
      let continued = 0;
      server.use(
        http.post('*/api/semantic-models/model-1/deletion/continue', () => {
          continued += 1;
          current.value = model();
          return HttpResponse.json({ data: model() }, { status: 202 });
        }),
      );
      renderPage();
      expect(await screen.findByText('Deletion stopped')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Continue deleting' }));
      expect(await screen.findByRole('heading', { name: 'Deleting this semantic model' })).toBeInTheDocument();
      expect(continued).toBe(1);
    });

    it.each([
      [409, { code: 'DELETION_RUNNING', message: 'x' }],
      [404, { message: 'x' }],
    ])('continue answered with %i: shows what there is now', async (status, body) => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const current = { value: model({ deletion: stoppedModelDeletion() }) };
      serve(current);
      server.use(http.post('*/api/semantic-models/model-1/deletion/continue', () => { current.value = model(); return HttpResponse.json(body, { status }); }));
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Continue deleting' }));
      if (status === 404) return waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(...TO_LIST));
      expect(await screen.findByText('Someone else already continued it.')).toBeInTheDocument();
      expect(await screen.findByRole('heading', { name: 'Deleting this semantic model' })).toBeInTheDocument();
    });

    it('has no "Continue deleting" without semantic_models:delete', async () => {
      mockCanDelete = false;
      serve({ value: model({ deletion: stoppedModelDeletion() }) });
      renderPage();
      expect(await screen.findByText(/Ask someone who can delete semantic models/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Continue deleting' })).not.toBeInTheDocument();
    });

    it('shows the deletion someone else started when its own is refused', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const current = { value: model({ status: 'ready', deletion: null }) };
      serve(current);
      server.use(http.delete('*/api/semantic-models/model-1', () => { current.value = model(); return HttpResponse.json({ code: 'SEMANTIC_MODEL_DELETING', message: 'x' }, { status: 409 }); }));
      renderPage();
      await moreAction(user, /^delete$/i);
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
      expect(await screen.findByText('This semantic model is already being deleted.')).toBeInTheDocument();
      expect(await screen.findByRole('heading', { name: 'Deleting this semantic model' })).toBeInTheDocument();
    });
  });

  it.each([1440, 390])('in use: names the ontologies as links, and stays (%i px)', async (width) => {
    const restore = mockViewportWidth(width);
    try {
      const user = userEvent.setup();
      server.use(
        http.delete('*/api/semantic-models/model-1', () =>
          HttpResponse.json({ code: 'SEMANTIC_MODEL_IN_USE', message: 'In use', details: { ontologies: [{ id: 'o-1', name: 'Ventas' }, { id: 'o-2', name: 'Pozos' }] } }, { status: 409 }),
        ),
      );
      renderPage();
      const direct = screen.queryByRole('button', { name: 'More' }) ?? (await screen.findByRole('button', { name: /^delete$|^more$/i }));
      await user.click(direct);
      if (!screen.queryByRole('dialog')) await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
      const dialog = await screen.findByRole('dialog', { name: /was not deleted/ });
      expect(dialog).toHaveTextContent('This semantic model is used by 2 ontologies. Delete them first.');
      expect(within(dialog).getByRole('link', { name: 'Ventas' })).toHaveAttribute('href', '/ontologies/o-1');
      expect(within(dialog).getByRole('link', { name: 'Pozos' })).toHaveAttribute('href', '/ontologies/o-2');
    } finally {
      restore();
    }
  });

  it('does not delete when the confirmation is cancelled', async () => {
    const user = userEvent.setup();
    let deleted = false;
    server.use(
      http.delete('*/api/semantic-models/model-1', () => {
        deleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderPage();

    await moreAction(user, /^delete$/i);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deleted).toBe(false);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('shows an error banner with Retry when the model fails to load', async () => {
    server.use(
      http.get('*/api/semantic-models/model-1', () =>
        HttpResponse.json({ message: 'Boom' }, { status: 500 }),
      ),
    );
    renderPage();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /semantic models/i })).toBeInTheDocument();
  });

  it('collapses the actions into a More menu on a phone', async () => {
    const restore = mockViewportWidth(390);
    try {
      const user = userEvent.setup();
      renderPage();

      await screen.findByRole('heading', { level: 1, name: 'Test Semantic Model' });
      expect(screen.queryByRole('button', { name: /^export/i })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'More' }));
      expect(screen.getByRole('menuitem', { name: 'Export · YAML · Ossie 0.1.1' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: 'Import' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: /delete/i })).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  describe('shell (SMQ.11)', () => {
    const counts = (total: number, needs: number, accepted: number, rejected: number, failed: number) => ({
      total,
      needs_review: needs,
      accepted,
      rejected,
      checks: { passed: total - failed, failed, inconclusive: 0, not_checked: 0 },
    });

    function serveModel(extra: Record<string, unknown>) {
      server.use(
        http.get('*/api/semantic-models/model-1', () =>
          HttpResponse.json({
            data: {
              id: 'model-1',
              name: 'retail_sales',
              description: 'Orders, customers and stores',
              connectionId: 'conn-1',
              databaseName: 'retail',
              status: 'ready',
              model: { version: '0.1.1', semantic_model: [{ name: 'retail_sales', datasets: [], relationships: [], metrics: [] }] },
              modelVersion: 7,
              tableCount: 12,
              fieldCount: 90,
              relationshipCount: 14,
              metricCount: 10,
              createdByUserId: 'u1',
              createdAt: '2026-12-01T10:00:00Z',
              updatedAt: '2026-12-20T10:00:00Z',
              specVersion: '0.1.1',
              specValid: true,
              specProblems: [],
              lastRun: { id: 'run-1', outcome: 'completed_with_warnings', failedTables: [{ table: 'returns', reasonCode: 'timeout', message: 'x' }] },
              ...extra,
            },
          }),
        ),
        http.get('*/api/semantic-models/model-1/elements/summary', () =>
          HttpResponse.json({
            data: {
              modelVersion: 7,
              ...counts(63, 14, 33, 8, 8),
              byKind: { dataset: counts(12, 0, 12, 0, 0), field: counts(27, 4, 23, 0, 0), relationship: counts(14, 5, 6, 3, 3), metric: counts(10, 5, 0, 5, 5) },
            },
          }),
        ),
      );
    }

    it('puts "Review first" on the Overview (#1350)', async () => {
      serveModel({});
      let asked: URLSearchParams | null = null;
      server.use(
        http.get('*/api/semantic-models/model-1/elements', ({ request }) => {
          asked = new URL(request.url).searchParams;
          return HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 5, totalPages: 0, modelVersion: 7 } });
        }),
      );
      renderPage();
      const card = await screen.findByRole('region', { name: 'Review first' });
      expect(await within(card).findByText('Nothing is waiting for a review.')).toBeInTheDocument();
      expect(Object.fromEntries(asked!)).toEqual({ status: 'needs_review', sort: 'review', pageSize: '5' });
    });

    it('shows the Ossie spec version, the schema result, the edit version and the review progress', async () => {
      serveModel({});
      renderPage();
      expect(await screen.findByRole('heading', { level: 1, name: 'retail_sales' })).toBeInTheDocument();
      expect(screen.getByText('Ossie 0.1.1')).toBeInTheDocument();
      expect(screen.getByText('Valid against the Ossie schema')).toBeInTheDocument();
      expect(screen.getByText('Version 7')).toBeInTheDocument();
      const progress = screen.getByRole('region', { name: 'Review progress' });
      expect(await within(progress).findByText('41 of 63 elements reviewed')).toBeInTheDocument();
      expect(within(progress).getByText('14 need review')).toBeInTheDocument();
      expect(within(progress).getByText('8 rejected by checks')).toBeInTheDocument();
      expect(within(progress).getByText('1 table failed')).toBeInTheDocument();
    });

    describe('sources of the model (#646)', () => {
      const ventas = { key: 'ventas', connectionId: 'conn-1', connectionName: 'Ventas', dbType: 'postgresql', databaseName: 'retail' };
      const ops = { key: 'ops', connectionId: 'conn-2', connectionName: 'Operaciones', dbType: 'snowflake', databaseName: null };

      it('names the one connection in the header; Overview stays as it was', async () => {
        serveModel({ connection: { name: 'Ventas', dbType: 'postgresql' } });
        renderPage();
        expect(await screen.findByText('Source: Ventas (PostgreSQL)')).toBeInTheDocument();
        expect(screen.getByText('Connection')).toBeInTheDocument();
        expect(screen.getByText('Database')).toBeInTheDocument();
        expect(screen.getByText('retail')).toBeInTheDocument();
      });

      it('lists every source, in the header and on Overview', async () => {
        serveModel({ connection: { name: 'Ventas', dbType: 'postgresql' }, sources: [ventas, ops] });
        renderPage();
        expect(await screen.findByText('Sources: Ventas (PostgreSQL), Operaciones (Snowflake)')).toBeInTheDocument();
        const rows = within(screen.getByRole('list', { name: 'Connections' })).getAllByRole('listitem');
        expect(rows.map((r) => r.textContent)).toEqual(['VentasPostgreSQLDatabase retail', 'OperacionesSnowflakeAll databases']);
      });

      it('adds the database when two sources are of one connection', async () => {
        serveModel({ sources: [ventas, { ...ventas, key: 'ventas_2', databaseName: 'stock' }] });
        renderPage();
        expect(await screen.findByText('Sources: Ventas · retail (PostgreSQL), Ventas · stock (PostgreSQL)')).toBeInTheDocument();
      });

      it('names none when the connection was deleted', async () => {
        serveModel({ connectionId: null, connection: null });
        renderPage();
        await screen.findByText('Version 7');
        expect(screen.queryByText(/^Sources?:/)).not.toBeInTheDocument();
      });
    });

    it('counts the schema problems of an invalid model', async () => {
      serveModel({ specValid: false, specProblems: [{ pointer: '/a', message: 'x' }, { pointer: '/b', message: 'y' }] });
      renderPage();
      expect(await screen.findByText('2 schema problems')).toBeInTheDocument();
    });

    it('makes every tab a link to its route segment, with counts', async () => {
      serveModel({});
      renderPage();
      const metrics = await screen.findByRole('tab', { name: /metrics/i });
      expect(metrics).toHaveAttribute('href', '/semantic-models/model-1/metrics');
      await waitFor(() => expect(metrics).toHaveTextContent('Metrics10'));
      expect(screen.getByRole('tab', { name: /overview/i })).toHaveAttribute('href', '/semantic-models/model-1');
      expect(screen.getByRole('tab', { name: /run report/i })).toHaveAttribute('href', '/semantic-models/model-1/run-report');
      expect(screen.getByRole('tab', { name: /overview/i })).toHaveAttribute('aria-selected', 'true');
    });

    it('opens the tab its address names', async () => {
      serveModel({});
      mockParams = { id: 'model-1', tab: 'metrics' };
      renderPage();
      expect(await screen.findByRole('tab', { name: /metrics/i })).toHaveAttribute('aria-selected', 'true');
      expect(await screen.findByRole('button', { name: 'All · 10' })).toBeInTheDocument();
      expect(screen.getByText('This model has no metrics')).toBeInTheDocument();
    });

    it('has a Domains tab between Datasets and Relationships, with the domain count (SMQ.21)', async () => {
      const ext = [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { domains: [{ name: 'Sales', status: 'suggested' }, { name: 'People', status: 'accepted' }] } }) }];
      serveModel({ model: { version: '0.1.1', semantic_model: [{ name: 'retail_sales', custom_extensions: ext, datasets: [], relationships: [], metrics: [] }] } });
      renderPage();
      const tabs = await screen.findAllByRole('tab');
      const names = tabs.map((t) => (t.textContent ?? '').replace(/\d+$/, ''));
      expect(names.indexOf('Domains')).toBe(names.indexOf('Datasets') + 1);
      expect(names.indexOf('Relationships')).toBe(names.indexOf('Domains') + 1);
      const domains = screen.getByRole('tab', { name: /domains/i });
      expect(domains).toHaveAttribute('href', '/semantic-models/model-1/domains');
      await waitFor(() => expect(domains).toHaveTextContent('Domains2'));
    });

    it('shows the History tab after Metrics, and its list without write permission (#1173)', async () => {
      mockCanWrite = false;
      mockCanDelete = false;
      mockCanGenerate = false;
      mockParams = { id: 'model-1', tab: 'history' };
      serveModel({});
      server.use(
        http.get('*/api/semantic-models/model-1/history/authors', () => HttpResponse.json({ data: { items: [] } })),
        http.get('*/api/semantic-models/model-1/history', () => HttpResponse.json({ data: historyPage([historyVersion({ current: true })]) })),
      );
      renderPage();
      const tabs = await screen.findAllByRole('tab');
      const names = tabs.map((t) => (t.textContent ?? '').replace(/\d+$/, ''));
      expect(names.indexOf('History')).toBe(names.indexOf('Metrics') + 1);
      const history = screen.getByRole('tab', { name: 'History' });
      expect(history).toHaveAttribute('href', '/semantic-models/model-1/history');
      expect(history).toHaveAttribute('aria-selected', 'true');
      expect(await screen.findByText('v48')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /restore|compare|pin/i })).not.toBeInTheDocument();
      // #1174: reading a version and comparing two need no write permission
      expect(screen.getByRole('link', { name: 'View version 48' })).toHaveAttribute('href', '/semantic-models/model-1/history/48');
      expect(screen.getByRole('link', { name: 'Compare two versions' })).toHaveAttribute('href', '/semantic-models/model-1/history/compare');
    });

    it('opens the Domains tab its address names and loads the domains (SMQ.21)', async () => {
      serveModel({});
      server.use(
        http.get('*/api/semantic-models/model-1/domains', () =>
          HttpResponse.json({ data: { modelVersion: 7, domains: [{ name: 'Sales', description: '', origin: 'ai', status: 'suggested', datasetCount: 1 }], unassignedCount: 0, datasets: [{ name: 'orders', label: null, schema: null, description: '', domain: 'Sales', reason: null }] } }),
        ),
      );
      mockParams = { id: 'model-1', tab: 'domains' };
      renderPage();
      expect(await screen.findByRole('tab', { name: /domains/i })).toHaveAttribute('aria-selected', 'true');
      expect(await screen.findByRole('heading', { name: 'Sales' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Accept all' })).toBeInTheDocument();
    });

    it('opens the dataset editor on the Datasets tab (SMQ.12)', async () => {
      serveModel({});
      mockParams = { id: 'model-1', tab: 'datasets' };
      renderPage();
      expect(await screen.findByRole('tab', { name: /datasets/i })).toHaveAttribute('aria-selected', 'true');
      expect(await screen.findByRole('searchbox', { name: 'Search datasets and fields' })).toBeInTheDocument();
      // The table the last run could not build is listed, failed
      const list = await screen.findByRole('list', { name: 'Datasets of the model' });
      expect(within(list).getByRole('button', { name: /returns/ })).toHaveTextContent('Failed');
    });

    it('keeps the model up to date from Overview and the header: failed tables to retry and schema changes (SMQ.16)', async () => {
      const user = userEvent.setup();
      serveModel({ failedTables: [{ table: 'public.returns', reasonCode: 'timeout', message: 'x', runId: 'run-1' }] });
      server.use(
        http.get('*/api/semantic-models/model-1/drift', () =>
          HttpResponse.json({
            data: {
              semanticModelId: 'model-1', modelVersion: 7, checkedAt: '2026-12-21T10:00:00Z', status: 'checked', schemas: [],
              newTables: [{ table: 'public.refunds', type: 'TABLE', previouslyFailed: false }], removedTables: [], newColumns: [], removedColumns: [], changedTypes: [],
              inconclusiveTables: [], uncheckedFields: 0, counts: { newTables: 1, removedTables: 0, newColumns: 0, removedColumns: 0, changedTypes: 0 },
            },
          }),
        ),
      );
      renderPage();
      const card = await screen.findByRole('region', { name: 'Keep the model up to date' });
      expect(within(card).getByText('1 table could not be generated')).toBeInTheDocument();
      expect(within(card).getByText('public.returns')).toBeInTheDocument();
      await user.click(within(card).getByRole('button', { name: 'Retry failed tables' }));
      expect(await screen.findByRole('dialog', { name: 'Retry failed tables' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      await user.click(screen.getByRole('button', { name: 'Schema changes' }));
      const drift = await screen.findByRole('dialog', { name: 'Schema changes' });
      expect(await within(drift).findByText('1 change found')).toBeInTheDocument();
      await user.click(within(drift).getByRole('button', { name: 'Add the new tables' }));
      expect(await screen.findByRole('dialog', { name: 'Add public.refunds' })).toBeInTheDocument();
    });

    describe('Run report: Retry this table (SMQ.16)', () => {
      const report = {
        version: 1,
        outcome: 'completed_with_warnings',
        datasets: { selected: 13, generated: 12, failed: [{ table: 'public.returns', reasonCode: 'timeout', message: 'x' }] },
        relationships: { kept: 14, rejected: 0 },
        metrics: { kept: 0, rejected: 0 },
        validation: { fatal: [], warnings: [], autoFixes: [] },
        review: { ran: false, findings: [] },
        phases: [],
      };
      function serveRuns() {
        const created: unknown[] = [];
        server.use(
          http.get('*/api/semantic-models/model-1/runs', () =>
            HttpResponse.json({
              data: [
                {
                  id: 'run-1', semanticModelId: 'model-1', connectionId: 'conn-1', databaseName: 'retail', selectedSchemas: ['public'], selectedTables: [],
                  status: 'completed', plan: null, progress: null, errorMessage: null, startedAt: '2026-12-21T09:14:00Z', completedAt: '2026-12-21T09:18:12Z',
                  createdAt: '2026-12-21T09:13:58Z', updatedAt: '2026-12-21T09:18:12Z', report,
                },
              ],
            }),
          ),
          http.get('*/api/semantic-models/model-1/elements', () => HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 10, totalPages: 0, modelVersion: 7 } })),
          http.post('*/api/semantic-models/model-1/runs', async ({ request }) => {
            created.push(await request.json());
            return HttpResponse.json({ data: { id: 'run-9', status: 'pending' } }, { status: 201 });
          }),
          http.post('*/api/semantic-models/runs/run-9/stream', () => new HttpResponse(null, { status: 500 })),
        );
        return created;
      }

      it('opens the retry of that one table and starts a failed_tables run', async () => {
        const user = userEvent.setup();
        serveModel({ failedTables: [{ table: 'public.returns', reasonCode: 'timeout', message: 'x', runId: 'run-1' }] });
        const created = serveRuns();
        mockParams = { id: 'model-1', tab: 'run-report' };
        renderPage();
        const review = await screen.findByRole('region', { name: 'Review these first' });
        await user.click(within(review).getByRole('button', { name: 'Retry this table' }));
        const dialog = await screen.findByRole('dialog', { name: 'Retry public.returns' });
        await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
        await waitFor(() => expect(created).toEqual([{ scope: 'failed_tables', tables: ['public.returns'], includeMetrics: false }]));
      });

      it('hides the button without semantic_models:generate', async () => {
        mockCanGenerate = false;
        serveModel({ failedTables: [{ table: 'public.returns', reasonCode: 'timeout', message: 'x', runId: 'run-1' }] });
        serveRuns();
        mockParams = { id: 'model-1', tab: 'run-report' };
        renderPage();
        await screen.findByRole('region', { name: 'Review these first' });
        expect(screen.getByText('public.returns')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Retry this table' })).not.toBeInTheDocument();
      });
    });

    it('validates the stored model against Ossie and Knecta and links each problem to its element', async () => {
      const user = userEvent.setup();
      serveModel({});
      let body: unknown = null;
      server.use(
        http.post('*/api/semantic-models/model-1/validate', async ({ request }) => {
          body = await request.json();
          return HttpResponse.json({
            data: {
              stored: true,
              modelVersion: 7,
              validatedAt: '2026-12-21T16:00:00.000Z',
              ossie: {
                specVersion: '0.1.1',
                valid: false,
                truncated: false,
                problems: [{ source: 'ossie', severity: 'error', pointer: '/semantic_model/0/metrics/0/name', message: 'must be string', element: { kind: 'metric', key: 'revenue' } }],
              },
              knecta: {
                valid: true,
                problems: [],
                warnings: [{ source: 'knecta', severity: 'warning', code: 'SOURCE_NOT_FOUND', pointer: '/semantic_model/0/datasets/1/source', message: 'Source public.notes was not found on the connection', element: { kind: 'dataset', key: 'notes' } }],
                fixedIssues: [],
                sources: { status: 'checked', checked: 2, missing: [{ dataset: 'notes', source: 'public.notes', pointer: '/semantic_model/0/datasets/1/source' }], unchecked: [] },
              },
            },
          });
        }),
      );
      renderPage();
      await moreAction(user, 'Validate against Ossie');
      const dialog = await screen.findByRole('dialog', { name: 'Validate against Ossie' });
      expect(body).toEqual({});
      expect(dialog).toHaveTextContent('1 schema problem');
      expect(dialog).toHaveTextContent('/semantic_model/0/metrics/0/name');
      expect(within(dialog).getByRole('link', { name: 'Go to metric revenue' })).toHaveAttribute('href', '/semantic-models/model-1/metrics?element=revenue');
      expect(within(dialog).getByTestId('source-check')).toHaveTextContent('1 dataset source not found on the connection.');
      expect(within(dialog).getByRole('link', { name: 'Go to dataset notes' })).toBeInTheDocument();
      expect(dialog).toHaveTextContent('its Ossie result was saved');
    });

    it('opens the import dialog from the header', async () => {
      const user = userEvent.setup();
      serveModel({});
      renderPage();
      await moreAction(user, 'Import');
      // #1266: an Excel workbook unless the person says YAML or JSON
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'YAML or JSON' }));
      expect(await screen.findByRole('dialog', { name: 'Import an Ossie document' })).toBeInTheDocument();
    });

    it('offers the Excel workbook first in Export, also without semantic_models:write', async () => {
      const user = userEvent.setup();
      serveModel({});
      mockCanWrite = false;
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Export' }));
      const [first] = screen.getAllByRole('menuitem');
      expect(first).toHaveTextContent('Excel workbook');
      expect(first).toHaveTextContent('Edit it in Excel, then import it again');
      expect(screen.queryByRole('button', { name: /^(Import|More)$/, hidden: true })).not.toBeInTheDocument();
    });

    it('without semantic_models:write hides Validate and Import and makes the YAML read only', async () => {
      serveModel({});
      mockCanWrite = false;
      mockParams = { id: 'model-1', tab: 'yaml' };
      renderPage();
      expect(await screen.findByText('Read only')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^(Validate against Ossie|Import|More)$/ })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /copy/i })).toBeInTheDocument();
    });

    it('sends the model version with a YAML save and says so when it is stale', async () => {
      const user = userEvent.setup();
      serveModel({});
      mockParams = { id: 'model-1', tab: 'yaml' };
      let ifMatch: string | null = null;
      server.use(
        http.get('*/api/semantic-models/model-1/yaml', () => HttpResponse.json({ data: { yaml: 'semantic_model:\n  - name: retail_sales\n', name: 'retail_sales' } })),
        http.patch('*/api/semantic-models/model-1', ({ request }) => {
          ifMatch = request.headers.get('if-match');
          return HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 });
        }),
      );
      renderPage();
      const editor = await screen.findByRole('textbox', { name: 'Semantic model YAML' });
      await user.click(editor);
      await user.keyboard('x');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByText(/Someone changed this model since you opened it/)).toBeInTheDocument();
      expect(ifMatch).toBe('"7"');
    });
  });
});

// OD.8: the Ontology Doctor's links open a dialog; nothing runs until it is confirmed.
describe('SemanticModelDetailPage with a regeneration link', () => {
  beforeEach(() => {
    mockCanWrite = true;
    mockCanGenerate = true;
    mockParams = { id: 'model-1' };
    server.use(
      http.get('*/api/semantic-models/:id', ({ params }) =>
        HttpResponse.json({
          data: {
            id: params.id, name: 'Test Semantic Model', description: null, connectionId: 'conn-1', databaseName: 'testdb', status: 'ready',
            model: { tables: [] }, modelVersion: 1, tableCount: 1, fieldCount: 1, relationshipCount: 0, metricCount: 0,
            createdByUserId: 'u', createdAt: '2026-12-12T00:00:00.000Z', updatedAt: '2026-12-12T00:00:00.000Z', hasGenerationContext: false,
          },
        }),
      ),
    );
  });

  const open = (search: string) =>
    render(
      <ConfirmProvider>
        <SemanticModelDetailPage />
      </ConfirmProvider>,
      { wrapperOptions: { route: `/semantic-models/model-1${search}` } },
    );

  it('?regenerate= opens the regenerate dialog for the datasets', async () => {
    open('?regenerate=orders');
    expect(await screen.findByRole('dialog', { name: 'Regenerate orders' })).toBeInTheDocument();
  });

  describe('?addTables= in a model with two connections (#648)', () => {
    const sources = [
      { key: 'sales', connectionId: 'c-1', connectionName: 'Sales Postgres', dbType: 'postgresql', databaseName: 'retail' },
      { key: 'ops', connectionId: 'c-2', connectionName: 'Operations Postgres', dbType: 'postgresql', databaseName: 'ops' },
    ];
    let posted: unknown[] = [];
    beforeEach(() => {
      posted = [];
      server.use(
        http.get('*/api/semantic-models/:id', ({ params }) =>
          HttpResponse.json({
            data: {
              id: params.id, name: 'Test Semantic Model', description: null, connectionId: 'c-1', databaseName: 'retail', status: 'ready', sources,
              model: { semantic_model: [{ name: 'm', datasets: [] }] }, modelVersion: 1, tableCount: 0, fieldCount: 0, relationshipCount: 0, metricCount: 0,
              createdByUserId: 'u', createdAt: '2026-12-12T00:00:00.000Z', updatedAt: '2026-12-12T00:00:00.000Z', hasGenerationContext: false,
            },
          }),
        ),
        http.post('*/api/semantic-models/:id/runs', async ({ request }) => {
          posted.push(await request.json());
          return HttpResponse.json({ code: 'RUN_IN_PROGRESS', message: 'busy' }, { status: 409 });
        }),
      );
    });

    it('asks for the table of the connection in the link', async () => {
      open('?addTables=public.returns&source=ops');
      const dialog = await screen.findByRole('dialog', { name: 'Add public.returns (Operations Postgres)' });
      await userEvent.click(within(dialog).getByRole('button', { name: 'Add tables' }));
      await waitFor(() => expect(posted).toHaveLength(1));
      expect(posted[0]).toMatchObject({ scope: 'new_tables', tables: [{ sourceKey: 'ops', schema: 'public', table: 'returns' }] });
    });

    it('opens Schema changes for a connection the model does not have', async () => {
      open('?addTables=public.returns&source=gone');
      expect(await screen.findByRole('dialog', { name: /schema changes/i })).toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: /^Add / })).not.toBeInTheDocument();
    });
  });

  it('?changes=1 opens Schema changes', async () => {
    open('?changes=1');
    expect(await screen.findByRole('dialog', { name: /schema changes/i })).toBeInTheDocument();
  });

  it('says why nothing opens without semantic_models:generate', async () => {
    mockCanGenerate = false;
    open('?regenerate=orders');
    expect(await screen.findByText(/needs someone who may generate semantic models/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('SemanticModelDetailPage: Instructions for AI (#1223)', () => {
  const documentWith = (instructions: string) => ({ version: '0.1.1', semantic_model: [{ name: 'retail_sales', ai_context: { instructions }, datasets: [] }] });
  const modelWith = (model: unknown, modelVersion = 7) => ({
    id: 'model-1', name: 'retail_sales', description: null, connectionId: 'conn-1', databaseName: 'retail', status: 'ready', model, modelVersion,
    tableCount: 1, fieldCount: 1, relationshipCount: 0, metricCount: 0, createdByUserId: 'u', createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-20T10:00:00Z', hasGenerationContext: false,
  });
  let stored: ReturnType<typeof modelWith>;
  const serve = () => server.use(http.get('*/api/semantic-models/model-1', () => HttpResponse.json({ data: stored })));
  const page = () => (
    <ConfirmProvider>
      <SemanticModelDetailPage />
    </ConfirmProvider>
  );

  beforeEach(() => {
    mockCanWrite = true;
    mockParams = { id: 'model-1' };
    stored = modelWith(documentWith('Amounts are in USD.'));
    serve();
  });

  async function typeAndSave(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('button', { name: 'Edit instructions for AI' }));
    const field = screen.getByRole('textbox', { name: 'Instructions' });
    await user.clear(field);
    await user.type(field, 'Weeks start on Monday.');
    await user.click(screen.getByRole('button', { name: 'Save' }));
  }

  it('follows the Context card at the top of the Overview tab', async () => {
    render(page());
    const region = await screen.findByRole('region', { name: 'Instructions for AI' });
    const cards = screen.getByRole('tabpanel').firstElementChild!.children;
    expect(cards[0]).toBe(screen.getByRole('region', { name: 'Context' }));
    expect(cards[1]).toBe(region);
  });

  it('is not there for a model without a document', async () => {
    stored = modelWith(null);
    render(page());
    await screen.findByRole('heading', { level: 1, name: 'retail_sales' });
    expect(screen.queryByRole('region', { name: 'Instructions for AI' })).not.toBeInTheDocument();
  });

  it('after a save the version chip and the YAML tab show the new text without reading the model again', async () => {
    let reads = 0;
    server.use(
      http.get('*/api/semantic-models/model-1', () => {
        reads += 1;
        return HttpResponse.json({ data: stored });
      }),
      http.patch('*/api/semantic-models/model-1', () =>
        HttpResponse.json({ data: { ...modelWith(documentWith('Weeks start on Monday.'), 8), ontologiesOutOfDate: [] } }),
      ),
    );
    const user = userEvent.setup();
    const view = render(page());
    await typeAndSave(user);
    expect(await screen.findByText('Version 8')).toBeInTheDocument();
    mockParams = { id: 'model-1', tab: 'yaml' };
    view.rerender(page());
    expect(await screen.findByRole('textbox', { name: 'Semantic model YAML' })).toHaveTextContent('Weeks start on Monday.');
    expect(reads).toBe(1);
  });

  it('Reload after a stale version reads the model and keeps the typed text', async () => {
    server.use(http.patch('*/api/semantic-models/model-1', () => HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 })));
    const user = userEvent.setup();
    render(page());
    await typeAndSave(user);
    stored = modelWith(documentWith('Amounts are in EUR.'), 9);
    await user.click(await screen.findByRole('button', { name: 'Reload' }));
    expect(await screen.findByText('Version 9')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Instructions' })).toHaveValue('Weeks start on Monday.');
    expect(screen.getByText('The stored instructions changed while you were editing')).toBeInTheDocument();
  });
});
