/**
 * The scale views of the business graph (BO.12): Domains, Overview, Explore
 * with search, and Browse, on a small fixture and on the generated
 * 3,000-concept ontology (mocked API).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useLocation } from 'react-router-dom';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('../../../services/businessOntology', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/businessOntology')>();
  return {
    ...actual,
    getBusinessModel: vi.fn(),
    getBusinessSummary: vi.fn(),
    getBusinessOverview: vi.fn(),
    getMostConnectedConcept: vi.fn(),
    getNeighbourhood: vi.fn(),
    listConcepts: vi.fn(),
    getHierarchy: vi.fn(),
    searchBusiness: vi.fn(),
    seedBusinessModel: vi.fn(),
  };
});

import { render } from '../../utils/test-utils';
import { ApiError } from '../../../services/api';
import {
  getBusinessModel,
  getBusinessOverview,
  getBusinessSummary,
  getHierarchy,
  getMostConnectedConcept,
  getNeighbourhood,
  listConcepts,
  searchBusiness,
} from '../../../services/businessOntology';
import type { BusinessModelSummary, BusinessSummary } from '../../../services/businessOntology';
import { OntologyGraphPanel } from '../../../components/ontologies/business/OntologyGraphPanel';
import { DomainsView } from '../../../components/ontologies/business/DomainsView';
import { OverviewView } from '../../../components/ontologies/business/OverviewView';
import { computeOverviewLayout, overviewBounds } from '../../../components/ontologies/business/overviewLayout';
import { MAX_NAMES_IN_VIEW } from '../../../components/ontologies/business/overviewModel';
import { BrowseView } from '../../../components/ontologies/business/BrowseView';
import type { BrowseState } from '../../../components/ontologies/business/BrowseView';
import { SEARCH_DEBOUNCE_MS } from '../../../components/ontologies/business/BusinessSearchField';
import { EXPLORE_CANVAS_CAP } from '../../../components/ontologies/business/exploreModel';
import { lastCy, resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import {
  LARGE_CONCEPTS,
  TWO_PARENT_CONCEPT,
  largeHierarchy,
  largeList,
  largeName,
  largeNeighbourhood,
  largeOverview,
  largeSearch,
  largeSummary,
} from '../../fixtures/largeBusinessOntology';
import { salesNeighbourhood } from '../../fixtures/businessNeighbourhood';
import { ownerOverview } from '../../fixtures/ownerOverview';

const toolbarProps = { view: 'business' as const, entry: 'domains' as const, availableEntries: ['domains', 'explore', 'browse'] as const };

const smallSummary: BusinessSummary = {
  concepts: 9,
  valueTypes: 2,
  attributes: 30,
  links: 8,
  domains: [
    { name: 'Sales', concepts: 5, attention: { none: 1, partial: 0, conflicting: 1 } },
    { name: 'People', concepts: 3, attention: { none: 0, partial: 0, conflicting: 0 } },
    { name: 'Unassigned', concepts: 1, attention: { none: 0, partial: 0, conflicting: 0 } },
  ],
  domainLinks: [{ from: 'People', to: 'Sales', count: 2 }],
  status: { mapped: 6, partial: 1, conflicting: 1, none: 1 },
  notConnected: 1,
  calculated: 0,
};

function model(entityTypes: number): BusinessModelSummary {
  return {
    ontologyId: 'o1',
    exists: true,
    name: 'Upstream',
    description: null,
    specVersion: '0.3.0.dev0',
    version: 3,
    counts: { concepts: entityTypes + 40, entityTypes, valueTypes: 40, relationships: 3000, mappings: 2000 },
    updatedAt: null,
  };
}

function Location() {
  const location = useLocation();
  return <output data-testid="location">{location.search}</output>;
}
const search = () => new URLSearchParams(screen.getByTestId('location').textContent ?? '');

function renderPanel(route = '/ontologies/o1') {
  return render(
    <>
      <OntologyGraphPanel ontologyId="o1" canWrite={false} graph={null} />
      <Location />
    </>,
    { wrapperOptions: { route } },
  );
}

beforeEach(() => {
  resetCytoscapeMock();
  vi.clearAllMocks();
  vi.mocked(getBusinessModel).mockResolvedValue(model(LARGE_CONCEPTS));
  vi.mocked(getBusinessSummary).mockResolvedValue(largeSummary());
  vi.mocked(getBusinessOverview).mockResolvedValue(largeOverview());
  vi.mocked(getMostConnectedConcept).mockImplementation(async (_id, domain) => {
    const page = largeList({ sort: 'degree', pageSize: 1, type: 'entity', domain });
    return page.items[0]?.name ?? null;
  });
  vi.mocked(getNeighbourhood).mockImplementation(async (_id, name, query) => largeNeighbourhood(name, query));
  vi.mocked(listConcepts).mockImplementation(async (_id, query) => largeList(query));
  vi.mocked(getHierarchy).mockImplementation(async (_id, parent, limit) => largeHierarchy(parent, limit));
  vi.mocked(searchBusiness).mockImplementation(async (_id, query) => largeSearch(query.q));
});

describe('Domains', () => {
  it('renders 12 bubbles for the large ontology, with links between domains', () => {
    render(<DomainsView summary={largeSummary()} onOpenDomain={vi.fn()} toolbarProps={toolbarProps} />);
    const cy = lastCy();
    const bubbles = cy.store.filter((e) => e.data.kind === 'domain');
    expect(bubbles).toHaveLength(12);
    expect(cy.store.filter((e) => e.data.kind === 'domainLink').length).toBeGreaterThan(0);
    expect(screen.getByText('12 domains \u00b7 3,000 concepts')).toBeInTheDocument();
  });

  it('flags a domain needing attention and opens a domain on click (small fixture)', () => {
    const onOpenDomain = vi.fn();
    render(<DomainsView summary={smallSummary} onOpenDomain={onOpenDomain} toolbarProps={toolbarProps} />);
    const cy = lastCy();
    expect(cy.store.filter((e) => e.data.kind === 'domain')).toHaveLength(3);
    expect(cy.node('d:Sales')!.data.label).toBe('Sales\n5 concepts');
    expect(cy.node('d:Sales:attention')!.data.label).toBe('1 without data \u00b7 1 conflict');
    expect(cy.node('d:People:attention')).toBeUndefined();
    cy.tapNode('d:People');
    expect(onOpenDomain).toHaveBeenCalledWith('People');
    // The same domains as buttons for the keyboard.
    fireEvent.click(screen.getByRole('button', { name: 'Explore Sales, 5 concepts' }));
    expect(onOpenDomain).toHaveBeenCalledWith('Sales');
  });

  it('is where an ontology of more than 60 concepts opens, and a domain opens Explore filtered to it', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Domains' })).toHaveAttribute('aria-pressed', 'true'));
    await waitFor(() => expect(lastCy().store.filter((e) => e.data.kind === 'domain')).toHaveLength(12));
    act(() => lastCy().tapNode('d:Production'));
    await waitFor(() => expect(search().get('entry')).toBe('explore'));
    expect(search().get('domain')).toBe('Production');
    await waitFor(() => expect(getMostConnectedConcept).toHaveBeenCalledWith('o1', 'Production'));
    await screen.findByText(/Domain: Production/);
    const cy = lastCy();
    await waitFor(() => expect(cy.store.some((e) => e.data.kind === 'concept')).toBe(true));
    const centre = String(vi.mocked(getNeighbourhood).mock.calls.at(-1)![1]);
    const drawn = cy.store.filter((e) => e.data.kind === 'concept');
    expect(drawn.every((e) => e.data.name === centre || e.data.domain === 'Production')).toBe(true);
  });

  it('opens Browse on the concepts without a domain from the "Unassigned" entry (SMQ.21)', async () => {
    vi.mocked(getBusinessModel).mockResolvedValue(model(LARGE_CONCEPTS));
    vi.mocked(getBusinessSummary).mockResolvedValue(smallSummary);
    renderPanel('/ontologies/o1?entry=domains');
    fireEvent.click(await screen.findByRole('button', { name: 'Browse the 1 concept without a domain' }));
    await waitFor(() => expect(search().get('entry')).toBe('browse'));
    expect(search().get('bdomain')).toBe('Unassigned');
    await waitFor(() => expect(listConcepts).toHaveBeenCalledWith('o1', expect.objectContaining({ domain: 'Unassigned', type: 'entity' })));
  });

  it('opens Explore for a small ontology', async () => {
    vi.mocked(getBusinessModel).mockResolvedValue(model(9));
    vi.mocked(getNeighbourhood).mockResolvedValue(salesNeighbourhood);
    renderPanel();
    await screen.findByText(`Showing ${salesNeighbourhood.concepts.length} of 9 concepts`);
    expect(screen.getByRole('button', { name: 'Explore' })).toHaveAttribute('aria-pressed', 'true');
    expect(getBusinessSummary).not.toHaveBeenCalled();
  });
});

describe('Overview', () => {
  it('draws 3,000 dots in 12 named domain blocks within a recorded time budget, and opens a dot in Explore', async () => {
    const onOpen = vi.fn();
    const started = performance.now();
    render(<OverviewView overview={largeOverview()} onOpenConcept={onOpen} toolbarProps={{ ...toolbarProps, entry: 'overview' }} />);
    await waitFor(() => expect(lastCy().store.filter((e) => e.data.kind === 'dot')).toHaveLength(LARGE_CONCEPTS));
    const ms = performance.now() - started;
    // Recorded budget for the large fixture in jsdom (layout plus element build): under 3 s.
    console.info(`overview of ${LARGE_CONCEPTS} concepts rendered in ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(3000);
    const cy = lastCy();
    const blocks = cy.store.filter((e) => e.data.kind === 'block');
    expect(blocks).toHaveLength(12);
    expect(blocks.map((b) => b.data.name)).toContain('Production');

    // Titles and names are HTML over the canvas: bring the whole drawing into the fake view.
    const bounds = overviewBounds(computeOverviewLayout(largeOverview(), 16 / 9, { show: 'dots' }));
    act(() => {
      cy.zoomLevel = Math.min(cy.viewWidth / bounds.x2, cy.viewHeight / bounds.y2);
      cy.panPos = { x: 0, y: 24 };
      cy.emit('render');
    });
    const layers = screen.getByTestId('overview-layers');
    await waitFor(() => expect(layers.querySelectorAll('[data-title]')).toHaveLength(12));
    expect([...layers.querySelectorAll('[data-title]')].map((t) => t.getAttribute('data-title'))).toContain('PRODUCTION');
    const names = layers.querySelectorAll('[data-name]');
    expect(names.length).toBeGreaterThan(0);
    expect(names.length).toBeLessThanOrEqual(MAX_NAMES_IN_VIEW);

    cy.tapNode('o:7');
    expect(onOpen).toHaveBeenCalledWith(largeName(7));
    expect(screen.getByText('3,000 of 3,000 concepts')).toBeInTheDocument();
  });

  it('is reached from the toolbar and writes its state to the URL', async () => {
    renderPanel('/ontologies/o1?entry=explore');
    fireEvent.click(await screen.findByRole('button', { name: 'Show every concept' }));
    await waitFor(() => expect(search().get('entry')).toBe('overview'));
    await waitFor(() => expect(getBusinessOverview).toHaveBeenCalled());
  });

  const pressed = (group: string, name: string) =>
    expect(within(screen.getByRole('group', { name: group })).getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
  const choose = (group: string, name: string) => fireEvent.click(within(screen.getByRole('group', { name: group })).getByRole('button', { name }));

  it('reads the arrangement and detail from the URL', async () => {
    vi.mocked(getBusinessOverview).mockResolvedValue(ownerOverview);
    renderPanel('/ontologies/o1?entry=overview&arrange=grid&show=dots');
    await screen.findByRole('group', { name: 'Arrange' });
    pressed('Arrange', 'Grid');
    pressed('Show', 'Dots');
  });

  it('writes them to the URL, and leaves the defaults out', async () => {
    vi.mocked(getBusinessOverview).mockResolvedValue(ownerOverview);
    // Unknown values fall back: by domain, and names for 13 concepts.
    renderPanel('/ontologies/o1?entry=overview&arrange=nope&show=nope');
    await screen.findByRole('group', { name: 'Arrange' });
    pressed('Arrange', 'Domain');
    pressed('Show', 'Names');

    choose('Arrange', 'Flow');
    await waitFor(() => expect(search().get('arrange')).toBe('flow'));
    choose('Show', 'Dots');
    await waitFor(() => expect(search().get('show')).toBe('dots'));
    expect(search().get('arrange')).toBe('flow');

    choose('Arrange', 'Domain');
    await waitFor(() => expect(search().has('arrange')).toBe(false));
    choose('Show', 'Names');
    await waitFor(() => expect(search().has('show')).toBe(false));
    expect(search().get('entry')).toBe('overview');
  });
});

describe('Explore', () => {
  async function typeSearch(text: string) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the ontology by meaning' }), { target: { value: text } });
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS + 10);
    });
    vi.useRealTimers();
  }

  it('never draws more than 150 cards, says how many of how many, and stops "Show more" at the cap', async () => {
    renderPanel(`/ontologies/o1?entry=explore&centre=${encodeURIComponent(largeName(0))}&depth=2`);
    await screen.findByText('Showing 60 of 3,000 concepts');
    expect(screen.getByText(/More around Concept 0000 not shown/)).toBeInTheDocument();
    const cards = () => lastCy().store.filter((e) => e.data.kind === 'concept' || e.data.kind === 'group').length;
    expect(cards()).toBe(60);

    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await screen.findByText('Showing 120 of 3,000 concepts');
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await screen.findByText('Showing 150 of 3,000 concepts');
    expect(cards()).toBeLessThanOrEqual(EXPLORE_CANVAS_CAP);
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
    expect(search().get('limit')).toBe('150');
    expect(vi.mocked(getNeighbourhood).mock.calls.every(([, , q]) => (q?.limit ?? 0) <= EXPLORE_CANVAS_CAP)).toBe(true);
  });

  it('changes the depth (1 to 3) through the URL', async () => {
    renderPanel(`/ontologies/o1?entry=explore&centre=${encodeURIComponent(largeName(0))}`);
    await screen.findByText(/Showing \d+ of 3,000 concepts/);
    fireEvent.click(screen.getByRole('button', { name: '3 hops' }));
    await waitFor(() => expect(search().get('depth')).toBe('3'));
    await waitFor(() => expect(vi.mocked(getNeighbourhood).mock.calls.at(-1)![2]).toMatchObject({ depth: 3 }));
  });

  it('searches by meaning, groups the results, and a relationship hit centres on its concept and highlights it', async () => {
    renderPanel(`/ontologies/o1?entry=explore&centre=${encodeURIComponent(largeName(0))}`);
    await screen.findByText(/Showing \d+ of 3,000 concepts/);
    await typeSearch('what do wells produce');
    await waitFor(() => expect(searchBusiness).toHaveBeenCalledWith('o1', expect.objectContaining({ q: 'what do wells produce' }), expect.anything()));
    const panel = await screen.findByRole('region', { name: 'Search results' });
    await within(panel).findByText('4 matches by meaning in 3,000 concepts');
    const groups = within(panel).getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(groups).toEqual(['Concepts', 'Relationships', 'KPIs', 'Rules']);
    expect(within(panel).getByText('Matched by a sentence')).toBeInTheDocument();
    // An ontology rule is not tied to a concept: it cannot centre the graph.
    expect(within(panel).getByRole('button', { name: /Volumes are never negative/ })).toBeDisabled();

    fireEvent.click(within(panel).getByRole('button', { name: /Concept 0010 links to Concept 0000/ }));
    await waitFor(() => expect(search().get('centre')).toBe(largeName(10)));
    expect(search().get('rel')).toBe(`${largeName(10)}.links_0000`);
    await waitFor(() => expect(vi.mocked(getNeighbourhood).mock.calls.at(-1)![1]).toBe(largeName(10)));
    await waitFor(() => {
      const hit = lastCy().store.filter((e) => String(e.classes ?? '').includes('search-hit'));
      expect(hit.map((e) => e.data.relationshipKey)).toEqual([`${largeName(10)}.links_0000`]);
    });
  });

  it('says "Showing name matches only" in lexical mode, and explains a rate limit', async () => {
    vi.mocked(searchBusiness).mockResolvedValueOnce(largeSearch('wells', 'lexical'));
    renderPanel(`/ontologies/o1?entry=explore&centre=${encodeURIComponent(largeName(0))}&q=wells`);
    expect(await screen.findByText(/Showing name matches only/)).toBeInTheDocument();
    expect(screen.getByText('4 matches by name in 3,000 concepts')).toBeInTheDocument();

    vi.mocked(searchBusiness).mockRejectedValueOnce(new ApiError('Too many', 429, 'RATE', { retryAfterSeconds: 12 }));
    await typeSearch('oil wells');
    expect(await screen.findByText('Too many searches. Try again in 12 seconds.')).toBeInTheDocument();
  });

  it('typing in the search from Domains opens Explore with the query in the URL', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Domains' })).toHaveAttribute('aria-pressed', 'true'));
    await screen.findByRole('searchbox', { name: 'Search the ontology by meaning' });
    await typeSearch('x');
    expect(searchBusiness).not.toHaveBeenCalled();
    await typeSearch('crew');
    await waitFor(() => expect(search().get('entry')).toBe('explore'));
    expect(search().get('q')).toBe('crew');
  });

  it('turns cards into dots when zoomed far out', async () => {
    renderPanel(`/ontologies/o1?entry=explore&centre=${encodeURIComponent(largeName(0))}`);
    await screen.findByText(/Showing \d+ of 3,000 concepts/);
    const cy = lastCy();
    const card = () => cy.store.find((e) => e.data.kind === 'concept')!;
    expect(String(card().classes)).not.toMatch(/\bfar\b/);
    act(() => {
      cy.zoomLevel = 0.1;
      cy.emit('zoom');
    });
    expect(String(card().classes)).toMatch(/\bfar\b/);
    act(() => {
      cy.zoomLevel = 1;
      cy.emit('zoom');
    });
    expect(String(card().classes)).not.toMatch(/\bfar\b/);
  });
});

describe('Browse', () => {
  const base: BrowseState = { domain: null, flag: null, q: '', page: 1, kind: null };

  it('lists concepts 50 a page and pages through them', async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <BrowseView ontologyId="o1" summary={largeSummary()} state={base} onChange={onChange} onOpenConcept={vi.fn()} toolbarProps={{ ...toolbarProps, entry: 'browse' }} />,
    );
    expect(await screen.findByText('1 to 50 of 3,000')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(51);
    fireEvent.click(screen.getByRole('button', { name: 'Go to page 2' }));
    expect(onChange).toHaveBeenCalledWith({ page: 2 });
    rerender(
      <BrowseView ontologyId="o1" summary={largeSummary()} state={{ ...base, page: 2 }} onChange={onChange} onOpenConcept={vi.fn()} toolbarProps={{ ...toolbarProps, entry: 'browse' }} />,
    );
    expect(await screen.findByText('51 to 100 of 3,000')).toBeInTheDocument();
    expect(listConcepts).toHaveBeenLastCalledWith('o1', expect.objectContaining({ page: 2, pageSize: 50 }));
    expect(screen.getByRole('columnheader', { name: 'A kind of' })).toBeInTheDocument();
  });

  it('"Not connected" lists exactly the concepts the summary counts', async () => {
    const summary = largeSummary();
    renderPanel('/ontologies/o1?entry=browse&filter=unconnected');
    const chip = await screen.findByRole('button', { name: `Not connected \u00b7 ${summary.notConnected}` });
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByText(`1 to 50 of ${summary.notConnected}`)).toBeInTheDocument();
    expect(listConcepts).toHaveBeenLastCalledWith('o1', expect.objectContaining({ connected: false, type: 'entity' }));
  });

  it('filters by domain and by name, and a row opens the concept', async () => {
    renderPanel('/ontologies/o1?entry=browse');
    fireEvent.click(await screen.findByRole('button', { name: 'Production' }));
    await waitFor(() => expect(search().get('bdomain')).toBe('Production'));
    await screen.findByText('1 to 50 of 250');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find a concept by name' }), { target: { value: '0260' } });
    await waitFor(() => expect(search().get('bq')).toBe('0260'));
    await screen.findByText('1 to 1 of 1');
    fireEvent.click(screen.getByRole('row', { name: /Concept 0260/ }));
    await waitFor(() => expect(search().get('concept')).toBe(largeName(260)));
  });

  it('lists a concept with two parents under both, tagged', { timeout: 30000 }, async () => {
    renderPanel('/ontologies/o1?entry=browse');
    const tree = await screen.findByRole('tree', { name: 'Kinds of things' });
    const parents = largeHierarchy(undefined).rows.filter((r) => largeHierarchy(r.name).rows.some((c) => c.name === TWO_PARENT_CONCEPT));
    expect(parents).toHaveLength(2);
    for (const p of parents) fireEvent.click(within(tree).getByRole('button', { name: `Open ${p.name}` }));
    await waitFor(() => expect(within(tree).getAllByRole('treeitem', { name: TWO_PARENT_CONCEPT })).toHaveLength(2), { timeout: 10000 });
    for (const item of within(tree).getAllByRole('treeitem', { name: TWO_PARENT_CONCEPT })) {
      expect(within(item).getByText('2 parents')).toBeInTheDocument();
    }
    // Choosing a kind filters the table to its kinds.
    fireEvent.click(within(tree).getByRole('button', { name: new RegExp(`^${parents[0].name}`) }));
    await waitFor(() => expect(search().get('kind')).toBe(parents[0].name));
    await waitFor(() => expect(listConcepts).toHaveBeenLastCalledWith('o1', expect.objectContaining({ kindOf: parents[0].name })));
  });

  it('opens from the "Show all" of the not-connected shelf', async () => {
    vi.mocked(getBusinessModel).mockResolvedValue(model(9));
    vi.mocked(getNeighbourhood).mockResolvedValue(salesNeighbourhood);
    vi.mocked(listConcepts).mockImplementation(async (_id, query) =>
      query.connected === false ? { ...largeList({ ...query, connected: false }), total: 8 } : largeList(query),
    );
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Show all 8' }));
    await waitFor(() => expect(search().get('entry')).toBe('browse'));
    expect(search().get('filter')).toBe('unconnected');
  });
});
