/**
 * The "Download PNG" action in every graph view (#537): in the toolbar, in
 * full screen and in the phone menu, with a file made from each view; absent
 * where there is no graph; disabled while there is nothing to draw.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('@uiw/react-codemirror', () => ({ default: ({ value }: { value: string }) => <pre>{value}</pre> }));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

const service = vi.hoisted(() => ({
  getBusinessModel: vi.fn(),
  getBusinessSummary: vi.fn(),
  getBusinessOverview: vi.fn(),
  getMostConnectedConcept: vi.fn(),
  getNeighbourhood: vi.fn(),
  getConceptAttributes: vi.fn(),
  listConcepts: vi.fn(),
  getHierarchy: vi.fn(),
}));
vi.mock('../../../services/businessOntology', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/businessOntology')>()),
  ...service,
}));

import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { HttpResponse, http } from 'msw';
import { server } from '../../mocks/server';
import { OntologyGraph } from '../../../components/ontologies/OntologyGraph';
import { BusinessGraph } from '../../../components/ontologies/business/BusinessGraph';
import { DomainsView } from '../../../components/ontologies/business/DomainsView';
import { OverviewView } from '../../../components/ontologies/business/OverviewView';
import type { OverviewViewProps } from '../../../components/ontologies/business/OverviewView';
import { OntologyGraphPanel } from '../../../components/ontologies/business/OntologyGraphPanel';
import { JoinGraphDialog } from '../../../components/data-agent/JoinGraphDialog';
import { ATTRIBUTES_FAILED_WARNING } from '../../../components/ontologies/business/OverviewView';
import type { BusinessOverview, BusinessSummary } from '../../../services/businessOntology';
import type { OntologyGraph as OntologyGraphType } from '../../../types';
import { lastCy, resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { installCanvasStubs, textsOf } from '../../helpers/canvasStubs';
import type { CanvasStubs } from '../../helpers/canvasStubs';
import { salesNeighbourhood } from '../../fixtures/businessNeighbourhood';
import { ownerOverview } from '../../fixtures/ownerOverview';

const graph: OntologyGraphType = {
  nodes: [
    { id: '1', label: 'Dataset', name: 'orders', properties: {} },
    { id: '2', label: 'Dataset', name: 'customers', properties: {} },
  ],
  edges: [{ id: 'e', source: '1', target: '2', type: 'RELATES_TO', properties: { name: 'o_c' } }],
};
const att = { none: 0, partial: 0, conflicting: 0 };
const summary: BusinessSummary = {
  concepts: 13, valueTypes: 0, attributes: 0, links: 11,
  domains: [{ name: 'Sales', concepts: 7, attention: att }, { name: 'People', concepts: 6, attention: att }],
  domainLinks: [{ from: 'People', to: 'Sales', count: 1 }], status: { mapped: 13, partial: 0, conflicting: 0, none: 0 }, notConnected: 1, calculated: 0,
};
const toolbarProps = { view: 'business' as const, entry: 'overview' as const, availableEntries: ['domains', 'explore', 'browse'] as const };

let canvas: CanvasStubs;
let restoreViewport: (() => void) | undefined;

beforeEach(() => {
  resetCytoscapeMock();
  canvas = installCanvasStubs();
  Object.values(service).forEach((fn) => fn.mockReset());
  service.getBusinessModel.mockResolvedValue({
    ontologyId: 'o1', exists: true, name: 'Sales', description: null, specVersion: '0.3.0.dev0', version: 1,
    counts: { concepts: 13, entityTypes: 13, valueTypes: 0, relationships: 11, mappings: 13 }, updatedAt: null,
  });
  service.getBusinessSummary.mockResolvedValue(summary);
  service.getBusinessOverview.mockResolvedValue(ownerOverview);
  service.getMostConnectedConcept.mockResolvedValue('Order');
  service.getNeighbourhood.mockResolvedValue(salesNeighbourhood);
  service.listConcepts.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50, totalPages: 0 });
  service.getHierarchy.mockResolvedValue({ rows: [], total: 0 });
  service.getConceptAttributes.mockImplementation(async (_id: string, names: string[]) => ({
    layerVersion: 1,
    items: names.map((concept) => ({ concept, total: 1, attributes: [{ name: `attr of ${concept}`, valueType: 'Text', identifier: true }] })),
  }));
});

afterEach(() => {
  canvas.restore();
  restoreViewport?.();
  restoreViewport = undefined;
});

const actionReady = async () => {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Download PNG' })).toBeEnabled());
  return screen.getByRole('button', { name: 'Download PNG' });
};
const noAction = () => {
  expect(screen.queryByRole('button', { name: 'Download PNG' })).not.toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Download PNG' })).not.toBeInTheDocument();
};
async function openDialog() {
  fireEvent.click(await actionReady());
  return screen.getByRole('dialog', { name: 'Download PNG' });
}
const download = () => fireEvent.click(within(screen.getByRole('dialog', { name: 'Download PNG' })).getByRole('button', { name: /^Download( again)?$/ }));
const saved = async () => {
  await waitFor(() => expect(canvas.saved.length).toBeGreaterThan(0), { timeout: 4000 });
  return canvas.saved[canvas.saved.length - 1].fileName;
};
const painted = () => textsOf(canvas.made[canvas.made.length - 1].ctx).map((t) => t.text!);

describe('Download PNG in each view', () => {
  it('Physical: makes a file with the legend of the view', async () => {
    render(<OntologyGraph graph={graph} />);
    await openDialog();
    download();
    expect(await saved()).toMatch(/_physical_.*_8k\.png$/);
  });

  it.each(['business', 'mapping'] as const)('%s: the file shows each card\u2019s text', async (view) => {
    render(<BusinessGraph neighbourhood={salesNeighbourhood} view={view} />);
    await openDialog();
    download();
    expect(await saved()).toMatch(new RegExp(`_${view}_.*_8k\\.png$`));
    const texts = painted().join('|');
    expect(texts).toContain('Order');
    expect(texts).toContain('Customer');
    const sources = salesNeighbourhood.concepts.flatMap((c) => c.sources ?? []);
    expect(sources.some((s) => texts.includes(s.slice(0, 12)))).toBe(view === 'mapping');
  });

  it('Domains on a desktop', async () => {
    render(<DomainsView summary={summary} onOpenDomain={vi.fn()} toolbarProps={toolbarProps} />);
    await openDialog();
    download();
    expect(await saved()).toMatch(/_domains_/);
  });

  it('Domains as a list on a phone: no action', () => {
    restoreViewport = mockViewportWidth(390);
    render(<DomainsView summary={summary} onOpenDomain={vi.fn()} toolbarProps={toolbarProps} />);
    expect(screen.getByRole('navigation', { name: 'Domains' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More graph tools' })).not.toBeInTheDocument();
    noAction();
  });

  const overview = (props: Partial<OverviewViewProps> = {}) => <OverviewView overview={ownerOverview} onOpenConcept={vi.fn()} toolbarProps={toolbarProps} ontologyId="o1" {...props} />;

  it.each(['dots', 'names', 'attributes'] as const)('Overview, %s: the file has the domain titles', async (show) => {
    render(overview({ show }));
    await openDialog();
    download();
    expect(await saved()).toMatch(/_overview_/);
    const texts = painted();
    expect(texts).toEqual(expect.arrayContaining(['SALES', 'PEOPLE']));
    expect(texts).toEqual(expect.arrayContaining([expect.stringMatching(new RegExp(`^Overview \\u00b7 Domain, ${show} `))]));
    if (show !== 'names') expect(texts).toContain('Order');
    if (show === 'attributes') expect(texts.some((t) => t.startsWith('attr of Order'))).toBe(true);
  });

  it('Overview: disabled while the layout is pending', async () => {
    const { rerender } = render(overview({ show: 'names' }));
    expect(screen.getByRole('button', { name: 'Download PNG' })).toBeDisabled();
    await actionReady();
    rerender(overview({ show: 'names', arrange: 'grid' }));
    expect(screen.getByRole('button', { name: 'Download PNG' })).toBeDisabled();
    await actionReady();
  });

  it('is disabled on an empty graph', () => {
    render(<OntologyGraph graph={{ nodes: [], edges: [] }} />);
    expect(screen.getByRole('button', { name: 'Download PNG' })).toBeDisabled();
  });

  it('is disabled on an empty Domains view', () => {
    render(<DomainsView summary={{ ...summary, domains: [] }} onOpenDomain={vi.fn()} toolbarProps={toolbarProps} />);
    expect(screen.getByRole('button', { name: 'Download PNG' })).toBeDisabled();
  });

  it.each([1400, 390])('is absent in the join graph of a chat (%i px)', async (width) => {
    restoreViewport = mockViewportWidth(width);
    const joinPlan = {
      relevantDatasets: [{ name: 'orders', description: '', source: 'public.orders', yaml: '' }, { name: 'customers', description: '', source: 'public.customers', yaml: '' }],
      joinPaths: [],
      notes: '',
    };
    render(<JoinGraphDialog joinPlan={joinPlan} open onClose={() => {}} />);
    await waitFor(() => expect(lastCy().nodeIds().length).toBeGreaterThan(0));
    noAction();
    // On a phone the graph has a menu of tools: none of them downloads.
    const more = screen.queryByRole('button', { name: 'More graph tools' });
    expect(!!more).toBe(width < 600);
    if (more) {
      fireEvent.click(more);
      expect(screen.getByRole('menu')).toBeInTheDocument();
      noAction();
    }
  });
});

describe('Overview attributes in the file', () => {
  const many = (count: number): BusinessOverview => ({
    names: Array.from({ length: count }, (_, i) => `Concept ${i}`),
    domain: Array.from({ length: count }, (_, i) => i % 3),
    degree: Array.from({ length: count }, () => 0),
    status: Array.from({ length: count }, () => 3),
    domains: ['Sales', 'People', 'Assets'],
    links: [],
  });
  const view = (overview: BusinessOverview) => <OverviewView overview={overview} onOpenConcept={vi.fn()} toolbarProps={toolbarProps} ontologyId="o1" show="attributes" />;
  /** Lets the screen's own request for the cards in view happen, then forgets it. */
  const settle = async () => {
    await actionReady();
    await act(() => new Promise((resolve) => setTimeout(resolve, 500)));
    service.getConceptAttributes.mockClear();
  };

  it('asks for all 150, at most 100 names a request, without a notice', async () => {
    const overview = many(150);
    render(view(overview));
    await settle();
    await openDialog();
    expect(screen.queryByText(/Attributes are drawn for/)).not.toBeInTheDocument();
    download();
    await saved();
    const asked = service.getConceptAttributes.mock.calls.map((c) => c[1] as string[]);
    expect(asked.every((names) => names.length <= 100)).toBe(true);
    // Those already on screen are not asked again.
    expect(asked.flat().length).toBeGreaterThan(80);
    expect(painted().filter((t) => t.startsWith('attr of'))).toHaveLength(150);
  });

  it('says before the download that 151 cards carry names only, and asks for nothing', async () => {
    render(view(many(151)));
    await settle();
    await openDialog();
    expect(screen.getByText('Attributes are drawn for 150 concepts or fewer. This picture has 151, so its cards show names only.')).toBeInTheDocument();
    download();
    await saved();
    expect(service.getConceptAttributes).not.toHaveBeenCalled();
    expect(painted().filter((t) => t.startsWith('attr of'))).toHaveLength(0);
  });

  it('still saves the file when the request fails, and says so', async () => {
    service.getConceptAttributes.mockRejectedValue(new Error('down'));
    render(view(many(20)));
    await settle();
    await openDialog();
    download();
    await saved();
    expect(await screen.findByText(ATTRIBUTES_FAILED_WARNING)).toBeInTheDocument();
  });
});

describe('Download PNG in the graph panel', () => {
  const panel = (route: string) => {
    server.use(http.get('*/api/ontologies/:id/graph', () => HttpResponse.json({ data: graph })));
    return render(<OntologyGraphPanel ontologyId="o1" canWrite={false} semanticModelName="sales" ontologyName="Asset maintenance" />, { wrapperOptions: { route } });
  };

  const views: Array<[string, string]> = [
    ['physical', '/?view=physical'],
    ['business', '/?entry=explore'],
    ['mapping', '/?entry=explore&view=mapping'],
    ['domains', '/?entry=domains'],
    ['overview', '/?entry=overview'],
  ];

  it.each(views)('%s in full screen, with the ontology\u2019s name on the file', async (slug, route) => {
    panel(route);
    await actionReady();
    fireEvent.click(screen.getByRole('button', { name: 'Full screen (F)' }));
    expect(screen.getByTestId('graph-fullscreen-frame')).toHaveAttribute('data-fullscreen', 'true');
    await openDialog();
    download();
    expect(await saved()).toMatch(new RegExp(`^Asset_maintenance_${slug}_\\d{4}-\\d{2}-\\d{2}_8k\\.png$`));
    expect(painted()).toContain('Asset maintenance');
  });

  it.each(views.filter(([slug]) => slug !== 'domains'))('%s from the phone menu', async (_slug, route) => {
    restoreViewport = mockViewportWidth(390);
    panel(route);
    await waitFor(() => expect(lastCy().nodeIds().length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole('button', { name: 'More graph tools' }));
    const item = await screen.findByRole('menuitem', { name: 'Download PNG' });
    expect(item).not.toHaveAttribute('aria-disabled');
    fireEvent.click(item);
    expect(screen.getByRole('dialog', { name: 'Download PNG' })).toBeInTheDocument();
  });

  it.each([['/?entry=browse', 1400], ['/?entry=browse', 390], ['/?entry=domains', 390]] as const)('no action on %s at %i px', async (route, width) => {
    restoreViewport = mockViewportWidth(width);
    panel(route);
    if (route.includes('browse')) await waitFor(() => expect(service.listConcepts).toHaveBeenCalled());
    else await screen.findByRole('navigation', { name: 'Domains' });
    noAction();
    const more = screen.queryByRole('button', { name: 'More graph tools' });
    if (more) {
      fireEvent.click(more);
      noAction();
    }
  });
});
