/**
 * Phone layouts of the business ontology (BO.15, #217): below `sm` the Graph
 * tab opens on Browse with "Show graph", Domains is a list, the drawer's
 * YAML and mapping are read-only ("Edit on a larger screen"), the toolbar
 * switches take full rows, and touch targets are 44 px. `useBreakpoint` is
 * mocked; desktop behaviour is covered by the other suites.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { useLocation } from 'react-router-dom';

const breakpoint = vi.hoisted(() => ({ isPhone: true }));
vi.mock('../../../ui', async () => {
  const actual = await vi.importActual<typeof import('../../../ui')>('../../../ui');
  return { ...actual, useBreakpoint: () => ({ isPhone: breakpoint.isPhone, isTablet: false, isDesktop: !breakpoint.isPhone }) };
});
vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('@uiw/react-codemirror', () => ({ default: ({ value }: { value: string }) => <pre>{value}</pre> }));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));
vi.mock('../../../services/businessOntology', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/businessOntology')>();
  return {
    ...actual,
    getBusinessModel: vi.fn(),
    getBusinessSummary: vi.fn(),
    getMostConnectedConcept: vi.fn(),
    getNeighbourhood: vi.fn(),
    listConcepts: vi.fn(),
    getHierarchy: vi.fn(),
  };
});

import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import {
  getBusinessModel,
  getBusinessSummary,
  getHierarchy,
  getMostConnectedConcept,
  getNeighbourhood,
  listConcepts,
} from '../../../services/businessOntology';
import type { BusinessModelSummary, BusinessSummary, ConceptDetail, ConceptListRow } from '../../../services/businessOntology';
import { OntologyGraphPanel, parseEntry } from '../../../components/ontologies/business/OntologyGraphPanel';
import { DomainsView } from '../../../components/ontologies/business/DomainsView';
import { BrowseView, alsoCalledText } from '../../../components/ontologies/business/BrowseView';
import { GraphToolbar } from '../../../components/ontologies/business/GraphToolbar';
import { ConceptDrawer } from '../../../components/ontologies/business/ConceptDrawer';
import { GlossaryPanel } from '../../../components/ontologies/business/GlossaryPanel';
import { lastCy, resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { valueTypeDetails, wellDetail, wellMapping } from '../../fixtures/conceptDetail';
import { salesNeighbourhood } from '../../fixtures/businessNeighbourhood';

const summary: BusinessSummary = {
  concepts: 9,
  valueTypes: 2,
  attributes: 30,
  links: 8,
  domains: [
    { name: 'Sales', concepts: 5, attention: { none: 1, partial: 0, conflicting: 1 } },
    { name: 'People', concepts: 1, attention: { none: 0, partial: 0, conflicting: 0 } },
  ],
  domainLinks: [{ from: 'People', to: 'Sales', count: 2 }],
  status: { mapped: 6, partial: 1, conflicting: 1, none: 1 },
  notConnected: 1,
  calculated: 0,
};

function row(name: string, extra: Partial<ConceptListRow> = {}): ConceptListRow {
  return {
    name,
    type: 'entity',
    displayName: null,
    domain: 'Sales',
    kindOf: [],
    summary: `About ${name}`,
    linkCount: 1,
    attributeCount: 2,
    degree: 1,
    status: 'mapped',
    statusReason: null,
    calculated: false,
    ...extra,
  };
}

const model: BusinessModelSummary = {
  ontologyId: 'o1',
  exists: true,
  name: 'Sales',
  description: null,
  specVersion: '0.3.0.dev0',
  version: 1,
  counts: { concepts: 12, entityTypes: 9, valueTypes: 3, relationships: 8, mappings: 6 },
  updatedAt: null,
};

const toolbarProps = { view: 'business' as const, entry: 'domains' as const, availableEntries: ['domains', 'explore', 'browse'] as const };

function Location() {
  const location = useLocation();
  return <output data-testid="location">{location.search}</output>;
}
const search = () => new URLSearchParams(screen.getByTestId('location').textContent ?? '');

beforeEach(() => {
  breakpoint.isPhone = true;
  resetCytoscapeMock();
  vi.clearAllMocks();
  vi.mocked(getBusinessModel).mockResolvedValue(model);
  vi.mocked(getBusinessSummary).mockResolvedValue(summary);
  vi.mocked(getMostConnectedConcept).mockResolvedValue('Order');
  vi.mocked(getNeighbourhood).mockResolvedValue(salesNeighbourhood);
  vi.mocked(getHierarchy).mockResolvedValue({ rows: [], total: 0 });
  vi.mocked(listConcepts).mockResolvedValue({
    items: [row('Customer', { synonyms: ['client', 'account'] }), row('Order')],
    total: 2,
    page: 1,
    pageSize: 50,
    totalPages: 1,
  });
  const concepts: Record<string, Partial<ConceptDetail>> = { Well: wellDetail, ...valueTypeDetails };
  server.use(
    http.get('*/api/ontologies/:id/business/concepts/:name/mapping', () => HttpResponse.json({ data: wellMapping })),
    http.get('*/api/ontologies/:id/business/concepts/:name', ({ params }) => {
      const c = concepts[String(params.name)];
      return c ? HttpResponse.json({ data: c }) : HttpResponse.json({ message: 'Not found' }, { status: 404 });
    }),
  );
});

describe('Graph tab on a phone', () => {
  it('defaults to Browse on a phone and by size elsewhere; the URL still wins', () => {
    expect(parseEntry(null, 9, true)).toBe('browse');
    expect(parseEntry(null, 500, true)).toBe('browse');
    expect(parseEntry('explore', 9, true)).toBe('explore');
    expect(parseEntry(null, 9, false)).toBe('explore');
    expect(parseEntry(null, 500, false)).toBe('domains');
  });

  it('opens on Browse, and "Show graph" goes to Explore', async () => {
    render(
      <>
        <OntologyGraphPanel ontologyId="o1" canWrite={false} />
        <Location />
      </>,
      { wrapperOptions: { route: '/ontologies/o1' } },
    );
    const show = await screen.findByRole('button', { name: 'Show graph' });
    expect(screen.getByRole('button', { name: 'Browse' })).toHaveAttribute('aria-pressed', 'true');
    expect(getNeighbourhood).not.toHaveBeenCalled();
    fireEvent.click(show);
    await waitFor(() => expect(search().get('entry')).toBe('explore'));
    await waitFor(() => expect(getNeighbourhood).toHaveBeenCalled());
  });

  it('has no "Show graph" on a desktop', async () => {
    breakpoint.isPhone = false;
    render(<OntologyGraphPanel ontologyId="o1" canWrite={false} />, { wrapperOptions: { route: '/ontologies/o1?entry=browse' } });
    await screen.findAllByText('Customer');
    expect(screen.queryByRole('button', { name: 'Show graph' })).not.toBeInTheDocument();
  });
});

describe('Domains on a phone', () => {
  it('is a list of domains with counts and attention, without a canvas', () => {
    const onOpenDomain = vi.fn();
    render(<DomainsView summary={summary} onOpenDomain={onOpenDomain} toolbarProps={toolbarProps} />);
    expect(() => lastCy()).toThrow();
    const nav = screen.getByRole('navigation', { name: 'Domains' });
    const sales = within(nav).getByRole('button', { name: 'Explore Sales, 5 concepts' });
    expect(within(sales).getByText('5 concepts')).toBeInTheDocument();
    expect(within(sales).getByText('1 without data \u00b7 1 conflict')).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: 'Explore People, 1 concept' })).toBeInTheDocument();
    expect(screen.getByText('2 domains \u00b7 9 concepts')).toBeInTheDocument();
    fireEvent.click(sales);
    expect(onOpenDomain).toHaveBeenCalledWith('Sales');
  });

  it('draws the bubbles on a desktop', () => {
    breakpoint.isPhone = false;
    render(<DomainsView summary={summary} onOpenDomain={vi.fn()} toolbarProps={toolbarProps} />);
    expect(lastCy().store.filter((e) => e.data.kind === 'domain')).toHaveLength(2);
  });
});

describe('Toolbar on a phone', () => {
  it('gives each switch a full row of equal buttons', () => {
    render(<GraphToolbar view="business" entry="browse" availableEntries={['domains', 'explore', 'browse']} onFit={vi.fn()} />);
    expect(screen.getByRole('group', { name: 'Start from' })).toHaveClass('MuiToggleButtonGroup-fullWidth');
    expect(screen.getByRole('group', { name: 'View' })).toHaveClass('MuiToggleButtonGroup-fullWidth');
  });
});

describe('Browse rows', () => {
  it('shows other names on the cards', async () => {
    expect(alsoCalledText(row('A', { synonyms: ['x', ' ', 'y'] }))).toBe('Also called x, y');
    expect(alsoCalledText(row('A'))).toBeNull();
    render(
      <BrowseView
        ontologyId="o1"
        summary={summary}
        state={{ domain: null, flag: null, q: '', page: 1, kind: null }}
        onChange={vi.fn()}
        onOpenConcept={vi.fn()}
        toolbarProps={{ ...toolbarProps, entry: 'browse' }}
      />,
    );
    expect(await screen.findByText('Also called client, account')).toBeInTheDocument();
  });
});

describe('Concept drawer on a phone', () => {
  function renderDrawer(tab: 'overview' | 'yaml' | 'data') {
    render(<ConceptDrawer ontologyId="o1" conceptName="Well" tab={tab} onTabChange={vi.fn()} onClose={vi.fn()} canWrite onDownload={vi.fn()} />);
    return screen.findByTestId('concept-summary');
  }

  it('keeps Download and Close, with no Edit YAML, and scrollable tabs', async () => {
    await renderDrawer('overview');
    const drawer = screen.getByTestId('concept-drawer');
    expect(within(drawer).queryByRole('button', { name: 'Edit YAML' })).not.toBeInTheDocument();
    expect(within(drawer).getAllByRole('button', { name: 'Download' }).length).toBeGreaterThan(0);
    expect(within(drawer).getByRole('button', { name: 'Close concept details' })).toBeInTheDocument();
    expect(within(drawer).getByRole('tablist', { name: 'Concept sections' })).toBeInTheDocument();
  });

  it('keeps Close before the actions in the keyboard order, each of them once (#1256)', async () => {
    await renderDrawer('overview');
    const header = screen.getByTestId('concept-header');
    expect(within(header).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Close concept details', 'Download']);
  });

  it('shows the YAML read-only with "Edit on a larger screen"', async () => {
    await renderDrawer('yaml');
    expect(await screen.findByTestId('yaml-view-concept')).toBeInTheDocument();
    expect(screen.getByText('Edit on a larger screen')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
  });

  it('shows the mapping read-only with "Edit on a larger screen"', async () => {
    await renderDrawer('data');
    expect(await screen.findByText('Edit on a larger screen')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit mapping' })).not.toBeInTheDocument();
  });

  it('still offers editing on a desktop', async () => {
    breakpoint.isPhone = false;
    await renderDrawer('yaml');
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.queryByText('Edit on a larger screen')).not.toBeInTheDocument();
  });
});

describe('Glossary', () => {
  it('opens a concept from its name', async () => {
    const onOpenConcept = vi.fn();
    render(<GlossaryPanel ontologyId="o1" ontologyName="Sales" q="" onSearch={vi.fn()} onOpenConcept={onOpenConcept} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open the details of Customer' }));
    expect(onOpenConcept).toHaveBeenCalledWith('Customer');
  });
});
