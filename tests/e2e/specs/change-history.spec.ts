/**
 * Change history in the browser (#1178, epic #1146): edit a metric, see the
 * version and what changed, restore it, rebuild the ontology it put out of
 * date; undo an import; and what a person without write access sees.
 *
 * Run by `scripts/e2e/long-running.mjs --suite change-history`: the real API,
 * warehouse, Neo4j and web app, with the built-in sample suite. No model is
 * called but the stand-in embeddings of the ontology build.
 */
import { expect, test, type Page } from '@playwright/test';

const env = (name: string) => process.env[name] ?? '';
const BASE_URL = env('BASE_URL');
const MODEL = env('E2E_SEMANTIC_MODEL_ID');
const ONTOLOGY = env('E2E_ONTOLOGY_ID');
const METRIC = 'gross_margin';
const NEW_DESCRIPTION = 'Margen bruto según Lucía Ortega: ingresos netos menos el costo de los productos.';
/** A reader of everything, writer of nothing (the seeded Viewer role). */
const VIEWER_EMAIL = 'joaquin.ramirez@example.com';

// Each test starts where the one before it ended
test.describe.configure({ mode: 'serial' });

let token = '';

/** The test sign-in of a non-production API; the built web app has no page for it. */
async function signIn(page: Page, email = env('E2E_ADMIN_EMAIL'), role = 'admin'): Promise<void> {
  const response = await page.request.post('/api/auth/test/login', { data: { email, role }, maxRedirects: 0 });
  const callback = response.headers().location;
  // After the callback the app refreshes the session once, which rotates the refresh cookie. A navigation that
  // cuts that request off leaves the spent token in the browser, and the API then signs the user out (#1119).
  const refreshed = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/auth/refresh');
  await page.goto(callback);
  await page.waitForURL((url) => !url.pathname.startsWith('/auth'));
  await (await refreshed).finished();
  token = new URLSearchParams(new URL(callback, BASE_URL).hash.slice(1)).get('token') ?? '';
  expect(token).not.toBe('');
}

const headers = () => ({ authorization: `Bearer ${token}` });

async function read<T = any>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(`/api${path}`, { headers: headers() });
  expect(response.status(), path).toBe(200);
  return (await response.json()).data as T;
}

/** The latest page of history, newest first. */
const history = (page: Page) => read(page, `/semantic-models/${MODEL}/history`);

async function metric(page: Page): Promise<any> {
  const { items } = await read(page, `/semantic-models/${MODEL}/elements?kind=metric&pageSize=100`);
  return items.find((m: any) => m.key === METRIC);
}

/** The document and the rows of its elements: what "the model is as it was" means. */
async function snapshot(page: Page) {
  const { model } = await read(page, `/semantic-models/${MODEL}`);
  const rows: any[] = [];
  for (let n = 1; ; n += 1) {
    const { items, totalPages } = await read(page, `/semantic-models/${MODEL}/elements?pageSize=100&page=${n}`);
    rows.push(...items);
    if (n >= totalPages) break;
  }
  const elements = rows
    .map(({ kind, key, origin, reviewStatus, checkStatus, reasonCode, inModel, editedByUser, evidence, summary }) => ({
      kind, key, origin, reviewStatus, checkStatus, reasonCode, inModel, editedByUser, evidence, summary,
    }))
    .sort((a, b) => `${a.kind}:${a.key}`.localeCompare(`${b.kind}:${b.key}`));
  const { context } = await read(page, `/semantic-models/${MODEL}/context`);
  const domains = await read(page, `/semantic-models/${MODEL}/domains`);
  delete (domains as { modelVersion?: number }).modelVersion;
  return { model, elements, context, domains };
}

const ontologyState = (page: Page) => read(page, `/ontologies/${ONTOLOGY}`);

/** Whether home says the ontology is out of date (the hash of the model against that of the graph). */
async function outOfDate(page: Page): Promise<boolean> {
  const { attention } = await read(page, '/home/summary');
  return (attention ?? []).some((a: any) => a.kind === 'ontology_out_of_date');
}

/** The graph is built from the model as it is at `version`. */
async function waitUntilBuilt(page: Page, version: number): Promise<void> {
  await expect
    .poll(async () => {
      const o = await ontologyState(page);
      return `${o.status} ${o.build?.status} ${o.sourceModelVersion}`;
    }, { timeout: 90_000 })
    .toBe(`ready completed ${version}`);
}

async function rebuildFromOntologyPage(page: Page): Promise<void> {
  await page.goto(`/ontologies/${ONTOLOGY}`);
  await page.getByRole('button', { name: 'Rebuild', exact: true }).click();
  await page.getByRole('dialog', { name: 'Rebuild ontology graph?' }).getByRole('button', { name: 'Rebuild' }).click();
}

const historyRows = (page: Page) => page.getByRole('region', { name: 'History' }).getByRole('table', { name: 'Versions' }).locator('tbody tr');
const restoredNotice = (page: Page) => page.getByRole('region', { name: 'Restored' });

async function openMetric(page: Page): Promise<void> {
  await page.goto(`/semantic-models/${MODEL}/metrics`);
  await page.getByRole('table', { name: 'Metrics' }).or(page.getByRole('list', { name: 'Metrics' })).getByText(METRIC, { exact: true }).click();
}

let original: Awaited<ReturnType<typeof snapshot>>;
/** The version of the edit, and the newest after it: saving also checks the formula, which is a version of its own. */
let editedIn = 0;
let editedAt = 0;

test.describe('change history of a semantic model', () => {
  test('edit a metric: the History tab lists the version, its page shows before and after', async ({ page }) => {
    await signIn(page);
    original = await snapshot(page);
    const before = await metric(page);
    const first = (await history(page)).currentVersion;

    await test.step('edit the metric', async () => {
      await openMetric(page);
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: `Edit ${METRIC}` });
      await dialog.getByRole('textbox', { name: 'Description' }).fill(NEW_DESCRIPTION);
      await dialog.getByRole('combobox', { name: 'Formula' }).or(dialog.getByRole('textbox', { name: 'Formula' })).fill(`ROUND(${before.summary.expression}, 2)`);
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      // Closed once the check that follows the save has ended
      await expect(dialog).toBeHidden();
      await expect.poll(async () => (await metric(page)).summary.description).toBe(NEW_DESCRIPTION);
    });
    const recorded = await history(page);
    editedAt = recorded.currentVersion;
    editedIn = recorded.items.find((v: any) => v.action === 'element_edited')?.version ?? 0;
    expect(editedIn).toBe(first + 1);

    await test.step('the History tab', async () => {
      await page.goto(`/semantic-models/${MODEL}/history`);
      await expect(historyRows(page).filter({ hasText: METRIC }).first()).toBeVisible();
      await expect(page.getByRole('link', { name: `View version ${editedIn}` })).toBeVisible();
    });

    await test.step('the version page', async () => {
      await page.getByRole('link', { name: `View version ${editedIn}` }).click();
      await expect(page.getByRole('heading', { name: `Version ${editedIn}` })).toBeVisible();
      const main = page.getByRole('main');
      await expect(main.getByRole('figure').first()).toBeVisible();
      // What it was and what it is: the old description and the new one
      await expect(main).toContainText(before.summary.description);
      await expect(main).toContainText(NEW_DESCRIPTION);
      await expect(main).toContainText('ROUND(');
    });
  });

  test('restore the metric: the notice, the ontology out of date, rebuild', async ({ page }) => {
    await signIn(page);
    const before = original.elements.find((e) => e.kind === 'metric' && e.key === METRIC)!;

    await test.step('the ontology is built from the edited model', async () => {
      expect(await outOfDate(page)).toBe(true);
      await rebuildFromOntologyPage(page);
      await waitUntilBuilt(page, editedAt);
      expect(await outOfDate(page)).toBe(false);
    });

    await test.step('restore through the preview', async () => {
      await page.goto(`/semantic-models/${MODEL}/history/${editedIn}`);
      await page.getByRole('button', { name: /^Restore this metric/ }).click();
      const before = page.getByRole('menuitem', { name: `As in version ${editedIn - 1}, before this change` });
      // A menu only when the metric as that version left it is another choice too
      if (await before.isVisible()) await before.click();
      const dialog = page.getByRole('dialog', { name: new RegExp(`Restore metric ${METRIC}`) });
      await expect(dialog.getByRole('heading', { name: 'What will change' })).toBeVisible();
      await dialog.getByRole('textbox', { name: /Reason/ }).fill('Vuelve a la fórmula acordada con Joaquín');
      await dialog.getByRole('button', { name: `Restore as version ${editedAt + 1}` }).click();
      await expect(restoredNotice(page)).toContainText(`restored as version ${editedAt + 1}`);
      await expect(restoredNotice(page)).toContainText('is out of date');
    });

    const restored = await metric(page);
    expect(restored.summary).toEqual(before.summary);
    expect(restored.reviewStatus).toBe(before.reviewStatus);
    expect(await outOfDate(page)).toBe(true);

    await test.step('rebuild from the notice', async () => {
      await restoredNotice(page).getByRole('button', { name: 'Rebuild ontology' }).click();
      await page.getByRole('dialog', { name: 'Rebuild ontology graph?' }).getByRole('button', { name: 'Rebuild' }).click();
      await expect(restoredNotice(page)).toContainText('is being rebuilt');
      await waitUntilBuilt(page, editedAt + 1);
      expect(await outOfDate(page)).toBe(false);
    });

    await test.step('the History tab names the restore', async () => {
      await page.goto(`/semantic-models/${MODEL}/history`);
      await expect(historyRows(page).first()).toContainText(/restored/i);
      await expect(historyRows(page).first()).toContainText('Vuelve a la fórmula');
    });
  });

  test('import a document in replace mode, then restore the whole model to the version before', async ({ page }) => {
    await signIn(page);
    const was = await snapshot(page);
    const beforeImport = (await history(page)).currentVersion;

    await test.step('import a smaller document', async () => {
      const document = structuredClone(was.model) as any;
      const osi = document.semantic_model[0];
      osi.description = 'Modelo importado por Ana Morales';
      osi.metrics = osi.metrics.filter((m: any) => m.name !== METRIC);
      osi.metrics[0].description = 'Descripción del archivo importado';
      await page.goto(`/semantic-models/${MODEL}`);
      await page.getByRole('button', { name: 'Import', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Import an Ossie document' });
      await dialog.getByRole('button', { name: 'Paste text' }).click();
      await dialog.getByRole('textbox', { name: 'Ossie document text' }).fill(JSON.stringify(document));
      await dialog.getByRole('radio', { name: 'JSON' }).check();
      await dialog.getByRole('radio', { name: /^Replace/ }).check();
      await dialog.getByRole('button', { name: 'Dry run' }).click();
      await expect(dialog.getByText('Dry run · nothing is saved yet')).toBeVisible();
      await dialog.getByRole('button', { name: 'Apply import' }).click();
      await expect(dialog).toBeHidden();
    });
    expect((await metric(page))?.inModel ?? false).toBe(false);
    const imported = (await history(page)).currentVersion;
    expect(imported).toBe(beforeImport + 1);

    await test.step('restore the whole model to the version before', async () => {
      await page.goto(`/semantic-models/${MODEL}/history`);
      await page.getByRole('button', { name: `Restore version ${beforeImport}`, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: `Restore the whole model to version ${beforeImport}` });
      await expect(dialog.getByRole('table', { name: 'What the model gains and loses' })).toBeVisible();
      await dialog.getByRole('button', { name: `Restore as version ${imported + 1}` }).click();
      await expect(restoredNotice(page)).toContainText(`The whole model is restored as version ${imported + 1}`);
      // The history says both in words: no file name for a pasted document, and the model's own properties are no element
      await expect(historyRows(page).first()).toContainText(/and the model properties from v/);
      await expect(historyRows(page).nth(1)).toContainText('Imported a document:');
    });

    expect(await snapshot(page)).toEqual(was);
  });

  test('a person who cannot write reads the history and is offered no restore', async ({ page }) => {
    await signIn(page, VIEWER_EMAIL, 'viewer');
    const restoreButtons = () => page.getByRole('button', { name: /restore/i });

    await test.step('the History tab', async () => {
      await page.goto(`/semantic-models/${MODEL}/history`);
      await expect(historyRows(page).first()).toBeVisible();
      await expect(page.getByRole('link', { name: `View version ${editedIn}` })).toBeVisible();
      await expect(restoreButtons()).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0);
    });

    await test.step('a version and the history of an element', async () => {
      await page.getByRole('link', { name: `View version ${editedIn}` }).click();
      await expect(page.getByRole('main').getByRole('figure').first()).toBeVisible();
      await expect(restoreButtons()).toHaveCount(0);
      await page.getByRole('link', { name: /History of this metric/i }).click();
      await expect(page).toHaveURL(/\/history\/elements\//);
      await expect(page.getByRole('main')).toContainText(METRIC);
      await expect(page.getByRole('main')).toContainText(`Version ${editedIn}`);
      await expect(restoreButtons()).toHaveCount(0);
    });

    await test.step('and the API refuses one', async () => {
      const response = await page.request.post(`/api/semantic-models/${MODEL}/history/1/restore`, { headers: headers(), data: { dryRun: true } });
      expect(response.status()).toBe(403);
    });
  });
});

// The business ontology flow (delete a concept, restore it) goes here, as its own
// `test.describe`, when its screens are in the branch (#1176).
