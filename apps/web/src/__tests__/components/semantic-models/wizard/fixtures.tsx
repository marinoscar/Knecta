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
import { clearWizardDraft } from '../../../../components/semantic-models/wizard/wizardDraft';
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
  /** Bodies of size checks, and names searched for by the name check. */
  measures: unknown[];
  nameChecks: string[];
}

export const ok = (data: unknown, status = 200) => HttpResponse.json({ data }, { status });
export const fail = (status: number, code?: string, details?: unknown, message = 'Request failed') =>
  HttpResponse.json({ code, details, message }, { status });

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
  const log: CatalogLog = { connections: 0, tree: [], tables: [], resolve: [], columns: [], runs: [], tests: [], measures: [], nameChecks: [] };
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
      log.runs.push(await request.json());
      return ok({ id: 'run-new', status: 'pending' }, 201);
    }),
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
  /** Router state: a retried run. */
  state?: unknown;
}

export function renderWizard({ permissions, state = null }: RenderWizardOptions = {}) {
  // A draft of the test before is not of this one
  clearWizardDraft();
  return render(<NewSemanticModelPage />, {
    wrapperOptions: {
      user: userWith(permissions),
      route: { pathname: '/semantic-models/new', state } as unknown as string,
    },
  });
}

/** The wizard and the New connection page at their addresses, as in the app, for what goes from one to the other. */
export function renderRoutes({ permissions, state = null }: RenderWizardOptions = {}) {
  clearWizardDraft();
  const router = createMemoryRouter(
    [
      { path: '/semantic-models/new', element: <NewSemanticModelPage /> },
      { path: '/connections/new', element: <NewConnectionPage /> },
      { path: '*', element: <p>Elsewhere</p> },
    ],
    { initialEntries: [{ pathname: '/semantic-models/new', state, key: 'first' }] },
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

/** Router state of a retried run that already holds a selection: the quickest way to a filled wizard. */
export function retryOf(selection: TableReference[], over: Record<string, unknown> = {}) {
  return {
    retryRun: {
      selection,
      connectionId: selection[0]?.connectionId ?? '',
      databaseName: selection[0]?.database ?? '',
      selectedSchemas: [],
      selectedTables: [],
      name: 'Retried',
      instructions: null,
      ...over,
    },
  };
}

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
/** From step 2 to the review; Next waits for the name and size checks. */
export async function goToGenerate() {
  fireEvent.click(screen.getByRole('button', { name: 'Next: generate' }));
  await screen.findByRole('heading', { name: 'Review and Generate' });
}
export const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

/** The newest of what was asked. */
export const last = <T,>(asked: T[]): T => asked[asked.length - 1];
