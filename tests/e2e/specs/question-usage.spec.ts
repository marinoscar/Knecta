/**
 * Question usage in the browser (#1060, epic #1051): ask, see the groups in
 * Answers, save one as a verified query, dismiss and restore another, rebuild,
 * and switch recording off.
 *
 * Run by `scripts/e2e/long-running.mjs --suite question-usage`: the real API,
 * agent, warehouse and web app with a STAND-IN model that gives each question a
 * fixed statement (question-usage-questions.mjs). No real model answers.
 */
import { expect, test, type Page } from '@playwright/test';

const env = (name: string) => process.env[name] ?? '';
const BASE_URL = env('BASE_URL');
const QUESTIONS = JSON.parse(env('E2E_QUESTIONS') || '{}') as Record<'revenue' | 'revenueAgain' | 'orders' | 'ordersAgain', string>;
const ANSWERS = '/admin/settings/answers';
const usageApi = () => `/api/ontologies/${env('E2E_ONTOLOGY_ID')}/answers`;

let token = '';

/** The test sign-in of a non-production API; the built web app has no page for it. */
async function signIn(page: Page): Promise<void> {
  const response = await page.request.post('/api/auth/test/login', { data: { email: env('E2E_ADMIN_EMAIL'), role: 'admin' }, maxRedirects: 0 });
  const callback = response.headers().location;
  // After the callback the app refreshes the session once, which rotates the refresh cookie. A navigation that
  // cuts that request off leaves the spent token in the browser, and the API then signs the user out (#1119).
  const refreshed = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/auth/refresh',
  );
  await page.goto(callback);
  await page.waitForURL((url) => !url.pathname.startsWith('/auth'));
  await (await refreshed).finished();
  token = new URLSearchParams(new URL(callback, BASE_URL).hash.slice(1)).get('token') ?? '';
  expect(token).not.toBe('');
}

const read = (page: Page, path: string) => page.request.get(`${usageApi()}/${path}`, { headers: { authorization: `Bearer ${token}` } });

/** Records of all time, as the summary route counts them. */
async function recorded(page: Page): Promise<number> {
  const response = await read(page, 'usage/summary?from=1970-01-01T00:00:00Z');
  expect(response.status()).toBe(200);
  return (await response.json()).data.answers;
}

/** A new chat from home, answered. */
async function ask(page: Page, question: string): Promise<void> {
  await page.goto('/');
  await expect(page.getByTestId('ask-scope').or(page.getByTestId('ask-scope-label'))).toBeVisible();
  await page.getByRole('textbox', { name: 'Your question' }).fill(question);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Helpful', exact: true })).toBeVisible({ timeout: 60_000 });
}

async function openQuestionsTab(page: Page): Promise<void> {
  await page.goto('/admin/settings');
  await page.getByRole('main').getByText('Answers', { exact: true }).click();
  await chooseOntology(page);
  await page.getByRole('tab', { name: 'Questions' }).click();
}

async function chooseOntology(page: Page): Promise<void> {
  await page.getByRole('combobox', { name: 'Ontology' }).click();
  await page.getByRole('option', { name: env('E2E_ONTOLOGY_NAME') }).click();
}

const suggestions = (page: Page) => page.getByRole('list', { name: 'Suggested verified queries' }).locator(':scope > li');

async function setRecording(page: Page, on: boolean): Promise<void> {
  await page.goto(`${ANSWERS}?tab=settings`);
  const toggle = page.getByRole('switch', { name: 'Record question usage' });
  await expect(toggle).toBeChecked({ checked: !on });
  await toggle.click();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Settings saved')).toBeVisible();
}

test('question usage: from a question to a verified query', async ({ page }) => {
  await signIn(page);

  await test.step('ask two questions, each in two wordings', async () => {
    for (const question of Object.values(QUESTIONS)) await ask(page, question);
    // Recording runs after the answer, and nothing waits for it
    await expect.poll(() => recorded(page)).toBe(4);
  });

  await test.step('Administration, Answers, Questions shows two groups', async () => {
    await openQuestionsTab(page);
    const groups = page.getByRole('region', { name: 'What people ask' });
    await expect(groups.getByText('net_revenue')).toBeVisible();
    await expect(groups.getByText('order_count')).toBeVisible();
    await expect(suggestions(page)).toHaveCount(2);
  });

  await test.step('Review opens the answer, which is saved as a verified query', async () => {
    await suggestions(page).filter({ hasText: 'net_revenue' }).getByRole('link', { name: /^Review the answer to/ }).click();
    await expect(page).toHaveURL(new RegExp(`${ANSWERS}/${env('E2E_ONTOLOGY_ID')}/[0-9a-f-]{36}`));
    await page.getByRole('button', { name: 'Save as verified query' }).click();
    const dialog = page.getByRole('dialog', { name: 'Save as verified query' });
    await dialog.getByRole('button', { name: 'Save as verified' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/^Saved by you/)).toBeVisible();

    await page.goBack();
    await expect(suggestions(page)).toHaveCount(1);
    await expect(suggestions(page)).toContainText('order_count');
  });

  await test.step('dismiss the other suggestion and restore it', async () => {
    await suggestions(page).getByRole('button', { name: /^Dismiss the suggestion/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.getByText('No suggestions yet')).toBeVisible();
    await page.getByRole('button', { name: 'Dismissed (1)' }).click();
    await page.getByRole('button', { name: /^Restore the suggestion/ }).click();
    await expect(suggestions(page)).toHaveCount(1);
  });

  await test.step('rebuild usage, and find the outcome again after a reload', async () => {
    await page.goto(`${ANSWERS}?tab=settings`);
    await page.getByRole('button', { name: 'Rebuild usage' }).click();
    await expect(page.getByRole('region', { name: 'Usage rebuild' })).toBeVisible();
    await page.reload();
    const card = page.getByRole('region', { name: 'Usage rebuild' });
    // Every answer had a record already
    await expect(card).toContainText('No record was added');
    await expect(card).toContainText('4 answers read');
    await expect(card).toContainText('0 records written');
    expect(await recorded(page)).toBe(4);
  });

  await test.step('switched off: nothing is recorded, no tab, the routes answer 404', async () => {
    await setRecording(page, false);
    await ask(page, QUESTIONS.orders);
    for (const path of ['usage/summary', 'usage/patterns', 'usage/elements?kind=metric', 'usage/export', 'usage/rebuild/latest', 'suggestions', 'suggestions/dismissed']) {
      expect((await read(page, path)).status(), path).toBe(404);
    }
    await page.goto(ANSWERS);
    await chooseOntology(page);
    await expect(page.getByRole('tab', { name: 'Insights' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Questions' })).toHaveCount(0);
  });

  await test.step('switched on again: the tab is back and nothing was added', async () => {
    await setRecording(page, true);
    await openQuestionsTab(page);
    await expect(page.getByRole('region', { name: 'What people ask' })).toBeVisible();
    expect(await recorded(page)).toBe(4);
  });
});
