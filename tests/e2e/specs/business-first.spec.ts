/**
 * The business-first journey in the browser (#1237, epic #1226): describe the
 * business before there is data, ask and see what is missing, connect data that
 * people confirm, ask again, answer without the one item left, and read it all
 * in the history.
 *
 * Run by `scripts/e2e/long-running.mjs --suite business-first`: the real API,
 * agent, PostgreSQL, Neo4j and web app over the small purchasing schema of
 * business-first-setup.mjs, with a STAND-IN model that gives each question fixed
 * replies (business-first-questions.mjs). No real model answers: what is checked
 * is what Knecta does with them.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { shareItem } from '../helpers/share.helper';

const env = (name: string) => process.env[name] ?? '';
const BASE_URL = env('BASE_URL');
const QUESTIONS = JSON.parse(env('E2E_QUESTIONS') || '{}') as Record<'english' | 'spanish' | 'partial', string>;
const NAME = 'Supplier management';
const RISK = 'Supplier · Risk level';
/** Describes the business; no administrator. */
const OWNER = { email: 'maria.quispe@example.com', role: 'contributor', displayName: 'María Quispe' };
/** Looks after the data. */
const STEWARD = { email: 'joaquin.ramirez@example.com', role: 'contributor', displayName: 'Joaquín Ramírez' };
const ADMIN = { email: env('E2E_ADMIN_EMAIL'), role: 'admin' };

let token = '';
let ontology = '';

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

const business = () => `/ontologies/${ontology}/business`;
const versions = async (page: Page): Promise<any[]> => (await read(page, `${business()}/history?pageSize=100`)).items;
const concept = (page: Page, name: string) => read(page, `${business()}/concepts/${name}`);
const mapping = async (page: Page, name: string) => (await read(page, `${business()}/concepts/${name}/mapping`)).mapping;
/** Names of the entity concepts, sorted, and the state of their data. */
const concepts = async (page: Page): Promise<Record<string, string>> =>
  Object.fromEntries((await read(page, `${business()}/concepts?type=entity&sort=name&pageSize=100`)).items.map((c: any) => [c.name, c.status]));
/** What the graph draws around Supplier. */
const graph = async (page: Page): Promise<Record<string, string>> => {
  const { concepts: drawn } = await read(page, `${business()}/concepts/Supplier/neighbourhood?depth=1`);
  return Object.fromEntries(drawn.map((c: any) => [c.name, c.status]));
};
const gaps = async (page: Page): Promise<Map<string, any>> =>
  new Map((await read(page, `/ontologies/${ontology}/data-gaps?pageSize=100`)).items.map((g: any) => [g.displayName, g]));
/** The items that a question asked for, and no other, each with its questions. Usage is recorded after the answer is stored. */
const askedFor = (page: Page, items: Record<string, number>) =>
  expect
    .poll(async () => Object.fromEntries([...(await gaps(page))].filter(([, g]) => g.questions > 0).map(([name, g]) => [name, g.questions])), { message: 'questions counted per item', timeout: 30_000 })
    .toEqual(items);

/** A new chat from home; the answer as stored. */
async function ask(page: Page, question: string): Promise<any> {
  await page.goto('/');
  await expect(page.getByTestId('ask-scope').or(page.getByTestId('ask-scope-label'))).toContainText(NAME);
  await page.getByRole('textbox', { name: 'Your question' }).fill(question);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Helpful', exact: true })).toBeVisible({ timeout: 60_000 });
  const chat = await read(page, `/data-agent/chats/${new URL(page.url()).pathname.split('/').pop()}`);
  return chat.messages.at(-1);
}

const missingItems = (page: Page) => page.getByTestId('missing-items');
/** The card names these items and no other, each with a link to it, as something without data; so does the stored answer. */
async function expectMissing(page: Page, answer: any, items: string[]): Promise<void> {
  const rows = missingItems(page).getByRole('listitem');
  await expect(rows.getByRole('link')).toHaveText(items);
  await expect(rows).toHaveText(items.map(() => /No data yet$/));
  expect(answer.metadata.cannotAnswer.concepts.map((c: any) => c.displayName)).toEqual(items);
}
const gapsTable = (page: Page) => page.getByRole('table', { name: 'Data gaps' });

async function openGaps(page: Page): Promise<void> {
  await page.goto(`/ontologies/${ontology}`);
  await page.getByRole('tab', { name: 'Data gaps' }).click();
  await expect(gapsTable(page)).toBeVisible();
}
/** The same in the table: every other row says "Not asked yet". */
async function expectAskedInTable(page: Page, items: Record<string, number>): Promise<void> {
  const asked = gapsTable(page).locator('tbody tr').filter({ hasNotText: 'Not asked yet' });
  await expect(asked).toHaveCount(Object.keys(items).length);
  const rows = await asked.evaluateAll((all) => all.map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent?.trim())));
  expect(Object.fromEntries(rows.map((cells) => [cells[0], Number(cells[3])]))).toEqual(items);
}

/** Tab until the control has the focus, as a person without a mouse does. */
async function tabTo(page: Page, control: Locator, key = 'Tab'): Promise<void> {
  await expect(control).toBeVisible();
  for (let i = 0; i < 60; i += 1) {
    if (await control.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  await expect(control, `reached with ${key}`).toBeFocused();
}

// A step that cannot find its button fails there, not at the end of the test
test.use({ actionTimeout: 20_000 });

test('from a described business to answers with data', async ({ page }) => {
  test.setTimeout(420_000);

  await test.step('a person without data creates an ontology from the business', async () => {
    await signIn(page, OWNER);
    await page.goto('/ontologies');
    await page.getByRole('button', { name: /Create ontology|New ontology/i }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('radio', { name: /From the business/ }).check();
    await dialog.getByRole('textbox', { name: 'Name' }).fill(NAME);
    await dialog.getByRole('button', { name: 'Create', exact: false }).click();
    await page.waitForURL(/\/ontologies\/[0-9a-f-]{36}/);
    ontology = new URL(page.url()).pathname.split('/')[2];
    const stored = await read(page, `/ontologies/${ontology}`);
    expect(stored).toMatchObject({ status: 'ready', semanticModelId: null });
  });

  await test.step('describes two concepts with the form', async () => {
    const form = page.getByRole('dialog');
    const attributes = async (rows: Array<{ name: string; kind?: string; identifier?: boolean }>) => {
      for (const { name, kind, identifier } of rows) {
        const boxes = form.getByRole('textbox', { name: 'Attribute name' });
        // The form may start with an empty row
        if ((await boxes.count()) === 0 || (await boxes.last().inputValue()) !== '') await form.getByRole('button', { name: 'Add attribute' }).click();
        await boxes.last().fill(name);
        if (kind) {
          await form.getByRole('combobox', { name: `Kind of value of ${name}` }).click();
          await page.getByRole('option', { name: kind, exact: true }).click();
        }
        if (identifier) await form.getByRole('checkbox', { name: `${name} is an identifier` }).check();
      }
    };
    await page.getByRole('button', { name: /New concept|Add (your |the )?first concept/ }).first().click();
    await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Contract');
    await form.getByRole('textbox', { name: 'What does it mean?' }).fill('An agreement with a supplier to buy goods or services at agreed terms.');
    await attributes([{ name: 'Contract number', identifier: true }, { name: 'Start date', kind: 'Date' }, { name: 'Agreed value', kind: 'Decimal' }]);
    await form.getByRole('button', { name: 'Save and add another' }).click();
    await expect(form.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('');

    await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Supplier');
    await form.getByRole('textbox', { name: 'What does it mean?' }).fill('A company approved to sell goods or services to us.');
    await form.getByRole('textbox', { name: 'Also called' }).fill('vendor, proveedor');
    await attributes([{ name: 'Supplier number', identifier: true }, { name: 'Name' }, { name: 'Country' }, { name: 'Risk level' }]);
    await form.getByRole('button', { name: 'Add relationship' }).click();
    await form.getByRole('textbox', { name: 'How they connect' }).last().fill('holds');
    await form.getByRole('combobox', { name: 'Connected concept' }).last().fill('Contract');
    await page.getByRole('option', { name: /^Contract/ }).first().click();
    await form.getByRole('button', { name: 'Save concept' }).click();
    await expect(page.getByText('Supplier is saved')).toBeVisible();
    expect(await concepts(page)).toEqual({ Contract: 'none', Supplier: 'none' });
  });

  await test.step('another person reaches the ontology only once its owner shares it', async () => {
    await signIn(page, STEWARD);
    const refused = await page.request.get(`/api/ontologies/${ontology}`, { headers: { authorization: `Bearer ${token}` } });
    expect(refused.status()).toBe(404);
    await signIn(page, OWNER);
    // Reading is all the next step needs
    await shareItem(page.request, token, 'ontologies', ontology, STEWARD.email, 'use');
  });

  await test.step('another person explores them in the graph as "No data yet"', async () => {
    await signIn(page, STEWARD);
    await page.goto(`/ontologies/${ontology}?concept=Supplier&centre=Supplier`);
    const drawer = page.getByRole('complementary', { name: 'Concept details' });
    await expect(drawer.getByRole('heading', { name: 'Supplier', exact: true })).toBeVisible();
    await expect(drawer.getByRole('definition').filter({ hasText: /^No data yet$/ })).toBeVisible();
    await expect(drawer.getByText('A company approved to sell goods or services to us.')).toBeVisible();
    expect(await graph(page)).toEqual({ Contract: 'none', Supplier: 'none' });
  });

  await test.step('a question in English names each missing item and builds no SQL', async () => {
    await signIn(page, OWNER);
    const answer = await ask(page, QUESTIONS.english);
    // Not "Contract number" or "Supplier number": "how many" asks for no number of theirs
    await expectMissing(page, answer, ['Contract', 'Supplier', RISK]);
    expect(answer.metadata.businessOnly).toBeTruthy();
    expect(answer.metadata.cannotAnswer.reason ?? answer.metadata.cannotAnswer).toBe('no_data_yet');
    // Nothing that ran, and nothing written for a warehouse
    expect(JSON.stringify(answer.metadata)).not.toMatch(/\bSELECT\b/i);
    expect(answer.metadata.stepResults ?? []).toEqual([]);
  });

  await test.step('and one in Spanish is answered in the same way', async () => {
    const answer = await ask(page, QUESTIONS.spanish);
    await expectMissing(page, answer, ['Contract', 'Supplier']);
    expect(JSON.stringify(answer.metadata)).not.toMatch(/\bSELECT\b/i);
  });

  await test.step('the Data gaps tab counts what was asked for', async () => {
    const asked = { Supplier: 2, Contract: 2, [RISK]: 1 };
    await askedFor(page, asked);
    // Every other item is listed too, as not asked for
    expect((await gaps(page)).get('Contract · Contract number')).toMatchObject({ questions: 0 });
    await openGaps(page);
    await expectAskedInTable(page, asked);
  });

  const described = { Supplier: (await concept(page, 'Supplier')).document, Contract: (await concept(page, 'Contract')).document };

  await test.step('the steward is given what connecting data needs', async () => {
    // Connecting and confirming the matches change the ontology
    await signIn(page, OWNER);
    await shareItem(page.request, token, 'ontologies', ontology, STEWARD.email, 'edit');
    // The administrator owns the semantic model; reading it is enough to connect it
    await signIn(page, ADMIN);
    await shareItem(page.request, token, 'semantic-models', env('E2E_SEMANTIC_MODEL_ID'), STEWARD.email, 'use');
  });

  // From here to the last button of "Connect data" nothing is clicked: the keyboard alone, and the focus is never lost
  await test.step('the data steward connects the semantic model from the data gaps, with the keyboard', async () => {
    await signIn(page, STEWARD);
    await openGaps(page);
    const opener = page.getByRole('region', { name: 'What your business needs and the data does not have' }).getByRole('button', { name: 'Connect data' });
    const dialog = page.getByRole('dialog', { name: 'Choose a semantic model' });
    await tabTo(page, opener);
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('radio').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();

    await page.keyboard.press('Enter');
    const model = dialog.getByRole('radio', { name: new RegExp(env('E2E_SEMANTIC_MODEL_NAME')) });
    await tabTo(page, model);
    await page.keyboard.press('Space');
    await expect(model).toBeChecked();
    await tabTo(page, dialog.getByRole('button', { name: `Use ${env('E2E_SEMANTIC_MODEL_NAME')}` }));
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/connect$/, { timeout: 120_000 });
    await expect(page.getByRole('heading', { name: 'Connect concepts to data' }).locator('span')).toBeFocused();
    expect(await read(page, `/ontologies/${ontology}`)).toMatchObject({ status: 'ready', semanticModelId: env('E2E_SEMANTIC_MODEL_ID') });
    // The build added, removed and connected no concept
    expect(await concepts(page)).toEqual({ Contract: 'none', Supplier: 'none' });
  });

  const before = (await read(page, business())).version;

  await test.step('confirms the matches; nothing is written before the last button', async () => {
    const list = page.getByRole('navigation', { name: 'Concepts without data' });
    await tabTo(page, list.getByRole('button', { name: /^Supplier/ }));
    await page.keyboard.press('Enter');
    const heading = (name: string) => page.getByRole('heading', { name, exact: true });
    await expect(heading('Supplier')).toBeFocused();

    // The data has no column for it, so it stays without data; looking for a field and leaving changes nothing
    const risk = page.getByRole('combobox', { name: 'Field for Risk level' });
    await tabTo(page, risk);
    const chosen = await risk.inputValue();
    expect(chosen).not.toMatch(/vendor|cntry|created/);
    await page.keyboard.type('cntry');
    await expect(page.getByRole('option')).toHaveText(['cntry_cd']);
    await expect(risk).toHaveValue('cntry');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('option')).toHaveCount(0);
    await expect(risk).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(risk).toHaveValue(chosen);

    await tabTo(page, page.getByRole('button', { name: 'Confirm Supplier', exact: true }));
    await page.keyboard.press('Enter');
    await expect(page.getByText('Supplier is confirmed')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next: Contract' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(heading('Contract')).toBeFocused();
    await tabTo(page, page.getByRole('button', { name: 'Confirm Contract', exact: true }));
    await page.keyboard.press('Space');
    await expect(page.getByText('Contract is confirmed')).toBeFocused();
    expect((await read(page, business())).version).toBe(before);
    for (const name of ['Supplier', 'Contract']) expect(await mapping(page, name), name).toBeNull();

    await tabTo(page, page.getByRole('button', { name: 'Connect 2 concepts' }), 'Shift+Tab');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: /now have data/ })).toBeFocused();
  });

  await test.step('only what was confirmed is stored, and the concepts are the same', async () => {
    expect((await read(page, business())).version).toBe(before + 1);
    expect(Object.keys(await concepts(page))).toEqual(['Contract', 'Supplier']);
    const supplier = await concept(page, 'Supplier');
    const contract = await concept(page, 'Contract');
    expect({ Supplier: supplier.document, Contract: contract.document }).toEqual(described);
    const mapped = JSON.stringify(await mapping(page, 'Supplier'));
    for (const field of ['vendor_master.vendor_no', 'vendor_master.vendor_name', 'vendor_master.cntry_cd']) expect(mapped).toContain(field);
    expect(mapped).not.toContain('risk_level');
    expect(mapped).not.toContain('vendor_master.created_on');
    expect(JSON.stringify(await mapping(page, 'Contract'))).toContain('contract.total_amount');
    await page.goto(`/ontologies/${ontology}?concept=Contract&centre=Contract`);
    const drawer = page.getByRole('complementary', { name: 'Concept details' });
    await expect(drawer.getByRole('heading', { name: 'Contract', exact: true })).toBeVisible();
    await expect(drawer.getByRole('definition').filter({ hasText: /^Mapped$/ })).toBeVisible();
    // Contract in full; Supplier without its risk level
    expect(await graph(page)).toEqual({ Contract: 'mapped', Supplier: 'partial' });
  });

  await test.step('the same question now shows rows of the data', async () => {
    await signIn(page, OWNER);
    const answer = await ask(page, QUESTIONS.english);
    // The rows of the purchasing schema: three contracts, two and one
    for (const [supplier, held] of [['Aceros del Valle', '3'], ['Papelera Ortega', '2'], ['Transportes Quiroga', '1']]) {
      await expect(page.getByRole('row').filter({ hasText: supplier }).first().getByRole('cell', { name: held, exact: true })).toBeVisible();
    }
    // Partial answers are off by default: the answer is not changed, only recorded
    expect(answer.metadata.partialGaps).toBeUndefined();
    await expect(missingItems(page)).toHaveCount(0);
  });

  await test.step('what is connected left the gaps, and the risk level was counted again', async () => {
    await askedFor(page, { [RISK]: 2 });
    const left = await gaps(page);
    expect(left.has('Supplier')).toBe(false);
    expect(left.has('Contract')).toBe(false);
    await openGaps(page);
    await expectAskedInTable(page, { [RISK]: 2 });
  });

  await test.step('with partial answers on, an answer says first what it leaves out', async () => {
    await signIn(page, ADMIN);
    await page.goto('/admin/settings/agents');
    await page.getByRole('radio', { name: 'Answer the rest (not measured)' }).check();
    await page.getByRole('button', { name: 'Save the setting for attributes without data' }).click();
    await expect.poll(async () => (await read(page, '/system-settings')).dataAgent?.guards?.partialAnswer?.mode).toBe('on');

    const answer = await ask(page, QUESTIONS.partial);
    expect(answer.content.startsWith('This list is not filtered by risk level: it has no data yet.')).toBe(true);
    expect(answer.metadata.partialGaps).toEqual([expect.objectContaining({ displayName: RISK, leftOut: 'filter' })]);
    await expect(missingItems(page)).toContainText('What this answer leaves out');
    await expect(missingItems(page).getByRole('listitem').getByRole('link')).toHaveText([RISK]);
    await expect(page.getByRole('row').filter({ hasText: 'Aceros del Valle' }).first()).toContainText('3');
    await askedFor(page, { [RISK]: 3 });
  });

  await test.step('the history shows every step with who made it', async () => {
    const all = await versions(page);
    const steps = all.map((v) => [v.action, v.actor?.displayName]);
    expect(steps.slice(0, 2)).toEqual([['mappings_connected', STEWARD.displayName], ['data_connected', STEWARD.displayName]]);
    const added = steps.filter(([action]) => action === 'concept_added');
    expect(added).toEqual([['concept_added', OWNER.displayName], ['concept_added', OWNER.displayName]]);

    await page.goto(`/ontologies/${ontology}`);
    await page.getByRole('tab', { name: 'History' }).click();
    const rows = page.getByRole('region', { name: 'History' }).getByRole('table', { name: 'Versions' }).locator('tbody tr');
    await expect(rows.nth(0)).toContainText('Connected');
    await expect(rows.nth(0)).toContainText(STEWARD.displayName);
    await expect(rows.nth(1)).toContainText(`Connected the semantic model ${env('E2E_SEMANTIC_MODEL_NAME')}`);
    await expect(rows.filter({ hasText: 'Added' }).filter({ hasText: OWNER.displayName })).toHaveCount(2);
  });

  await test.step('a changed concept is restored with its link to data', async () => {
    const was = { ...(await concept(page, 'Supplier')), mapping: await mapping(page, 'Supplier') };
    await signIn(page, OWNER);
    await page.goto(`/ontologies/${ontology}?concept=Supplier&centre=Supplier`);
    await page.getByRole('complementary', { name: 'Concept details' }).getByRole('button', { name: 'Edit', exact: true }).click();
    const form = page.getByRole('dialog');
    await form.getByRole('textbox', { name: 'What does it mean?' }).fill('Anyone we have ever paid.');
    await form.getByRole('button', { name: 'Save concept' }).click();
    await expect(page.getByText('Supplier is saved')).toBeVisible();
    expect((await concept(page, 'Supplier')).document).not.toEqual(was.document);

    await signIn(page, STEWARD);
    const [edit] = await versions(page);
    expect(edit).toMatchObject({ action: 'concept_edited', actor: { displayName: OWNER.displayName } });
    await page.goto(`/ontologies/${ontology}?section=history`);
    await page.getByRole('link', { name: `View version ${edit.version}`, exact: true }).click();
    const panel = page.getByRole('dialog', { name: `Version ${edit.version}`, exact: true });
    await expect(panel).toContainText(OWNER.displayName);
    await expect(panel).toContainText('A company approved to sell goods or services to us.');
    await expect(panel).toContainText('Anyone we have ever paid.');
    await panel.getByRole('button', { name: `Restore this concept from version ${edit.version - 1}` }).click();
    await page.getByRole('dialog', { name: /^Restore concept/ }).getByRole('button', { name: `Restore as version ${edit.version + 1}` }).click();
    await expect(page.getByRole('region', { name: 'Restored' })).toContainText(`restored as version ${edit.version + 1}`);

    expect((await versions(page))[0]).toMatchObject({ version: edit.version + 1, action: 'restored', actor: { displayName: STEWARD.displayName } });
    expect((await concept(page, 'Supplier')).document).toEqual(was.document);
    expect(await mapping(page, 'Supplier')).toEqual(was.mapping);
  });
});
