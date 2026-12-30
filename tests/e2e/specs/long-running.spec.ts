/**
 * Long-running work (#832, epic #812): for each of five processes, the network
 * is away for 20 seconds in the middle, and the page is reloaded in the middle.
 *
 * Run by `scripts/e2e/long-running.mjs`, which builds the stack, installs the
 * sample suite and passes the E2E_* variables. "The middle" is exact: a
 * stand-in (model, bucket or warehouse) is told to hold at a gate, so a test
 * never sleeps to get there and the job cannot end before the test lets it.
 */
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';

const env = (name: string) => process.env[name] ?? '';
const CONTROL = env('E2E_CONTROL_URL');
const BASE_URL = env('BASE_URL');
const ONTOLOGY = () => ({ id: env('E2E_ONTOLOGY_ID'), name: env('E2E_ONTOLOGY_NAME') });
const OUTAGE_MS = 20_000;
/** The notice needs three failed polls, 3 + 6 + 12 seconds apart at the longest. */
const NOTICE_MS = 45_000;
/**
 * What a person reads as an error: the alert role and MUI's error colour on
 * messages, fields and status marks. Red buttons (Delete, Stop) are not one.
 */
const ERRORS = [
  '[role="alert"]',
  '[aria-invalid="true"]',
  '.Mui-error',
  '.MuiAlert-standardError',
  '.MuiAlert-outlinedError',
  '.MuiAlert-filledError',
  '.MuiChip-colorError',
  '.MuiLinearProgress-colorError',
  '.MuiCircularProgress-colorError',
  '.MuiBadge-colorError:not(.MuiBadge-invisible)',
].join(', ');

interface Process {
  name: string;
  /** Where the stand-ins stop the job. */
  gate: string;
  /** Start from the web page, and end on the screen that shows the progress. */
  start: (page: Page) => Promise<void>;
  progress: (page: Page) => Locator;
  /** What shows of the progress after a reload, when not all of it does. */
  reloaded?: (page: Page) => Locator;
  finished: (page: Page) => Promise<void>;
}

async function control(path: string): Promise<{ held?: Record<string, number> }> {
  return (await fetch(`${CONTROL}${path}`, { method: 'POST' })).json() as Promise<{ held?: Record<string, number> }>;
}
const hold = (gate: string) => control(`/hold?gate=${gate}`);
const release = (gate: string) => control(`/release?gate=${gate}`);

async function waitUntilHeld(gate: string): Promise<void> {
  await expect
    .poll(async () => (await control('/state')).held?.[gate] ?? 0, { message: `the job reaches ${gate}`, timeout: 60_000 })
    .toBeGreaterThan(0);
}

/** The test sign-in of a non-production API; the built web app has no page for it. */
async function signIn(page: Page): Promise<string> {
  const response = await page.request.post('/api/auth/test/login', {
    data: { email: env('E2E_ADMIN_EMAIL'), role: 'admin' },
    maxRedirects: 0,
  });
  const callback = response.headers().location;
  // After the callback the app refreshes the session once, which rotates the refresh cookie. A navigation that
  // cuts that request off leaves the spent token in the browser, and the API then signs the user out (#1119).
  const refreshed = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/auth/refresh',
  );
  await page.goto(callback);
  await page.waitForURL((url) => !url.pathname.startsWith('/auth'));
  await (await refreshed).finished();
  // The token is in the fragment of the callback address (sign-in-redirect.ts)
  const token = new URLSearchParams(new URL(callback, BASE_URL).hash.slice(1)).get('token');
  if (!token) throw new Error('the test sign-in did not return a token in the fragment of its callback address');
  return token;
}

/** Records every error element from now on, so one that only flashes counts too. */
async function watchForErrors(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate((selector) => {
    const seen = new Set<string>();
    const scan = () => document.querySelectorAll(selector).forEach((el) => seen.add(`${el.className}: ${el.textContent?.slice(0, 200)}`));
    new MutationObserver(scan).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    scan();
    (window as unknown as { e2eErrors: () => string[] }).e2eErrors = () => [...seen];
  }, ERRORS);
  // Fails, too, when the page was reloaded: the recorder is gone with it
  return () => page.evaluate(() => (window as unknown as { e2eErrors: () => string[] }).e2eErrors());
}

const notice = (page: Page) => page.getByRole('status').filter({ hasText: 'Connection lost' });

/**
 * The network goes away for at least 20 seconds, and the job ends meanwhile.
 * The browser's offline mode refuses new requests only, so the proxy also drops
 * the open ones (the live streams), as a lost network does.
 */
async function outage(page: Page, context: BrowserContext, gate: string): Promise<void> {
  const cutAt = Date.now();
  await context.setOffline(true);
  await fetch(`${BASE_URL}/__e2e/cut`, { method: 'POST' });

  await expect(notice(page)).toBeVisible({ timeout: NOTICE_MS });
  await expect(notice(page)).toHaveClass(/Warning/);
  await expect(notice(page)).toBeInViewport({ ratio: 1 });
  test.info().annotations.push({ type: 'notice-after-seconds', description: ((Date.now() - cutAt) / 1000).toFixed(1) });
  console.log(`      amber notice ${((Date.now() - cutAt) / 1000).toFixed(1)} s after the cut`);

  await page.waitForTimeout(Math.max(0, cutAt + OUTAGE_MS - Date.now()));
  await release(gate);
  await page.waitForTimeout(3_000);
  await context.setOffline(false);
}

/** Choose the sample ontology on home, whatever else was created before. */
async function askSample(page: Page, question: string): Promise<void> {
  await page.goto('/');
  // With one ontology there is nothing to choose: a label stands where the menu would be (a filtered run).
  const menu = page.getByTestId('ask-scope');
  await expect(menu.or(page.getByTestId('ask-scope-label'))).toBeVisible();
  if (await menu.isVisible()) {
    await menu.click();
    await page.getByRole('menuitem', { name: ONTOLOGY().name }).or(page.getByRole('menuitemradio', { name: ONTOLOGY().name })).click();
  }
  // The answer mode is in the plus menu; a tag in the box says that Deep research is on
  await page.getByTestId('ask-options').click();
  await page.getByRole('menuitemradio', { name: /^Deep research/ }).click();
  await expect(page.getByTestId('ask-mode-tag')).toBeVisible();
  await page.getByRole('textbox', { name: 'Your question' }).fill(question);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
}

const unique = (name: string) => `${name} ${Date.now().toString(36)}`;

const CSV = ['cliente,ciudad,monto', 'María Fernández,Bogotá,120', 'Joaquín Ramírez,Quito,85', 'Lucía Ortega,Lima,200'].join('\n');
const csvFile = () => ({ name: `ventas_${Date.now().toString(36)}.csv`, mimeType: 'text/csv', buffer: Buffer.from(CSV) });

async function startImport(page: Page): Promise<void> {
  await page.goto('/data-imports/new');
  await page.locator('input[type=file]').setInputFiles(csvFile());
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Start Import' }).click();
}

const importCard = (page: Page) => page.getByRole('region', { name: 'Data import' });
async function importFinished(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'The import is complete' })).toBeVisible();
}

const generation: Process = {
  name: 'semantic model generation',
  gate: 'llm:describe_dataset',
  start: async (page) => {
    await page.goto('/semantic-models/new');
    await page.getByRole('textbox', { name: 'Model name' }).fill(unique('Ventas y operaciones'));
    await page.getByRole('button', { name: 'Next: context' }).click();
    await page.getByRole('button', { name: 'Skip for now' }).click();
    await page.getByRole('checkbox', { name: /^Benchmark: Knecta fixture/ }).check();
    await page.getByRole('button', { name: 'Next: tables' }).click();
    // Browsing the sample's source: its saved database, the fixture's schema, and that schema's tables
    await page.getByRole('list', { name: 'databases' }).getByRole('button', { name: / saved$/ }).click();
    await page.getByRole('list', { name: 'schemas' }).getByRole('button', { name: new RegExp(`^${env('E2E_SCHEMA')} `) }).click();
    await page.getByRole('button', { name: /^Open the [\d,]+ tables$/ }).click();
    for (const table of ['customers', 'orders']) await page.getByRole('checkbox', { name: new RegExp(`^Select ${table},`) }).check();
    await page.getByRole('button', { name: 'Next: generate' }).click();
    await page.getByRole('button', { name: 'Generate', exact: true }).click();
  },
  progress: (page) => page.getByRole('region', { name: 'Generation run' }),
  finished: async (page) => {
    // The wizard opens the model it made
    await expect(page).toHaveURL(/\/semantic-models\/[0-9a-f-]{36}\/run-report/);
    await expect(page.getByRole('tabpanel', { name: 'Run report' }).getByText('Completed', { exact: true })).toBeVisible();
  },
};

const dataImport: Process = {
  name: 'data import',
  gate: 's3put',
  start: startImport,
  progress: importCard,
  finished: importFinished,
};

const ontologyBuild: Process = {
  name: 'ontology build',
  gate: 'embed',
  start: async (page) => {
    const name = unique('Ontología de ventas');
    await page.goto('/ontologies');
    await page.getByRole('button', { name: 'New ontology' }).click();
    const dialog = page.getByRole('dialog', { name: 'New ontology' });
    await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
    await dialog.getByRole('combobox').click();
    await page.getByRole('option', { name: env('E2E_SEMANTIC_MODEL_NAME') }).click();
    await dialog.getByRole('button', { name: 'Create' }).click();
    await page.getByRole('button', { name: `View ${name}` }).click();
  },
  progress: (page) => page.getByRole('region', { name: 'Ontology build' }),
  finished: async (page) => {
    // Concepts with data in the header, and the graph's nodes in the Physical view (#1508)
    await expect(page.getByTestId('ontology-counts')).toContainText(/[1-9]\d* concepts? · [1-9]\d* with data/);
    await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Physical' }).click();
    await expect(page.getByTestId('graph-counts')).toContainText(/Nodes: [1-9]/);
    await expect(page.getByRole('progressbar', { name: /Progress of the build/ })).toHaveCount(0);
  },
};

const doctor: Process = {
  name: 'Ontology Doctor check-up',
  gate: 'warehouse',
  start: async (page) => {
    await page.goto(`/ontologies/${ONTOLOGY().id}?section=doctor`);
    await page.getByRole('button', { name: 'Run check-up' }).first().click();
  },
  progress: (page) => page.getByRole('region', { name: 'Check-up in progress' }),
  finished: async (page) => {
    await expect(page.getByRole('region', { name: 'Check-up in progress' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Verdict' })).toBeVisible();
  },
};

const research: Process = {
  name: 'Deep research answer',
  gate: 'llm:report',
  start: (page) => askSample(page, '¿Cuántos clientes hay y cuántos productos por categoría?'),
  progress: (page) => page.getByRole('region', { name: 'Findings' }),
  // While it runs, only the activity of an answer is stored (#817): the brief
  // and the findings are not there after a reload, the run panel's line is
  reloaded: (page) => page.getByRole('button', { name: 'Answer now' }),
  finished: async (page) => {
    await expect(page.getByRole('region', { name: 'What we found' })).toBeVisible();
    await expect(page.getByText('2 of 2 findings confirmed')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Answer now' })).toHaveCount(0);
  },
};

let token = '';
test.beforeEach(async ({ page }) => {
  token = await signIn(page);
});

test.afterEach(async () => {
  for (const gate of [generation, dataImport, ontologyBuild, doctor, research].map((p) => p.gate)) await release(gate);
});

for (const process_ of [generation, dataImport, ontologyBuild, doctor, research]) {
  test.describe(process_.name, () => {
    test('the network drops for 20 s: amber notice, no error, the result without a reload', async ({ page, context }) => {
      await hold(process_.gate);
      await process_.start(page);
      await waitUntilHeld(process_.gate);
      await expect(process_.progress(page)).toBeVisible();
      await expect(notice(page)).toHaveCount(0);
      const errors = await watchForErrors(page);

      await outage(page, context, process_.gate);

      await process_.finished(page);
      await expect(notice(page)).toHaveCount(0);
      expect(await errors()).toEqual([]);
    });

    test('a reload in the middle: the progress comes back and reaches the end', async ({ page }) => {
      await hold(process_.gate);
      await process_.start(page);
      await waitUntilHeld(process_.gate);
      await expect(process_.progress(page)).toBeVisible();

      await page.reload();

      await expect((process_.reloaded ?? process_.progress)(page)).toBeVisible({ timeout: 10_000 });
      const errors = await watchForErrors(page);
      await release(process_.gate);

      await process_.finished(page);
      expect(await errors()).toEqual([]);
    });
  });
}

// The import's own page follows its live run after a reload too
test.describe('data import from its page', () => {
  test('a reload in the middle: the progress comes back and reaches the end', async ({ page }) => {
    const headers = { authorization: `Bearer ${token}` };
    const upload = await page.request.post('/api/data-imports/upload', { headers, multipart: { file: csvFile() } });
    expect(upload.status()).toBe(201);
    const { data } = await upload.json();

    await hold(dataImport.gate);
    await page.goto(`/data-imports/${data.id}`);
    await page.getByRole('button', { name: 'Run Import' }).first().click();
    await waitUntilHeld(dataImport.gate);
    await expect(importCard(page)).toBeVisible();

    await page.reload();

    await expect(importCard(page)).toBeVisible({ timeout: 10_000 });
    const errors = await watchForErrors(page);
    await release(dataImport.gate);
    await importFinished(page);
    expect(await errors()).toEqual([]);
  });
});
