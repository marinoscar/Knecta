/**
 * The journey of epic #1334 (#1351) in the browser: a name, notes, a text file
 * and a PDF as context, a connection, a search and a whole schema in the step
 * Tables, the generation, the model that opens, an edit of the context, the
 * update of only what it affects, and what a person then reads of it.
 *
 * Run by `scripts/e2e/long-running.mjs --suite semantic-context`: the real API,
 * PostgreSQL and web app, with the hard test schema of
 * semantic-context-setup.mjs and the stand-in model of the stack.
 * E2E_CPU_THROTTLE=4 runs the browser four times slower.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { pdfOf } from '../../../apps/api/test/helpers/pdf.fixture';

const env = (name: string) => process.env[name] ?? '';
const BASE_URL = env('BASE_URL');
const RULE = env('E2E_SC_RULE');

const NOTES = 'We are a freight company. A consignment is what a customer asks us to move.';
const DICTIONARY = ['# Shipments', '', 'The table shipments holds one row per consignment. Its column freight_amount is the price charged.', '', '# Carriers', '', 'The table carriers lists the hauliers.'].join('\n');
const POLICY = [['The table invoices holds what is billed.', 'Its column invoice_kind tells invoices and credit notes apart.']];
const LATER = ['# Invoices', '', `In the table invoices, ${RULE}.`].join('\n');

/** The hard schema, whole. */
const HARD_TABLES = 15;
const TABLES = HARD_TABLES + 1;

const file = (name: string, mimeType: string, content: string | Buffer) => ({ name, mimeType, buffer: Buffer.from(content as string) });

// ─── The API, to read what is stored ─────────────────────────────────────────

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

/** The describe calls of a run: the prompt of each, which holds what the model read. */
async function describeCalls(request: APIRequestContext, runId: string): Promise<string[]> {
  const traces = await read<any[]>(request, `/semantic-models/runs/${runId}/traces`);
  return traces.filter((t) => t.phase === 'describe').map((t) => JSON.stringify(t.promptMessages));
}

const datasetsOf = async (request: APIRequestContext, modelId: string) => {
  const model = await read(request, `/semantic-models/${modelId}`);
  return model.model.semantic_model[0] as { datasets: { name: string; source: string; description: string }[]; relationships?: unknown[] };
};

// ─── The journey ─────────────────────────────────────────────────────────────

test('from notes and files to a model, and an update of only what a changed context affects', async ({ page }) => {
  test.setTimeout(600_000);
  const rate = Number(env('E2E_CPU_THROTTLE') || 1);
  if (rate > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate });
  await signIn(page);
  const name = `Freight operations ${Date.now().toString(36)}`;
  const added = page.getByRole('list', { name: 'Added to the context' });

  // Name
  await page.goto('/semantic-models/new');
  await page.getByRole('textbox', { name: 'Model name' }).fill(name);
  await page.getByRole('button', { name: 'Next: context' }).click();

  // Context: notes, a text file and a PDF
  await page.getByRole('textbox', { name: 'Your notes' }).fill(NOTES);
  await page.getByLabel('Files to add').setInputFiles([file('dictionary.md', 'text/markdown', DICTIONARY), file('billing-policy.pdf', 'application/pdf', pdfOf(POLICY))]);
  await expect(added.getByRole('listitem')).toHaveCount(2);
  for (const fileName of ['dictionary.md', 'billing-policy.pdf']) await expect(added.getByRole('listitem').filter({ hasText: fileName }).getByText('Read', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next: connections' }).click();

  // Connections
  await page.getByRole('checkbox', { name: /^Freight warehouse/ }).check();
  await page.getByRole('button', { name: 'Next: tables' }).click();

  // Tables: one by search, then a whole schema
  await page.getByRole('searchbox', { name: 'Search tables' }).fill('holiday');
  await page.getByRole('checkbox', { name: /^Select holiday_calendar,/ }).check();
  const tray = page.getByRole('region', { name: 'Selection' });
  await expect(tray.getByRole('status')).toContainText('1 table');
  await page.getByRole('list', { name: 'databases' }).getByRole('button', { name: / saved$/ }).click();
  await page.getByRole('list', { name: 'schemas' }).getByRole('button', { name: /^semantic_hard/ }).click();
  await page.getByRole('button', { name: 'Add the whole schema' }).click();
  await expect(tray.getByRole('status')).toContainText(`${TABLES} tables`);
  await page.getByRole('button', { name: 'Next: generate' }).click();

  // Generate
  const summary = page.locator('dl');
  await expect(summary).toContainText(name);
  await expect(summary).toContainText('Your notes and 2 files');
  await expect(summary).toContainText(`Tables${TABLES}`);
  await page.getByRole('button', { name: 'Generate', exact: true }).click();

  // The model opens on its run report, which says what was read
  await expect(page).toHaveURL(/\/semantic-models\/[0-9a-f-]{36}\/run-report/, { timeout: 240_000 });
  const modelId = new URL(page.url()).pathname.split('/')[2];
  const report = page.getByRole('tabpanel', { name: 'Run report' });
  await expect(report.getByText('Completed', { exact: true })).toBeVisible();
  const agentRead = report.getByRole('region', { name: 'What the agent read' });
  await expect(agentRead).toContainText(`Tables${TABLES}`);
  await expect(agentRead).toContainText('Your notesread by every step');
  await expect(agentRead).toContainText('Your files2');
  await expect(agentRead).toContainText('Every step read all of the context.');
  await expect(report.getByRole('region', { name: 'What it built and checked' })).toContainText(`${TABLES} described`);

  // What is stored
  const stored = await datasetsOf(page.request, modelId);
  expect(stored.datasets).toHaveLength(TABLES);
  expect(stored.datasets.map((d) => d.name)).toEqual(expect.arrayContaining(['shipments', 'invoices', 'CustomerAccounts', 'shipment_telemetry', 'holiday_calendar']));
  expect(stored.relationships?.length ?? 0).toBeGreaterThan(0);
  const before = Object.fromEntries(stored.datasets.map((d) => [d.name, d.description]));
  expect(before.invoices).toBe('Rows of invoices.');
  const context = await read(page.request, `/semantic-models/${modelId}/context`);
  expect(context.parts.map((p: any) => p.kind).sort()).toEqual(['file', 'file', 'text']);
  for (const text of [NOTES, 'freight_amount is the price charged', 'what is billed']) expect(context.context).toContain(text);
  const [firstRun] = await read<any[]>(page.request, `/semantic-models/${modelId}/runs`);
  const firstCalls = await describeCalls(page.request, firstRun.id);
  expect(firstCalls.length).toBeGreaterThanOrEqual(TABLES);
  for (const prompt of firstCalls) expect(prompt).toContain('A consignment is what a customer asks us to move');
  expect(firstCalls.some((p) => p.includes(RULE))).toBe(false);

  // Edit the context from the model page: one file about one table
  await page.getByRole('tab', { name: 'Overview' }).click();
  const card = page.getByRole('region', { name: 'Context', exact: true });
  await expect(card).toContainText(NOTES);
  await expect(card.getByRole('list', { name: 'Your files' }).getByRole('listitem')).toHaveCount(2);
  await card.getByRole('button', { name: 'Edit context' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByLabel('Files to add').setInputFiles(file('credit-notes.md', 'text/markdown', LATER));
  await expect(editor.getByRole('listitem').filter({ hasText: 'credit-notes.md' }).getByText('New', { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();

  // What it affects, and only that is updated
  await expect(editor.getByRole('heading', { name: /^Your change affects 1 dataset/ })).toBeVisible();
  await expect(editor.getByRole('list', { name: 'What you changed' })).toContainText('New file: credit-notes.md');
  await expect(editor.getByRole('list', { name: 'What you changed' })).toContainText('invoices');
  await expect(editor.getByRole('radio', { name: /^Update only what it affects/ })).toBeChecked();
  await editor.getByRole('button', { name: 'Save and update' }).click();
  const update = page.getByRole('dialog', { name: 'Update what the context affects' });
  await update.getByRole('button', { name: 'Close' }).click({ timeout: 180_000 });
  await expect(update).toHaveCount(0);

  // The card shows the new file, and that a run read the context as it is now
  await expect(card.getByRole('list', { name: 'Your files' }).getByRole('listitem')).toHaveCount(3);
  await expect(card).toContainText('credit-notes.md');
  await expect(card).toContainText('Edited by Ana Morales');
  await expect(card).toContainText('The agent used it to write every description, relationship and metric.');

  // Only invoices was generated again
  const runs = await read<any[]>(page.request, `/semantic-models/${modelId}/runs`);
  expect(runs).toHaveLength(2);
  const second = runs.find((r) => r.id !== firstRun.id);
  expect(second.status).toBe('completed');
  const detail = await read(page.request, `/semantic-models/runs/${second.id}`);
  expect(detail.report.regeneration.scope).toBe('context_change');
  const secondCalls = await describeCalls(page.request, second.id);
  expect(secondCalls).toHaveLength(1);
  expect(secondCalls[0]).toContain(RULE);
  const after = Object.fromEntries((await datasetsOf(page.request, modelId)).datasets.map((d) => [d.name, d.description]));
  expect(after).toEqual({ ...before, invoices: 'Rows of invoices. Credit notes are negative.' });

  // The report of the update says what was read
  await page.getByRole('tab', { name: 'Run report' }).click();
  await expect(agentRead).toContainText('Your files3');

  // Where this comes from, on one element
  await page.getByRole('tab', { name: 'Datasets' }).click();
  await page.getByRole('list', { name: 'Datasets of the model' }).getByRole('button', { name: /invoices/i }).click();
  const detailPanel = page.getByRole('region', { name: /invoices/ });
  await expect(detailPanel).toContainText('Rows of invoices. Credit notes are negative.');
  const origin = page.getByRole('list', { name: 'Where this comes from' });
  await expect(origin).toContainText('billing-policy.pdf');
  await expect(origin).toContainText('credit-notes.md');
  await expect(origin).toContainText('The data itself');
  await expect(origin).not.toContainText('dictionary.md');
  const elements = await read(page.request, `/semantic-models/${modelId}/elements?kind=dataset&q=invoices`);
  const invoices = elements.items.find((e: any) => e.name === 'invoices');
  expect(invoices.provenance.map((p: any) => p.kind)).toEqual(expect.arrayContaining(['document', 'profile']));
});
