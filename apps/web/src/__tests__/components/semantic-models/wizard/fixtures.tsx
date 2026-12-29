/**
 * Shared fixtures of the "New semantic model" tests (#641): a small catalog
 * behind MSW that answers as `/api/catalog/*` does, a log of what was asked,
 * and helpers to render the wizard.
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import { fireEvent, render as renderBare, screen, waitFor, within } from '@testing-library/react';
import { server } from '../../../mocks/server';
import { render, mockUser, type MockUser } from '../../../utils/test-utils';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { AuthContext } from '../../../../contexts/AuthContext';
import { ConfirmProvider } from '../../../../ui';
import { NotificationProvider } from '../../../../contexts/NotificationContext';
import { forgetDrafts } from '../../../../components/semantic-models/wizard/draftSession';
import type { ModelDraft } from '../../../../services/semanticModelDrafts';
import type { ContextPartWrite } from '../../../../services/semanticModelSuggestions';
import NewConnectionPage from '../../../../pages/NewConnectionPage';
import NewSemanticModelPage from '../../../../pages/NewSemanticModelPage';
import type { TableReference } from '../../../../types';

export interface FakeTable {
  name: string;
  type?: 'table' | 'view' | 'files';
  rows?: number;
  columns?: number;
  comment?: string;
}

export interface FakeConnection {
  id: string;
  name: string;
  dbType?: string;
  kind?: 'warehouse' | 'files';
  databaseName?: string | null;
  discovery?: boolean;
  lastTestedAt?: string | null;
  tableCountEstimate?: number;
  /** database → schema → tables */
  databases?: Record<string, Record<string, (string | FakeTable)[]>>;
  /** Schemas whose tables the API could not count, with its reason. */
  uncounted?: Record<string, string>;
  /** How the API says the databases were listed. Left out, it says nothing, as an API before #892. */
  listing?: { status: 'complete' | 'saved_only'; reason?: string };
}

export const WAREHOUSE: FakeConnection = {
  id: 'wh',
  name: 'Warehouse',
  databaseName: 'sales',
  databases: {
    sales: {
      public: [
        { name: 'orders', rows: 1200, columns: 60, comment: 'One row per order' },
        { name: 'customers', rows: 300, columns: 40 },
        { name: 'order.items', rows: 5000, columns: 20 },
      ],
      hr: ['employees'],
    },
  },
};

export const LAKE: FakeConnection = {
  id: 'lake',
  name: 'Lake',
  dbType: 's3',
  kind: 'files',
  databaseName: null,
  databases: { raw: { _root: [{ name: 'orders', type: 'files' }] }, curated: { exports: [{ name: 'daily.v2', type: 'files' }] } },
};

export interface CatalogLog {
  connections: number;
  /** Query strings of tree requests, with the connection id. */
  tree: { id: string; database: string | null; refresh: boolean }[];
  tables: URLSearchParams[];
  resolve: unknown[];
  columns: URLSearchParams[];
  runs: unknown[];
  tests: string[];
  /** Drafts on the fake server, by id. */
  drafts: Map<string, StoredDraft>;
  /** Bodies of the draft requests: made, changed, its context, and ids deleted. */
  made: Record<string, unknown>[];
  saved: Record<string, unknown>[];
  contexts: ContextPartWrite[][];
  deleted: string[];
  /** Ids of files uploaded to a draft, and of those removed. */
  uploads: string[];
  removedFiles: string[];
  /** Bodies of size checks, and names searched for by the name check. */
  measures: unknown[];
  nameChecks: string[];
}

export const ok = (data: unknown, status = 200) => HttpResponse.json({ data }, { status });
export const fail = (status: number, code?: string, details?: unknown, message = 'Request failed') =>
  HttpResponse.json({ code, details, message }, { status });

export type StoredPart = Record<string, unknown> & { id: string; kind: string; title: string; text: string };
export interface StoredDraft {
  draft: ModelDraft;
  parts: StoredPart[];
}

export const DRAFT_ID = 'd-1';
/** What the API says of a file; by default it is read. */
export const fileRead = (fileId: string, over: Record<string, unknown> = {}) => ({
  fileId,
  jobId: null,
  staged: false,
  kind: 'file',
  fileName: `${fileId}.md`,
  mime: 'text/markdown',
  bytes: 10,
  pages: null,
  pagesWithoutText: null,
  chars: 10,
  words: 2,
  readStatus: 'read',
  readCode: null,
  pagesRead: null,
  progress: null,
  ...over,
});
export const draftStub = (over: Partial<ModelDraft> = {}): ModelDraft => ({
  id: DRAFT_ID,
  name: 'Ventas',
  description: '',
  step: 'tables',
  connectionIds: [],
  selection: [],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  expiresAt: '2026-01-08T00:00:00Z',
  ...over,
});

/** A draft to start from. The connections are those of its tables, else all that are served. */
export interface SeededDraft extends Partial<ModelDraft> {
  parts?: StoredPart[];
}

/** The fake drafts API of the catalog served last. */
let current: { log: CatalogLog; connections: FakeConnection[] } | null = null;

function draftHandlers(log: CatalogLog, fromRun: SeededDraft | undefined): HttpHandler[] {
  let made = 0;
  let partId = 0;
  let fileId = 0;
  const gone = () => fail(404, 'DRAFT_NOT_FOUND');
  const context = (d: StoredDraft) => ({ parts: d.parts, context: '', length: 0, limits: { maxPdfMb: 20, maxPages: 300, maxFiles: 10 } });
  const stored = (body: SeededDraft, id: string) => {
    const { parts = [], ...draft } = body;
    const value: StoredDraft = { draft: draftStub({ ...draft, id }), parts };
    log.drafts.set(id, value);
    return value;
  };
  return [
    http.get('*/api/semantic-models/drafts', () =>
      ok({
        max: 10,
        items: [...log.drafts.values()].map(({ draft: { selection, ...rest }, parts }) => ({
          ...rest,
          tables: selection.length,
          contextParts: parts.length,
          files: parts.filter((p) => p.kind !== 'text').length,
        })),
      }),
    ),
    http.post('*/api/semantic-models/drafts', async ({ request }) => {
      const body = (await request.json()) as Partial<ModelDraft> & { fromRunId?: string };
      log.made.push(body as Record<string, unknown>);
      const { fromRunId, ...fields } = body;
      return ok(stored({ ...(fromRunId ? { step: 'generate' as const, ...fromRun } : { step: 'name' as const }), ...fields }, `d-new-${++made}`).draft, 201);
    }),
    http.get('*/api/semantic-models/drafts/:id', ({ params }) => {
      const d = log.drafts.get(String(params.id));
      return d ? ok(d.draft) : gone();
    }),
    http.patch('*/api/semantic-models/drafts/:id', async ({ params, request }) => {
      const body = (await request.json()) as Partial<ModelDraft>;
      log.saved.push(body as Record<string, unknown>);
      const d = log.drafts.get(String(params.id));
      if (!d) return gone();
      const next = { ...d.draft, ...body };
      // As the API: a table is of a chosen connection
      if (next.selection.some((t) => !next.connectionIds.includes(t.connectionId))) return fail(400, 'VALIDATION_ERROR');
      d.draft = next;
      return ok(next);
    }),
    http.delete('*/api/semantic-models/drafts/:id', ({ params }) => {
      log.deleted.push(String(params.id));
      return log.drafts.delete(String(params.id)) ? new HttpResponse(null, { status: 204 }) : gone();
    }),
    // The body is not read: a test says what became of a file
    http.post('*/api/semantic-models/drafts/:id/context/files', ({ params }) => {
      const d = log.drafts.get(String(params.id));
      if (!d) return gone();
      const id = `file-${++fileId}`;
      log.uploads.push(id);
      d.parts.push({ id, kind: 'file', title: id, text: '', fileName: `${id}.md`, readStatus: null });
      return ok({ fileId: id, jobId: `job-${fileId}`, progress: null }, 202);
    }),
    http.get('*/api/semantic-models/drafts/:id/context/files/:fileId', ({ params }) => ok(fileRead(String(params.fileId)))),
    http.delete('*/api/semantic-models/drafts/:id/context/files/:fileId', ({ params }) => {
      log.removedFiles.push(String(params.fileId));
      const d = log.drafts.get(String(params.id));
      if (d) d.parts = d.parts.filter((p) => p.id !== params.fileId);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get('*/api/semantic-models/drafts/:id/context', ({ params }) => {
      const d = log.drafts.get(String(params.id));
      return d ? ok(context(d)) : gone();
    }),
    http.put('*/api/semantic-models/drafts/:id/context', async ({ params, request }) => {
      const { parts } = (await request.json()) as { parts: ContextPartWrite[] };
      log.contexts.push(parts);
      const d = log.drafts.get(String(params.id));
      if (!d) return gone();
      d.parts = parts.map((part) => {
        const before = d.parts.find((p) => p.id === (part as { id?: string }).id);
        return { ...(before ?? { id: `part-${++partId}`, kind: 'text', title: '', text: '' }), ...part } as StoredPart;
      });
      return ok(context(d));
    }),
  ];
}

const tableOf = (t: string | FakeTable): FakeTable => (typeof t === 'string' ? { name: t } : t);

function search(connections: FakeConnection[], ids: string[], f: { database?: string | null; schema?: string | null; q?: string | null; type?: string | null }) {
  const found = [];
  for (const c of connections.filter((x) => ids.includes(x.id))) {
    for (const [database, schemas] of Object.entries(c.databases ?? {})) {
      if (f.database && f.database !== database) continue;
      for (const [schema, tables] of Object.entries(schemas)) {
        if (f.schema !== undefined && f.schema !== null && f.schema !== schema) continue;
        for (const raw of tables) {
          const t = tableOf(raw);
          if (f.q && !t.name.toLowerCase().includes(f.q.toLowerCase())) continue;
          if (f.type && (t.type ?? 'table') !== f.type) continue;
          found.push({
            connectionId: c.id,
            connectionName: c.name,
            dbType: c.dbType ?? 'postgresql',
            database,
            schema,
            name: t.name,
            type: t.type ?? 'table',
            ...(t.rows === undefined ? {} : { rowCountEstimate: t.rows }),
            ...(t.columns === undefined ? {} : { columnCount: t.columns }),
            ...(t.comment ? { comment: t.comment } : {}),
          });
        }
      }
    }
  }
  return found;
}

export interface FakeOptions {
  connections?: FakeConnection[];
  imports?: { id: string; connectionId: string }[];
  columnsPerCall?: number;
  /** Names of the models that exist. */
  modelNames?: string[];
  /** What differs from a small context that fits. */
  measure?: Record<string, unknown>;
  /** What a draft made from a run holds. */
  fromRun?: SeededDraft;
}

export const measureAnswer = (over: Record<string, unknown> = {}) => ({
  characters: 40,
  tokensEstimate: 10,
  estimateMethod: 'characters_per_4',
  modelWindowTokens: 200000,
  share: 0.00005,
  fitsOneCall: true,
  perRunCalls: null,
  perRunTokensEstimate: null,
  ...over,
});

/** Installs the catalog (and the other endpoints the wizard asks) and returns what gets asked. */
export function serveCatalog(options: FakeOptions = {}): CatalogLog {
  const connections = options.connections ?? [WAREHOUSE];
  const log: CatalogLog = { connections: 0, tree: [], tables: [], resolve: [], columns: [], runs: [], tests: [], measures: [], nameChecks: [], drafts: new Map(), made: [], saved: [], contexts: [], deleted: [], uploads: [], removedFiles: [] };
  current = { log, connections };
  const handlers: HttpHandler[] = [
    http.get('*/api/catalog/connections', () => {
      log.connections += 1;
      return ok(
        connections.map((c) => ({
          id: c.id,
          name: c.name,
          dbType: c.dbType ?? 'postgresql',
          kind: c.kind ?? 'warehouse',
          databaseName: c.databaseName === undefined ? null : c.databaseName,
          capabilities: { discovery: c.discovery ?? true },
          lastTestedAt: c.lastTestedAt === undefined ? '2026-01-01T00:00:00Z' : c.lastTestedAt,
          ...(c.tableCountEstimate === undefined ? {} : { tableCountEstimate: c.tableCountEstimate }),
        })),
      );
    }),
    http.get('*/api/catalog/connections/:id/tree', ({ params, request }) => {
      const url = new URL(request.url);
      const database = url.searchParams.get('database');
      log.tree.push({ id: String(params.id), database, refresh: url.searchParams.get('refresh') === 'true' });
      const c = connections.find((x) => x.id === params.id);
      if (database === null)
        return ok({
          databases: Object.keys(c?.databases ?? {}).map((name) => ({ name, ...(c?.listing && name === c.databaseName ? { default: true } : {}) })),
          ...(c?.listing ? { listing: c.listing } : {}),
        });
      return ok({
        schemas: Object.entries(c?.databases?.[database] ?? {}).map(([name, t]) =>
          c?.uncounted?.[name] ? { name, tableCount: null, reason: c.uncounted[name] } : { name, tableCount: t.length },
        ),
      });
    }),
    http.get('*/api/catalog/tables/columns', ({ request }) => {
      log.columns.push(new URL(request.url).searchParams);
      return ok([
        { name: 'id', dataType: 'integer', nativeType: 'int8', isNullable: false, isPrimaryKey: true },
        { name: 'note', dataType: 'string', isNullable: true, isPrimaryKey: false, comment: 'Free text' },
      ]);
    }),
    http.get('*/api/catalog/tables', ({ request }) => {
      const p = new URL(request.url).searchParams;
      log.tables.push(p);
      const found = search(connections, p.getAll('connectionIds'), {
        database: p.get('database'),
        schema: p.get('schema'),
        q: p.get('q'),
        type: p.get('type'),
      });
      const page = Number(p.get('page') ?? 1);
      const pageSize = Number(p.get('pageSize') ?? 50);
      return ok({ items: found.slice((page - 1) * pageSize, page * pageSize), total: found.length, page, pageSize, partial: [] });
    }),
    http.post('*/api/catalog/tables/resolve', async ({ request }) => {
      const body = (await request.json()) as { filter: { connectionIds: string[]; database?: string; schema?: string; q?: string; type?: string } };
      log.resolve.push(body);
      const found = search(connections, body.filter.connectionIds, body.filter);
      const items = found.map(({ connectionId, database, schema, name, type, columnCount }) => ({ connectionId, database, schema, table: name, type, columnCount }));
      return ok({ items, total: items.length, partial: [] });
    }),
    http.get('*/api/data-imports', () => {
      const items = options.imports ?? [];
      return ok({ items, total: items.length, page: 1, pageSize: 100, totalPages: 1 });
    }),
    http.get('*/api/system-settings', () => ok({ semanticModel: { describe: { columnsPerCall: options.columnsPerCall ?? 40 } } })),
    http.post('*/api/connections/:id/test', ({ params }) => {
      log.tests.push(String(params.id));
      return ok({ success: true, message: 'Connection successful', latencyMs: 4 });
    }),
    http.get('*/api/semantic-models', ({ request }) => {
      log.nameChecks.push(new URL(request.url).searchParams.get('search') ?? '');
      const items = (options.modelNames ?? []).map((name, i) => ({ id: `m-${i}`, name }));
      return ok({ items, total: items.length, page: 1, pageSize: 100, totalPages: 1 });
    }),
    http.post('*/api/semantic-models/context/measure', async ({ request }) => {
      log.measures.push(await request.json());
      return ok(measureAnswer(options.measure));
    }),
    http.post('*/api/semantic-models/runs', async ({ request }) => {
      const body = (await request.json()) as { draftId?: string };
      log.runs.push(body);
      // The draft goes with the start of its run
      if (body.draftId) log.drafts.delete(body.draftId);
      return ok({ id: 'run-new', status: 'pending' }, 201);
    }),
    ...draftHandlers(log, options.fromRun),
  ];
  server.use(...handlers);
  return log;
}

export const ALL_PERMISSIONS = [
  'semantic_models:generate',
  'semantic_models:read',
  'connections:read',
  'connections:write',
  'connections:test',
  'data_imports:read',
  'system_settings:read',
];

export function userWith(permissions: string[] = ALL_PERMISSIONS): MockUser {
  return { ...mockUser, permissions };
}

export interface RenderWizardOptions {
  permissions?: string[];
  /** Router state, such as `fromRunId`. */
  state?: unknown;
  /** The draft that is opened: at "Tables" with every connection unless said otherwise. Null: a new model, at "Name". */
  draft?: SeededDraft | null;
}

/** Puts the draft on the fake server and returns the address the wizard is opened at. */
function seed(draft: SeededDraft | null | undefined, state: unknown): string {
  // What a test before left open is not of this one
  forgetDrafts();
  if (draft === null || state !== null || !current) return '';
  const { log, connections } = current;
  const { parts = [], ...fields } = draft ?? {};
  const chosen = fields.selection?.length ? fields.selection.map((t) => t.connectionId) : connections.map((c) => c.id);
  log.drafts.set(fields.id ?? DRAFT_ID, { draft: draftStub({ connectionIds: [...new Set(chosen)].slice(0, 20), ...fields }), parts });
  return `?draft=${fields.id ?? DRAFT_ID}`;
}

export function renderWizard({ permissions, state = null, draft }: RenderWizardOptions = {}) {
  const search = seed(draft, state);
  return render(<NewSemanticModelPage />, {
    wrapperOptions: {
      user: userWith(permissions),
      route: { pathname: '/semantic-models/new', search, state } as unknown as string,
    },
  });
}

/** The wizard and the New connection page at their addresses, as in the app, for what goes from one to the other. */
export function renderRoutes({ permissions, state = null, draft }: RenderWizardOptions = {}) {
  const search = seed(draft, state);
  const router = createMemoryRouter(
    [
      { path: '/semantic-models/new', element: <NewSemanticModelPage /> },
      { path: '/connections/new', element: <NewConnectionPage /> },
      { path: '*', element: <p>Elsewhere</p> },
    ],
    { initialEntries: [{ pathname: '/semantic-models/new', search, state, key: 'first' }] },
  );
  const view = renderBare(
    <AuthContext.Provider value={{ user: userWith(permissions), isAuthenticated: true, isLoading: false } as never}>
      <NotificationProvider>
        <ConfirmProvider>
          <RouterProvider router={router} />
        </ConfirmProvider>
      </NotificationProvider>
    </AuthContext.Provider>,
  );
  return { router, ...view };
}

export const ref = (table: string, over: Partial<TableReference> = {}): TableReference => ({
  connectionId: 'wh',
  database: 'sales',
  schema: 'public',
  table,
  ...over,
});

/** A draft that already holds a selection: the quickest way to a filled wizard. */
export const draftOf = (selection: TableReference[], over: SeededDraft = {}): SeededDraft => ({ selection, name: 'Retried', ...over });

export const many = (count: number, prefix = 'table_') => Array.from({ length: count }, (_, i) => `${prefix}${String(i).padStart(4, '0')}`);

const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The card of a source that can be opened, by the name of its connection. */
export const card = (name: string) => screen.getByRole('button', { name: new RegExp(`^${escaped(name)}, `) });
export const findCard = (name: string) => screen.findByRole('button', { name: new RegExp(`^${escaped(name)}, `) });
/** A row of the Databases screen. */
export const findDatabase = (name: string) => screen.findByRole('button', { name: new RegExp(`^${escaped(name)}(,|$)`) });

/** The tick box of a listed table: by its name and where it is. */
export const tableBox = (name: string, connection = 'Warehouse', path = 'sales / public') =>
  screen.getByLabelText(`Select ${name}, ${connection}, ${path}`) as HTMLInputElement;

/** A schema of the Tables screen. */
export const group = (schema: string) => screen.getByRole('group', { name: schema });
export const findGroup = (schema: string) => screen.findByRole('group', { name: schema });
/** The header that opens and closes it; its name ends with the count. */
export const groupHeader = (schema: string) => within(within(group(schema)).getByRole('heading')).getByRole('button');
/** "Select all", "Select matches" or "Clear" of a schema. */
export const groupAction = (schema: string) => within(group(schema)).getByRole('button', { name: new RegExp(`, ${escaped(schema)}$`) });
export const SEARCH = 'Search tables in this database';

/** Opens the Warehouse connection, whose first schema is open. */
export async function openWarehouse() {
  fireEvent.click(await findCard('Warehouse'));
  await screen.findByLabelText('Select orders, Warehouse, sales / public');
}

/** The bar of "Choose tables". An open drawer hides it from assistive technology. */
export const bar = () => screen.getByRole('region', { name: 'Selection', hidden: true });
/** "2 tables", from what the bar says. */
export const selectedCount = () => {
  // A notice above the count may be a status too
  const text = within(bar()).getAllByRole('status', { hidden: true }).slice(-1)[0].textContent!;
  return text === 'No tables yet' ? '0 tables' : text.replace(/ from .*/, '');
};

/** Opens the selection from the bar. */
export async function review() {
  fireEvent.click(within(bar()).getByRole('button', { name: /Review the selection$/ }));
  return screen.findByRole('dialog', { name: 'Selected tables' });
}
export async function closeReview() {
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Selected tables' })).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Selected tables' })).not.toBeInTheDocument());
}

export const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** From "Tables" to the step "Generate". */
export async function goToGenerate() {
  fireEvent.click(screen.getByRole('button', { name: 'Next: generate' }));
  await screen.findByRole('region', { name: 'Summary' });
}
/** The step on screen, by the name of its group: "Step 2 of 5: Context". */
export const stepGroup = (name: string) => screen.getByRole('group', { name: new RegExp(`^Step \\d of 5: ${name}$`) });
export const findStep = (name: string) => screen.findByRole('group', { name: new RegExp(`^Step \\d of 5: ${name}$`) });
/** A value of the summary of "Generate". */
export const summary = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling!.textContent;
export const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

/** The newest of what was asked. */
export const last = <T,>(asked: T[]): T => asked[asked.length - 1];
