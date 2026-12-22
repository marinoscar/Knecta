import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));

import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { DomainsView } from '../../../components/ontologies/business/DomainsView';
import type { BusinessDomainSuggestion, BusinessSummary, ConceptDomainSuggestion } from '../../../services/businessOntology';

const att = { none: 0, partial: 0, conflicting: 0 };
const summary: BusinessSummary = {
  concepts: 10, valueTypes: 0, attributes: 0, links: 0,
  domains: [
    { name: 'Sales', concepts: 5, attention: att },
    { name: 'People', concepts: 3, attention: att },
    { name: 'Unassigned', concepts: 2, attention: att },
  ],
  domainLinks: [], status: { mapped: 10, partial: 0, conflicting: 0, none: 0 }, notConnected: 0, calculated: 0,
};
const emptySummary: BusinessSummary = { ...summary, domains: [{ name: 'Unassigned', concepts: 10, attention: att }] };
const toolbarProps = { view: 'business' as const, entry: 'domains' as const, availableEntries: ['domains', 'explore', 'browse'] as const };

const s = (concept: string, domain: string, currentDomain: string | null = null, over: Partial<ConceptDomainSuggestion> = {}): ConceptDomainSuggestion => ({
  concept, displayName: null, currentDomain, domain, reason: `Reason ${concept}`, source: 'ai', newDomain: false, ...over,
});

let posts: { path: string; ifMatch: string | null; body: any }[];
let layerVersion: number;
let failAt: number | null;
let suggestAnswer: (() => Response) | null;
let suggestion: BusinessDomainSuggestion;
let modelDomains: number;
let restore: () => void;
let ontologyDomains: Array<{ name: string; concepts: number }>;

beforeEach(() => {
  resetCytoscapeMock();
  posts = [];
  layerVersion = 4;
  failAt = null;
  suggestAnswer = null;
  modelDomains = 2;
  ontologyDomains = [{ name: 'Sales', concepts: 5 }, { name: 'People', concepts: 3 }];
  suggestion = {
    layerVersion: 4,
    suggestions: [s('Order', 'Sales', null, { source: 'semantic_model', reason: null }), s('Vendor', 'Purchasing', null, { newDomain: true }), s('Staff', 'People', 'Sales')],
    unassigned: ['Lost'],
    domains: [{ name: 'Sales', existing: true, concepts: 5 }, { name: 'Purchasing', existing: false, concepts: 0 }, { name: 'People', existing: true, concepts: 3 }],
    report: { fromModel: 1, fromAi: 2, dropped: 0 },
    usage: { promptTokens: 1, completionTokens: 1 },
  };
  restore = mockViewportWidth(1400);
  const write = (path: string, extra?: (body: any) => Record<string, unknown>) =>
    http.post(`*/api/ontologies/:id/business/domains/${path}`, async ({ request }) => {
      const body = await request.json();
      posts.push({ path, ifMatch: request.headers.get('If-Match'), body });
      if (failAt !== null && posts.length === failAt) return HttpResponse.json({ code: 'CONFLICT', message: 'stale', details: { reason: 'stale' } }, { status: 409 });
      layerVersion += 1;
      return HttpResponse.json({ data: { layerVersion, changed: Array.isArray((body as any).concepts) ? (body as any).concepts.length : 3, domains: ontologyDomains, ...(extra?.(body) ?? {}) } });
    });
  server.use(
    http.get('*/api/ontologies/:id/business/domains', () => HttpResponse.json({ data: { layerVersion, domains: ontologyDomains, unassigned: 2 } })),
    write('assign'),
    write('rename'),
    write('remove'),
    http.post('*/api/ontologies/:id/business/domains/suggest', async ({ request }) => {
      posts.push({ path: 'suggest', ifMatch: null, body: await request.json() });
      return suggestAnswer ? suggestAnswer() : HttpResponse.json({ data: suggestion });
    }),
    http.post('*/api/ontologies/:id/business/seed', async ({ request }) => {
      posts.push({ path: 'seed', ifMatch: null, body: await request.json() });
      return HttpResponse.json({ data: { mode: 'fill_domains', dryRun: false, filled: 4, alreadyAssigned: 1, noDatasetDomain: 2, layerVersion: 9 } });
    }),
    http.get('*/api/semantic-models/:id/domains', () =>
      HttpResponse.json({ data: { modelVersion: 1, domains: Array.from({ length: modelDomains }, (_, i) => ({ name: `D${i}`, description: '', origin: 'schema', status: 'accepted', datasetCount: 1 })), unassignedCount: 0, datasets: [] } }),
    ),
  );
});
afterEach(() => restore());

function renderView(props: Partial<React.ComponentProps<typeof DomainsView>> = {}) {
  const onOpenDomain = vi.fn();
  const onDomainsChanged = vi.fn();
  render(<DomainsView summary={summary} onOpenDomain={onOpenDomain} toolbarProps={toolbarProps} ontologyId="o1" canWrite semanticModelId="sm1" onDomainsChanged={onDomainsChanged} {...props} />);
  return { onOpenDomain, onDomainsChanged };
}

const toolbar = () => screen.getByRole('toolbar', { name: 'Graph tools' });
const writes = () => posts.filter((p) => p.path !== 'suggest' && p.path !== 'seed');

describe('Domains view: editing (SMQ.21)', () => {
  it('offers Suggest domains and Edit domains to a writer, and "Use the semantic model\'s domains" only when the model has domains', async () => {
    renderView();
    expect(await within(toolbar()).findByRole('button', { name: 'Suggest domains' })).toBeInTheDocument();
    expect(await within(toolbar()).findByRole('button', { name: "Use the semantic model's domains" })).toBeInTheDocument();
    expect(within(toolbar()).getByRole('button', { name: 'Edit domains' })).toBeInTheDocument();
  });

  it('hides the model-domains action when the semantic model has none', async () => {
    modelDomains = 0;
    renderView();
    await within(toolbar()).findByRole('button', { name: 'Suggest domains' });
    await new Promise((r) => setTimeout(r, 100));
    expect(within(toolbar()).queryByRole('button', { name: "Use the semantic model's domains" })).not.toBeInTheDocument();
  });

  it('shows none of the write controls without ontologies:write', async () => {
    renderView({ canWrite: false });
    await screen.findByRole('toolbar', { name: 'Graph tools' });
    for (const name of ['Suggest domains', "Use the semantic model's domains", 'Edit domains']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('Use the semantic model\'s domains asks first, calls seed fill_domains and words the result', async () => {
    const user = userEvent.setup();
    const { onDomainsChanged } = renderView();
    await user.click(await within(toolbar()).findByRole('button', { name: "Use the semantic model's domains" }));
    const confirm = await screen.findByRole('dialog');
    expect(posts).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Use these domains' }));
    await waitFor(() => expect(posts.find((p) => p.path === 'seed')?.body).toEqual({ mode: 'fill_domains' }));
    expect(await screen.findByText('4 concepts took the domain of their dataset. 1 concept already had a domain. 2 concepts have no dataset domain.')).toBeInTheDocument();
    expect(onDomainsChanged).toHaveBeenCalled();
  });

  it('cancelling the confirmation calls nothing', async () => {
    const user = userEvent.setup();
    renderView();
    await user.click(await within(toolbar()).findByRole('button', { name: "Use the semantic model's domains" }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /cancel/i }));
    expect(posts).toHaveLength(0);
  });

  describe('Edit domains dialog', () => {
    async function openMenu(user: ReturnType<typeof userEvent.setup>, domain: string) {
      await user.click(await within(toolbar()).findByRole('button', { name: 'Edit domains' }));
      const dialog = await screen.findByRole('dialog', { name: 'Edit domains' });
      await user.click(within(dialog).getByRole('button', { name: `Actions for ${domain}` }));
      return dialog;
    }

    it('renames a domain with the layer version', async () => {
      const user = userEvent.setup();
      renderView();
      await waitFor(() => undefined);
      await openMenu(user, 'Sales');
      await user.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
      const rename = await screen.findByRole('dialog', { name: 'Rename Sales' });
      const name = within(rename).getByLabelText(/Name/);
      await user.clear(name);
      await user.type(name, 'Revenue');
      await user.click(within(rename).getByRole('button', { name: 'Rename' }));
      await waitFor(() => expect(writes()).toHaveLength(1));
      expect(writes()[0]).toMatchObject({ path: 'rename', ifMatch: '"4"', body: { from: 'Sales', to: 'Revenue' } });
      expect(await screen.findByText('Sales renamed to Revenue.')).toBeInTheDocument();
    });

    it('renaming onto an existing name says Merge and merges', async () => {
      const user = userEvent.setup();
      renderView();
      await openMenu(user, 'Sales');
      await user.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
      const rename = await screen.findByRole('dialog', { name: 'Rename Sales' });
      const name = within(rename).getByLabelText(/Name/);
      await user.clear(name);
      await user.type(name, 'people');
      expect(within(rename).getByText(/People is already a domain. Saving merges the two/)).toBeInTheDocument();
      await user.click(within(rename).getByRole('button', { name: 'Merge' }));
      await waitFor(() => expect(writes()).toHaveLength(1));
      expect(writes()[0].body).toEqual({ from: 'Sales', to: 'People' });
      expect(await screen.findByText(/Sales merged into People\./)).toBeInTheDocument();
    });

    it('refuses Unassigned and an empty name without calling the API', async () => {
      const user = userEvent.setup();
      renderView();
      await openMenu(user, 'Sales');
      await user.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
      const rename = await screen.findByRole('dialog', { name: 'Rename Sales' });
      const name = within(rename).getByLabelText(/Name/);
      await user.clear(name);
      await user.type(name, 'unassigned');
      await user.click(within(rename).getByRole('button', { name: 'Rename' }));
      expect(await within(rename).findByText(/means no domain/)).toBeInTheDocument();
      expect(writes()).toHaveLength(0);
    });

    it('Merge into… picks another domain and writes a rename onto it', async () => {
      const user = userEvent.setup();
      renderView();
      await openMenu(user, 'Sales');
      await user.click(await screen.findByRole('menuitem', { name: 'Merge into…' }));
      const pick = await screen.findByRole('dialog', { name: 'Merge Sales into another domain' });
      expect(within(pick).queryByRole('radio', { name: 'Sales' })).not.toBeInTheDocument();
      await user.click(within(pick).getByRole('radio', { name: 'People' }));
      await user.click(within(pick).getByRole('button', { name: 'Merge' }));
      await waitFor(() => expect(writes()).toHaveLength(1));
      expect(writes()[0]).toMatchObject({ path: 'rename', body: { from: 'Sales', to: 'People' } });
    });

    it('Remove domain… asks first, then removes; no concept is deleted', async () => {
      const user = userEvent.setup();
      renderView();
      await openMenu(user, 'People');
      await user.click(await screen.findByRole('menuitem', { name: 'Remove domain…' }));
      const confirm = await screen.findByRole('dialog', { name: 'Remove People?' });
      expect(within(confirm).getByText(/Its 3 concepts become Unassigned. No concept is deleted./)).toBeInTheDocument();
      expect(writes()).toHaveLength(0);
      await user.click(within(confirm).getByRole('button', { name: 'Remove domain' }));
      await waitFor(() => expect(writes()).toHaveLength(1));
      expect(writes()[0]).toMatchObject({ path: 'remove', ifMatch: '"4"', body: { domain: 'People' } });
    });

    it('a stale answer is worded, and the domains are read again', async () => {
      failAt = 1;
      const user = userEvent.setup();
      const { onDomainsChanged } = renderView();
      await openMenu(user, 'People');
      await user.click(await screen.findByRole('menuitem', { name: 'Remove domain…' }));
      await user.click(within(await screen.findByRole('dialog', { name: 'Remove People?' })).getByRole('button', { name: 'Remove domain' }));
      expect(await screen.findByText(/Someone else changed this business model/)).toBeInTheDocument();
      expect(onDomainsChanged).toHaveBeenCalled();
    });
  });

  describe('Suggest domains', () => {
    async function openReview(user: ReturnType<typeof userEvent.setup>) {
      await user.click(await within(toolbar()).findByRole('button', { name: 'Suggest domains' }));
      const scope = await screen.findByRole('dialog', { name: 'Suggest domains with AI' });
      return scope;
    }

    it('asks for a scope (radios) and sends it; nothing is written', async () => {
      const user = userEvent.setup();
      renderView();
      const scope = await openReview(user);
      expect(within(scope).getByRole('radio', { name: 'Only concepts without a domain' })).toBeChecked();
      await user.click(within(scope).getByRole('radio', { name: 'All concepts' }));
      await user.click(within(scope).getByRole('button', { name: 'Suggest' }));
      const review = await screen.findByRole('dialog', { name: 'Review the suggested domains' });
      expect(posts.find((p) => p.path === 'suggest')?.body).toEqual({ scope: 'all' });
      expect(writes()).toHaveLength(0);
      expect(review).toBeInTheDocument();
    });

    it('shows sections with New / From the semantic model / Suggested by AI chips and default ticks', async () => {
      const user = userEvent.setup();
      renderView();
      await user.click(within(await openReview(user)).getByRole('button', { name: 'Suggest' }));
      const review = await screen.findByRole('dialog', { name: 'Review the suggested domains' });
      expect(within(review.querySelector('[aria-label="Purchasing"]') as HTMLElement).getByText('New')).toBeInTheDocument();
      expect(within(review).getByText('From the semantic model')).toBeInTheDocument();
      expect(within(review).getAllByText('Suggested by AI').length).toBe(2);
      // No domain -> ticked; has a domain -> not ticked and says it stays
      expect(within(review).getByRole('checkbox', { name: 'Move Order to Sales' })).toBeChecked();
      expect(within(review).getByRole('checkbox', { name: 'Move Vendor to Purchasing' })).toBeChecked();
      expect(within(review).getByRole('checkbox', { name: 'Move Staff to People' })).not.toBeChecked();
      expect(within(review).getByText('It is in Sales now, so it stays there unless you tick this.')).toBeInTheDocument();
      expect(within(review).getByText('1 concept got no suggestion.', { exact: false })).toBeInTheDocument();
      expect(within(review).getByText('2 of 3 changes selected')).toBeInTheDocument();
    });

    it('applies ONE assign per target domain, in order, each with the version the one before returned', async () => {
      const user = userEvent.setup();
      const { onDomainsChanged } = renderView();
      await user.click(within(await openReview(user)).getByRole('button', { name: 'Suggest' }));
      const review = await screen.findByRole('dialog', { name: 'Review the suggested domains' });
      await user.click(within(review).getByRole('checkbox', { name: 'Select every change of People' }));
      await user.click(within(review).getByRole('button', { name: 'Apply selected' }));
      await waitFor(() => expect(writes()).toHaveLength(3));
      expect(writes().map((w) => [w.body.domain, w.body.concepts, w.ifMatch])).toEqual([
        ['Sales', ['Order'], '"4"'],
        ['Purchasing', ['Vendor'], '"5"'],
        ['People', ['Staff'], '"6"'],
      ]);
      expect(await screen.findByText('3 concepts placed in 3 domains.')).toBeInTheDocument();
      expect(onDomainsChanged).toHaveBeenCalled();
    });

    it('a failure midway stops and reports what was applied and what was not', async () => {
      failAt = 3; // posts count the suggestion first: the second assign
      const user = userEvent.setup();
      renderView();
      await user.click(within(await openReview(user)).getByRole('button', { name: 'Suggest' }));
      const review = await screen.findByRole('dialog', { name: 'Review the suggested domains' });
      await user.click(within(review).getByRole('checkbox', { name: 'Select every change of People' }));
      await user.click(within(review).getByRole('button', { name: 'Apply selected' }));
      expect(await screen.findByText(/Applied: Sales\. Not applied: Purchasing, People\./)).toBeInTheDocument();
      // Stopped: the third write never happened
      expect(writes()).toHaveLength(2);
    });

    it('Cancel writes nothing', async () => {
      const user = userEvent.setup();
      renderView();
      await user.click(within(await openReview(user)).getByRole('button', { name: 'Suggest' }));
      const review = await screen.findByRole('dialog', { name: 'Review the suggested domains' });
      await user.click(within(review).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(writes()).toHaveLength(0);
    });

    it('shows the truncated note', async () => {
      suggestion = { ...suggestion, report: { fromModel: 0, fromAi: 3, dropped: 0, truncated: true, remaining: 800 } };
      const user = userEvent.setup();
      renderView();
      await user.click(within(await openReview(user)).getByRole('button', { name: 'Suggest' }));
      expect(await screen.findByText('Showing the first 400 concepts. 800 more are left; run it again after applying.')).toBeInTheDocument();
    });

    it('explains LLM_NOT_CONFIGURED and a 429', async () => {
      suggestAnswer = () => HttpResponse.json({ code: 'LLM_NOT_CONFIGURED', message: 'none' }, { status: 409 });
      const user = userEvent.setup();
      renderView();
      await user.click(within(await openReview(user)).getByRole('button', { name: 'Suggest' }));
      expect(await screen.findByText(/No AI provider is set up, so domains cannot be suggested/)).toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: 'Review the suggested domains' })).not.toBeInTheDocument();
    });

    it('words a 429 with the wait', async () => {
      suggestAnswer = () => HttpResponse.json({ code: 'RATE_LIMITED', message: 'slow', details: { retryAfterSeconds: 30 } }, { status: 429 });
      const user = userEvent.setup();
      renderView();
      await user.click(within(await openReview(user)).getByRole('button', { name: 'Suggest' }));
      expect(await screen.findByText('You asked for suggestions too many times. Try again in 30 seconds.')).toBeInTheDocument();
    });
  });

  describe('no domains yet', () => {
    it('shows the empty state with Suggest domains for a writer, and Browse', async () => {
      const user = userEvent.setup();
      const { onOpenDomain } = renderView({ summary: emptySummary });
      expect(await screen.findByText('No domains yet')).toBeInTheDocument();
      const empty = screen.getByText('No domains yet').closest('div')!.parentElement!;
      expect(within(empty).getByRole('button', { name: 'Suggest domains' })).toBeInTheDocument();
      await user.click(within(empty).getByRole('button', { name: 'Browse the concepts' }));
      expect(onOpenDomain).toHaveBeenCalledWith('Unassigned');
    });

    it('offers no Suggest domains to a reader', async () => {
      renderView({ summary: emptySummary, canWrite: false });
      await screen.findByText('No domains yet');
      expect(screen.queryByRole('button', { name: 'Suggest domains' })).not.toBeInTheDocument();
      expect(screen.getByText(/Browse them as a list instead/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Browse the concepts' })).toBeInTheDocument();
    });
  });

  describe('on a phone', () => {
    beforeEach(() => {
      restore();
      restore = mockViewportWidth(390);
    });

    it('lists the domains, opens Unassigned as Browse, and gives each real domain an actions button', async () => {
      const user = userEvent.setup();
      const { onOpenDomain } = renderView();
      const nav = await screen.findByRole('navigation', { name: 'Domains' });
      await user.click(within(nav).getByRole('button', { name: 'Browse the 2 concepts without a domain' }));
      expect(onOpenDomain).toHaveBeenCalledWith('Unassigned');
      expect(within(nav).getByRole('button', { name: 'Actions for Sales' })).toBeInTheDocument();
      expect(within(nav).getByRole('button', { name: 'Actions for People' })).toBeInTheDocument();
      expect(within(nav).queryByRole('button', { name: 'Actions for Unassigned' })).not.toBeInTheDocument();
    });

    it('a reader gets the list without actions', async () => {
      renderView({ canWrite: false });
      const nav = await screen.findByRole('navigation', { name: 'Domains' });
      expect(within(nav).queryByRole('button', { name: /^Actions for/ })).not.toBeInTheDocument();
      expect(within(nav).getByRole('button', { name: 'Explore Sales, 5 concepts' })).toBeInTheDocument();
    });
  });
});
