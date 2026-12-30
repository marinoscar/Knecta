/** #1349: the filter "Queried in 90 days" of the step "Tables", the use on a row, and what is said when the query history cannot tell. */
import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { delay, http } from 'msw';
import { server } from '../../../mocks/server';
import type { CatalogTableUsage, CatalogUsage } from '../../../../services/catalog';
import type { ConnectionQueryHistory } from '../../../../services/connectionQueryHistory';
import { LAKE, WAREHOUSE, bar, fail, last, many, ok, openSchema, ref, renderWizard, searchFor, selectedCount, serveCatalog, tableBox, type FakeConnection, type SeededDraft } from './fixtures';

const soon = { timeout: 3000 };
const SNOW: FakeConnection = { ...WAREHOUSE, dbType: 'snowflake' };
/** A second warehouse with a query history. */
const BODEGA: FakeConnection = { ...WAREHOUSE, id: 'bodega', name: 'Bodega', dbType: 'snowflake', databases: { norte: { public: ['stock', { name: 'stock_diario', type: 'view' }] } } };
const history = (over: Partial<ConnectionQueryHistory> = {}): ConnectionQueryHistory => ({
  supported: true, access: 'yes', windowDays: 365, available: true, enabled: true, days: 90, excludeLogins: null, grantSql: null, summary: null, ...over,
});
const used = (table: string, queries: number, over: Partial<CatalogTableUsage> = {}): CatalogTableUsage => ({ database: 'sales', schema: 'public', table, queries, people: 3, ...over });
const usage = (tables: CatalogTableUsage[], over: Partial<CatalogUsage> = {}): CatalogUsage => ({ status: 'ok', days: 90, tables, truncated: false, ...over });
const SOLD = usage([used('orders', 9840), used('ventas_viejas', 700), used('customers', 1)]);

type Answer<T> = T | (() => Response | Promise<Response>);
interface Served {
  connections?: FakeConnection[];
  histories?: Record<string, Answer<ConnectionQueryHistory>>;
  usages?: Record<string, Answer<CatalogUsage>>;
  draft?: SeededDraft;
}
const answered = <T,>(answer: Answer<T>) => (typeof answer === 'function' ? (answer as () => Response)() : ok(answer));

async function show({ connections = [SNOW], histories = { wh: history() }, usages = { wh: SOLD }, draft }: Served = {}) {
  const log = serveCatalog({ connections });
  const asked: string[] = [];
  server.use(
    http.get('*/api/connections/:id/query-history', ({ params }) => answered(histories[String(params.id)] ?? history({ supported: false, access: 'not_supported' }))),
    http.get('*/api/catalog/usage', ({ request }) => {
      const id = new URL(request.url).searchParams.get('connectionId') as string;
      asked.push(id);
      return answered(usages[id]);
    }),
  );
  renderWizard({ draft });
  await screen.findByRole('searchbox', { name: 'Search tables' });
  return { log, asked };
}

const QUERIED = 'Queried in 90 days';
const findChip = (name = QUERIED) => screen.findByRole('button', { name }, soon);
const turnOn = async (name?: string) => fireEvent.click(await findChip(name));
const title = (text: string | RegExp) => screen.findByRole('heading', { level: 2, name: text }, soon);
const rows = () => within(screen.getByRole('list', { name: 'Tables' })).getAllByRole('listitem').map((li) => li.textContent);
const results = () => within(screen.getByRole('region', { name: 'Results' }));

describe('the filter', () => {
  it('lists the queried tables, the most queried first, with the use and what the catalog says of each', async () => {
    const { log, asked } = await show();
    await turnOn();
    await title('3 tables queried in 90 days');
    expect(await findChip()).toHaveAttribute('aria-pressed', 'true');
    expect(results().getByText('Most queried first')).toBeInTheDocument();
    await waitFor(() => expect(rows()).toEqual([
      'orderssales › public · Table · queried 9,840 times',
      'ventas_viejassales › public · queried 700 times · Knecta does not find it any more',
      'customerssales › public · Table · queried once',
    ]));
    // One schema, one request, and no search
    expect(log.resolve).toEqual([{ filter: { connectionIds: ['wh'], database: 'sales', schema: 'public' } }]);
    expect(log.tables).toEqual([]);
    expect(asked).toEqual(['wh']);

    expect(tableBox('ventas_viejas')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Show the columns of ventas_viejas' })).toBeDisabled();
    fireEvent.click(tableBox('orders'));
    expect(selectedCount()).toBe('1 table');
    expect(bar()).toHaveTextContent('1 picked one by one');
  });

  it('is searched and narrowed here, stays on meanwhile, and is off again when a schema is opened', async () => {
    const { log } = await show({ usages: { wh: usage([used('orders', 9), used('customers', 5), used('audit_log', 2, { schema: 'audit' })]) } });
    await turnOn();
    await title('3 tables queried in 90 days');
    searchFor('ORD');
    await title('1 table matches');
    searchFor('nada');
    await title('No table matches');
    expect(log.tables).toEqual([]);
    searchFor('');
    await title('3 tables queried in 90 days');

    await openSchema('public');
    expect(await findChip()).toHaveAttribute('aria-pressed', 'false');
    // A row of any list says how much it is used
    await waitFor(() => expect(rows()).toContain('orderssales › public · Table · queried 9 times'));
  });

  it('takes turns with "In your documents"', async () => {
    await show();
    await turnOn();
    await title('3 tables queried in 90 days');
    fireEvent.click(screen.getByRole('button', { name: 'In your documents' }));
    expect(await findChip()).toHaveAttribute('aria-pressed', 'false');
    await turnOn();
    expect(screen.getByRole('button', { name: 'In your documents' })).toHaveAttribute('aria-pressed', 'false');
    await title('3 tables queried in 90 days');
  });

  it('pages 25 at a time and looks up only the page on screen', async () => {
    const tables = many(30).map((name, i) => used(name, 100 - i, { schema: i < 25 ? 'public' : 'ops' }));
    const { log } = await show({
      connections: [{ ...SNOW, databases: { sales: { public: many(25), ops: many(30).slice(25) } } }],
      usages: { wh: usage(tables) },
    });
    await turnOn();
    await title('30 tables queried in 90 days');
    expect(rows()).toHaveLength(25);
    await waitFor(() => expect(tableBox('table_0000')).toBeEnabled());
    expect(log.resolve).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(rows()).toHaveLength(5);
    expect(results().getByText('26 to 30 of 30')).toBeInTheDocument();
    await waitFor(() => expect(tableBox('table_0025', 'Warehouse', 'sales / ops')).toBeEnabled());
    expect(log.resolve).toHaveLength(2);
  });
});

describe('selecting all', () => {
  it('adds what still exists under the search, and says what was left out', async () => {
    const { log } = await show({ usages: { wh: usage([used('orders', 9), used('orders_2019', 5), used('customers', 2)]) } });
    await turnOn();
    searchFor('order');
    await title('2 tables match');
    fireEvent.click(screen.getByRole('button', { name: 'Select all 2' }));
    expect(await screen.findByText('1 table added. 1 table left out: Knecta does not find it any more.')).toBeInTheDocument();
    expect(selectedCount()).toBe('1 table');
    expect(bar()).toHaveTextContent('Search "order" · 1');
    await waitFor(() => expect(last(log.saved)).toMatchObject({ selection: [{ ...ref('orders'), via: 'search', q: 'order' }] }), soon);
  });

  it('adds nothing when a schema cannot be looked up', async () => {
    await show();
    server.use(http.post('*/api/catalog/tables/resolve', () => fail(503, 'CATALOG_UNAVAILABLE')));
    await turnOn();
    await title('3 tables queried in 90 days');
    fireEvent.click(screen.getByRole('button', { name: 'Select all 3' }));
    await waitFor(() => expect(screen.getAllByText(/The data source could not be read in time or at all/).length).toBeGreaterThan(1));
    expect(selectedCount()).toBe('0 tables');
  });

  it('is not offered above what a model takes', async () => {
    await show({ usages: { wh: usage(many(2001).map((name) => used(name, 5))) } });
    await turnOn();
    await title('2,001 tables queried in 90 days');
    expect(results().getByText('Narrow the search to select all')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Select all/ })).not.toBeInTheDocument();
  });
});

describe('looking tables up', () => {
  it('asks for a table by itself when its schema is too large to list', async () => {
    const { log } = await show({ usages: { wh: usage([used('orders', 9), used('ya_no_esta', 4)]) } });
    server.use(
      http.post('*/api/catalog/tables/resolve', () => fail(422, 'SELECTION_TOO_LARGE')),
      http.get('*/api/catalog/tables/columns', ({ request }) => ok(new URL(request.url).searchParams.get('table') === 'orders' ? [{ name: 'id', dataType: 'bigint', nativeType: 'bigint', isNullable: false, isPrimaryKey: true }] : [])),
    );
    await turnOn();
    await waitFor(() => expect(tableBox('orders')).toBeEnabled(), soon);
    // Which of the two it is is not known
    await waitFor(() => expect(rows()).toEqual(['orderssales › public · queried 9 times', 'ya_no_estasales › public · queried 4 times · Knecta does not find it any more']));
    fireEvent.click(screen.getByRole('button', { name: 'Select all 2' }));
    expect(await screen.findByText(/2 tables left out: their schemas have more than 2,000 tables/)).toBeInTheDocument();
    expect(log.runs).toEqual([]);
  });

  it('says that a lookup failed, never that the table is gone, and tries again without reading the history again', async () => {
    const { asked } = await show();
    server.use(http.post('*/api/catalog/tables/resolve', () => fail(503, 'CATALOG_UNAVAILABLE'), { once: true }));
    await turnOn();
    expect(await screen.findByText(/^Some tables could not be looked up, so they cannot be selected yet\./, {}, soon)).toBeInTheDocument();
    expect(rows()[0]).toBe('orderssales › public · queried 9,840 times · could not be looked up');
    expect(tableBox('orders')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(tableBox('orders')).toBeEnabled(), soon);
    expect(asked).toEqual(['wh']);
  });

  it('lets a chosen table that is gone be taken out', async () => {
    await show({ draft: { selection: [ref('ventas_viejas')] } });
    await turnOn();
    await waitFor(() => expect(rows()[1]).toContain('Knecta does not find it any more'), soon);
    expect(tableBox('ventas_viejas')).toBeEnabled();
    fireEvent.click(tableBox('ventas_viejas'));
    expect(selectedCount()).toBe('0 tables');
    expect(tableBox('ventas_viejas')).toBeDisabled();
  });
});

describe('which connections it is for', () => {
  const hidden = async (served: Served) => {
    const { asked } = await show(served);
    searchFor('order');
    await screen.findByRole('list', { name: 'Tables' }, soon);
    expect(screen.queryByRole('button', { name: /^Queried/ })).not.toBeInTheDocument();
    expect(rows()[0]).not.toContain('queried');
    expect(asked).toEqual([]);
  };

  it.each([
    ['switched off', history({ enabled: false })],
    ['switched off for everyone', history({ available: false })],
    ['without the permission', history({ access: 'needs_permission' })],
    ['of a type without one', history({ supported: false, access: 'not_supported' })],
    ['whose source did not answer', history({ access: 'unknown' })],
    ['that could not be asked', () => fail(500)],
    ['of an older API', () => fail(404)],
  ])('is not shown for a history %s', async (_, answer) => {
    await hidden({ histories: { wh: answer } });
  });

  it('is not shown for a connection this draft leaves out', async () => {
    await hidden({ draft: { connectionIds: ['wh'], queryHistory: { wh: false } } });
  });

  it('merges several, says which are not covered, and follows the chosen connection', async () => {
    await show({
      connections: [SNOW, BODEGA, LAKE],
      histories: { wh: history(), bodega: history() },
      usages: { wh: SOLD, bodega: usage([used('stock', 800, { database: 'norte' }), used('stock_diario', 2, { database: 'norte' })]) },
    });
    await turnOn();
    await title('5 tables queried in 90 days');
    expect(results().getByText('Only from Warehouse, Bodega: Knecta reads no query history of the other connections.')).toBeInTheDocument();
    await waitFor(() => expect(rows().slice(0, 2)).toEqual(['ordersWarehouse · sales › public · Table · queried 9,840 times', 'stockBodega · norte › public · Table · queried 800 times']));

    const choose = async (name: string) => {
      fireEvent.click(within(screen.getByRole('group', { name: 'Where to search' })).getByRole('button', { name: /^Connection / }));
      fireEvent.click(await screen.findByRole('menuitemradio', { name }));
    };
    await choose('Bodega');
    await title('2 tables queried in 90 days');
    await waitFor(() => expect(rows()[1]).toBe('stock_diarionorte › public · View · queried 2 times'));
    await choose('Lake');
    expect(screen.queryByRole('button', { name: QUERIED })).not.toBeInTheDocument();
    expect(results().getByRole('status')).toHaveTextContent('Type at least 2 characters');
  });

  it('names no number of days when the connections look back over different times', async () => {
    await show({ connections: [SNOW, BODEGA], histories: { wh: history(), bodega: history({ days: 30 }) }, usages: { wh: SOLD, bodega: usage([], { days: 30 }) } });
    await turnOn('Queried recently');
    await title('3 tables queried recently');
    expect(results().getByText('Warehouse: 90 days, Bodega: 30 days.')).toBeInTheDocument();
  });

  it('takes the days of the answer', async () => {
    await show({ histories: { wh: history({ days: 90 }) }, usages: { wh: usage([used('orders', 3)], { days: 14 }) } });
    await turnOn('Queried in 14 days');
    await title('1 table queried in 14 days');
  });
});

describe('when the history does not tell', () => {
  it.each([
    ['off', 'Warehouse: its query history was switched off.'],
    ['needs_permission', 'Warehouse: reading its query history needs one permission from your administrator.'],
    ['unavailable', 'Warehouse: its query history could not be read in time or at all.'],
  ] as const)('says it in plain words: %s', async (status, words) => {
    await show({ usages: { wh: usage([], { status }) } });
    await turnOn();
    await title('No table found where the query history could be read');
    expect(results().getByText(new RegExp(words.replace(/\./g, '\\.')))).toBeInTheDocument();
  });

  it('says that not every query was counted', async () => {
    await show({ usages: { wh: { ...SOLD, truncated: true } } });
    await turnOn();
    expect(await screen.findByText('Not all queries of Warehouse were counted, so tables may be missing.', {}, soon)).toBeInTheDocument();
  });

  it('says that no table was queried', async () => {
    await show({ usages: { wh: usage([]) } });
    await turnOn();
    await title('No table was queried in 90 days');
    expect(results().getByText('Turn this filter off to search the whole catalog.')).toBeInTheDocument();
  });

  it('shows a refusal with a way to try again', async () => {
    let refuse = true;
    await show({ usages: { wh: () => (refuse ? fail(429, 'RATE_LIMITED') : ok(SOLD)) } });
    await turnOn();
    expect(await screen.findByText(/Warehouse: Too many requests/, {}, soon)).toBeInTheDocument();
    refuse = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await title('3 tables queried in 90 days');
  });

  it('holds nothing up while it is read', async () => {
    await show({ usages: { wh: async () => { await delay('infinite'); return ok(SOLD); } }, draft: { selection: [ref('orders')] } });
    await turnOn();
    await title('Reading the query history...');
    expect(screen.getByRole('button', { name: 'Next: generate' })).toBeEnabled();
    fireEvent.click(await findChip());
    searchFor('order');
    await title('2 tables match');
  });
});
