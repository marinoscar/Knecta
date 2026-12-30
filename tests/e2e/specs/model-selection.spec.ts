/**
 * Model selection in the browser (#1395, epic #1373): an administrator adds a
 * server of their own and two models, tests them, switches them on and shares
 * one with a group; a person of the group chooses it and asks; the access is
 * taken away with the chat open; a person with one model sees no choice.
 *
 * Run by `scripts/e2e/long-running.mjs --suite model-selection`: the real API,
 * web app, PostgreSQL, sign-in, groups and grants. Stood in are the two model
 * servers (model-selection-stubs.mjs, which keep the model name of every
 * request) and Neo4j. No real model answers.
 */
import { expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';

const env = (name: string) => process.env[name] ?? '';
const BASE_URL = env('BASE_URL');
const PRIMARY_MODEL = env('E2E_PRIMARY_MODEL');
const [CEDAR, BIRCH] = env('E2E_PRIVATE_MODELS').split(',');
const PHONE: BrowserContextOptions = { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true };

const ADMIN = { email: env('E2E_ADMIN_EMAIL'), role: 'admin' };
/** In the group that the model is shared with. */
const ANA = { email: 'ana.torres@example.com', role: 'contributor' };
/** In no group: only the default model is theirs. */
const DIEGO = { email: 'diego.ruiz@example.com', role: 'contributor' };

interface Person {
  page: Page;
}

interface ModelRequest {
  method: string;
  path: string;
  model: string | null;
}

/** A browser of one person, signed in through the test sign-in of a non-production API. */
async function signedIn(browser: Browser, person: { email: string; role: string }, options: BrowserContextOptions = {}): Promise<Person> {
  const context = await browser.newContext({ baseURL: BASE_URL, ...options });
  // Nothing the pages ask for leaves this machine
  context.on('request', (request) => expect(new URL(request.url()).origin, request.url()).toBe(new URL(BASE_URL).origin));
  const page = await context.newPage();
  const response = await page.request.post('/api/auth/test/login', { data: person, maxRedirects: 0 });
  const callback = response.headers().location;
  // The refresh after the callback rotates the cookie: a navigation must not cut it off (#1119)
  const refreshed = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/auth/refresh');
  await page.goto(callback);
  await page.waitForURL((url) => !url.pathname.startsWith('/auth'));
  await (await refreshed).finished();
  return { page };
}

/** What each model server was asked since the last `forget`. */
async function received(page: Page): Promise<{ primary: ModelRequest[]; other: ModelRequest[] }> {
  const read = async (url: string) => (await page.request.get(`${url}/__requests`)).json() as Promise<ModelRequest[]>;
  return { primary: await read(env('E2E_PRIMARY_URL')), other: await read(env('E2E_PRIVATE_URL')) };
}

async function forget(page: Page): Promise<void> {
  for (const url of [env('E2E_PRIMARY_URL'), env('E2E_PRIVATE_URL')]) await page.request.delete(`${url}/__requests`);
}

const chatRequests = (requests: ModelRequest[]) => requests.filter((r) => r.path.endsWith('/chat/completions'));

/** The answers in the thread, each naming its model. */
const answeredBy = (page: Page) => page.getByTestId('answer-model');

/** Asks in the box that is on the screen and waits for the answer to name `models`, oldest first. */
async function ask(page: Page, question: string, models: string[]): Promise<void> {
  const box = page.getByRole('textbox', { name: 'Your question' });
  await box.fill(question);
  await box.press('Enter');
  await expect(answeredBy(page)).toHaveText(models.map((name) => new RegExp(`${name}$`)), { timeout: 60_000 });
}

/** Chooses a model through the plus button: a menu on a wide window, a bottom sheet on a phone. */
async function choose(page: Page, name: string, phone = false): Promise<void> {
  await page.getByTestId('ask-options').click();
  if (phone) await expect(page.getByRole('dialog', { name: 'Answer options' })).toBeVisible();
  await page.getByRole('menuitem', { name: /^Model/ }).click();
  if (phone) await expect(page.getByRole('dialog', { name: 'Model' })).toBeVisible();
  const models = page.getByRole('menuitemradio');
  await expect(models).toHaveCount(2);
  await expect(page.getByRole('menuitemradio', { name: /Birch/ })).toHaveCount(0);
  await page.getByRole('menuitemradio', { name: new RegExp(name) }).click();
  await expect(page.getByRole('button', { name: `Model: ${name}` })).toBeVisible();
}

test('model selection: a private server, shared with a group, chosen, taken away', async ({ browser }) => {
  const admin = await signedIn(browser, ADMIN);
  const provider = () => admin.page.getByRole('region', { name: 'Private server' });
  const row = (name: string) => provider().getByRole('row').filter({ hasText: name });
  const whoCanUse = () => admin.page.getByRole('dialog', { name: 'Who can use Cedar?' });

  await test.step('the administrator adds the private server', async () => {
    const { page } = admin;
    await page.goto('/admin/settings/llm-providers');
    await page.getByRole('button', { name: 'Add provider' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add provider' });
    await dialog.getByRole('combobox', { name: /Provider type/ }).click();
    await page.getByRole('option', { name: 'OpenAI-compatible (your own server)' }).click();
    await dialog.getByRole('textbox', { name: /^Name/ }).fill('Private server');
    await dialog.getByRole('textbox', { name: /^Server address/ }).fill(`${env('E2E_PRIVATE_URL')}/v1`);
    await forget(page);
    await dialog.getByRole('button', { name: 'Test', exact: true }).click();
    await expect(dialog.getByText(/^Test passed/)).toBeVisible();
    expect((await received(page)).other).toEqual([{ method: 'GET', path: '/v1/models', model: null }]);
    await dialog.getByRole('button', { name: 'Add provider' }).click();
    await expect(dialog).toBeHidden();
    await expect(provider()).toBeVisible();
  });

  await test.step('adds two models, tests them and switches them on', async () => {
    const { page } = admin;
    for (const [modelId, name] of [
      [CEDAR, 'Cedar'],
      [BIRCH, 'Birch'],
    ]) {
      await forget(page);
      await provider().getByRole('button', { name: 'Add model to Private server' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add a model to Private server' });
      await dialog.getByRole('textbox', { name: /^Model ID/ }).fill(modelId);
      await dialog.getByRole('textbox', { name: /^Display name/ }).fill(name);
      await expect(dialog.getByRole('button', { name: 'Add model' })).toBeDisabled();
      await dialog.getByRole('button', { name: 'Test', exact: true }).click();
      await expect(dialog.getByText('Test passed')).toBeVisible();
      const { primary, other } = await received(page);
      expect(primary).toEqual([]);
      // The three checks of a test, each with the name at the provider
      expect(other).toEqual(Array(3).fill({ method: 'POST', path: '/v1/chat/completions', model: modelId }));
      await dialog.getByRole('button', { name: 'Add model' }).click();
      await expect(dialog).toBeHidden();
      const toggle = provider().getByRole('checkbox', { name: `${name} enabled` });
      await expect(toggle).not.toBeChecked();
      await toggle.click();
      await expect(toggle).toBeChecked();
    }
  });

  await test.step('shares one with a group in the dialog', async () => {
    const { page } = admin;
    await provider().getByRole('button', { name: 'Who can use Cedar', exact: true }).click();
    await expect(whoCanUse()).toBeVisible();
    await whoCanUse().getByRole('combobox', { name: 'Person or group' }).fill(env('E2E_GROUP_NAME'));
    await page.getByRole('option', { name: env('E2E_GROUP_NAME') }).click();
    await whoCanUse().getByRole('button', { name: 'Add', exact: true }).click();
    await expect(whoCanUse().getByText(`Shared with ${env('E2E_GROUP_NAME')}`)).toBeVisible();
    await whoCanUse().getByRole('button', { name: 'Done' }).click();
    await expect(whoCanUse()).toBeHidden();
    // The row follows without a reload
    await expect(row('Cedar')).toContainText('Some people');
    await expect(row('Birch')).toContainText('Admins only');
  });

  const ana = await signedIn(browser, ANA);

  await test.step('a person of the group chooses it and asks', async () => {
    const { page } = ana;
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Model: Atlas' })).toBeVisible();
    await choose(page, 'Cedar');
    await forget(page);
    await ask(page, 'What is a customer?', ['Cedar']);
    await expect(page.getByTestId('chat-thread').getByText(/Written by the private server/)).toBeVisible();
    const { primary, other } = await received(page);
    expect(chatRequests(other).length).toBeGreaterThan(0);
    expect(new Set(other.map((r) => r.model))).toEqual(new Set([CEDAR]));
    expect(chatRequests(primary)).toEqual([]);
  });

  await test.step('the same on a phone, through the bottom sheet', async () => {
    const phone = await signedIn(browser, ANA, PHONE);
    await phone.page.goto('/');
    await choose(phone.page, 'Cedar', true);
    await forget(phone.page);
    await ask(phone.page, 'What is a client?', ['Cedar']);
    const { primary, other } = await received(phone.page);
    expect(chatRequests(other).length).toBeGreaterThan(0);
    expect(new Set(other.map((r) => r.model))).toEqual(new Set([CEDAR]));
    expect(chatRequests(primary)).toEqual([]);
    expect(await phone.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await phone.page.context().close();
  });

  await test.step('access is removed with the chat open: the default answers, and the screen says so', async () => {
    const { page } = ana;
    const chat = page.url();
    await expect(page.getByTestId('model-notice')).toHaveCount(0);
    const group = env('E2E_GROUP_NAME');
    await provider().getByRole('button', { name: 'Some people: who can use Cedar' }).click();
    await whoCanUse().getByRole('button', { name: `Remove ${group}` }).click();
    await expect(whoCanUse().getByText(`${group} no longer has access`)).toBeVisible();
    await whoCanUse().getByRole('button', { name: 'Done' }).click();
    await expect(row('Cedar')).toContainText('Admins only');
    await forget(page);
    await ask(page, 'What does customer mean?', ['Cedar', 'Atlas']);
    await expect(page.getByTestId('model-notice')).toHaveText('Cedar is no longer available to you. New questions use Atlas.');
    expect(page.url()).toBe(chat);
    const { primary, other } = await received(page);
    expect(chatRequests(primary).length).toBeGreaterThan(0);
    expect(new Set(primary.map((r) => r.model))).toEqual(new Set([PRIMARY_MODEL]));
    expect(other).toEqual([]);
    // One model is left: nothing to choose any more
    await expect(page.getByTestId('ask-model')).toHaveCount(0);
  });

  await test.step('a person with one model sees no model choice', async () => {
    const { page } = await signedIn(browser, DIEGO);
    const listed = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/llm/models');
    await page.goto('/');
    await listed;
    await expect(page.getByTestId('ask-scope').or(page.getByTestId('ask-scope-label'))).toContainText(env('E2E_ONTOLOGY_NAME'));
    await page.getByTestId('ask-options').click();
    await expect(page.getByRole('menuitemradio').first()).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /^Model/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toBeHidden();
    await expect(page.getByTestId('ask-model')).toHaveCount(0);
    await forget(page);
    await ask(page, 'What is a customer?', ['Atlas']);
    await expect(page.getByTestId('ask-model')).toHaveCount(0);
    expect((await received(page)).other).toEqual([]);
  });
});
