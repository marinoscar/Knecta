/**
 * Choosing another connection when adding a dataset from a query, in the
 * browser (#1324, epic #1322): the connection is asked first and cancel stores
 * nothing; a save stores the dataset and the model's new source; a change of
 * connection drops the test result, the AI conversation and a draft that is
 * still being written; a person without `connections:read`; a table on another
 * connection and a query over two connections as before; the phone.
 *
 * Run by `scripts/e2e/long-running.mjs --suite query-connection`: the real API,
 * PostgreSQL, Neo4j and web app behind a real nginx, with the three databases
 * of query-connection-setup.mjs and the stand-in model of the stack. Every test
 * imports a model of its own.
 */
import { expect, test, type APIRequestContext, type Locator, type Page, type Request } from '@playwright/test';
import { shareItem } from '../helpers/share.helper';

const env = (name: string) => process.env[name] ?? '';
const BASE_URL = env('BASE_URL');

interface Connection {
  id: string;
  name: string;
  database: string;
}
const CONNECTIONS = () => JSON.parse(env('E2E_QC_CONNECTIONS')) as { shop: Connection; shipping: Connection; archive: Connection };

/** The query of the second and third connection: the same tables, different rows. */
const SHIPMENTS_SQL = [
  'SELECT s.shipment_id, s.order_number, k.carrier_name, s.dispatcher',
  'FROM public.shipments s',
  'JOIN public.carriers k ON k.carrier_id = s.carrier_id',
  'ORDER BY s.shipment_id',
].join('\n');
/** #676: one table of each of two connections of the model. */
const CROSS_SQL = [
  'SELECT o.order_id, o.order_number, s.dispatcher',
  'FROM shop_warehouse.public.orders o',
  'JOIN shipping_warehouse.public.shipments s ON s.order_number = o.order_number',
  'ORDER BY o.order_id',
].join('\n');
/** A person of each database: tells which one answered. */
const SHIPPING_PERSON = 'Jorge Castillo';
const ARCHIVE_PERSON = 'Rosa Medina';

// ─── The API ─────────────────────────────────────────────────────────────────

let token = '';

/** The test sign-in of a non-production API; the built web app has no page for it. */
async function signIn(page: Page, email = env('E2E_ADMIN_EMAIL'), role: 'admin' | 'contributor' = 'admin'): Promise<void> {
  const login = () => page.request.post('/api/auth/test/login', { data: { email, role }, maxRedirects: 0 });
  // A token of its own for the requests of the test, so that it never rotates the page's cookie
  const own = (await login()).headers().location;
  token = new URLSearchParams(new URL(own, BASE_URL).hash.slice(1)).get('token') ?? '';
  expect(token).not.toBe('');
  const callback = (await login()).headers().location;
  // After the callback the app refreshes the session once; a navigation that cuts it off signs out (#1119)
  const refreshed = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/auth/refresh');
  await page.goto(callback);
  await page.waitForURL((url) => !url.pathname.startsWith('/auth'));
  await (await refreshed).finished();
}

const bearer = () => ({ authorization: `Bearer ${token}` });

async function read<T = any>(request: APIRequestContext, path: string): Promise<T> {
  const response = await request.get(`/api${path}`, { headers: bearer() });
  expect(response.status(), path).toBe(200);
  return (await response.json()).data as T;
}

interface Source {
  key: string;
  connectionId: string;
  connectionName: string;
  databaseName: string | null;
}
interface Model {
  id: string;
  name: string;
  modelVersion: number;
  sources: Source[];
  model: { semantic_model: Array<{ datasets: any[]; relationships?: any[] }> };
}

const modelOf = (request: APIRequestContext, id: string) => read<Model>(request, `/semantic-models/${id}`);
const datasetsOf = (model: Model) => model.model.semantic_model[0].datasets;
const datasetOf = (model: Model, name: string) => datasetsOf(model).find((d) => d.name === name);
/** What a cancel must leave as it was. */
const stored = (model: Model) => ({ modelVersion: model.modelVersion, sources: model.sources, document: model.model });

/** A `knecta` value of a dataset's `custom_extensions`. */
function knecta(dataset: any, key: string): unknown {
  for (const entry of dataset?.custom_extensions ?? []) {
    const data = JSON.parse(entry.data)?.knecta;
    if (data?.[key] !== undefined) return data[key];
  }
  return undefined;
}

let made = 0;

/** A new model that reads "Shop warehouse" only, imported from a document: no run, no model call. */
async function newModel(request: APIRequestContext): Promise<{ id: string; name: string }> {
  const { shop } = CONNECTIONS();
  made += 1;
  const name = `Shop sales ${made} ${Date.now()}`;
  const document = env('E2E_QC_DOCUMENT').replace('__NAME__', name).replaceAll('__DATABASE__', shop.database);
  const response = await request.post('/api/semantic-models/import', {
    headers: bearer(),
    data: { name, document, format: 'json', sourceMap: { [shop.database]: { connectionId: shop.id, database: shop.database } } },
  });
  expect(response.status(), await response.text()).toBe(201);
  const list = await read<{ items: Array<{ id: string; name: string }> }>(request, '/semantic-models?pageSize=100');
  const id = list.items.find((m) => m.name === name)!.id;
  const model = await modelOf(request, id);
  expect(model.sources.map((s) => s.connectionId)).toEqual([shop.id]);
  return { id, name };
}

// ─── The screens ─────────────────────────────────────────────────────────────

const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });
const sourceStep = (page: Page) => page.getByRole('dialog', { name: 'Which connection does the query read?' });
const queryStep = (page: Page) => page.getByRole('dialog', { name: 'New dataset from a query' });
const queryText = (page: Page) => page.getByRole('textbox', { name: 'Query', exact: true });
const testResult = (page: Page) => page.getByRole('region', { name: 'Test result' });
const testButton = (page: Page) => page.getByRole('button', { name: 'Test query' });
const continueToDataset = (page: Page) => page.getByRole('button', { name: 'Continue to the dataset' });
const continueButton = (page: Page) => page.getByRole('button', { name: 'Continue', exact: true });
const joinNote = (page: Page, name: string) => page.getByRole('note').filter({ hasText: `${name} is not part of this model yet.` });
const conversation = (page: Page) => page.getByRole('log', { name: 'Conversation with the AI' });

async function openAddDataset(page: Page, modelId: string): Promise<void> {
  await page.goto(`/semantic-models/${modelId}/datasets`);
  await page.getByRole('button', { name: 'Add dataset', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Add dataset' })).toBeVisible();
}

async function startWith(page: Page, start: 'From a table' | 'From a query'): Promise<void> {
  await page.getByRole('radio', { name: new RegExp(start) }).check();
  await continueButton(page).click();
}

/** In a source step: "Another connection", the connection and its database. */
async function pickOther(page: Page, connection: Connection): Promise<void> {
  await page.getByRole('radio', { name: /Another connection/ }).check();
  await page.getByRole('combobox', { name: 'Connection' }).click();
  await page.getByRole('option', { name: new RegExp(`^${connection.name}`) }).click();
  const database = page.getByRole('combobox', { name: 'Database' });
  await expect(database).toBeVisible();
  // The saved database of the connection is chosen already
  await expect(database).toContainText(connection.database);
}

async function chooseOther(page: Page, connection: Connection): Promise<void> {
  await pickOther(page, connection);
  await continueButton(page).click();
  await expect(queryStep(page)).toBeVisible();
  await expect(joinNote(page, connection.name)).toBeVisible();
}

/** The request of the next test of the query, and the step once it passed. */
async function runTest(page: Page): Promise<Record<string, unknown>> {
  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/dataset-queries/test'));
  await testButton(page).click();
  const request = await sent;
  expect((await request.response())!.status()).toBe(200);
  await expect(continueToDataset(page)).toBeEnabled();
  return request.postDataJSON();
}

/** Sends a request to the AI and returns what was sent. */
async function askAi(page: Page, text: string): Promise<Request> {
  const field = page.getByLabel('Ask for a query or a change');
  if (!(await field.isVisible())) await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  await field.fill(text);
  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/dataset-queries/draft'));
  await page.getByRole('button', { name: 'Send to the AI' }).click();
  return sent;
}

/** The dataset step: a name, the primary key. */
async function describeDataset(page: Page, name: string, key: string): Promise<void> {
  await continueToDataset(page).click();
  await expect(heading(page, 'New dataset')).toBeVisible();
  await page.getByRole('textbox', { name: /^Name/ }).first().fill(name);
  await page.getByRole('combobox', { name: /Primary key/ }).click();
  await page.getByRole('option', { name: key, exact: true }).click();
  // A click elsewhere closes the list; Escape would close the editor once the list is closed
  await heading(page, 'New dataset').click();
  await expect(page.getByRole('listbox')).toHaveCount(0);
}

/** Saves the new dataset and returns the body that stored it. */
async function save(page: Page, path: '/elements/from-query' | '/elements'): Promise<Record<string, any>> {
  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(path));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const request = await sent;
  const response = (await request.response())!;
  expect(response.status(), await response.text()).toBeLessThan(300);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  return request.postDataJSON();
}

async function discard(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Discard your changes?' });
  await confirm.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

// ─── The journeys ────────────────────────────────────────────────────────────

test('another connection: asked first, the test reads its rows, cancel stores nothing', async ({ page }) => {
  const { shipping } = CONNECTIONS();
  await signIn(page);
  const { id } = await newModel(page.request);
  const before = stored(await modelOf(page.request, id));
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET' && /\/elements(\/from-query)?$/.test(new URL(r.url()).pathname)) writes.push(r.url());
  });

  await openAddDataset(page, id);
  await startWith(page, 'From a query');
  await expect(sourceStep(page)).toBeVisible();
  await chooseOther(page, shipping);
  await expect(page.getByRole('button', { name: 'Connection', exact: true })).toHaveCount(0);
  await expect(queryStep(page)).toContainText(`${shipping.name} · PostgreSQL`);

  // "Insert a table" lists the tables of that database, not of the model's
  const listed = page.waitForRequest((r) => r.url().includes('/tables/available'));
  await page.getByRole('button', { name: 'Insert a table' }).click();
  const query = new URL((await listed).url()).searchParams;
  expect([query.get('connectionId'), query.get('database')]).toEqual([shipping.id, shipping.database]);
  const picker = page.getByRole('dialog', { name: 'Insert a table' });
  await expect(picker.getByRole('radio', { name: 'shipments' })).toBeVisible();
  await expect(picker.getByRole('radio', { name: 'orders' })).toHaveCount(0);
  await picker.getByRole('button', { name: 'Cancel' }).click();

  await queryText(page).fill(SHIPMENTS_SQL);
  const body = await runTest(page);
  expect(body).toEqual({ sql: SHIPMENTS_SQL, datasetSource: { connectionId: shipping.id, database: shipping.database } });
  await expect(testResult(page)).toContainText(SHIPPING_PERSON);
  await expect(testResult(page)).toContainText('Diego Vargas');
  await expect(testResult(page)).not.toContainText(ARCHIVE_PERSON);
  expect(stored(await modelOf(page.request, id))).toEqual(before);

  await discard(page);
  expect(stored(await modelOf(page.request, id))).toEqual(before);
  expect(writes).toEqual([]);
});

test('save: the dataset, its source keys and the new source of the model; reload, edit query, export', async ({ page }) => {
  const { shop, shipping, archive } = CONNECTIONS();
  await signIn(page);
  const { id } = await newModel(page.request);
  const before = await modelOf(page.request, id);

  await openAddDataset(page, id);
  await startWith(page, 'From a query');
  await chooseOther(page, shipping);
  await queryText(page).fill(SHIPMENTS_SQL);
  await runTest(page);
  await describeDataset(page, 'shipments_log', 'shipment_id');
  await expect(page.getByRole('region', { name: 'Source' })).toContainText(`${shipping.name} · PostgreSQL · joins the model when you save the dataset`);

  // The editor's Check names the same place, and stores nothing
  const checked = page.waitForRequest((r) => r.url().endsWith('/elements/check'));
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  const check = await checked;
  expect(check.postDataJSON().datasetSource).toEqual({ connectionId: shipping.id, database: shipping.database });
  const answer = (await (await check.response())!.json()).data;
  expect(answer.valid, JSON.stringify(answer)).toBe(true);
  expect(answer.check.status, JSON.stringify(answer.check)).toBe('passed');
  expect(stored(await modelOf(page.request, id))).toEqual(stored(before));

  const body = await save(page, '/elements/from-query');
  expect(body.datasetSource).toEqual({ connectionId: shipping.id, database: shipping.database });
  expect(body.sourceKeys).toBeUndefined();

  const after = await modelOf(page.request, id);
  expect(after.modelVersion).toBeGreaterThan(before.modelVersion);
  expect(after.sources.map((s) => [s.connectionId, s.databaseName])).toEqual([
    [shop.id, shop.database],
    [shipping.id, shipping.database],
  ]);
  const [shopKey, shippingKey] = after.sources.map((s) => s.key);
  expect(shopKey).toBe(before.sources[0].key);
  const dataset = datasetOf(after, 'shipments_log');
  expect(dataset.source).toBe(SHIPMENTS_SQL);
  expect(knecta(dataset, 'source_kind')).toBe('query');
  expect(knecta(dataset, 'source_keys')).toEqual([shippingKey]);
  expect(dataset.primary_key).toEqual(['shipment_id']);
  expect(dataset.fields.map((f: any) => f.name)).toEqual(['shipment_id', 'order_number', 'carrier_name', 'dispatcher']);
  for (const name of ['customers', 'orders']) {
    expect(datasetOf(after, name).source).toBe(datasetOf(before, name).source);
    expect([undefined, [shopKey]]).toContainEqual(knecta(datasetOf(after, name), 'source_keys'));
  }

  // After a reload the page still says where it is, and its query opens and runs there
  // One navigation at a time: a second one that cuts off the session refresh signs out (#1119)
  await page.reload();
  const list = page.getByRole('list', { name: 'Datasets of the model' });
  await expect(list.getByRole('button', { name: /^shipments_log/ })).toContainText(shipping.name);
  await page.goto(`/semantic-models/${id}/datasets?dataset=shipments_log&edit=1`);
  const source = page.getByRole('region', { name: 'Source' });
  await expect(source).toContainText(`${shipping.name} · PostgreSQL`);
  await expect(source).not.toContainText('joins the model when you save');
  await source.getByRole('button', { name: 'Edit query' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit the query of shipments_log' });
  await expect(edit).toContainText(`${shipping.name} · PostgreSQL`);
  await expect(edit.getByRole('textbox', { name: 'Query', exact: true })).toContainText('public.carriers');
  const sent = page.waitForRequest((r) => r.url().endsWith('/dataset-queries/test'));
  await edit.getByRole('button', { name: 'Test query' }).click();
  expect((await sent).postDataJSON().sourceKeys).toEqual([shippingKey]);
  await expect(edit.getByRole('region', { name: 'Test result' })).toContainText(SHIPPING_PERSON);

  // The exported document holds the query and the source key, and no connection
  for (const spec of ['0.1.1', '0.3']) {
    const exported = await page.request.get(`/api/semantic-models/${id}/export?format=json&spec=${spec}`, { headers: bearer() });
    expect(exported.status(), spec).toBe(200);
    const text = await exported.text();
    expect(text, spec).toContain('public.carriers');
    expect(text, spec).toContain(shippingKey);
    for (const connection of [shop, shipping, archive]) {
      expect(text, `${spec}: id of ${connection.name}`).not.toContain(connection.id);
      expect(text, `${spec}: name of ${connection.name}`).not.toContain(connection.name);
    }
    expect(text, spec).not.toMatch(/connection_?id|password/i);
  }
});

test('a change of connection keeps the query and drops the test; the same connection keeps it', async ({ page }) => {
  const { shipping, archive } = CONNECTIONS();
  await signIn(page);
  const { id } = await newModel(page.request);
  const before = stored(await modelOf(page.request, id));
  const tests: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/dataset-queries/test')) tests.push(r.url());
  });

  await openAddDataset(page, id);
  await startWith(page, 'From a query');
  await chooseOther(page, shipping);
  await queryText(page).fill(SHIPMENTS_SQL);
  await runTest(page);
  await expect(testResult(page)).toContainText(SHIPPING_PERSON);

  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(sourceStep(page)).toBeVisible();
  // What was chosen is still chosen
  await expect(page.getByRole('radio', { name: /Another connection/ })).toBeChecked();
  await expect(page.getByRole('combobox', { name: 'Connection' })).toContainText(shipping.name);
  await chooseOther(page, archive);
  await expect(queryText(page)).toContainText('public.carriers');
  await expect(testResult(page)).toHaveCount(0);
  await expect(continueToDataset(page)).toBeDisabled();
  await expect(queryStep(page)).toContainText('You changed the connection. Your query is kept. The last test result was cleared. Test the query again before you continue.');

  const body = await runTest(page);
  expect(body.datasetSource).toEqual({ connectionId: archive.id, database: archive.database });
  await expect(testResult(page)).toContainText(ARCHIVE_PERSON);
  await expect(testResult(page)).not.toContainText(SHIPPING_PERSON);

  // Back and Continue with the same connection: still tested, without a new test. Rows are never kept.
  const sentSoFar = tests.length;
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await continueButton(page).click();
  await expect(queryStep(page)).toBeVisible();
  await expect(queryText(page)).toContainText('public.carriers');
  await expect(continueToDataset(page)).toBeEnabled();
  await expect(queryStep(page)).toContainText('Tested, and not changed since. Test again to see the rows.');
  await expect(queryStep(page)).not.toContainText('You changed the connection.');
  expect(tests.length).toBe(sentSoFar);

  await discard(page);
  expect(stored(await modelOf(page.request, id))).toEqual(before);
});

test('a change of connection clears the AI conversation and leaves out a draft still being written', async ({ page }) => {
  const { shipping, archive } = CONNECTIONS();
  const gate = 'llm:draft_dataset_query';
  const control = async (path: string) => (await page.request.post(`${env('E2E_CONTROL_URL')}/${path}`)).json();
  await signIn(page);
  const { id } = await newModel(page.request);

  await openAddDataset(page, id);
  await startWith(page, 'From a query');
  await chooseOther(page, shipping);
  await queryText(page).fill(SHIPMENTS_SQL);
  await runTest(page);

  // The stand-in model drafts DRAFTED_SQL (query-connection-setup.mjs), which the API checks against the catalog
  const first = await askAi(page, 'Shipments with their carrier');
  expect(first.postDataJSON().datasetSource).toEqual({ connectionId: shipping.id, database: shipping.database });
  expect((await first.response())!.status()).toBe(200);
  await expect(conversation(page)).toContainText('Shipments with their carrier');
  await expect(conversation(page)).toContainText('In the editor');
  await expect(queryStep(page)).toContainText('Drafted by AI.');
  await expect(queryText(page)).toContainText('AS drafted_by');

  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await chooseOther(page, archive);
  await expect(queryStep(page)).toContainText('The last test result and the AI conversation were cleared.');
  // The query stays as text; that the AI drafted it is no longer marked
  await expect(queryText(page)).toContainText('AS drafted_by');
  await expect(queryStep(page)).not.toContainText('Drafted by AI.');
  await expect(testResult(page)).toHaveCount(0);
  await expect(continueToDataset(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  await expect(conversation(page)).toContainText('Say what to change in the query');
  await expect(conversation(page)).not.toContainText('Shipments with their carrier');

  // A question that is still open when the connection changes
  await queryText(page).fill(SHIPMENTS_SQL);
  await control(`hold?gate=${gate}`);
  try {
    const open = await askAi(page, 'Only one carrier');
    expect(open.postDataJSON().history).toBeUndefined();
    expect(open.postDataJSON().datasetSource).toEqual({ connectionId: archive.id, database: archive.database });
    await expect.poll(async () => (await control('state')).held[gate]).toBe(1);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await chooseOther(page, shipping);
    const answered = open.response();
    await control(`release?gate=${gate}`);
    expect((await answered)!.status()).toBe(200);
  } finally {
    await control(`release?gate=${gate}`);
  }
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  await expect(conversation(page)).toContainText('Say what to change in the query');
  await expect(conversation(page)).not.toContainText('Only one carrier');
  await expect(conversation(page)).not.toContainText('In the editor');
  await expect(queryText(page)).toContainText('public.carriers');
  await expect(queryText(page)).not.toContainText('drafted_by');
  await expect(queryStep(page)).not.toContainText('Drafted by AI.');
});

test('without connections:read: straight to the query, no other connection, and the API says 403', async ({ page }) => {
  const { shop, shipping } = CONNECTIONS();
  await signIn(page);
  const { id } = await newModel(page.request);
  const before = stored(await modelOf(page.request, id));

  // The model and the connections are the administrator's. The person edits the model and may use both
  // connections, so that only the missing permission keeps the second one from them
  const person = 'martin.soto@example.com';
  await signIn(page, person, 'contributor'); // signed in once, so that there is a user to share with
  await signIn(page);
  await shareItem(page.request, token, 'semantic-models', id, person, 'edit');
  await shareItem(page.request, token, 'connections', shop.id, person, 'use');
  await shareItem(page.request, token, 'connections', shipping.id, person, 'use');

  // query-connection-setup.mjs took connections:read from the contributor role: no built-in role is like this
  await signIn(page, person, 'contributor');
  const me = await read<{ permissions: string[] }>(page.request, '/auth/me');
  expect(me.permissions).toContain('semantic_models:write');
  expect(me.permissions).not.toContain('connections:read');

  const catalog: string[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/catalog')) catalog.push(r.url());
  });
  await openAddDataset(page, id);
  await startWith(page, 'From a query');
  await expect(queryStep(page)).toBeVisible();
  await expect(page.getByRole('radio', { name: /Another connection/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
  await queryText(page).fill('SELECT order_id, order_number FROM public.orders ORDER BY order_id');
  const body = await runTest(page);
  expect(Object.keys(body)).toEqual(['sql']);
  await expect(testResult(page)).toContainText('SO-1001');
  await discard(page);
  expect(catalog).toEqual([]);

  const datasetSource = { connectionId: shipping.id, database: shipping.database };
  const sql = SHIPMENTS_SQL;
  const refused: Array<[string, Record<string, unknown>]> = [
    ['dataset-queries/test', { sql, datasetSource }],
    ['dataset-queries/draft', { request: 'shipments', datasetSource }],
    ['elements/from-query', { sql, name: 'shipments_log', primaryKey: ['shipment_id'], datasetSource }],
    ['elements/check', { kind: 'dataset', fragment: { name: 'shipments_log', source: sql, primary_key: ['shipment_id'], fields: [] }, datasetSource }],
    // The model's own connection too, when it is named by connection
    ['dataset-queries/test', { sql, datasetSource: { connectionId: shop.id, database: shop.database } }],
  ];
  for (const [route, data] of refused) {
    const response = await page.request.post(`/api/semantic-models/${id}/${route}`, { headers: { ...bearer(), 'if-match': String(before.modelVersion) }, data });
    expect(response.status(), `${route}: ${await response.text()}`).toBe(403);
  }
  await signIn(page);
  expect(stored(await modelOf(page.request, id))).toEqual(before);
});

test('as before: a table on another connection, then a query across two connections of the model', async ({ page }) => {
  const { shop, shipping } = CONNECTIONS();
  await signIn(page);
  const { id } = await newModel(page.request);

  await openAddDataset(page, id);
  await startWith(page, 'From a table');
  await expect(page.getByRole('dialog', { name: 'Which connection is the table on?' })).toBeVisible();
  await pickOther(page, shipping);
  await continueButton(page).click();
  const picker = page.getByRole('dialog', { name: 'Add dataset from a table' });
  await picker.getByRole('radio', { name: 'shipments' }).check();
  await picker.getByRole('button', { name: 'Use this table' }).click();
  await expect(heading(page, 'New dataset')).toBeVisible();
  const table = await save(page, '/elements');
  expect(table.datasetSource).toEqual({ connectionId: shipping.id, database: shipping.database });

  const two = await modelOf(page.request, id);
  expect(two.sources.map((s) => s.connectionId)).toEqual([shop.id, shipping.id]);
  const keys = two.sources.map((s) => s.key);
  expect(datasetOf(two, 'shipments').source).toBe(`${shipping.database}.public.shipments`);

  await openAddDataset(page, id);
  await startWith(page, 'From a query');
  await expect(sourceStep(page)).toBeVisible();
  await page.getByRole('radio', { name: new RegExp(shop.name) }).check();
  await continueButton(page).click();
  await expect(queryStep(page)).toBeVisible();
  await page.getByRole('button', { name: 'Connection', exact: true }).click();
  await page.getByRole('menuitem', { name: new RegExp(shipping.name) }).click();
  await expect(page.getByRole('list', { name: 'Connections the query reads' }).getByRole('listitem')).toHaveCount(2);
  await queryText(page).fill(CROSS_SQL);
  const body = await runTest(page);
  expect(body).toEqual({ sql: CROSS_SQL, sourceKeys: keys });
  await expect(testResult(page)).toContainText(SHIPPING_PERSON);
  await describeDataset(page, 'orders_shipped', 'order_id');
  const saved = await save(page, '/elements/from-query');
  expect(saved.sourceKeys).toEqual(keys);
  expect(saved.datasetSource).toBeUndefined();

  const after = await modelOf(page.request, id);
  expect(after.sources).toEqual(two.sources);
  expect(datasetOf(after, 'orders_shipped').source).toBe(CROSS_SQL);
  expect(knecta(datasetOf(after, 'orders_shipped'), 'source_keys')).toEqual(keys);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  /** Parts wider than their room. Tables, tabs and the code editor scroll inside their own box. */
  const tooWide = (page: Page) =>
    page.evaluate(() => {
      const own = '.MuiTableContainer-root, .MuiTabs-root, .cm-editor';
      const found: string[] = [];
      if (document.documentElement.scrollWidth > window.innerWidth) found.push('the page');
      for (const dialog of document.querySelectorAll('[role="dialog"]')) {
        for (const el of [dialog, ...dialog.querySelectorAll('*')]) {
          if (el.closest(own)) continue;
          const overflow = getComputedStyle(el).overflowX;
          if (el === dialog || overflow === 'auto' || overflow === 'scroll') {
            if (el.scrollWidth > el.clientWidth + 1) found.push(`${el.className}: ${el.scrollWidth} in ${el.clientWidth}`);
          }
          const box = el.getBoundingClientRect();
          if (box.width > 1 && box.right > window.innerWidth + 1) found.push(`${el.tagName} ${el.className} ends at ${Math.round(box.right)}`);
        }
      }
      return found;
    });

  async function touchable(target: Locator): Promise<void> {
    await expect(target).toBeInViewport();
    expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }

  test('the source step and the query step are usable, with no horizontal scroll', async ({ page }) => {
    const { shipping } = CONNECTIONS();
    await signIn(page);
    const { id } = await newModel(page.request);

    await openAddDataset(page, id);
    await startWith(page, 'From a query');
    await expect(sourceStep(page)).toBeVisible();
    await pickOther(page, shipping);
    await touchable(page.getByRole('button', { name: 'Back', exact: true }));
    await touchable(continueButton(page));
    expect(await tooWide(page)).toEqual([]);
    await page.screenshot({ path: test.info().outputPath('phone-source-step.png') });

    await continueButton(page).click();
    await expect(queryStep(page)).toBeVisible();
    await expect(joinNote(page, shipping.name)).toBeVisible();
    await queryText(page).fill(SHIPMENTS_SQL);
    await touchable(page.getByRole('button', { name: 'Back', exact: true }));
    await touchable(testButton(page));
    await touchable(continueToDataset(page));
    expect(await tooWide(page)).toEqual([]);
    await runTest(page);
    await testResult(page).scrollIntoViewIfNeeded();
    await expect(testResult(page)).toContainText(SHIPPING_PERSON);
    expect(await tooWide(page)).toEqual([]);
    await page.screenshot({ path: test.info().outputPath('phone-query-step.png') });

    await continueToDataset(page).click();
    await expect(heading(page, 'New dataset')).toBeVisible();
    expect(await tooWide(page)).toEqual([]);
  });
});
