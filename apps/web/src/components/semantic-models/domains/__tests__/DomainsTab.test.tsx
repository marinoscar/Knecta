import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

import { server } from '../../../../__tests__/mocks/server';
import { render, mockUser } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { DomainsTab } from '../DomainsTab';
import type { DomainDataset, DomainSuggestion, DomainsView } from '../../../../services/semanticModelDomains';

const MODEL = 'model-1';

const ds = (name: string, domain: string | null, extra: Partial<DomainDataset> = {}): DomainDataset => ({ name, label: null, schema: 'sales', description: '', domain, reason: null, ...extra });

function makeView(over: Partial<DomainsView> = {}): DomainsView {
  return {
    modelVersion: 7,
    domains: [
      { name: 'Sales', description: 'Orders and customers', origin: 'schema', status: 'suggested', datasetCount: 2 },
      { name: 'Purchasing', description: 'Vendors', origin: 'ai', status: 'accepted', datasetCount: 1 },
    ],
    unassignedCount: 1,
    datasets: [ds('orders', 'Sales', { reason: 'Same schema' }), ds('customers', 'Sales'), ds('vendors', 'Purchasing'), ds('misc', null)],
    ...over,
  };
}

let view: DomainsView;
let puts: { ifMatch: string | null; body: any }[];
let putAnswer: (() => Response) | null;
let suggestAnswer: (() => Response) | null;
let suggests: number;
let gets: number;
let restore: () => void;

const suggestionOf = (over: Partial<DomainSuggestion> = {}): DomainSuggestion => ({
  modelVersion: 7,
  domains: [
    { name: 'Sales', description: 'Orders and customers', origin: 'schema', status: 'suggested', datasetCount: 2, existing: true },
    { name: 'Finance', description: 'Money', origin: 'ai', status: 'suggested', datasetCount: 0, existing: false },
  ],
  unassignedCount: 0,
  datasets: [
    { ...ds('misc', 'Finance', { reason: 'Ledger entries' }), currentDomain: null },
    { ...ds('vendors', 'Finance', { reason: 'Pays suppliers' }), currentDomain: 'Purchasing' },
    { ...ds('orders', 'Sales'), currentDomain: 'Sales' },
  ],
  assignments: [],
  report: { answer: 'suggested', suggested: 2, fromSchema: 1, fromAi: 1, unassignedDatasets: 0, droppedNames: 0 },
  usage: { promptTokens: 10, completionTokens: 5 },
  ...over,
});

beforeEach(() => {
  view = makeView();
  puts = [];
  putAnswer = null;
  suggestAnswer = null;
  suggests = 0;
  gets = 0;
  restore = mockViewportWidth(1400);
  server.use(
    http.get('*/api/semantic-models/:id/domains', () => {
      gets += 1;
      return HttpResponse.json({ data: view });
    }),
    http.put('*/api/semantic-models/:id/domains', async ({ request }) => {
      puts.push({ ifMatch: request.headers.get('If-Match'), body: await request.json() });
      if (putAnswer) return putAnswer();
      return HttpResponse.json({ data: { ...view, modelVersion: view.modelVersion + 1 } });
    }),
    http.post('*/api/semantic-models/:id/domains/suggest', () => {
      suggests += 1;
      return suggestAnswer ? suggestAnswer() : HttpResponse.json({ data: suggestionOf() });
    }),
  );
});
afterEach(() => restore());

const writer = { ...mockUser, permissions: ['semantic_models:read', 'semantic_models:write', 'semantic_models:generate'] };

function renderTab(opts: { canWrite?: boolean; canGenerate?: boolean; route?: string; user?: typeof mockUser } = {}) {
  const onChanged = vi.fn();
  const onReload = vi.fn();
  const utils = render(
    <DomainsTab modelId={MODEL} modelVersion={7} canWrite={opts.canWrite ?? true} canGenerate={opts.canGenerate ?? true} onChanged={onChanged} onReload={onReload} />,
    { wrapperOptions: { route: opts.route ?? '/', user: opts.user ?? writer } },
  );
  return { onChanged, onReload, ...utils };
}

const card = (name: string) => document.querySelector(`[data-domain="${name}"]`) as HTMLElement;
const confirmDialog = async () => screen.findByRole('dialog');

describe('DomainsTab states', () => {
  it('shows a busy skeleton while loading', () => {
    renderTab();
    expect(document.querySelector('[aria-busy="true"]')).toBeInTheDocument();
  });

  it('shows an error with a retry when the load fails', async () => {
    server.use(http.get('*/api/semantic-models/:id/domains', () => HttpResponse.json({ code: 'X', message: 'Boom' }, { status: 500 })));
    const user = userEvent.setup();
    renderTab();
    expect(await screen.findByText(/Boom/)).toBeInTheDocument();
    server.use(http.get('*/api/semantic-models/:id/domains', () => HttpResponse.json({ data: view })));
    await user.click(screen.getByRole('button', { name: /retry|try again/i }));
    expect(await screen.findByRole('heading', { name: 'Sales' })).toBeInTheDocument();
  });

  it('shows the empty state with Suggest domains and New domain for a writer', async () => {
    view = makeView({ domains: [], unassignedCount: 4 });
    renderTab();
    expect(await screen.findByText('No domains yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Suggest domains' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New domain' })).toBeInTheDocument();
  });

  it('shows the empty state without buttons for a reader', async () => {
    view = makeView({ domains: [], unassignedCount: 4 });
    renderTab({ canWrite: false, canGenerate: false });
    expect(await screen.findByText('No domains yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Suggest domains' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New domain' })).not.toBeInTheDocument();
  });

  it('shows the banner, the cards with status, origin and counts, and the Unassigned card', async () => {
    renderTab();
    expect(await screen.findByText('AI suggested 1 domain for 2 datasets')).toBeInTheDocument();
    const sales = card('Sales');
    expect(sales.querySelector('[data-domain-status="suggested"]')).toHaveTextContent('Suggested');
    expect(within(sales).getByText('From the database schema.')).toBeInTheDocument();
    expect(within(sales).getByRole('button', { name: 'Show the 2 datasets of Sales' })).toBeInTheDocument();
    expect(within(card('Purchasing')).getByText('Accepted')).toBeInTheDocument();
    expect(within(card('Purchasing')).getByText('Suggested by AI.')).toBeInTheDocument();
    expect(within(card('')).getByRole('button', { name: 'Show the 1 dataset of Unassigned' })).toBeInTheDocument();
  });
});

describe('DomainsTab writes', () => {
  it('Accept all sends one PUT with If-Match, every domain listed, and tells the page', async () => {
    const user = userEvent.setup();
    const { onChanged } = renderTab();
    await user.click(await screen.findByRole('button', { name: 'Accept all' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].ifMatch).toBe('"7"');
    expect(puts[0].body.domains).toEqual([{ name: 'Sales', status: 'accepted' }, { name: 'Purchasing' }]);
    expect(await screen.findByText('1 domain accepted')).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  it('accepts one domain from its card', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole('heading', { name: 'Sales' });
    await user.click(within(card('Sales')).getByRole('button', { name: 'Accept Sales' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.domains[0]).toEqual({ name: 'Sales', status: 'accepted' });
    // An accepted domain has no Accept button
    expect(within(card('Purchasing')).queryByRole('button', { name: /^Accept / })).not.toBeInTheDocument();
  });

  it('edits a domain: rename sends previousName', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole('heading', { name: 'Sales' });
    await user.click(within(card('Sales')).getByRole('button', { name: 'Edit Sales' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Sales' });
    const name = within(dialog).getByLabelText(/Name/);
    await user.clear(name);
    await user.type(name, 'Revenue');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.domains[0]).toEqual({ name: 'Revenue', description: 'Orders and customers', previousName: 'Sales' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('refuses a duplicate name in the form and sends nothing', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole('heading', { name: 'Sales' });
    await user.click(within(card('Sales')).getByRole('button', { name: 'Edit Sales' }));
    const dialog = await screen.findByRole('dialog');
    const name = within(dialog).getByLabelText(/Name/);
    await user.clear(name);
    await user.type(name, 'purchasing');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Another domain already has this name.')).toBeInTheDocument();
    expect(puts).toHaveLength(0);
  });

  it('adds a New domain', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'New domain' }));
    const dialog = await screen.findByRole('dialog', { name: 'New domain' });
    await user.type(within(dialog).getByLabelText(/Name/), 'Finance');
    await user.type(within(dialog).getByLabelText('Description'), 'Money');
    await user.click(within(dialog).getByRole('button', { name: 'Add domain' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.domains.map((d: any) => d.name)).toEqual(['Sales', 'Purchasing', 'Finance']);
  });

  it('merges a domain into another from the More actions menu', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole('heading', { name: 'Sales' });
    await user.click(within(card('Sales')).getByRole('button', { name: 'More actions for Sales' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Merge into…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Merge Sales into…' });
    // The source is not offered as a target
    expect(within(dialog).queryByRole('radio', { name: 'Sales' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Merge' })).toBeDisabled();
    await user.click(within(dialog).getByRole('radio', { name: 'Purchasing' }));
    await user.click(within(dialog).getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.domains).toEqual([{ name: 'Purchasing' }]);
    expect(puts[0].body.assignments).toEqual([
      { dataset: 'orders', domain: 'Purchasing' },
      { dataset: 'customers', domain: 'Purchasing' },
    ]);
  });

  it('removes a domain only after a confirmation', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole('heading', { name: 'Sales' });
    await user.click(within(card('Sales')).getByRole('button', { name: 'More actions for Sales' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    const dialog = await confirmDialog();
    expect(within(dialog).getByText('Remove Sales?')).toBeInTheDocument();
    expect(puts).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.domains).toEqual([{ name: 'Purchasing' }]);
  });

  it('cancelling the remove confirmation writes nothing', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole('heading', { name: 'Sales' });
    await user.click(within(card('Sales')).getByRole('button', { name: 'More actions for Sales' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    await user.click(within(await confirmDialog()).getByRole('button', { name: /cancel/i }));
    expect(puts).toHaveLength(0);
  });

  it('moves one dataset with its row picker', async () => {
    const user = userEvent.setup();
    renderTab();
    const picker = await screen.findByRole('combobox', { name: 'Domain of misc' });
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: 'Purchasing' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.assignments).toEqual([{ dataset: 'misc', domain: 'Purchasing' }]);
    expect(puts[0].body.domains).toEqual([{ name: 'Sales' }, { name: 'Purchasing' }]);
  });

  it('moves the selected datasets to another domain in one write', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole('combobox', { name: 'Domain of misc' });
    expect(screen.queryByRole('button', { name: /Move selected/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /orders/ }));
    await user.click(screen.getByRole('checkbox', { name: /misc/ }));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Move selected to…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move 2 datasets to…' });
    await user.click(within(dialog).getByRole('radio', { name: 'Purchasing' }));
    await user.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.assignments).toEqual([
      { dataset: 'orders', domain: 'Purchasing' },
      { dataset: 'misc', domain: 'Purchasing' },
    ]);
    await waitFor(() => expect(screen.queryByText('2 selected')).not.toBeInTheDocument());
  });

  it('shows the problems of a 422 and keeps the screen', async () => {
    putAnswer = () => HttpResponse.json({ code: 'DOMAINS_INVALID', message: 'Invalid', details: { problems: [{ message: 'Name too long' }, { message: 'Duplicate' }] } }, { status: 422 });
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Accept all' }));
    expect(await screen.findByText('Name too long. Duplicate.')).toBeInTheDocument();
  });

  it('on a stale version says so, offers Reload, and reloads the page and the tab', async () => {
    putAnswer = () => HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 });
    const user = userEvent.setup();
    const { onReload } = renderTab();
    await user.click(await screen.findByRole('button', { name: 'Accept all' }));
    expect(await screen.findByText(/Someone changed this model since you opened it/)).toBeInTheDocument();
    const before = gets;
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalled();
    await waitFor(() => expect(gets).toBeGreaterThan(before));
  });
});

describe('DomainsTab filters and search', () => {
  it('filters by domain chip, unassigned chip and search', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole('combobox', { name: 'Domain of misc' });
    const group = screen.getByRole('group', { name: 'Filter datasets by domain' });
    expect(within(group).getByRole('button', { name: 'All · 4' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(group).getByRole('button', { name: 'Purchasing · 1' }));
    expect(screen.queryByRole('combobox', { name: 'Domain of orders' })).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Domain of vendors' })).toBeInTheDocument();
    await user.click(within(group).getByRole('button', { name: 'Unassigned · 1' }));
    expect(screen.getByRole('combobox', { name: 'Domain of misc' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Domain of vendors' })).not.toBeInTheDocument();
    await user.click(within(group).getByRole('button', { name: 'All · 4' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search datasets by name' }), 'CUST');
    expect(screen.getByRole('combobox', { name: 'Domain of customers' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Domain of orders' })).not.toBeInTheDocument();
    await user.clear(screen.getByRole('searchbox', { name: 'Search datasets by name' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search datasets by name' }), 'nothing-here');
    expect(screen.getByText('No datasets match')).toBeInTheDocument();
  });

  it('opens on ?domain= and on ?unassigned=1', async () => {
    const first = renderTab({ route: '/m?domain=purchasing' });
    await screen.findByRole('combobox', { name: 'Domain of vendors' });
    expect(screen.queryByRole('combobox', { name: 'Domain of orders' })).not.toBeInTheDocument();
    first.unmount();
    renderTab({ route: '/m?unassigned=1' });
    await screen.findByRole('combobox', { name: 'Domain of misc' });
    expect(screen.queryByRole('combobox', { name: 'Domain of vendors' })).not.toBeInTheDocument();
  });

  it('clicking a card count shows that domain', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole('heading', { name: 'Sales' });
    await user.click(within(card('Purchasing')).getByRole('button', { name: 'Show the 1 dataset of Purchasing' }));
    expect(screen.queryByRole('combobox', { name: 'Domain of orders' })).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Domain of vendors' })).toBeInTheDocument();
  });

  it('pages 50 rows at a time', async () => {
    view = makeView({
      domains: [{ name: 'Sales', description: '', origin: 'schema', status: 'accepted', datasetCount: 120 }],
      unassignedCount: 0,
      datasets: Array.from({ length: 120 }, (_, i) => ds(`t${String(i).padStart(3, '0')}`, 'Sales')),
    });
    const user = userEvent.setup();
    renderTab();
    await screen.findByText('1–50 of 120');
    expect(screen.getAllByRole('combobox', { name: /^Domain of / })).toHaveLength(50);
    await user.click(within(screen.getByRole('navigation', { name: 'Pages of datasets' })).getByRole('button', { name: 'Go to page 3' }));
    expect(await screen.findByText('101–120 of 120')).toBeInTheDocument();
    expect(screen.getAllByRole('combobox', { name: /^Domain of / })).toHaveLength(20);
  });
});

describe('DomainsTab without permission', () => {
  it('is read-only: no pickers, buttons or checkboxes, the domain as text', async () => {
    renderTab({ canWrite: false, canGenerate: false });
    await screen.findByRole('heading', { name: 'Sales' });
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    for (const name of [/Accept/, /^Edit /, /More actions/, 'New domain', 'Suggest again']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getAllByText('Purchasing').length).toBeGreaterThan(0);
  });

  it('hides Suggest again without generate, or without write', async () => {
    const first = renderTab({ canWrite: true, canGenerate: false });
    await screen.findByRole('heading', { name: 'Sales' });
    expect(screen.queryByRole('button', { name: 'Suggest again' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New domain' })).toBeInTheDocument();
    first.unmount();
    renderTab({ canWrite: false, canGenerate: true });
    await screen.findByRole('heading', { name: 'Sales' });
    expect(screen.queryByRole('button', { name: 'Suggest again' })).not.toBeInTheDocument();
  });
});

describe('DomainsTab suggestions', () => {
  async function openReview() {
    const user = userEvent.setup();
    const utils = renderTab();
    await user.click(await screen.findByRole('button', { name: 'Suggest again' }));
    const confirm = await confirmDialog();
    await user.click(within(confirm).getByRole('button', { name: 'Suggest' }));
    const dialog = await screen.findByRole('dialog', { name: 'Review the suggested domains' });
    return { user, dialog, ...utils };
  }

  it('asks for confirmation first and spends nothing when cancelled', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Suggest again' }));
    const confirm = await confirmDialog();
    expect(within(confirm).getByText(/uses AI tokens/)).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: /cancel/i }));
    expect(suggests).toBe(0);
  });

  it('reviews, ticks by default, and applies only the ticked in ONE write; nothing is written before', async () => {
    const { user, dialog } = await openReview();
    expect(puts).toHaveLength(0);
    // misc has no domain: ticked. vendors sits in an accepted domain: not ticked, "Kept"
    expect(within(dialog).getByRole('checkbox', { name: 'Move misc to Finance' })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Move vendors to Finance' })).not.toBeChecked();
    expect(within(dialog).getByText('Kept')).toBeInTheDocument();
    expect(within(dialog).getByText('New domain')).toBeInTheDocument();
    expect(within(dialog).getByText('1 dataset stays where it is.', { exact: false })).toBeInTheDocument();
    expect(within(dialog).getByText('1 of 2 changes selected')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('checkbox', { name: 'Select every change of Finance' }));
    expect(within(dialog).getByRole('checkbox', { name: 'Move vendors to Finance' })).toBeChecked();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Move misc to Finance' }));
    await user.click(within(dialog).getByRole('button', { name: 'Apply selected' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].ifMatch).toBe('"7"');
    expect(puts[0].body.assignments).toEqual([{ dataset: 'vendors', domain: 'Finance', reason: 'Pays suppliers' }]);
    expect(puts[0].body.domains).toEqual([{ name: 'Sales' }, { name: 'Purchasing' }, { name: 'Finance', description: 'Money', origin: 'ai' }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('Cancel writes nothing', async () => {
    const { user, dialog } = await openReview();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(puts).toHaveLength(0);
  });

  it('disables Apply when nothing is ticked', async () => {
    const { user, dialog } = await openReview();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Move misc to Finance' }));
    expect(within(dialog).getByRole('button', { name: 'Apply selected' })).toBeDisabled();
  });

  it('says there is nothing to change when the suggestion matches', async () => {
    suggestAnswer = () => HttpResponse.json({ data: suggestionOf({ datasets: [{ ...ds('orders', 'Sales'), currentDomain: 'Sales' }] }) });
    const { dialog } = await openReview();
    expect(within(dialog).getByText(/nothing to change/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Apply selected' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('shows the fallback sentence when the schemas were used', async () => {
    suggestAnswer = () =>
      HttpResponse.json({ data: suggestionOf({ report: { answer: 'schema_only', suggested: 2, fromSchema: 2, fromAi: 0, unassignedDatasets: 0, droppedNames: 0, fallback: 'llm_error' } }) });
    const { dialog } = await openReview();
    expect(within(dialog).getByText('The AI could not suggest domains, so the database schemas were used.')).toBeInTheDocument();
  });

  it('says so when the step was skipped and when it failed', async () => {
    const user = userEvent.setup();
    suggestAnswer = () => HttpResponse.json({ data: suggestionOf({ report: { answer: 'failed', suggested: 0, fromSchema: 0, fromAi: 0, unassignedDatasets: 4, droppedNames: 0 } }) });
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Suggest again' }));
    await user.click(within(await confirmDialog()).getByRole('button', { name: 'Suggest' }));
    expect(await screen.findByText(/could not suggest domains, and the datasets have no database schema/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Review the suggested domains' })).not.toBeInTheDocument();
  });

  it('explains LLM_NOT_CONFIGURED, with a link only for an LLM administrator', async () => {
    suggestAnswer = () => HttpResponse.json({ code: 'LLM_NOT_CONFIGURED', message: 'none' }, { status: 409 });
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Suggest again' }));
    await user.click(within(await confirmDialog()).getByRole('button', { name: 'Suggest' }));
    expect(await screen.findByText(/No AI provider is set up/)).toBeInTheDocument();
    expect(screen.getByText(/Ask an administrator to add one/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Add a provider' })).not.toBeInTheDocument();
  });

  it('offers Add a provider to a user who can manage providers', async () => {
    suggestAnswer = () => HttpResponse.json({ code: 'LLM_NOT_CONFIGURED', message: 'none' }, { status: 409 });
    const user = userEvent.setup();
    renderTab({ user: { ...writer, permissions: [...writer.permissions, 'llm_providers:write'] } });
    await user.click(await screen.findByRole('button', { name: 'Suggest again' }));
    await user.click(within(await confirmDialog()).getByRole('button', { name: 'Suggest' }));
    expect(await screen.findByRole('link', { name: 'Add a provider' })).toBeInTheDocument();
  });

  it('words a 429 with the wait', async () => {
    suggestAnswer = () => HttpResponse.json({ code: 'RATE_LIMITED', message: 'slow', details: { retryAfterSeconds: 12.2 } }, { status: 429 });
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Suggest again' }));
    await user.click(within(await confirmDialog()).getByRole('button', { name: 'Suggest' }));
    expect(await screen.findByText('You asked for suggestions too many times. Try again in 13 seconds.')).toBeInTheDocument();
  });
});

describe('DomainsTab accessibility', () => {
  it('every button has an accessible name and dialogs have titles', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole('heading', { name: 'Sales' });
    for (const b of screen.getAllByRole('button')) {
      expect((b.getAttribute('aria-label') ?? b.textContent ?? '').trim()).not.toBe('');
    }
    await user.click(screen.getByRole('button', { name: 'New domain' }));
    expect(await screen.findByRole('dialog', { name: 'New domain' })).toBeInTheDocument();
  });

  it('lays out as cards on a phone with full-screen dialogs', async () => {
    restore();
    restore = mockViewportWidth(390);
    const user = userEvent.setup();
    renderTab();
    expect(await screen.findByRole('combobox', { name: 'Domain of orders' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'New domain' }));
    const dialog = await screen.findByRole('dialog', { name: 'New domain' });
    expect(dialog.closest('.MuiDialog-root')?.querySelector('.MuiDialog-paperFullScreen')).toBeInTheDocument();
  });
});
