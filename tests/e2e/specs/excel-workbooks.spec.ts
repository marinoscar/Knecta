/**
 * Excel workbooks in the browser (#1268, epic #1257): export the sample data's
 * semantic model and ontology, change the downloaded files with `exceljs`,
 * check and import them (the ontology's list and graph show the import), fill
 * the blank template of an ontology without a semantic model and take it round
 * the same way, and see what a restart of the API does to a running export.
 *
 * Run by `scripts/e2e/long-running.mjs --suite excel-workbooks`: the real API,
 * PostgreSQL, Neo4j and web app behind a real nginx. No model is called but the
 * stand-in embeddings of the sample data's ontology build.
 *
 * To hold a job in the middle, the stack locks one table of the API's database
 * (`POST /__e2e/lock`): reading the elements of a model then waits. Each read
 * that waits keeps one connection of the API's pool, also after the page that
 * sent it is gone, and the pool has only five on a machine with two cores
 * (Prisma: two per core and one). So a page is loaded to the end before the
 * lock (`openModel`): its reads are not among those that wait (#1462).
 */
import { expect, test, type APIRequestContext, type Download, type Locator, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { readFile, writeFile } from 'node:fs/promises';
import { chooseInMore } from '../helpers/header.helper';

const env = (name: string) => process.env[name] ?? '';
const BASE_URL = env('BASE_URL');
const MODEL = env('E2E_SEMANTIC_MODEL_ID');
const MODEL_NAME = env('E2E_SEMANTIC_MODEL_NAME');
const ONTOLOGY = env('E2E_ONTOLOGY_ID');
const ONTOLOGY_NAME = env('E2E_ONTOLOGY_NAME');

const NEW_METRIC = 'pedidos_de_lucia';
const METRIC_FORMULA = 'COUNT(DISTINCT salesorderheader.salesorderid)';
const NEW_DESCRIPTION = 'Descripción revisada por Lucía Ortega.';

// Each test starts where the one before it ended
test.describe.configure({ mode: 'serial' });

let token = '';

/** The test sign-in of a non-production API; the built web app has no page for it. */
async function signIn(page: Page): Promise<void> {
  const login = () => page.request.post('/api/auth/test/login', { data: { email: env('E2E_ADMIN_EMAIL'), role: 'admin' }, maxRedirects: 0 });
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

async function read<T = any>(request: APIRequestContext, path: string): Promise<T> {
  const response = await request.get(`/api${path}`, { headers: { authorization: `Bearer ${token}` } });
  expect(response.status(), path).toBe(200);
  return (await response.json()).data as T;
}

/** What the test asks of the stack itself (long-running.mjs). */
async function control(request: APIRequestContext, what: string): Promise<void> {
  const response = await request.post(`${BASE_URL}/__e2e/${what}`, { timeout: 120_000 });
  expect(response.status(), `${what}: ${await response.text()}`).toBe(204);
}

// ─── Workbooks ───────────────────────────────────────────────────────────────

/** The header row of every sheet of a Knecta workbook; its rows follow. */
const HEADER_ROW = 5;

interface Sheet {
  rows: () => number[];
  get: (row: number, header: string) => string;
  set: (row: number, header: string, value: string | null) => void;
  /** Writes a new row under the last one; returns its number. */
  add: (cells: Record<string, string>) => number;
  clear: (row: number) => void;
}

function sheetOf(book: ExcelJS.Workbook, name: string): Sheet {
  const sheet = book.getWorksheet(name);
  if (!sheet) throw new Error(`the workbook has no sheet ${name}`);
  const columns = new Map<string, number>();
  sheet.getRow(HEADER_ROW).eachCell((cell, column) => columns.set(cell.text, column));
  const at = (header: string) => {
    const column = columns.get(header);
    if (!column) throw new Error(`${name} has no column ${header}`);
    return column;
  };
  // The Check column holds a formula on every row of the table: a row is one with a value of its own
  const own = [...columns.entries()].filter(([header]) => header !== 'Check').map(([, column]) => column);
  const rows = () => {
    const found: number[] = [];
    for (let row = HEADER_ROW + 1; row <= sheet.rowCount; row += 1) {
      if (own.some((column) => sheet.getCell(row, column).text !== '')) found.push(row);
    }
    return found;
  };
  const set = (row: number, header: string, value: string | null) => {
    sheet.getCell(row, at(header)).value = value;
  };
  return {
    rows,
    get: (row, header) => sheet.getCell(row, at(header)).text,
    set,
    add: (cells) => {
      const row = Math.max(HEADER_ROW, ...rows()) + 1;
      for (const [header, value] of Object.entries(cells)) set(row, header, value);
      return row;
    },
    clear: (row) => own.forEach((column) => (sheet.getCell(row, column).value = null)),
  };
}

/**
 * ExcelJS cannot read a table whose column has a child element: the calculated
 * Check column is taken out of the table's definition before it reads the file.
 * Knecta never trusts that column, and the cells are untouched.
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

async function saveDownload(download: Download, name: string): Promise<string> {
  const path = test.info().outputPath(name);
  await download.saveAs(path);
  return path;
}

// ─── The screens ─────────────────────────────────────────────────────────────

/** Export > Excel workbook (a menu on a semantic model, a window on an ontology): the file downloads by itself when the job ends. */
async function exportWorkbook(page: Page, name: string): Promise<string> {
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  if (new URL(page.url()).pathname.startsWith('/ontologies/')) {
    await page.getByRole('radio', { name: 'Excel workbook' }).check();
    await page.getByRole('button', { name: 'Export workbook' }).click();
  } else await page.getByRole('menuitem', { name: /Excel workbook/ }).click();
  const path = await saveDownload(await downloaded, name);
  const card = page.getByRole('region', { name: 'Excel export' }).or(page.getByLabel('Excel export', { exact: true }));
  await expect(card.getByText('Your workbook is ready')).toBeVisible();
  await card.getByRole('button', { name: 'Close' }).click();
  return path;
}

const importDialog = (page: Page, name: string) => page.getByRole('dialog', { name: `Import into ${name}` });

/** In the open window: choose the file and check it. */
async function checkFile(dialog: Locator, path: string): Promise<void> {
  await dialog.getByLabel('Excel workbook file').setInputFiles(path);
  await dialog.getByRole('button', { name: 'Check the file' }).click();
}

/** The report says what the file changes: import it and wait for the card of the finished import. */
async function confirmImport(page: Page, dialog: Locator, button: RegExp): Promise<Locator> {
  await dialog.getByRole('button', { name: button }).click();
  await expect(dialog).toBeHidden();
  const done = page.getByRole('region', { name: 'Excel import' }).or(page.getByLabel('Excel import', { exact: true }));
  await expect(done.getByText(/^Imported \d+ changes?$/)).toBeVisible();
  return done;
}

/** The concepts as the ontology page lists them; this never reloads the page. */
const conceptList = (page: Page) => page.getByRole('table', { name: 'Concepts' });

/**
 * The business graph centred on a concept: it draws the centre and what one hop
 * away is related to it. The canvas is named after the centre and says how many
 * concepts it shows.
 */
async function expectInGraph(page: Page, ontology: string, centre: { name: string; displayName: string }, shown: number, total: number): Promise<void> {
  await page.goto(`/ontologies/${ontology}?entry=explore&centre=${encodeURIComponent(centre.name)}`);
  await expect(page.getByRole('img', { name: `Business graph centred on ${centre.name}: Showing ${shown} of ${total} concepts` })).toBeVisible();
  await expect(page.getByText(`Centred on ${centre.displayName}`)).toBeVisible();
}

/** Opens the model and waits for the two reads of its elements, which can end after the heading shows. */
async function openModel(page: Page): Promise<void> {
  const elementReads = Promise.all(
    ['elements/summary', 'elements'].map(async (path) => {
      const response = await page.waitForResponse((r) => new URL(r.url()).pathname === `/api/semantic-models/${MODEL}/${path}`);
      expect(response.status(), path).toBe(200);
      await response.finished();
    }),
  );
  await page.goto(`/semantic-models/${MODEL}`);
  await expect(page.getByRole('heading', { name: MODEL_NAME })).toBeVisible();
  await elementReads;
}

// ─── 1 and 2. A semantic model through a workbook ────────────────────────────

/** The changed workbook, with every row right; step 3 does not use it. */
let fixedModel = '';
let brokenModel = '';
let broken = { row: 0, sheet: 'Fields' };
let renamed = { dataset: '', from: '', to: '' };
let renamedRow = 0;
let described = '';

test('1. the sample data model is exported to Excel and changed', async ({ page }) => {
  await signIn(page);
  await openModel(page);
  const exported = await exportWorkbook(page, 'model.xlsx');

  const book = await openWorkbook(exported);
  const fields = sheetOf(book, 'Fields');
  const datasets = sheetOf(book, 'Datasets');
  const relationships = sheetOf(book, 'Relationships');
  const metrics = sheetOf(book, 'Metrics');

  // A field that no key, join or formula names, so that its rename changes nothing else
  const taken = [
    ...datasets.rows().map((r) => datasets.get(r, 'Primary key')),
    ...relationships.rows().flatMap((r) => [relationships.get(r, 'From columns'), relationships.get(r, 'To columns')]),
    ...metrics.rows().map((r) => metrics.get(r, 'Formula')),
  ].join(' ').toLowerCase();
  const free = fields.rows().filter((r) => !new RegExp(`\\b${fields.get(r, 'Field').toLowerCase()}\\b`).test(taken));
  expect(free.length).toBeGreaterThan(1);
  const [toRename, toBreak] = free;
  renamed = { dataset: fields.get(toRename, 'Dataset'), from: fields.get(toRename, 'Field'), to: `${fields.get(toRename, 'Field')}_revisado` };
  renamedRow = toRename;
  fields.set(toRename, 'Field', renamed.to);

  const dataset = datasets.rows()[0];
  described = datasets.get(dataset, 'Name');
  datasets.set(dataset, 'Description', NEW_DESCRIPTION);

  metrics.add({ Name: NEW_METRIC, Label: 'Pedidos de Lucía', Description: 'Cuántos pedidos hay.', Formula: METRIC_FORMULA });

  fixedModel = test.info().outputPath('model-fixed.xlsx');
  await book.xlsx.writeFile(fixedModel);

  // The broken row: a required cell is emptied
  broken = { row: toBreak, sheet: 'Fields' };
  fields.set(toBreak, 'Expression', null);
  brokenModel = test.info().outputPath('model-broken.xlsx');
  await book.xlsx.writeFile(brokenModel);
});

test('2. the broken row is listed by sheet and row; fixed, the import makes exactly the three changes', async ({ page }) => {
  await signIn(page);
  await openModel(page);
  const before = await read(page.request, `/semantic-models/${MODEL}/history`);

  await chooseInMore(page, 'Import');
  const dialog = importDialog(page, MODEL_NAME);
  await checkFile(dialog, brokenModel);
  await expect(dialog.getByText('1 row needs fixing')).toBeVisible();
  const rows = dialog.getByRole('region', { name: 'Rows to fix' });
  await expect(rows.getByRole('heading', { name: new RegExp(broken.sheet) })).toBeVisible();
  await expect(rows.getByText(`Row ${broken.row}`)).toBeVisible();
  await expect(rows.getByText('Expression', { exact: false }).first()).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
  // A check changes nothing
  expect((await read(page.request, `/semantic-models/${MODEL}/history`)).currentVersion).toBe(before.currentVersion);

  await dialog.getByRole('button', { name: 'Choose another file' }).first().click();
  await checkFile(dialog, fixedModel);
  const totals = dialog.getByRole('list', { name: 'Totals' });
  await expect(totals.getByRole('listitem')).toHaveText([/1\s*Added/, /1\s*Changed/, /1\s*Renamed/, /0\s*Removed/]);
  // Titles are labels; the sheet and row say which element each change is
  const changes = dialog.getByRole('region', { name: 'What will change' }).getByRole('listitem');
  await expect(changes).toHaveCount(3);
  await expect(changes.filter({ hasText: 'Renamed' })).toContainText(`Fields, row ${renamedRow}`);
  await expect(changes.filter({ hasText: 'Description' })).toContainText('Datasets, row');
  await expect(changes.filter({ hasText: 'New metric' })).toContainText('Pedidos de Lucía');
  // The renamed field is one a concept uses: the dialog says which before the button does it (#1512)
  const impact = dialog.getByRole('region', { name: 'Concepts that lose their data' });
  await expect(impact.getByRole('alert')).toContainText('1 concept loses its data');
  await expect(impact.getByRole('listitem')).toHaveCount(1);
  await expect(impact.getByRole('listitem')).toContainText(`A field it uses in the table ${renamed.dataset} is renamed.`);
  await expect(impact.getByRole('listitem')).toContainText(`to the field ${renamed.to} after you rebuild the ontology.`);
  const done = await confirmImport(page, dialog, /^Import and affect 1 concept$/);
  await expect(done.getByText('Imported 3 changes')).toBeVisible();

  const history = await read(page.request, `/semantic-models/${MODEL}/history`);
  expect(history.currentVersion).toBe(before.currentVersion + 1);
  const version = await read(page.request, `/semantic-models/${MODEL}/history/${history.currentVersion}`);
  expect(version.action).toBe('imported');
  expect(version.fileName).toBe('model-fixed.xlsx');
  const changed = version.items
    .filter((e: any) => !e.affectedOnly)
    .map((e: any) => `${e.change} ${e.kind} ${e.key}`)
    .sort();
  expect(changed).toEqual(
    [`added metric ${NEW_METRIC}`, `changed dataset ${described}`, `changed field ${renamed.dataset}.${renamed.to}`].sort(),
  );
  const field = version.items.find((e: any) => e.kind === 'field' && !e.affectedOnly);
  expect(field.previousKey).toBe(`${renamed.dataset}.${renamed.from}`);

  await done.getByRole('link', { name: 'See the changes' }).click();
  await expect(page).toHaveURL(new RegExp(`/semantic-models/${MODEL}/history/${history.currentVersion}$`));
  const elements = page.getByRole('navigation', { name: 'Elements' });
  for (const name of [renamed.to, described, NEW_METRIC]) await expect(elements.getByText(name).first()).toBeVisible();
});

// ─── 3. Reload in the middle of a check ──────────────────────────────────────

test('3. reloading the page in the middle of a check leaves the job there', async ({ page }) => {
  await signIn(page);
  await openModel(page);
  await control(page.request, 'lock?table=semantic_model_elements');
  try {
    await chooseInMore(page, 'Import');
    const dialog = importDialog(page, MODEL_NAME);
    // The file of step 2, with its broken row: whatever this check finds, nothing is written
    await checkFile(dialog, brokenModel);
    await expect(dialog.getByText('Checking your workbook')).toBeVisible();
    const job = await read(page.request, `/semantic-models/${MODEL}/excel/jobs/latest?kind=check`);
    expect(job.progress.status).toBe('running');

    await page.reload();
    await expect(page.getByRole('heading', { name: MODEL_NAME })).toBeVisible();
    await expect(page.getByText(/^Checking your workbook\. Step \d of \d/)).toBeVisible();
    await page.getByRole('button', { name: 'See progress' }).click();
    await expect(dialog.getByText('Checking your workbook')).toBeVisible();
    const same = await read(page.request, `/semantic-models/${MODEL}/excel/jobs/latest?kind=check`);
    expect(same.jobId).toBe(job.jobId);
    expect(same.progress.status).toBe('running');
  } finally {
    await control(page.request, 'unlock');
  }
  // The same job ends, and the window shows its report
  await expect(importDialog(page, MODEL_NAME).getByRole('button', { name: 'Choose another file' }).first()).toBeVisible();
});

// ─── 4. The ontology through a workbook ──────────────────────────────────────

test('4. a concept renamed and a concept with a relationship added in the ontology workbook', async ({ page }) => {
  await signIn(page);
  await page.goto(`/ontologies/${ONTOLOGY}`);
  await expect(page.getByRole('heading', { name: ONTOLOGY_NAME })).toBeVisible();
  const book = await openWorkbook(await exportWorkbook(page, 'ontology.xlsx'));
  const concepts = sheetOf(book, 'Concepts');
  const relationships = sheetOf(book, 'Relationships');

  const [first, second] = concepts.rows();
  const from = concepts.get(first, 'Concept');
  const to = `${from} revisado`;
  const related = concepts.get(second, 'Concept');
  const added = 'Mesa de devoluciones';
  const total = concepts.rows().length;
  concepts.set(first, 'Concept', to);
  concepts.add({ Concept: added, Description: 'Atiende las devoluciones de Carmen Ruiz.' });
  relationships.add({ Concept: added, Verb: 'atiende a', 'Related concept': related, Description: 'A quién atiende.' });
  const changed = test.info().outputPath('ontology-changed.xlsx');
  await book.xlsx.writeFile(changed);

  // The list stays open behind the import, to see that it reads the layer again
  await page.goto(`/ontologies/${ONTOLOGY}?entry=browse`);
  await expect(conceptList(page)).toBeVisible();
  await expect(conceptList(page).getByRole('row').filter({ hasText: added })).toHaveCount(0);

  await chooseInMore(page, 'Import business model');
  const dialog = importDialog(page, ONTOLOGY_NAME);
  await checkFile(dialog, changed);
  const report = dialog.getByRole('region', { name: 'What will change' });
  await expect(report.getByText(`Renamed, was “${from}”`)).toBeVisible();
  await expect(report.getByRole('region', { name: added, exact: true }).getByText('New concept')).toBeVisible();
  await confirmImport(page, dialog, /^Import \d+ changes?$/);

  const list = await read(page.request, `/ontologies/${ONTOLOGY}/business/concepts?type=entity&pageSize=100`);
  expect(list.total).toBe(total + 1);
  const find = async (name: string) => (await read(page.request, `/ontologies/${ONTOLOGY}/business/concepts?q=${encodeURIComponent(name)}&type=entity&pageSize=100`)).items;
  const displayNames = async (name: string) => (await find(name)).map((c: any) => c.displayName ?? c.name);
  expect(await displayNames(to)).toContain(to);
  const [desk] = (await find(added)).filter((c: any) => (c.displayName ?? c.name) === added);
  const form = await read(page.request, `/ontologies/${ONTOLOGY}/business/concepts/${encodeURIComponent(desk.name)}/compose`);
  const links = (form.concept ?? form).relationships;
  expect(links.map((r: any) => r.verb)).toEqual(['atiende a']);

  // On screen: the list behind the import, without a reload, then the graph around the new concept
  const search = page.getByRole('searchbox', { name: 'Find a concept by name' });
  for (const name of [added, to]) {
    await search.fill(name);
    await expect(conceptList(page).getByRole('row').filter({ hasText: name })).toHaveCount(1);
  }
  await expectInGraph(page, ONTOLOGY, { name: desk.name, displayName: added }, 2, total + 1);
});

// ─── 5 and 6. An ontology from the business, without a semantic model ────────

/** The ontology made in step 5. */
let businessOntology = { id: '', name: '' };

test('5. a new ontology "From the business" is filled from the template', async ({ page }) => {
  await signIn(page);
  await page.goto('/ontologies');
  await page.getByRole('button', { name: 'New ontology' }).first().click();
  const create = page.getByRole('dialog', { name: 'New ontology' });
  await create.getByRole('radio', { name: /From the business/ }).check();
  const name = 'Taller de Mateo Herrera';
  await create.getByRole('textbox', { name: 'Name' }).fill(name);
  await create.getByRole('button', { name: 'Create ontology' }).click();
  await expect(page).toHaveURL(/\/ontologies\/[0-9a-f-]{36}$/);
  const id = new URL(page.url()).pathname.split('/').pop()!;

  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download a blank template' }).click();
  const book = await openWorkbook(await saveDownload(await downloaded, 'template.xlsx'));
  const domains = sheetOf(book, 'Domains');
  const concepts = sheetOf(book, 'Concepts');
  const attributes = sheetOf(book, 'Attributes');
  const relationships = sheetOf(book, 'Relationships');
  // "Example rows: replace them with yours"
  for (const sheet of [domains, concepts, attributes, relationships]) sheet.rows().forEach((row) => sheet.clear(row));
  const mine = (sheet: Sheet, rows: Record<string, string>[]) =>
    rows.forEach((cells, index) => Object.entries(cells).forEach(([header, value]) => sheet.set(HEADER_ROW + 1 + index, header, value)));
  mine(domains, [{ Domain: 'Taller', Description: 'Lo que hace el taller.' }]);
  mine(concepts, [
    { Concept: 'Orden de trabajo', Domain: 'Taller', Description: 'Un trabajo que pide un cliente.' },
    { Concept: 'Cliente del taller', Domain: 'Taller', Description: 'Quien pide el trabajo.' },
  ]);
  mine(attributes, [{ Concept: 'Orden de trabajo', Attribute: 'Número de orden', 'Kind of value': 'Integer', Identifier: 'Yes' }]);
  mine(relationships, [{ Concept: 'Orden de trabajo', Verb: 'es pedida por', 'Related concept': 'Cliente del taller' }]);
  const filled = test.info().outputPath('template-filled.xlsx');
  await book.xlsx.writeFile(filled);

  await page.getByRole('button', { name: 'Start from Excel' }).click();
  const dialog = importDialog(page, name);
  await checkFile(dialog, filled);
  // The ontology has no concept: the preview says what will be added, in totals and by domain (#1293)
  const totals = dialog.getByLabel('Totals', { exact: true }).getByRole('listitem');
  await expect(totals).toHaveText(['1Domains', '2Concepts', '1Attributes', '1Relationships']);
  const domain = dialog.getByRole('region', { name: 'What will be added' }).getByRole('listitem');
  await expect(domain).toHaveCount(1);
  await expect(domain.getByText('Taller', { exact: true })).toBeVisible();
  await expect(domain.getByText('Lo que hace el taller.', { exact: true })).toBeVisible();
  for (const concept of ['Orden de trabajo', 'Cliente del taller']) await expect(domain).toContainText(concept);
  await confirmImport(page, dialog, /^Import everything$/);

  const list = await read(page.request, `/ontologies/${id}/business/concepts?type=entity`);
  expect(list.items.map((c: any) => c.displayName ?? c.name).sort()).toEqual(['Cliente del taller', 'Orden de trabajo']);
  businessOntology = { id, name };
});

test('6. that ontology is exported, changed, checked and imported again', async ({ page }) => {
  await signIn(page);
  const { id, name } = businessOntology;
  const business = `/ontologies/${id}/business`;
  await page.goto(`/ontologies/${id}?entry=browse`);
  await expect(page.getByRole('heading', { name })).toBeVisible();
  const book = await openWorkbook(await exportWorkbook(page, 'business-only.xlsx'));
  const concepts = sheetOf(book, 'Concepts');
  const attributes = sheetOf(book, 'Attributes');
  const relationships = sheetOf(book, 'Relationships');

  const rowOf = (concept: string) => concepts.rows().find((r) => concepts.get(r, 'Concept') === concept)!;
  const description = 'Un trabajo que Gabriela Morales acepta.';
  const renamedTo = 'Cliente frecuente';
  concepts.set(rowOf('Orden de trabajo'), 'Description', description);
  concepts.set(rowOf('Cliente del taller'), 'Concept', renamedTo);
  relationships.rows()
    .filter((r) => relationships.get(r, 'Related concept') === 'Cliente del taller')
    .forEach((r) => relationships.set(r, 'Related concept', renamedTo));
  attributes.add({ Concept: 'Orden de trabajo', Attribute: 'Fecha de entrega', 'Kind of value': 'Date' });
  const changed = test.info().outputPath('business-only-changed.xlsx');
  await book.xlsx.writeFile(changed);

  const before = await read(page.request, `${business}/history`);
  await chooseInMore(page, 'Import business model');
  const dialog = importDialog(page, name);
  await checkFile(dialog, changed);
  const report = dialog.getByRole('region', { name: 'What will change' });
  await expect(report.getByText('Renamed, was “Cliente del taller”')).toBeVisible();
  await expect(report.getByRole('region', { name: 'Orden de trabajo', exact: true })).toContainText('Fecha de entrega');
  // A check changes nothing
  expect((await read(page.request, `${business}/history`)).currentVersion).toBe(before.currentVersion);
  await confirmImport(page, dialog, /^Import \d+ changes?$/);

  expect((await read(page.request, `${business}/history`)).currentVersion).toBe(before.currentVersion + 1);
  const list = await read(page.request, `${business}/concepts?type=entity`);
  const named = new Map<string, string>(list.items.map((c: any) => [c.displayName ?? c.name, c.name]));
  expect([...named.keys()].sort()).toEqual([renamedTo, 'Orden de trabajo']);
  const form = await read(page.request, `${business}/concepts/${encodeURIComponent(named.get('Orden de trabajo')!)}/compose`);
  const order = form.concept ?? form;
  expect(order.description).toBe(description);
  expect(order.attributes.map((a: any) => a.displayName).sort()).toEqual(['Fecha de entrega', 'Número de orden']);
  expect(order.relationships.map((r: any) => [r.verb, r.concept])).toEqual([['es pedida por', named.get(renamedTo)]]);

  for (const concept of [renamedTo, 'Orden de trabajo']) await expect(conceptList(page).getByRole('row').filter({ hasText: concept })).toHaveCount(1);
  await expectInGraph(page, id, { name: named.get('Orden de trabajo')!, displayName: 'Orden de trabajo' }, 2, 2);
});

// ─── 6b. The same ontology through a YAML file ──────────────────────────────

test('6b. that ontology is exported as YAML, changed, checked and imported', async ({ page }) => {
  await signIn(page);
  const { id, name } = businessOntology;
  const business = `/ontologies/${id}/business`;
  await page.goto(`/ontologies/${id}?entry=browse`);
  await expect(page.getByRole('heading', { name })).toBeVisible();

  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('radio', { name: 'Separate files' }).check();
  await page.getByRole('button', { name: 'Download ontology as YAML' }).click();
  const exported = await saveDownload(await downloaded, 'business-only.yaml');
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  const description = 'Un trabajo que Andrés Castillo revisa.';
  const text = await readFile(exported, 'utf8');
  expect(text).toContain('Un trabajo que Gabriela Morales acepta.');
  const changed = test.info().outputPath('business-only-changed.yaml');
  await writeFile(changed, text.replace('Un trabajo que Gabriela Morales acepta.', description));

  const before = await read(page.request, `${business}/history`);
  await chooseInMore(page, 'Import business model');
  const dialog = importDialog(page, name);
  await dialog.getByRole('button', { name: 'YAML or JSON' }).click();
  await dialog.getByLabel('YAML or JSON file', { exact: true }).setInputFiles(changed);
  await dialog.getByRole('button', { name: 'Check the file' }).click();
  await expect(dialog.getByRole('region', { name: 'What will change' })).toContainText('Orden de trabajo');
  expect((await read(page.request, `${business}/history`)).currentVersion).toBe(before.currentVersion);

  await dialog.getByRole('button', { name: /^Import \d+ changes?$/ }).click();
  await expect(dialog).toBeHidden();
  const done = page.getByRole('region', { name: 'File import' }).or(page.getByLabel('File import', { exact: true }));
  await expect(done.getByText(/^Imported \d+ changes?$/)).toBeVisible();
  expect((await read(page.request, `${business}/history`)).currentVersion).toBe(before.currentVersion + 1);
});

// ─── 7. A restart of the API during an export ────────────────────────────────

test('7. a restart of the API ends a running export as interrupted, and it can be started again', async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await openModel(page);
  const card = page.getByRole('region', { name: 'Excel export' }).or(page.getByLabel('Excel export', { exact: true }));

  await control(page.request, 'lock?table=semantic_model_elements');
  let job: any;
  try {
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.getByRole('menuitem', { name: /Excel workbook/ }).click();
    await expect(card.getByText('Preparing your Excel workbook')).toBeVisible();
    job = await read(page.request, `/semantic-models/${MODEL}/excel/jobs/latest?kind=export`);
    expect(job.progress.status).toBe('running');
    await control(page.request, 'restart-api');
  } finally {
    await control(page.request, 'unlock');
  }

  // The new process ends what the old one gave back, on its next look
  await expect(card.getByText('The workbook could not be made')).toBeVisible({ timeout: 90_000 });
  await expect(card.getByText('The work was interrupted before it ended. Try again.')).toBeVisible();
  const ended = await read(page.request, `/semantic-models/${MODEL}/excel/jobs/${job.jobId}`);
  expect(ended.progress.status).toBe('failed');
  expect(ended.progress.errorCode).toBe('interrupted');

  const downloaded = page.waitForEvent('download');
  await card.getByRole('button', { name: 'Try again' }).click();
  await downloaded;
  await expect(card.getByText('Your workbook is ready')).toBeVisible();
});
