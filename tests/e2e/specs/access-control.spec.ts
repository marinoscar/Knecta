/**
 * Access control, end to end (#1386, epic #1372): the administrator shares a
 * connection with a group, a builder of the group makes a semantic model and an
 * ontology on it and shares the ontology, a Viewer asks, the access is removed,
 * and the administrator reads the state in Access review.
 *
 * Run by `scripts/e2e/long-running.mjs --suite access-control`: the real API,
 * agent, PostgreSQL, Neo4j and web app, two connections made by
 * access-control-setup.mjs, and a STAND-IN model (the generation replies of the
 * stand-ins, one statement in access-control-questions.mjs). Each person has a
 * browser context of their own, so a page stays open while another person acts.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';

const env = (name: string) => process.env[name] ?? '';
const BASE_URL = env('BASE_URL');
const QUESTION = (JSON.parse(env('E2E_QUESTIONS') || '{}') as Record<string, string>).first;
const CONNECTIONS = JSON.parse(env('E2E_AC_CONNECTIONS') || '{}') as { shared: string; private: string };

const ADMIN = { email: env('E2E_ADMIN_EMAIL'), role: 'admin', displayName: 'Ana Morales' };
const BUILDER = { email: 'mateo.herrera@example.com', role: 'contributor', displayName: 'Mateo Herrera' };
const VIEWER = { email: 'lucia.ortega@example.com', role: 'viewer', displayName: 'Lucía Ortega' };

const GROUP = 'Compras';
const MODEL = 'Proveedores y contratos';
const ONTOLOGY = 'Compras y proveedores';
// The model of the provider that long-running.mjs stores, under its generated name
const DEFAULT_MODEL = 'OpenAI gpt-4o';
const NOTHING = 'Nothing has been shared with you yet';
const REFUSED = /You no longer have access to this ontology\./;

interface Person {
  page: Page;
  /** A GET of the API as this person: its status and data. */
  read: (path: string) => Promise<{ status: number; data: any }>;
}

/** A browser of their own for a person, signed in with the test sign-in of a non-production API. */
async function signIn(browser: Browser, person: typeof ADMIN): Promise<Person> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const response = await page.request.post('/api/auth/test/login', { data: person, maxRedirects: 0 });
  const callback = response.headers().location;
  // The refresh after the callback rotates the cookie: a navigation must not cut it off (#1119)
  const refreshed = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/auth/refresh');
  await page.goto(callback);
  await page.waitForURL((url) => !url.pathname.startsWith('/auth'));
  await (await refreshed).finished();
  const token = new URLSearchParams(new URL(callback, BASE_URL).hash.slice(1)).get('token') ?? '';
  expect(token).not.toBe('');
  return {
    page,
    read: async (path) => {
      const found = await page.request.get(`/api${path}`, { headers: { authorization: `Bearer ${token}` } });
      return { status: found.status(), data: (await found.json()).data };
    },
  };
}

/** In the open Share dialog: finds a person or group and gives it the level the dialog starts with, "Can use". */
async function shareWith(page: Page, title: string, search: string, subject: string): Promise<void> {
  const dialog = page.getByRole('dialog', { name: title });
  await dialog.getByRole('combobox', { name: 'Person or group' }).fill(search);
  await page.getByRole('option', { name: new RegExp(subject) }).click();
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog.getByText(`Shared with ${subject}`)).toBeVisible();
  await expect(dialog.getByRole('button', { name: `Remove ${subject}` })).toBeVisible();
}

const answerRow = (page: Page, country: string) => page.getByRole('row').filter({ has: page.getByRole('cell', { name: country, exact: true }) });
/** The rows of the answer: two vendors in Colombia and one in Ecuador. */
async function expectAnswer(page: Page): Promise<void> {
  await expect(answerRow(page, 'CO').getByRole('cell', { name: '2', exact: true })).toBeVisible();
  await expect(answerRow(page, 'EC').getByRole('cell', { name: '1', exact: true })).toBeVisible();
}

const notFound = (page: Page) => page.getByRole('heading', { name: 'Page not found' });

// A step that cannot find its button fails there, not at the end of the test
test.use({ actionTimeout: 20_000 });

test('a shared connection, a shared ontology, and the access taken away again', async ({ browser }) => {
  test.setTimeout(420_000);
  let admin: Person;
  let builder: Person;
  let viewer: Person;
  let modelId = '';
  let ontologyId = '';
  let chat = '';

  await test.step('the builder and the Viewer sign in: nothing is shared with them', async () => {
    admin = await signIn(browser, ADMIN);
    builder = await signIn(browser, BUILDER);
    viewer = await signIn(browser, VIEWER);
    await viewer.page.goto('/');
    await expect(viewer.page.getByText(NOTHING, { exact: true })).toBeVisible();
    await expect(viewer.page.getByRole('textbox', { name: 'Your question' })).toHaveCount(0);
    await builder.page.goto('/connections');
    await expect(builder.page.getByText('No connections found', { exact: true })).toBeVisible();
    for (const id of Object.values(CONNECTIONS)) expect((await builder.read(`/connections/${id}`)).status).toBe(404);
  });

  await test.step('the administrator creates a group with the builder in it', async () => {
    const { page } = admin;
    await page.goto('/admin/settings/groups');
    await page.getByRole('button', { name: 'New group' }).click();
    const dialog = page.getByRole('dialog', { name: 'New group' });
    await dialog.getByRole('textbox', { name: 'Name' }).fill(GROUP);
    await dialog.getByRole('combobox', { name: 'Members' }).fill('Mateo');
    await page.getByRole('option', { name: new RegExp(BUILDER.displayName) }).click();
    await dialog.getByRole('button', { name: 'Create group' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('row').filter({ hasText: GROUP })).toContainText(BUILDER.displayName);
  });

  await test.step('the administrator shares one connection with the group', async () => {
    const { page } = admin;
    await page.goto('/connections');
    await page.getByRole('button', { name: 'Share connection Purchasing data' }).click();
    const title = 'Share connection “Purchasing data”';
    await shareWith(page, title, GROUP, GROUP);
    await page.getByRole('dialog', { name: title }).getByRole('button', { name: 'Done' }).click();
  });

  await test.step('the builder sees that connection and no other', async () => {
    const { page } = builder;
    await page.goto('/connections');
    await expect(page.getByRole('row').filter({ hasText: 'Purchasing data' })).toBeVisible();
    await expect(page.getByText('Payroll data')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Share connection Purchasing data' })).toHaveCount(0);
    expect((await builder.read(`/connections/${CONNECTIONS.private}`)).status).toBe(404);
  });

  await test.step('the builder generates a semantic model on it', async () => {
    const { page } = builder;
    await page.goto('/semantic-models/new');
    await page.getByRole('textbox', { name: 'Model name' }).fill(MODEL);
    await page.getByRole('button', { name: 'Next: context' }).click();
    await page.getByRole('button', { name: 'Skip for now' }).click();
    await expect(page.getByRole('checkbox', { name: /^Purchasing data/ })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /^Payroll data/ })).toHaveCount(0);
    await page.getByRole('checkbox', { name: /^Purchasing data/ }).check();
    await page.getByRole('button', { name: 'Next: tables' }).click();
    await page.getByRole('list', { name: 'databases' }).getByRole('button', { name: / saved$/ }).click();
    await page.getByRole('list', { name: 'schemas' }).getByRole('button', { name: /^public / }).click();
    await page.getByRole('button', { name: /^Open the [\d,]+ tables$/ }).click();
    for (const table of ['vendor_master', 'contract']) await page.getByRole('checkbox', { name: new RegExp(`^Select ${table},`) }).check();
    await page.getByRole('button', { name: 'Next: generate' }).click();
    await page.getByRole('button', { name: 'Generate', exact: true }).click();
    await page.waitForURL(/\/semantic-models\/[0-9a-f-]{36}\/run-report/, { timeout: 180_000 });
    modelId = new URL(page.url()).pathname.split('/')[2];
    await expect(page.getByRole('tabpanel', { name: 'Run report' }).getByText('Completed', { exact: true })).toBeVisible();
  });

  await test.step('and an ontology on the model', async () => {
    const { page } = builder;
    await page.goto('/ontologies');
    // The header and the empty list both offer it
    await page.getByRole('button', { name: 'New ontology' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New ontology' });
    await dialog.getByRole('textbox', { name: 'Name' }).fill(ONTOLOGY);
    await dialog.getByRole('combobox').click();
    await page.getByRole('option', { name: MODEL }).click();
    await dialog.getByRole('button', { name: 'Create' }).click();
    await page.getByRole('button', { name: `View ${ONTOLOGY}` }).click();
    await page.waitForURL(/\/ontologies\/[0-9a-f-]{36}/);
    ontologyId = new URL(page.url()).pathname.split('/')[2];
    // Concepts with data in the header, and the graph's nodes in the Physical view (#1508)
    await expect(page.getByTestId('ontology-counts')).toContainText(/[1-9]\d* concepts? · [1-9]\d* with data/, { timeout: 120_000 });
    await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Physical' }).click();
    await expect(page.getByTestId('graph-counts')).toContainText(/Nodes: [1-9]/);
  });

  await test.step('the builder shares the ontology with the Viewer, "Can use"', async () => {
    const { page } = builder;
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    const title = `Share ontology “${ONTOLOGY}”`;
    await shareWith(page, title, 'Lucía', VIEWER.displayName);
    await expect(page.getByRole('dialog', { name: title }).getByRole('combobox', { name: `Access of ${VIEWER.displayName}` })).toHaveText('Can use');
    await page.getByRole('dialog', { name: title }).getByRole('button', { name: 'Done' }).click();
  });

  await test.step('the Viewer asks a question and is answered', async () => {
    const { page } = viewer;
    await page.goto('/');
    await expect(page.getByTestId('ask-scope').or(page.getByTestId('ask-scope-label'))).toContainText(ONTOLOGY);
    await page.getByRole('textbox', { name: 'Your question' }).fill(QUESTION);
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Helpful', exact: true })).toBeVisible({ timeout: 60_000 });
    await expectAnswer(page);
    chat = new URL(page.url()).pathname;
  });

  await test.step('and sees neither the model nor the connection', async () => {
    // A second tab: the chat stays open in the first
    const page = await viewer.page.context().newPage();
    await page.goto(`/semantic-models/${modelId}`);
    await expect(notFound(page)).toBeVisible();
    await expect(page.getByText(MODEL)).toHaveCount(0);
    // A connection has no page of its own: the link to one opens the list without it
    await page.goto(`/connections?connection=${CONNECTIONS.shared}`);
    await expect(page.getByRole('heading', { name: 'Database Connections' })).toBeVisible();
    await expect(page.getByText('No connections found', { exact: true })).toBeVisible();
    await expect(page.getByText('Purchasing data')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Semantic models', exact: true })).toHaveCount(0);
    expect((await viewer.read(`/semantic-models/${modelId}`)).status).toBe(404);
    for (const id of Object.values(CONNECTIONS)) expect((await viewer.read(`/connections/${id}`)).status).toBe(404);
    await page.close();
  });

  await test.step('the builder removes the access', async () => {
    const { page } = builder;
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: `Share ontology “${ONTOLOGY}”` });
    await dialog.getByRole('button', { name: `Remove ${VIEWER.displayName}` }).click();
    await expect(dialog.getByText(`${VIEWER.displayName} no longer has access`)).toBeVisible();
    await dialog.getByRole('button', { name: 'Done' }).click();
  });

  await test.step('the next question in the open chat is refused, and the old answer stays', async () => {
    const { page } = viewer;
    await expect(page.getByText(REFUSED)).toHaveCount(0);
    await page.getByRole('textbox', { name: 'Your question' }).fill('And how many vendors are there in all?');
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(page.getByText(REFUSED)).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Your question' })).toHaveCount(0);
    await expectAnswer(page);
    // Read again from the server: the same, and nothing was added for the refused question
    await page.reload();
    await expect(page.getByText(REFUSED)).toBeVisible();
    await expectAnswer(page);
    const stored = await viewer.read(`/data-agent/chats/${chat.split('/').pop()}`);
    expect(stored.data.ontologyAccess).toBe('none');
    expect(stored.data.messages).toHaveLength(2);
  });

  await test.step('the ontology is gone from the Viewer’s list', async () => {
    const { page } = viewer;
    await page.goto('/ontologies');
    await expect(page.getByText('No ontologies found', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: `View ${ONTOLOGY}` })).toHaveCount(0);
    expect((await viewer.read(`/ontologies/${ontologyId}`)).status).toBe(404);
    await page.goto('/');
    await expect(page.getByText(NOTHING, { exact: true })).toBeVisible();
  });

  await test.step('the administrator finds the state in Access review', async () => {
    const { page } = admin;
    await page.goto('/admin/settings/access-review');
    const row = (name: string) => page.getByRole('row').filter({ has: page.getByRole('button', { name: `Manage ${name}` }) });
    await expect(row(ONTOLOGY)).toContainText(BUILDER.displayName);
    await expect(row(ONTOLOGY)).toContainText('Private');
    await expect(row(ONTOLOGY)).not.toContainText(VIEWER.displayName);
    await expect(row(MODEL)).toContainText('Private');
    await expect(row('Purchasing data')).toContainText(`${GROUP} · Can use`);
    await expect(row('Payroll data')).toContainText('Private');

    // What can the Viewer reach? Only the default AI model, which is open to everyone
    const who = page.getByRole('combobox', { name: 'Who can reach it' });
    await who.fill('Lucía');
    await page.getByRole('option', { name: new RegExp(VIEWER.displayName) }).click();
    // One row, so the list is the filtered one: the unfiltered list has five
    const rows = page.getByRole('row').filter({ has: page.getByRole('button', { name: /^Manage / }) });
    await expect(rows).toHaveCount(1);
    await expect(row(DEFAULT_MODEL).getByRole('cell', { name: 'AI model', exact: true })).toBeVisible();
    await expect(row(DEFAULT_MODEL)).toContainText('Everyone · Can use');
    for (const name of [ONTOLOGY, MODEL, 'Purchasing data', 'Payroll data']) await expect(row(name)).toHaveCount(0);
    // And the builder: their own two items, the connection of their group and the default AI model
    // The chosen person is cleared first, then another one is searched
    await who.click();
    await page.getByRole('search', { name: 'Filter the access review' }).getByRole('button', { name: 'Clear', exact: true }).click();
    await who.fill('Mateo');
    await page.getByRole('option', { name: new RegExp(BUILDER.displayName) }).click();
    // Four rows and no "Payroll data": neither the Viewer's list nor the unfiltered one
    await expect(rows).toHaveCount(4);
    for (const name of [ONTOLOGY, MODEL, 'Purchasing data', DEFAULT_MODEL]) await expect(row(name)).toBeVisible();
    await expect(row('Payroll data')).toHaveCount(0);
  });
});
