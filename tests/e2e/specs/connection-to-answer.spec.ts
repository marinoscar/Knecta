/**
 * The whole path from a connection to an answer in the browser (#1515, epic
 * #1503): an ontology from a workbook, a semantic model chosen and concepts
 * matched to its tables (a table added on the way), the flow on the pages, a
 * question, the file round trips of a workbook, a package and YAML files with
 * work that is left and followed again, a file that would take data away, the
 * first steps on a phone and a person who may only use the ontology.
 *
 * Run by `scripts/e2e/long-running.mjs --suite connection-to-answer`: the real
 * API, web app behind nginx, PostgreSQL and Neo4j over the small purchasing
 * schema of connection-to-answer-setup.mjs, with a STAND-IN model that gives
 * the question a fixed reply (connection-to-answer-questions.mjs). Work is held
 * in the middle by locking a table of Knecta or by holding statements on the
 * warehouse, never by waiting. The tests share their state and run in order.
 */
import { expect, test, type APIRequestContext, type Download, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { readFile, writeFile } from 'node:fs/promises';
import { chooseInMore } from '../helpers/header.helper';
import { shareItem } from '../helpers/share.helper';

const env = (name: string) => process.env[name] ?? '';
const BASE_URL = env('BASE_URL');
const CONTROL_URL = env('E2E_CONTROL_URL');
const WORKBOOK = env('E2E_WORKBOOK');
const MODEL = env('E2E_SEMANTIC_MODEL_NAME');
const MODEL_ID = env('E2E_SEMANTIC_MODEL_ID');
const CONNECTION = env('E2E_CONNECTION_NAME');
const QUESTIONS = JSON.parse(env('E2E_QUESTIONS') || '{}') as { contracts: string };
const NAME = 'Supplier management';
const ADMIN = { email: env('E2E_ADMIN_EMAIL'), role: 'admin' };
/** Uses the ontology and nothing under it. */
const USER = { email: 'beatriz.ramirez@example.com', role: 'contributor', displayName: 'Beatriz Ramírez' };
/** The rows of the purchasing schema: contracts of each supplier. */
const HELD = [['Aceros del Valle', '3'], ['Papelera Ortega', '2'], ['Transportes Quiroga', '1']];

let token = '';
let ontology = '';
let packageFile = '';

/** The test sign-in of a non-production API; the built web app has no page for it. */
async function signIn(page: Page, person: { email: string; role: string; displayName?: string }): Promise<void> {
  const response = await page.request.post('/api/auth/test/login', { data: person, maxRedirects: 0 });
  const callback = response.headers().location;
  // The refresh after the callback rotates the cookie: a navigation must not cut it off (#1119)
  const refreshed = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/auth/refresh');
  await page.goto(callback);
  await page.waitForURL((url) => !url.pathname.startsWith('/auth'));
  await (await refreshed).finished();
  token = new URLSearchParams(new URL(callback, BASE_URL).hash.slice(1)).get('token') ?? '';
  expect(token).not.toBe('');
}

async function read<T = any>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(`/api${path}`, { headers: { authorization: `Bearer ${token}` } });
  expect(response.status(), path).toBe(200);
  return (await response.json()).data as T;
}

/** What a test asks of the stack: a table of Knecta held, or released. */
async function lock(request: APIRequestContext, table: string | null): Promise<void> {
  const response = await request.post(`${BASE_URL}/__e2e/${table ? `lock?table=${table}` : 'unlock'}`);
  expect(response.status(), await response.text()).toBe(204);
}
/** Holds or releases the statements on the warehouse, and reads how many wait. */
async function warehouse(request: APIRequestContext, what: 'hold' | 'release'): Promise<void> {
  const response = await request.post(`${CONTROL_URL}/${what}?gate=warehouse`);
  expect(response.ok()).toBe(true);
}
const warehouseWaits = (request: APIRequestContext) =>
  expect.poll(async () => (await (await request.get(`${CONTROL_URL}/state`)).json()).held.warehouse ?? 0, { message: 'a statement waits at the warehouse' }).toBeGreaterThan(0);

const concepts = async (page: Page, id: string): Promise<Record<string, string>> =>
  Object.fromEntries((await read(page, `/ontologies/${id}/business/concepts?type=entity&sort=name&pageSize=100`)).items.map((c: any) => [c.name, c.status]));
const description = async (page: Page, id: string, concept: string): Promise<string> => JSON.stringify((await read(page, `/ontologies/${id}/business/concepts/${concept}`)).document);
const mappings = async (page: Page, id: string) =>
  Object.fromEntries(await Promise.all(['Contract', 'Delivery', 'Supplier'].map(async (name) => [name, (await read(page, `/ontologies/${id}/business/concepts/${name}/mapping`)).mapping])));
const named = async (page: Page, list: 'ontologies' | 'semantic-models', name: string): Promise<any[]> =>
  (await read(page, `/${list}?pageSize=100`)).items.filter((item: any) => item.name === name);

async function saveDownload(download: Download, name: string): Promise<string> {
  const path = test.info().outputPath(name);
  await download.saveAs(path);
  return path;
}

/**
 * ExcelJS cannot read a table whose column has a child element: the calculated
 * Check column is taken out of the table's definition before it reads the file.
 */
async function openWorkbook(path: string): Promise<ExcelJS.Workbook> {
  const zip = await JSZip.loadAsync(await readFile(path));
  for (const part of zip.file(/^xl\/tables\/table\d+\.xml$/)) {
    const xml = await part.async('string');
    zip.file(part.name, xml.replace(/>\s*<calculatedColumnFormula>[^<]*<\/calculatedColumnFormula>\s*<\/tableColumn>/g, '/>'));
  }
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await zip.generateAsync({ type: 'nodebuffer' })) as never);
  return book;
}

/** A new chat in the composer of the current page; the answer as stored, its rows on screen. */
async function ask(page: Page, ontologyName: string): Promise<any> {
  await expect(page.getByTestId('ask-scope').or(page.getByTestId('ask-scope-label'))).toContainText(ontologyName);
  await page.getByRole('textbox', { name: 'Your question' }).fill(QUESTIONS.contracts);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Helpful', exact: true })).toBeVisible({ timeout: 60_000 });
  for (const [supplier, count] of HELD) {
    await expect(page.getByRole('row').filter({ hasText: supplier }).first().getByRole('cell', { name: count, exact: true })).toBeVisible();
  }
  const chat = await read(page, `/data-agent/chats/${new URL(page.url()).pathname.split('/').pop()}`);
  return chat.messages.at(-1);
}

/** Chooses the table of the open concept in the chooser and confirms it. */
async function chooseAndConfirm(page: Page, label: string, table: string): Promise<void> {
  await expect(page.getByTestId('match-heading')).toHaveText(label);
  await page.getByRole('button', { name: /^(Change table|Choose a table)$/ }).click();
  const chooser = page.getByRole('dialog', { name: `Which table holds ${label}?` });
  await chooser.getByRole('textbox', { name: 'Find a table or a field' }).fill(table);
  await chooser.getByRole('option', { name: new RegExp(`\\b${table}\\b`) }).first().click();
  await chooser.getByRole('button', { name: 'Use this table' }).click();
  await expect(chooser).toHaveCount(0);
  await expect(page.getByTestId('concept-table')).toHaveText(new RegExp(table));
  await page.getByRole('button', { name: `Confirm ${label}`, exact: true }).click();
  await expect(page.getByText(`${label} is confirmed`)).toBeVisible();
}

/** A new ontology from a file, up to the point where the file has been taken. */
async function newFromFile(page: Page, kind: 'Excel workbook' | 'Knecta package', file: string, name?: string): Promise<void> {
  await page.goto('/ontologies');
  await page.getByRole('button', { name: /Create ontology|New ontology/i }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: /From a file/ }).check();
  if (kind === 'Knecta package') await dialog.getByRole('button', { name: kind }).click();
  await dialog.getByLabel(kind === 'Knecta package' ? 'Knecta package file' : 'Excel workbook file').setInputFiles(file);
  if (name) await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('button', { name: kind === 'Knecta package' ? /^Upload and read/ : /^Create and check/ }).click();
}

/** Uploads the package and gets it checked against this deployment's connection, under new names. */
async function checkPackage(page: Page, ontologyName: string, modelName: string): Promise<void> {
  await newFromFile(page, 'Knecta package', packageFile);
  await page.waitForURL(/\/ontologies\/import\/[0-9a-f-]{36}/);
  const holds = page.getByRole('region', { name: 'What the package holds' });
  await expect(holds).toContainText(NAME);
  await expect(holds).toContainText(MODEL);
  await expect(holds).toContainText('All of them fit.');
  // The connection of the same name and type is chosen already
  await expect(page.getByRole('combobox', { name: `Connection for ${CONNECTION}` })).toContainText(CONNECTION);
  await page.getByRole('textbox', { name: 'Ontology name' }).fill(ontologyName);
  await page.getByRole('textbox', { name: 'Semantic model name' }).fill(modelName);
  await page.getByRole('button', { name: /^Check (the package|again)$/ }).click();
  await expect(page.getByRole('button', { name: 'Import package' })).toBeEnabled({ timeout: 60_000 });
  // Looked up on the warehouse through the chosen connection
  await expect(page.getByText(/tables in the file, 3 found/i)).toBeVisible();
}

const importStep = (page: Page) => page.getByRole('list', { name: 'Steps of the import' }).locator('[aria-current="step"]');

test.use({ actionTimeout: 20_000 });
test.describe.configure({ mode: 'serial' });

test('from a workbook to concepts with data', async ({ page }) => {
  test.setTimeout(420_000);
  await signIn(page, ADMIN);

  await test.step('1. a new ontology from a workbook that has data links leaves them out and lists them', async () => {
    await newFromFile(page, 'Excel workbook', WORKBOOK, NAME);
    await page.waitForURL(/\/ontologies\/[0-9a-f-]{36}/);
    ontology = new URL(page.url()).pathname.split('/')[2];
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(/data links? (is|are) not imported/);
    await dialog.getByRole('button', { name: /^See the \d+ data links?$/ }).click();
    const left = dialog.getByRole('list', { name: 'Data links left out' });
    await expect(left).toContainText('Supplier');
    await expect(left).toContainText('Contract');
    await dialog.getByRole('button', { name: 'Import everything' }).click();
    await expect(dialog).toHaveCount(0, { timeout: 60_000 });
    await expect.poll(async () => concepts(page, ontology), { timeout: 60_000 }).toEqual({ Contract: 'none', Delivery: 'none', Supplier: 'none' });
    expect(await mappings(page, ontology)).toEqual({ Contract: null, Delivery: null, Supplier: null });
  });

  await test.step('2. the steps lead to the choice of a semantic model', async () => {
    await page.goto(`/ontologies/${ontology}`);
    const steps = page.getByTestId('data-steps');
    await expect(steps).toContainText('Your concepts have meaning. They have no data yet.');
    await steps.getByRole('button', { name: 'Choose a semantic model' }).click();
    const dialog = page.getByRole('dialog', { name: 'Choose a semantic model' });
    await dialog.getByRole('radio', { name: new RegExp(MODEL) }).check();
    await dialog.getByRole('button', { name: `Use ${MODEL}` }).click();
    await page.waitForURL(/\/connect$/, { timeout: 120_000 });
  });

  const list = page.getByRole('navigation', { name: 'Concepts without data' });
  await test.step('3. two concepts are matched with the chooser; the third finds no table', async () => {
    await list.getByRole('button', { name: /^Supplier/ }).click();
    await chooseAndConfirm(page, 'Supplier', 'vendor_master');
    await list.getByRole('button', { name: /^Contract/ }).click();
    await chooseAndConfirm(page, 'Contract', 'contract');
    await list.getByRole('button', { name: /^Delivery/ }).click();
    await expect(page.getByTestId('match-heading')).toHaveText('Delivery');
    await expect(page.getByRole('button', { name: 'Choose a table' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open semantic model' })).toBeVisible();
  });

  await test.step('3. the confirmed ones are connected', async () => {
    await page.getByRole('button', { name: 'Connect 2 concepts' }).click();
    await expect(page.getByRole('region', { name: /now have data/ })).toBeVisible();
    await expect.poll(() => concepts(page, ontology)).toEqual({ Contract: 'mapped', Delivery: 'none', Supplier: 'mapped' });
  });

  await test.step('4. its table is added to the semantic model, and the same concept is matched after a rebuild', async () => {
    await page.goto(`/ontologies/${ontology}/connect?concept=Delivery`);
    await page.getByRole('link', { name: 'Open semantic model' }).click();
    await page.waitForURL(new RegExp(`/semantic-models/${MODEL_ID}`));
    const add = page.getByRole('dialog', { name: 'Add table' });
    await expect(add).toContainText(`You need this for the concept Delivery in ${NAME}.`);
    await add.getByRole('radio', { name: /^From a table/ }).check();
    await add.getByRole('button', { name: 'Continue' }).click();
    // With a right to read connections the connection of the table is asked for
    const source = page.getByRole('dialog', { name: 'Which connection is the table on?' });
    await expect(source.getByRole('radio', { name: new RegExp(CONNECTION) })).toBeChecked();
    await source.getByRole('button', { name: 'Continue' }).click();
    const picker = page.getByRole('dialog').filter({ has: page.getByRole('radio', { name: 'delivery_note' }) });
    await picker.getByRole('radio', { name: 'delivery_note' }).check();
    await picker.getByRole('button', { name: 'Use this table' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /^Save( table.*)?$/ }).click();
    const back = page.getByRole('link', { name: 'Go back to Delivery' });
    await expect(back).toBeVisible();
    await back.click();
    await page.waitForURL(new RegExp(`/ontologies/${ontology}/connect`));
    await expect(page.getByText('The semantic model changed after this ontology was built.')).toBeVisible();
    await page.getByRole('button', { name: /^Rebuild/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Rebuild', exact: true }).click();
    await expect.poll(async () => (await read(page, `/ontologies/${ontology}/data-link`)).graph, { timeout: 120_000 }).toBe('current');
    await chooseAndConfirm(page, 'Delivery', 'delivery_note');
    await page.getByRole('button', { name: 'Connect 1 concept' }).click();
    await expect(page.getByRole('region', { name: /now have data/ })).toBeVisible();
    await expect.poll(() => concepts(page, ontology)).toEqual({ Contract: 'mapped', Delivery: 'mapped', Supplier: 'mapped' });
  });

  await test.step('5. the pages show the flow with the connection, the model, the ontology and a concept', async () => {
    await page.goto(`/ontologies/${ontology}`);
    const flow = page.getByTestId('ontology-data-flow');
    await expect(flow).toContainText(CONNECTION);
    await expect(flow).toContainText(MODEL);
    await expect(flow).toContainText(/with (Supplier|Contract|Delivery) as the example/);
    await page.goto(`/semantic-models/${MODEL_ID}`);
    await expect(page.getByTestId('semantic-model-flow')).toContainText(NAME);
  });

  await test.step('6. a question is answered from the data', async () => {
    await page.goto('/');
    const answer = await ask(page, NAME);
    expect(answer.status).toBe('complete');
  });
});

test('a workbook, a package and YAML files go out and come back', async ({ page, request }) => {
  test.setTimeout(600_000);
  await signIn(page, ADMIN);

  await test.step('7. a changed description in the workbook is one change, and the data stays', async () => {
    const before = await mappings(page, ontology);
    await page.goto(`/ontologies/${ontology}`);
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const exporting = page.getByRole('dialog');
    await exporting.getByRole('radio', { name: 'Excel workbook' }).check();
    const downloaded = page.waitForEvent('download');
    await exporting.getByRole('button', { name: 'Export workbook' }).click();
    const path = await saveDownload(await downloaded, 'ontology.xlsx');

    const book = await openWorkbook(path);
    const sheet = book.getWorksheet('Concepts')!;
    const headers = new Map<string, number>();
    sheet.getRow(5).eachCell((cell, column) => headers.set(cell.text, column));
    let row = 0;
    for (let r = 6; r <= sheet.rowCount; r += 1) if (sheet.getCell(r, headers.get('Concept')!).text === 'Supplier') row = r;
    expect(row).toBeGreaterThan(5);
    sheet.getCell(row, headers.get('Description')!).value = 'A company we buy goods or services from.';
    const edited = test.info().outputPath('edited.xlsx');
    await writeFile(edited, Buffer.from(await book.xlsx.writeBuffer()));

    await chooseInMore(page, 'Import business model');
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Excel workbook file').setInputFiles(edited);
    await dialog.getByRole('button', { name: 'Check the file' }).click();
    await dialog.getByRole('button', { name: 'Import 1 change' }).click({ timeout: 60_000 });
    await expect(page.getByRole('region', { name: 'Excel import' }).or(page.getByText('Imported 1 change')).first()).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => description(page, ontology, 'Supplier')).toContain('A company we buy goods or services from.');
    expect(await mappings(page, ontology)).toEqual(before);
  });

  await test.step('8. a package is prepared while the person is elsewhere and downloaded on return', async () => {
    await page.goto(`/ontologies/${ontology}`);
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const exporting = page.getByRole('dialog');
    await exporting.getByRole('radio', { name: 'Complete package' }).check();
    await expect(exporting.getByRole('region', { name: 'In the package' })).toContainText(MODEL);
    await lock(request, 'ontology_concepts');
    await exporting.getByRole('button', { name: 'Prepare package' }).click();
    const card = page.getByRole('region', { name: 'Package export' });
    await expect(card).toContainText('Preparing your package');
    await expect(exporting).toHaveCount(0);
    await page.goto('/connections');
    await page.getByRole('button', { name: '1 running, show work in progress' }).click();
    const work = page.getByRole('dialog', { name: 'Work in progress' });
    await work.getByRole('link').filter({ hasText: NAME }).first().click();
    await page.waitForURL(new RegExp(`/ontologies/${ontology}`));
    await expect(card).toContainText('Preparing your package');
    await lock(request, null);
    await expect(card).toContainText('Your package is ready', { timeout: 60_000 });
    const downloaded = page.waitForEvent('download');
    await card.getByRole('button', { name: 'Download' }).click();
    packageFile = await saveDownload(await downloaded, 'supplier-management.knecta.zip');
    expect((await JSZip.loadAsync(await readFile(packageFile))).file(/.+/).length).toBeGreaterThan(1);
    await card.getByRole('button', { name: 'Close' }).click();
  });

  const COPY = 'Supplier management copy';
  await test.step('8. the package is imported under new names, and the page reloaded while it runs', async () => {
    await checkPackage(page, COPY, 'Procurement copy');
    await lock(request, 'ontology_concepts');
    await page.getByRole('button', { name: 'Import package' }).click();
    const card = page.getByRole('region', { name: 'Package import' });
    await expect(card).toContainText(`Importing ${COPY}`);
    await expect(importStep(page)).toContainText('Import the concepts', { timeout: 120_000 });
    await page.reload();
    await expect(card).toContainText(`Importing ${COPY}`);
    await expect(importStep(page)).toContainText('Import the concepts');
    await lock(request, null);
    await expect(page.getByRole('heading', { name: `${COPY} is ready` }).or(page.getByText(`${COPY} is ready`)).first()).toBeVisible({ timeout: 120_000 });
    await expect(page.getByText('3 concepts, with their data links')).toBeVisible();
  });

  await test.step('8. the new ontology has the same concepts with data, on a semantic model of its own, and answers', async () => {
    const [copy] = await named(page, 'ontologies', COPY);
    const [model] = await named(page, 'semantic-models', 'Procurement copy');
    const stored = await read(page, `/ontologies/${copy.id}`);
    expect(stored).toMatchObject({ status: 'ready', semanticModelId: model.id });
    expect(model.id).not.toBe(MODEL_ID);
    await expect.poll(() => concepts(page, copy.id)).toEqual({ Contract: 'mapped', Delivery: 'mapped', Supplier: 'mapped' });
    expect(await mappings(page, copy.id)).toEqual(await mappings(page, ontology));
    // The finished import asks its own ontology on home
    await page.getByRole('button', { name: 'Ask a question' }).click();
    await page.waitForURL((url) => url.pathname === '/');
    const answer = await ask(page, COPY);
    await page.goto(`/ontologies/${copy.id}`);
    await expect(page.getByTestId('ontology-data-flow')).toContainText('Procurement copy');
    expect(answer.status).toBe('complete');
  });

  await test.step('8. a package import is stopped after a step and continued: one model and one ontology', async () => {
    const SECOND = 'Supplier management second';
    await checkPackage(page, SECOND, 'Procurement second');
    await lock(request, 'ontology_concepts');
    await page.getByRole('button', { name: 'Import package' }).click();
    await expect(importStep(page)).toContainText('Import the concepts', { timeout: 120_000 });
    await page.getByRole('button', { name: 'Stop after this step' }).click();
    const stopping = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/cancel'));
    await page.getByRole('dialog', { name: 'Stop after this step?' }).getByRole('button', { name: 'Stop', exact: true }).click();
    expect((await stopping).ok()).toBe(true);
    await lock(request, null);
    await expect(page.getByText(`${SECOND} is not finished`)).toBeVisible({ timeout: 60_000 });
    expect(await named(page, 'semantic-models', 'Procurement second')).toHaveLength(1);
    expect(await named(page, 'ontologies', SECOND)).toHaveLength(1);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText(`${SECOND} is ready`)).toBeVisible({ timeout: 120_000 });
    expect(await named(page, 'semantic-models', 'Procurement second')).toHaveLength(1);
    expect(await named(page, 'ontologies', SECOND)).toHaveLength(1);
    const [second] = await named(page, 'ontologies', SECOND);
    await expect.poll(() => concepts(page, second.id)).toEqual({ Contract: 'mapped', Delivery: 'mapped', Supplier: 'mapped' });
  });

  await test.step('8. a YAML file of the ontology is checked, the window closed and opened again, and imported', async () => {
    await page.goto(`/ontologies/${ontology}`);
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const exporting = page.getByRole('dialog');
    await exporting.getByRole('radio', { name: 'Separate files' }).check();
    const files: Record<string, string> = {};
    for (const [part, label] of [['ontology', 'Download ontology as YAML'], ['links', 'Download data links as YAML']]) {
      const downloaded = page.waitForEvent('download');
      await exporting.getByRole('button', { name: label }).click();
      files[part] = await saveDownload(await downloaded, `${part}.yaml`);
    }
    await exporting.getByRole('button', { name: 'Done' }).click();
    const text = await readFile(files.ontology, 'utf8');
    expect(text).toContain('A company we buy goods or services from.');
    await writeFile(files.ontology, text.replace('A company we buy goods or services from.', 'A company that sells to us.'));
    const before = await mappings(page, ontology);

    await chooseInMore(page, 'Import business model');
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'YAML or JSON' }).click();
    await dialog.getByLabel('YAML or JSON file').setInputFiles(files.ontology);
    await dialog.getByLabel('Data links file (optional)').setInputFiles(files.links);
    await lock(request, 'ontology_concepts');
    await dialog.getByRole('button', { name: 'Check the file' }).click();
    await expect(dialog.getByText('Checking your file')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(/^Checking your file\. Step \d of \d/)).toBeVisible();
    await page.getByRole('button', { name: 'See progress' }).click();
    await expect(dialog.getByText('Checking your file')).toBeVisible();
    await lock(request, null);
    await dialog.getByRole('button', { name: 'Import 1 change' }).click({ timeout: 60_000 });
    await expect.poll(() => description(page, ontology, 'Supplier'), { timeout: 60_000 }).toContain('A company that sells to us.');
    expect(await mappings(page, ontology)).toEqual(before);
  });
});

test('a semantic model file: followed again, and one that would take data away is cancelled', async ({ page, request }) => {
  test.setTimeout(300_000);
  await signIn(page, ADMIN);
  await page.goto(`/semantic-models/${MODEL_ID}`);
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('menuitem', { name: 'YAML · Ossie 0.1.1' }).click();
  const exported = await saveDownload(await downloaded, 'model.yaml');
  const text = await readFile(exported, 'utf8');
  const version = async () => (await read(page, `/semantic-models/${MODEL_ID}`)).modelVersion as number;
  const dialog = page.getByRole('dialog');
  const open = async (file: string) => {
    await chooseInMore(page, 'Import');
    await dialog.getByRole('button', { name: 'YAML or JSON' }).click();
    await dialog.getByLabel('YAML or JSON file').setInputFiles(file);
  };

  await test.step('8. a YAML file of the semantic model is checked, the window closed and opened again, and imported', async () => {
    const changed = test.info().outputPath('changed.yaml');
    expect(text).toContain('Approved vendors');
    await writeFile(changed, text.replace('Approved vendors', 'Vendors we approved'));
    const before = await version();
    await open(changed);
    await warehouse(request, 'hold');
    await dialog.getByRole('button', { name: 'Check the file' }).click();
    await warehouseWaits(request);
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(/^Checking your file\. Step \d of \d/)).toBeVisible();
    await page.getByRole('button', { name: 'See progress' }).click();
    await expect(dialog.getByText('Checking your file')).toBeVisible();
    await warehouse(request, 'release');
    await dialog.getByRole('button', { name: 'Import 1 change' }).click({ timeout: 60_000 });
    await expect.poll(version, { timeout: 60_000 }).toBe(before + 1);
  });

  await test.step('9. a file without a table names the concept that would lose its data, before the button', async () => {
    const without = test.info().outputPath('without.yaml');
    await writeFile(without, removeTable(await read(page, `/semantic-models/${MODEL_ID}`), 'delivery_note'));
    const before = await version();
    await page.goto(`/semantic-models/${MODEL_ID}`);
    await open(without);
    await dialog.getByRole('radio', { name: 'Replace' }).check();
    await dialog.getByRole('button', { name: 'Check the file' }).click();
    const affected = dialog.getByRole('region', { name: 'Concepts that lose their data' });
    await expect(affected).toContainText('Delivery', { timeout: 60_000 });
    await expect(affected).toContainText('delivery_note');
    await expect(dialog.getByRole('button', { name: /^Import and affect 1 concept/ })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(await version()).toBe(before);
  });
});

/** The stored document without one table and the relationships that name it, as a file (JSON is YAML). */
function removeTable(model: any, table: string): string {
  const document = structuredClone(model.model);
  const stored = document.semantic_model[0];
  expect(stored.datasets.map((d: any) => d.name)).toContain(table);
  stored.datasets = stored.datasets.filter((d: any) => d.name !== table);
  stored.relationships = (stored.relationships ?? []).filter((r: any) => r.from !== table && r.to !== table);
  return JSON.stringify(document, null, 2);
}

test('the choice of a semantic model and the matching on a phone', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, ADMIN);
  const NAMED = 'Supplier follow-up';
  const headers = { authorization: `Bearer ${token}` };
  const created = await page.request.post('/api/ontologies', { headers, data: { name: NAMED } });
  expect(created.status(), await created.text()).toBe(201);
  const id = (await created.json()).data.id as string;
  let version = '0';
  for (const [displayName, attribute] of [['Supplier', 'Supplier number'], ['Contract', 'Contract number']]) {
    const composed = await page.request.post(`/api/ontologies/${id}/business/concepts/compose`, {
      headers: { ...headers, 'if-match': `"${version}"` },
      data: { displayName, synonyms: [], attributes: [{ displayName: attribute, valueKind: 'text', identifier: true }], relationships: [] },
    });
    expect(composed.ok(), await composed.text()).toBe(true);
    version = String((await composed.json()).data.layerVersion);
  }
  await page.setViewportSize({ width: 390, height: 844 });

  await test.step('10. step 2 on a phone', async () => {
    await page.goto(`/ontologies/${id}`);
    const steps = page.getByTestId('data-steps');
    await steps.getByRole('button', { name: 'Choose a semantic model' }).click();
    const dialog = page.getByRole('dialog', { name: 'Choose a semantic model' });
    await dialog.getByRole('radio', { name: new RegExp(`^${MODEL}\\b(?! (copy|second))`) }).check();
    await dialog.getByRole('button', { name: `Use ${MODEL}` }).click();
    await page.waitForURL(/\/connect$/, { timeout: 120_000 });
  });

  await test.step('10. step 3 on a phone', async () => {
    const list = page.getByRole('navigation', { name: 'Concepts without data' });
    for (const [concept, table] of [['Supplier', 'vendor_master'], ['Contract', 'contract']]) {
      await list.getByRole('button', { name: new RegExp(`^${concept}`) }).click();
      await chooseAndConfirm(page, concept, table);
      await page.getByRole('button', { name: '← 2 concepts' }).click();
    }
    await page.getByRole('button', { name: 'Connect 2 concepts' }).click();
    await expect(page.getByRole('region', { name: /now have data/ })).toBeVisible();
    await expect.poll(() => concepts(page, id)).toEqual({ Contract: 'mapped', Supplier: 'mapped' });
    // Nothing is wider than the screen
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });
});

test('a person who may only use the ontology sees no dead link and no name they may not see', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, USER);
  await signIn(page, ADMIN);
  await shareItem(page.request, token, 'ontologies', ontology, USER.email, 'use');
  await signIn(page, USER);

  await test.step('11. the ontology page', async () => {
    await page.goto(`/ontologies/${ontology}`);
    const main = page.getByRole('main');
    const flow = page.getByTestId('ontology-data-flow');
    await expect(flow).toContainText('You have no access to it');
    await expect(main).not.toContainText(MODEL);
    await expect(main).not.toContainText(CONNECTION);
    const links = await main.getByRole('link').evaluateAll((all) => all.map((a) => a.getAttribute('href') ?? ''));
    expect(links.filter((href) => /semantic-models|connections|\/connect\b/.test(href))).toEqual([]);
    await expect(page.getByRole('button', { name: 'Choose a semantic model' })).toHaveCount(0);
  });

  await test.step('11. every link of the page leads somewhere', async () => {
    const links = await page.getByRole('main').getByRole('link').evaluateAll((all) => [...new Set(all.map((a) => a.getAttribute('href') ?? ''))]);
    for (const href of links.filter((h) => h.startsWith('/'))) {
      await page.goto(href);
      await expect(page.getByRole('heading').first(), href).toBeVisible();
      await expect(page.getByText(/not found|no access|not shared/i), href).toHaveCount(0);
    }
  });

  await test.step('11. the address of the matching page gives nothing away', async () => {
    await page.goto(`/ontologies/${ontology}/connect`);
    await expect(page.getByText('You need permission to edit this ontology to connect concepts to data.')).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText(MODEL);
    await expect(page.getByRole('main')).not.toContainText(CONNECTION);
  });
});
