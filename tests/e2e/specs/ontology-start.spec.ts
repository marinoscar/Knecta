/**
 * Starting an ontology from the business and its domains, in the browser
 * (#1296, epic #1288): from a file (Excel, YAML, JSON), "Not now", a file with
 * a problem, an upload that fails once, a reload during and after the check,
 * domains by hand and with the keyboard, a reader, the round trip through a
 * workbook, a domain renamed in it, an ontology without `knecta:domains`, the
 * phone, the New ontology window in small sizes, and a complete package.
 *
 * Run by `scripts/e2e/long-running.mjs --suite ontology-start`: the real API,
 * PostgreSQL, Neo4j and web app behind a real nginx. No model is called and no
 * ontology has a semantic model. Every test makes its own ontology.
 */
import { expect, test, type APIRequestContext, type Download, type Locator, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { readFile, writeFile } from 'node:fs/promises';
import { chooseInMore } from '../helpers/header.helper';
import { shareItem } from '../helpers/share.helper';

const env = (name: string) => process.env[name] ?? '';
const BASE_URL = env('BASE_URL');
const DESCRIPTION = 'Qué se enseña a quien llega a la planta.';

let token = '';

/** The test sign-in of a non-production API; the built web app has no page for it. */
async function signIn(page: Page, email = env('E2E_ADMIN_EMAIL'), role: 'admin' | 'viewer' = 'admin'): Promise<void> {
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

async function send<T = any>(request: APIRequestContext, method: 'post' | 'delete', path: string, data?: unknown, version?: number): Promise<T> {
  const response = await request[method](`/api${path}`, { headers: { ...bearer(), ...(version === undefined ? {} : { 'if-match': String(version) }) }, data });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBeLessThan(300);
  return response.status() === 204 ? (undefined as T) : ((await response.json()).data as T);
}

interface Domain {
  name: string;
  description: string | null;
  concepts: number;
}

const domainsOf = (request: APIRequestContext, id: string) =>
  read<{ domains: Domain[]; unassigned: number; layerVersion: number }>(request, `/ontologies/${id}/business/domains`);

/** Domain names with their number of entity concepts. */
const domainCounts = async (request: APIRequestContext, id: string) =>
  Object.fromEntries((await domainsOf(request, id)).domains.map((d) => [d.name, d.concepts]));

/** The names of the entity concepts, sorted. */
const conceptNames = async (request: APIRequestContext, id: string) =>
  (await read<{ items: Array<{ name: string }> }>(request, `/ontologies/${id}/business/concepts?pageSize=100&type=entity`)).items.map((c) => c.name).sort();

const ontologiesNamed = async (request: APIRequestContext, name: string) =>
  (await read<{ items: Array<{ id: string; name: string }> }>(request, '/ontologies?pageSize=100')).items.filter((o) => o.name === name);

const exportedYaml = async (request: APIRequestContext, id: string) => {
  const response = await request.get(`/api/ontologies/${id}/business/export?part=ontology&format=yaml`, { headers: bearer() });
  expect(response.status()).toBe(200);
  return response.text();
};

/** An export without the one value that differs between two exports of the same ontology. */
const withoutExportTime = (yaml: string) => {
  const exportedAt = /^( *knecta:export:\n(?: +.*\n)*? +exported_at: ).*$/m;
  expect(yaml).toMatch(exportedAt);
  return yaml.replace(exportedAt, '$1-');
};

// ─── Workbooks ───────────────────────────────────────────────────────────────

/** The header row of every sheet of a Knecta workbook; its rows follow. */
const HEADER_ROW = 5;

function sheetOf(book: ExcelJS.Workbook, name: string) {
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
    get: (row: number, header: string) => sheet.getCell(row, at(header)).text,
    set,
    add: (cells: Record<string, string>) => {
      const row = Math.max(HEADER_ROW, ...rows()) + 1;
      for (const [header, value] of Object.entries(cells)) set(row, header, value);
      return row;
    },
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

/**
 * The downloaded template, changed as a person would: Customer is renamed to
 * Client on every sheet, a second domain without concepts is added, and a
 * concept gets a new description.
 */
async function changedWorkbook(template: string, name: string): Promise<string> {
  const book = await openWorkbook(template);
  let renamed = 0;
  for (const [sheet, headers] of [['Concepts', ['Concept']], ['Attributes', ['Concept']], ['Relationships', ['Concept', 'Related concept']]] as const) {
    const s = sheetOf(book, sheet);
    for (const row of s.rows())
      for (const header of headers)
        if (s.get(row, header) === 'Customer') {
          s.set(row, header, 'Client');
          renamed += 1;
        }
  }
  expect(renamed).toBeGreaterThan(2);
  sheetOf(book, 'Domains').add({ Domain: 'Training', Description: DESCRIPTION });
  const concepts = sheetOf(book, 'Concepts');
  concepts.set(concepts.rows().find((r) => concepts.get(r, 'Concept') === 'Client')!, 'Description', 'Someone who buys from us.');
  const path = test.info().outputPath(name);
  await book.xlsx.writeFile(path);
  return path;
}

// ─── The screens ─────────────────────────────────────────────────────────────

const newDialog = (page: Page) => page.getByRole('dialog', { name: 'New ontology' });
const importDialog = (page: Page, name: string) => page.getByRole('dialog', { name: `Import into ${name}` });
const idOf = (page: Page) => new URL(page.url()).pathname.split('/')[2];

/** Ontologies > New ontology > From a file. */
async function openFromFile(page: Page): Promise<Locator> {
  await page.goto('/ontologies');
  await page.getByRole('button', { name: /New ontology|Create ontology/i }).first().click();
  const dialog = newDialog(page);
  await dialog.getByRole('radio', { name: /From a file/ }).check();
  return dialog;
}

/** Downloads the blank template from the dialog. */
async function downloadTemplate(page: Page, dialog: Locator): Promise<string> {
  const downloaded = page.waitForEvent('download');
  await dialog.getByText('Download a blank template').click();
  return saveDownload(await downloaded, 'template.xlsx');
}

/** Gives the workbook and the name, and creates the ontology; returns its id. */
async function createFromWorkbook(page: Page, dialog: Locator, path: string, name: string): Promise<string> {
  await dialog.getByLabel('Excel workbook file').setInputFiles(path);
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('button', { name: /^Create and check/ }).click();
  await page.waitForURL(/\/ontologies\/[0-9a-f-]{36}/);
  return idOf(page);
}

/** The preview of mock 04: an ontology without concepts takes the whole file. */
async function expectPreview(dialog: Locator, totals: Record<string, number>, domains: Record<string, string>): Promise<void> {
  const tiles = dialog.getByRole('list', { name: 'Totals' }).getByRole('listitem');
  for (const [label, count] of Object.entries(totals)) await expect(tiles.filter({ hasText: label })).toHaveText(`${count}${label}`);
  const added = dialog.getByLabel('What will be added');
  for (const [domain, concepts] of Object.entries(domains)) await expect(added.getByRole('listitem').filter({ hasText: domain })).toContainText(concepts);
  await expect(dialog.getByRole('button', { name: 'Not now' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Import everything' })).toBeEnabled();
}

const TEMPLATE_TOTALS = { Domains: 2, Concepts: 3, Attributes: 6, Relationships: 2 };
const TEMPLATE_PREVIEW = { Sales: 'Client', Training: 'No concepts yet' };

/** Import everything, and wait for the card of the finished import. */
async function importEverything(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByRole('button', { name: 'Import everything' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Excel import', { exact: true }).getByText(/^Imported \d+ changes?$/)).toBeVisible();
}

/** The domains as the domain map lists them (an ontology with concepts opens on another view). */
async function expectDomainsOnScreen(page: Page, ontology: string, domains: Record<string, number>): Promise<void> {
  await page.goto(`/ontologies/${ontology}?entry=domains`);
  const map = page.getByRole('navigation', { name: 'Domains' });
  for (const [name, count] of Object.entries(domains)) {
    const label = count === 0 ? `New concept in ${name}, no concepts yet` : `Explore ${name}, ${count} ${count === 1 ? 'concept' : 'concepts'}`;
    await expect(map.getByRole('button', { name: label })).toBeAttached();
  }
}

/** What the template, changed by `changedWorkbook`, makes. */
async function expectImportedTemplate(page: Page, ontology: string): Promise<void> {
  expect(await conceptNames(page.request, ontology)).toEqual(['Client', 'Product', 'SalesOrder']);
  const { domains } = await domainsOf(page.request, ontology);
  expect(domains.map((d) => d.name)).toEqual(['Sales', 'Training']);
  expect(domains[1]).toMatchObject({ concepts: 0, description: DESCRIPTION });
  const concept = await read(page.request, `/ontologies/${ontology}/business/concepts/Client`);
  expect(JSON.stringify(concept.document)).toContain('Someone who buys from us.');
  await expectDomainsOnScreen(page, ontology, await domainCounts(page.request, ontology));
}

/** Export > Excel workbook: the file downloads by itself when the job ends. */
async function exportWorkbook(page: Page, name: string): Promise<string> {
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('radio', { name: 'Excel workbook' }).check();
  await page.getByRole('button', { name: 'Export workbook' }).click();
  const path = await saveDownload(await downloaded, name);
  const card = page.getByLabel('Excel export', { exact: true });
  await expect(card.getByText('Your workbook is ready')).toBeVisible();
  await card.getByRole('button', { name: 'Close' }).click();
  return path;
}

/** An ontology without a semantic model, made through the API. */
async function emptyOntology(request: APIRequestContext, name: string): Promise<string> {
  return (await send(request, 'post', '/ontologies', { name })).id as string;
}

/** A concept written through the form's route: its domain is named but never listed. */
async function addConcept(request: APIRequestContext, ontology: string, displayName: string, domain: string): Promise<void> {
  const { layerVersion } = await domainsOf(request, ontology);
  await send(request, 'post', `/ontologies/${ontology}/business/concepts/compose`, { displayName, domain, synonyms: [], attributes: [], relationships: [] }, layerVersion);
}

const noSideways = (page: Page) =>
  expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

/** An open window shows all of its width: it scrolls inside itself, so the page check does not see it. */
const windowFits = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(() =>
        [...document.querySelectorAll('.MuiDialog-paper, .MuiDialogContent-root, .MuiDialogActions-root')]
          .filter((el) => el.scrollWidth > el.clientWidth)
          .map((el) => `${el.classList[0]} ${el.scrollWidth}>${el.clientWidth}`),
      ),
    )
    .toEqual([]);

/** A target a finger can hit: at least 44 px each way (rounded, as the browser lays out in fractions). */
async function touchable(...targets: Locator[]): Promise<void> {
  for (const target of targets) {
    await expect(target).toBeVisible();
    // Polled: a window that is still growing into place is measured smaller
    await expect.poll(async () => Math.round((await target.boundingBox())!.height), { message: `height of ${target}` }).toBeGreaterThanOrEqual(44);
    await expect.poll(async () => Math.round((await target.boundingBox())!.width), { message: `width of ${target}` }).toBeGreaterThanOrEqual(44);
  }
}

/** Presses Tab until the target has the focus. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeAttached();
  for (let i = 0; i < 80; i += 1) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached ${target}`);
}

test.use({ actionTimeout: 20_000 });

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

// ─── From a file ─────────────────────────────────────────────────────────────

test('Excel: template, change, create, preview and import', async ({ page }) => {
  const dialog = await openFromFile(page);
  const workbook = await changedWorkbook(await downloadTemplate(page, dialog), 'changed.xlsx');
  const id = await createFromWorkbook(page, dialog, workbook, 'Ventas desde Excel');

  const preview = importDialog(page, 'Ventas desde Excel');
  await expectPreview(preview, TEMPLATE_TOTALS, TEMPLATE_PREVIEW);
  await expect(preview.getByText('changed.xlsx')).toBeVisible();
  await expect(preview.getByText('The ontology is created and empty until you import.')).toBeVisible();
  expect(await conceptNames(page.request, id)).toEqual([]);

  await importEverything(page, preview);
  await expectImportedTemplate(page, id);
});

for (const format of ['YAML', 'JSON'] as const) {
  test(`${format}: the starter file is created, checked and imported`, async ({ page }) => {
    const name = `Starter ${format}`;
    const dialog = await openFromFile(page);
    await dialog.getByRole('button', { name: 'YAML or JSON' }).click();
    const downloaded = page.waitForEvent('download');
    await dialog.getByRole('button', { name: format, exact: true }).click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe(`knecta-ontology-starter.${format.toLowerCase()}`);
    const file = await saveDownload(download, download.suggestedFilename());
    await dialog.getByLabel('Ontology file', { exact: true }).setInputFiles(file);
    await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
    await dialog.getByRole('button', { name: /^Create and check/ }).click();
    await page.waitForURL(/\/ontologies\/[0-9a-f-]{36}/);
    const id = idOf(page);

    // The page opens the check by itself
    const check = importDialog(page, name);
    const everything = check.getByRole('button', { name: 'Import everything' });
    await expect(everything).toBeEnabled();
    await expect(check.getByRole('region', { name: 'What will be added' })).toContainText('Sales');
    expect(await conceptNames(page.request, id)).toEqual([]);
    await everything.click();
    await expect(check).toBeHidden();
    await expect(page.getByRole('region', { name: 'File import' }).or(page.getByLabel('File import', { exact: true })).getByText(/^Imported \d+ changes?$/)).toBeVisible();
    await expect.poll(() => conceptNames(page.request, id)).toEqual(['Customer', 'Product', 'SalesOrder']);
    expect(Object.keys(await domainCounts(page.request, id))).toContain('Sales');
    await expectDomainsOnScreen(page, id, await domainCounts(page.request, id));
  });
}

test('Not now: the ontology is empty, and the same workbook is imported from its page', async ({ page }) => {
  const name = 'Ventas para luego';
  const dialog = await openFromFile(page);
  const workbook = await changedWorkbook(await downloadTemplate(page, dialog), 'later.xlsx');
  const id = await createFromWorkbook(page, dialog, workbook, name);

  const preview = importDialog(page, name);
  await expectPreview(preview, TEMPLATE_TOTALS, TEMPLATE_PREVIEW);
  await preview.getByRole('button', { name: 'Not now' }).click();
  await expect(preview).toBeHidden();
  expect(await conceptNames(page.request, id)).toEqual([]);
  expect((await domainsOf(page.request, id)).domains).toEqual([]);
  await page.reload();
  await expect(page.getByText('No concepts yet', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Start from Excel' }).click();
  const again = importDialog(page, name);
  // The window may open on the check of a moment ago
  const another = again.getByRole('button', { name: 'Choose another file' });
  await expect(another.or(again.getByTestId('excel-drop-zone'))).toBeVisible();
  if (await another.isVisible()) await another.click();
  await again.getByLabel('Excel workbook file').setInputFiles(workbook);
  await again.getByRole('button', { name: 'Check the file' }).click();
  await expectPreview(again, TEMPLATE_TOTALS, TEMPLATE_PREVIEW);
  await importEverything(page, again);
  await expectImportedTemplate(page, id);
});

test('A file with a problem names the row, and a corrected file works', async ({ page }) => {
  const name = 'Ventas con un error';
  const dialog = await openFromFile(page);
  const template = await downloadTemplate(page, dialog);
  const book = await openWorkbook(template);
  const row = sheetOf(book, 'Attributes').add({ Concept: 'Nobody', Attribute: 'Nickname', 'Kind of value': 'Text' });
  const broken = test.info().outputPath('broken.xlsx');
  await book.xlsx.writeFile(broken);
  const id = await createFromWorkbook(page, dialog, broken, name);

  const preview = importDialog(page, name);
  const rows = preview.getByLabel('Rows to fix', { exact: true });
  await expect(rows).toContainText('Attributes');
  await expect(rows).toContainText(`Row ${row}`);
  await expect(preview.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
  expect(await conceptNames(page.request, id)).toEqual([]);

  await preview.getByRole('button', { name: 'Choose another file' }).first().click();
  await preview.getByLabel('Excel workbook file').setInputFiles(template);
  await preview.getByRole('button', { name: 'Check the file' }).click();
  await expectPreview(preview, { Domains: 1, Concepts: 3, Attributes: 6, Relationships: 2 }, { Sales: 'Customer' });
  await importEverything(page, preview);
  expect(await conceptNames(page.request, id)).toEqual(['Customer', 'Product', 'SalesOrder']);
});

test('An upload that fails once leaves one ontology', async ({ page }) => {
  const name = 'Ventas con la red cortada';
  const dialog = await openFromFile(page);
  const workbook = await changedWorkbook(await downloadTemplate(page, dialog), 'retry.xlsx');
  let uploads = 0;
  await page.route('**/api/ontologies/*/business/excel/check', async (route) => {
    uploads += 1;
    if (uploads === 1) await route.abort('connectionreset');
    else await route.continue();
  });
  await dialog.getByLabel('Excel workbook file').setInputFiles(workbook);
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('button', { name: /^Create and check/ }).click();
  await expect(dialog.getByRole('alert')).toContainText('The ontology was created, but the file was not uploaded.');
  expect(await ontologiesNamed(page.request, name)).toHaveLength(1);

  await dialog.getByRole('button', { name: 'Upload again' }).click();
  const preview = importDialog(page, name);
  await expectPreview(preview, TEMPLATE_TOTALS, TEMPLATE_PREVIEW);
  expect(uploads).toBe(2);
  const found = await ontologiesNamed(page.request, name);
  expect(found).toHaveLength(1);
  expect(idOf(page)).toBe(found[0].id);
  await importEverything(page, preview);
  expect(await ontologiesNamed(page.request, name)).toHaveLength(1);
});

// ─── A reload ────────────────────────────────────────────────────────────────

test('A reload shows the check again, running or done, until "Not now"', async ({ page }) => {
  const name = 'Ventas tras recargar';
  const dialog = await openFromFile(page);
  const workbook = await changedWorkbook(await downloadTemplate(page, dialog), 'reload.xlsx');
  const id = await createFromWorkbook(page, dialog, workbook, name);

  const preview = importDialog(page, name);
  await expectPreview(preview, TEMPLATE_TOTALS, TEMPLATE_PREVIEW);
  const jobId = new URL(page.url()).searchParams.get('excel');
  expect(jobId).toBeTruthy();

  await page.reload();
  await expectPreview(preview, TEMPLATE_TOTALS, TEMPLATE_PREVIEW);
  await expect(preview.getByText('reload.xlsx')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('excel')).toBe(jobId);

  // The check is real and short: while it is held, its job answers as still running
  let held = true;
  await page.route(/\/api\/ontologies\/[^/]+\/business\/excel\/jobs\/[^/]+$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const body = response.status() === 200 ? await response.json() : null;
    if (held && body?.data?.kind === 'check') {
      body.data.progress.status = 'running';
      body.data.progress.endedAt = null;
      body.data.report = null;
    }
    await route.fulfill(body ? { response, json: body } : { response });
  });
  for (let reload = 0; reload < 2; reload += 1) {
    await page.reload();
    await expect(preview.getByText('Checking your workbook')).toBeVisible();
    await expect(preview.getByRole('button', { name: 'Import everything' })).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get('excel')).toBe(jobId);
  }
  held = false;
  await expectPreview(preview, TEMPLATE_TOTALS, TEMPLATE_PREVIEW);
  await page.unrouteAll({ behavior: 'wait' });

  await preview.getByRole('button', { name: 'Not now' }).click();
  await expect(preview).toBeHidden();
  await expect.poll(() => new URL(page.url()).searchParams.get('excel')).toBeNull();
  await page.reload();
  await expect(page.getByText('No concepts yet', { exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await conceptNames(page.request, id)).toEqual([]);
});

// ─── Domains ─────────────────────────────────────────────────────────────────

test('A domain renamed on the Domains sheet reads as renamed in the history', async ({ page }) => {
  const name = 'Ventas con otro nombre';
  const id = await emptyOntology(page.request, name);
  await send(page.request, 'post', `/ontologies/${id}/business/domains`, { name: 'Sales', description: DESCRIPTION }, 0);
  await addConcept(page.request, id, 'Order', 'Sales');
  await addConcept(page.request, id, 'Customer', 'Sales');

  await page.goto(`/ontologies/${id}`);
  const exported = await exportWorkbook(page, 'rename.xlsx');
  const book = await openWorkbook(exported);
  const domains = sheetOf(book, 'Domains');
  domains.set(domains.rows().find((r) => domains.get(r, 'Domain') === 'Sales')!, 'Domain', 'Selling');
  const changed = test.info().outputPath('renamed.xlsx');
  await book.xlsx.writeFile(changed);

  await chooseInMore(page, 'Import business model');
  const dialog = importDialog(page, name);
  await dialog.getByLabel('Excel workbook file').setInputFiles(changed);
  await dialog.getByRole('button', { name: 'Check the file' }).click();
  await dialog.getByRole('button', { name: /^Import \d+ changes?$/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Excel import', { exact: true }).getByText(/^Imported \d+ changes?$/)).toBeVisible();
  expect(await domainCounts(page.request, id)).toEqual({ Selling: 2 });

  await page.goto(`/ontologies/${id}?section=history`);
  await expect(page.getByRole('main')).toContainText(/Imported renamed\.xlsx.*Renamed the domain Sales to Selling/);
});


test('Domains by hand: they stay without concepts, and after their concept is deleted', async ({ page }) => {
  const id = await emptyOntology(page.request, 'Dominios a mano');
  await page.goto(`/ontologies/${id}`);
  await page.getByRole('button', { name: 'Add domain' }).click();
  const add = page.getByRole('dialog', { name: 'Add domain' });
  await add.getByRole('textbox', { name: 'Name' }).fill('Training');
  await add.getByRole('textbox', { name: 'What belongs here?' }).fill(DESCRIPTION);
  await add.getByRole('button', { name: 'Add and add another' }).click();
  await expect(add.getByRole('textbox', { name: 'Name' })).toHaveValue('');
  await add.getByRole('textbox', { name: 'Name' }).fill('Sites');
  await add.getByRole('button', { name: 'Add domain', exact: true }).click();
  await expect(add).toBeHidden();

  await page.reload();
  const map = page.getByRole('navigation', { name: 'Domains' });
  await expect(map.getByRole('button', { name: 'New concept in Sites, no concepts yet' })).toBeAttached();
  // On a desktop the entry is visually hidden behind the drawn circle: the keyboard reaches it
  await map.getByRole('button', { name: 'New concept in Training, no concepts yet' }).press('Enter');
  const form = page.getByRole('dialog', { name: 'New concept' });
  await expect(form.getByRole('combobox', { name: 'Domain' })).toHaveValue('Training');
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Course');
  await form.getByRole('button', { name: 'Save concept' }).click();
  await expect(page.getByText('Course is saved')).toBeVisible();
  expect(await domainCounts(page.request, id)).toEqual({ Sites: 0, Training: 1 });

  // The web app has no button that deletes a concept: the API route does
  await send(page.request, 'delete', `/ontologies/${id}/business/concepts/Course`);
  expect(await conceptNames(page.request, id)).toEqual([]);
  expect(await domainCounts(page.request, id)).toEqual({ Sites: 0, Training: 0 });
  await expectDomainsOnScreen(page, id, { Sites: 0, Training: 0 });
});

test('Round trip: an export imported unchanged has nothing to change', async ({ page }) => {
  const name = 'Ida y vuelta';
  const id = await emptyOntology(page.request, name);
  await send(page.request, 'post', `/ontologies/${id}/business/domains`, { name: 'Training', description: DESCRIPTION }, 0);
  await addConcept(page.request, id, 'Incident', 'Incidents');
  await addConcept(page.request, id, 'Site', 'Sites');
  const before = { domains: await domainsOf(page.request, id), yaml: await exportedYaml(page.request, id) };
  expect(before.domains.domains.map((d) => d.name)).toEqual(['Incidents', 'Sites', 'Training']);

  await page.goto(`/ontologies/${id}`);
  const exported = await exportWorkbook(page, 'round-trip.xlsx');
  const sheet = sheetOf(await openWorkbook(exported), 'Domains');
  expect(sheet.rows().map((r) => sheet.get(r, 'Domain')).sort()).toEqual(['Incidents', 'Sites', 'Training']);

  await chooseInMore(page, 'Import business model');
  const dialog = importDialog(page, name);
  await dialog.getByLabel('Excel workbook file').setInputFiles(exported);
  await dialog.getByRole('button', { name: 'Check the file' }).click();
  await expect(dialog.getByText('This workbook changes nothing.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: /^Import/ })).toHaveCount(0);
  expect(await domainsOf(page.request, id)).toEqual(before.domains);
  expect(withoutExportTime(await exportedYaml(page.request, id))).toBe(withoutExportTime(before.yaml));
});

test('Old ontology: without knecta:domains it shows the same domains, and looking stores no version', async ({ page }) => {
  const id = await emptyOntology(page.request, 'Ontología anterior');
  await addConcept(page.request, id, 'Employee', 'People');
  await addConcept(page.request, id, 'Contractor', 'People');
  await addConcept(page.request, id, 'Permit', 'Sites');
  const yaml = await exportedYaml(page.request, id);
  expect(yaml).toContain('knecta:domain: People');
  expect(yaml).not.toContain('knecta:domains');
  const versions = () => read<{ currentVersion: number; total: number }>(page.request, `/ontologies/${id}/business/history`);
  const stored = await versions();
  const layer = (await domainsOf(page.request, id)).layerVersion;

  await expectDomainsOnScreen(page, id, { People: 2, Sites: 1 });
  await page.getByRole('button', { name: 'Edit domains' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit domains' });
  await expect(edit.getByRole('list', { name: 'Domains' }).getByRole('listitem')).toHaveCount(2);
  await edit.getByRole('button', { name: 'Close' }).last().click();
  for (const tab of ['Glossary', 'Data gaps', 'Verified queries', 'Review', 'History', 'Doctor', 'Graph']) {
    const button = page.getByRole('tab', { name: new RegExp(`^${tab}`) });
    await button.click();
    await expect(button).toHaveAttribute('aria-selected', 'true');
    await page.waitForLoadState('networkidle');
  }
  for (const view of ['Explore', 'Browse']) {
    await page.getByRole('button', { name: view, exact: true }).click();
    await page.waitForLoadState('networkidle');
  }

  expect(await versions()).toMatchObject({ currentVersion: stored.currentVersion, total: stored.total });
  expect((await domainsOf(page.request, id)).layerVersion).toBe(layer);
  expect(withoutExportTime(await exportedYaml(page.request, id))).toBe(withoutExportTime(yaml));
});

test('Keyboard only: two domains are added, one described, and an empty one is opened', async ({ page }) => {
  const id = await emptyOntology(page.request, 'Dominios con el teclado');
  await page.goto(`/ontologies/${id}`);
  await tabTo(page, page.getByRole('button', { name: 'Add domain' }));
  await page.keyboard.press('Enter');
  const add = page.getByRole('dialog', { name: 'Add domain' });
  await expect(add.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await page.keyboard.type('Training');
  await tabTo(page, add.getByRole('button', { name: 'Add and add another' }));
  await page.keyboard.press('Enter');
  await expect(add.getByRole('textbox', { name: 'Name' })).toHaveValue('');
  await expect(add.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await page.keyboard.type('Sites');
  await page.keyboard.press('Enter');
  await expect(add).toBeHidden();
  expect(await domainCounts(page.request, id)).toEqual({ Sites: 0, Training: 0 });

  await tabTo(page, page.getByRole('button', { name: 'Edit domains' }));
  await page.keyboard.press('Enter');
  const edit = page.getByRole('dialog', { name: 'Edit domains' });
  await tabTo(page, edit.getByRole('button', { name: 'Add a description to Training' }));
  await page.keyboard.press('Enter');
  const describe = page.getByRole('dialog', { name: 'Describe Training' });
  await expect(describe.getByRole('textbox', { name: 'What belongs here?' })).toBeFocused();
  await page.keyboard.type(DESCRIPTION);
  await tabTo(page, describe.getByRole('button', { name: 'Save' }));
  await page.keyboard.press('Enter');
  await expect(describe).toBeHidden();
  await expect(edit.getByText(DESCRIPTION)).toBeVisible();
  // The button that opened the form is gone: the dialog takes the focus a moment later, and only then hears the key
  await expect.poll(() => edit.evaluate((dialog) => (dialog.closest('.MuiDialog-root') ?? dialog).contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(edit).toBeHidden();

  // On a desktop the entry is visually hidden behind the drawn circle
  await tabTo(page, page.getByRole('navigation', { name: 'Domains' }).getByRole('button', { name: 'New concept in Training, no concepts yet' }));
  await page.keyboard.press('Enter');
  const form = page.getByRole('dialog', { name: 'New concept' });
  await expect(form.getByRole('combobox', { name: 'Domain' })).toHaveValue('Training');
  await page.keyboard.press('Escape');
  await expect(form).toBeHidden();
});

test('A reader sees the domains without concepts and their descriptions, and nothing to write with', async ({ page }) => {
  const id = await emptyOntology(page.request, 'Dominios para leer');
  await send(page.request, 'post', `/ontologies/${id}/business/domains`, { name: 'Training', description: DESCRIPTION }, 0);
  await send(page.request, 'post', `/ontologies/${id}/business/domains`, { name: 'Sites', description: null }, 1);

  const reader = 'lucia.herrera@example.com';
  const ownerToken = token;
  await page.context().clearCookies();
  await signIn(page, reader, 'viewer');
  // The new ontology is private until its owner shares it
  expect((await page.request.get(`/api/ontologies/${id}`, { headers: bearer() })).status()).toBe(404);
  await shareItem(page.request, ownerToken, 'ontologies', id, reader, 'use');
  await page.goto(`/ontologies/${id}`);
  const map = page.getByRole('navigation', { name: 'Domains' });
  await expect(map.getByRole('listitem')).toHaveText(['Sites, no concepts yet', 'Training, no concepts yet']);
  await expect(map.getByRole('button')).toHaveCount(0);
  // Only the domain that has a description is listed beside the drawing.
  const about = page.getByRole('region', { name: 'What belongs in each domain' });
  await expect(about.getByRole('term')).toHaveText(['Training']);
  await expect(about.getByRole('definition')).toHaveText([DESCRIPTION]);
  await expect(about.getByRole('button')).toHaveCount(0);
  for (const control of [/Add domain/, /Edit domains/, /New concept/, /^Import/, /Suggest domains/, /Start from Excel/, /^More$/])
    await expect(page.getByRole('button', { name: control })).toHaveCount(0);

  // On a phone the description is in the domain's row
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(map.getByRole('listitem').filter({ hasText: 'Training' })).toContainText(DESCRIPTION);
  await expect(about).toHaveCount(0);
});

// ─── Small windows ───────────────────────────────────────────────────────────

for (const size of [
  { width: 390, height: 844, short: true },
  { width: 600, height: 480, short: false },
]) {
  test(`New ontology from a file at ${size.width} x ${size.height}: it scrolls inside, and its buttons stay in view`, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    const dialog = await openFromFile(page);
    await dialog.getByLabel('Excel workbook file').setInputFiles({ name: 'workplace-safety.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('x') });
    await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('Workplace safety');
    await noSideways(page);
    await windowFits(page);
    const buttons = [dialog.getByRole('button', { name: 'Cancel' }), dialog.getByRole('button', { name: size.short ? 'Create and check' : 'Create and check the file', exact: true })];
    const inView = async () => {
      for (const button of buttons) {
        await expect(button).toBeInViewport({ ratio: 1 });
        await touchable(button);
      }
    };
    await inView();

    const content = dialog.locator('.MuiDialogContent-root');
    const hidden = await content.evaluate((el) => el.scrollHeight - el.clientHeight);
    // The low window cannot hold the form: without scrolling, the last field would be out of reach
    if (!size.short) expect(hidden).toBeGreaterThan(0);
    const description = dialog.getByRole('textbox', { name: 'Description' });
    await content.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(description).toBeInViewport({ ratio: 1 });
    await inView();
  });
}

test('The lists at 600 x 480: their filters are whole, and the page does not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 480 });
  for (const path of ['/ontologies', '/semantic-models', '/connections']) {
    await page.goto(path);
    const owner = page.getByRole('combobox', { name: 'Owner' });
    await owner.click();
    await page.getByRole('option', { name: 'Shared with me' }).click();
    await expect(owner).toHaveText('Shared with me');
    await expect.poll(() => owner.evaluate((el) => el.scrollWidth - el.clientWidth), { message: `Owner of ${path}` }).toBeLessThanOrEqual(0);
    await noSideways(page);
  }
});

// ─── Phone ───────────────────────────────────────────────────────────────────

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('Phone: domains by hand, from the empty ontology to a new concept', async ({ page }) => {
    const id = await emptyOntology(page.request, 'Dominios en el teléfono');
    await page.goto(`/ontologies/${id}`);
    const first = page.getByRole('button', { name: 'Add domain' });
    await touchable(first, page.getByRole('button', { name: 'New concept' }), page.getByRole('button', { name: 'Start from Excel' }));
    await noSideways(page);
    await first.tap();
    const add = page.getByRole('dialog', { name: 'Add domain' });
    await add.getByRole('textbox', { name: 'Name' }).fill('Training');
    await add.getByRole('textbox', { name: 'What belongs here?' }).fill(DESCRIPTION);
    const addButton = add.getByRole('button', { name: 'Add domain', exact: true });
    await touchable(addButton, add.getByRole('button', { name: 'Add and add another' }), add.getByRole('button', { name: 'Cancel' }), add.getByRole('button', { name: 'Close' }));
    await noSideways(page);
    await windowFits(page);
    await addButton.tap();
    await expect(add).toBeHidden();

    // The domains view: a list on a phone
    const map = page.getByRole('navigation', { name: 'Domains' });
    const empty = map.getByRole('button', { name: 'New concept in Training, no concepts yet' });
    await touchable(empty, map.getByRole('button', { name: 'Actions for Training' }));
    await noSideways(page);

    // "Edit domains" is in the toolbar, or behind its menu
    const editButton = page.getByRole('button', { name: 'Edit domains' });
    if (await editButton.isVisible()) {
      await touchable(editButton);
      await editButton.tap();
    } else {
      await touchable(page.getByRole('button', { name: 'More graph tools' }));
      await page.getByRole('button', { name: 'More graph tools' }).tap();
      await touchable(page.getByRole('menuitem', { name: 'Edit domains' }));
      await page.getByRole('menuitem', { name: 'Edit domains' }).tap();
    }
    const edit = page.getByRole('dialog', { name: 'Edit domains' });
    await expect(edit.getByText(DESCRIPTION)).toBeVisible();
    await touchable(edit.getByRole('button', { name: 'Actions for Training' }), edit.getByRole('button', { name: 'Add domain' }));
    await noSideways(page);
    await windowFits(page);
    await edit.getByRole('button', { name: 'Actions for Training' }).tap();
    await touchable(page.getByRole('menuitem', { name: 'Describe…' }));
    await page.getByRole('menuitem', { name: 'Describe…' }).tap();
    const describe = page.getByRole('dialog', { name: 'Describe Training' });
    await describe.getByRole('textbox', { name: 'What belongs here?' }).fill('Cursos y asistencia.');
    await touchable(describe.getByRole('button', { name: 'Save' }), describe.getByRole('button', { name: 'Cancel' }));
    await windowFits(page);
    await describe.getByRole('button', { name: 'Save' }).tap();
    await expect(describe).toBeHidden();
    await expect(edit.getByText('Cursos y asistencia.')).toBeVisible();
    expect((await domainsOf(page.request, id)).domains).toEqual([expect.objectContaining({ name: 'Training', description: 'Cursos y asistencia.' })]);
    await touchable(edit.getByRole('button', { name: 'Close' }).last());
    await edit.getByRole('button', { name: 'Close' }).last().tap();
    await expect(edit).toBeHidden();
    await noSideways(page);

    await empty.tap();
    const form = page.getByRole('dialog', { name: 'New concept' });
    await expect(form.getByRole('combobox', { name: 'Domain' })).toHaveValue('Training');
    await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Course');
    const save = form.getByRole('button', { name: 'Save concept' });
    await touchable(save);
    await noSideways(page);
    await save.tap();
    await expect(page.getByText('Course is saved')).toBeVisible();
    expect(await domainCounts(page.request, id)).toEqual({ Training: 1 });
    await noSideways(page);
  });

  test('Phone: from a file, and the Domain field', async ({ page }) => {
    const name = 'Ventas en el teléfono';
    const dialog = await openFromFile(page);
    await noSideways(page);
    // The whole drop area is the button: there is no dropping on a phone
    await expect(dialog.getByRole('button', { name: /Choose your workbook/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Choose a file' })).toHaveCount(0);
    const workbook = await changedWorkbook(await downloadTemplate(page, dialog), 'phone.xlsx');
    const chooser = page.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: /Choose your workbook/ }).tap();
    await (await chooser).setFiles(workbook);
    await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('Phone');
    await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
    await dialog.getByRole('button', { name: /^Create and check/ }).tap();
    await page.waitForURL(/\/ontologies\/[0-9a-f-]{36}/);
    const id = idOf(page);
    const preview = importDialog(page, name);
    await expectPreview(preview, TEMPLATE_TOTALS, TEMPLATE_PREVIEW);
    await noSideways(page);
    await importEverything(page, preview);
    await noSideways(page);

    // On a phone the graph tools are behind a menu
    await page.getByRole('button', { name: 'More graph tools' }).tap();
    await page.getByRole('menuitem', { name: 'New concept' }).tap();
    const form = page.getByRole('dialog', { name: 'New concept' });
    await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Course');
    const domain = form.getByRole('combobox', { name: 'Domain' });
    await domain.tap();
    const options = page.getByRole('option');
    await expect(options.filter({ hasText: 'Training' })).toContainText(DESCRIPTION);
    await expect(options.filter({ hasText: 'Unassigned' })).toBeVisible();
    await expect(options.filter({ hasText: 'New domain' })).toBeVisible();
    for (const option of await options.all()) expect((await option.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await noSideways(page);
    await domain.fill('Environment');
    await expect(options).toHaveCount(1);
    await options.filter({ hasText: 'Add “Environment” as a new domain' }).tap();
    await expect(domain).toHaveValue('Environment');
    await form.getByRole('button', { name: 'Save concept' }).tap();
    await expect(page.getByText('Course is saved')).toBeVisible();
    expect((await domainCounts(page.request, id)).Environment).toBe(1);
    await noSideways(page);
  });
});

// ─── A complete package (#1514) ──────────────────────────────────────────────

/** A package of an ontology with one concept and no semantic model, as the export makes it. */
async function packageOf(request: APIRequestContext, name: string): Promise<string> {
  const ontology = await emptyOntology(request, name);
  await addConcept(request, ontology, 'Proveedor', 'Compras');
  const { jobId } = await send(request, 'post', `/ontologies/${ontology}/package/export`, {});
  const job = `/ontologies/${ontology}/package/jobs/${jobId}`;
  await expect.poll(async () => (await read(request, job)).progress.status).toBe('completed');
  const file = await request.get(`/api${job}/file`, { headers: bearer() });
  expect(file.status()).toBe(200);
  const path = test.info().outputPath('package.knecta.zip');
  await writeFile(path, await file.body());
  return path;
}

test('Package: upload, check, reload, import and open', async ({ page }) => {
  const path = await packageOf(page.request, 'Paquete de origen');
  const dialog = await openFromFile(page);
  await dialog.getByRole('button', { name: 'Knecta package' }).click();
  await dialog.getByLabel('Knecta package file').setInputFiles(path);
  await dialog.getByRole('button', { name: /^Upload and read/ }).click();
  await page.waitForURL(/\/ontologies\/import\/[0-9a-f-]{36}/);

  const name = page.getByRole('textbox', { name: 'Ontology name' });
  await name.fill('Paquete importado');
  await page.getByRole('button', { name: 'Check the package' }).click();
  await expect(page.getByRole('button', { name: 'Import package' })).toBeEnabled();

  await page.reload();
  await expect(name).toHaveValue('Paquete importado');
  await page.getByRole('button', { name: 'Import package' }).click();
  await expect(page.getByRole('heading', { name: 'Paquete importado is ready' })).toBeVisible({ timeout: 60_000 });
  await page.setViewportSize({ width: 390, height: 844 });
  await noSideways(page);
  await touchable(page.getByRole('link', { name: 'Open Paquete importado' }), page.getByRole('button', { name: 'Ask a question' }));

  await page.getByRole('link', { name: 'Open Paquete importado' }).click();
  await page.waitForURL(/\/ontologies\/[0-9a-f-]{36}/);
  expect(await conceptNames(page.request, idOf(page))).toEqual(['Proveedor']);
});
