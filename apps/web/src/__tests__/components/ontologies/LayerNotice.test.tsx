/**
 * The notice of a business model above the safety limit, and of links left
 * out of a view (#699): its text, its absence, and where the Graph tab shows it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('../../../services/businessOntology', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/businessOntology')>()),
  getBusinessModel: vi.fn(),
  getBusinessSummary: vi.fn(),
  getBusinessOverview: vi.fn(),
  getHierarchy: vi.fn(),
  getMostConnectedConcept: vi.fn(),
  getNeighbourhood: vi.fn(),
  listConcepts: vi.fn(),
}));

import { render } from '../../utils/test-utils';
import {
  LAYER_NOTICE_TITLE,
  LayerNotice,
  layerNoticeText,
  neighbourhoodLinksCut,
  overviewLinksCut,
} from '../../../components/ontologies/business/LayerNotice';
import { OntologyGraphPanel } from '../../../components/ontologies/business/OntologyGraphPanel';
import { OVERVIEW_MAX_LINES } from '../../../components/ontologies/business/overviewModel';
import * as service from '../../../services/businessOntology';
import type { BusinessOverview, BusinessSummary, ConceptListRow, LayerSlice } from '../../../services/businessOntology';
import { resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { salesNeighbourhood } from '../../fixtures/businessNeighbourhood';

const mocked = vi.mocked(service);
const NOTICE = 'layer-notice';
const CUT: LayerSlice = { layerTruncated: true, layerTotals: { concepts: 142000, entityConcepts: 104000, relationships: 310000 } };

const overview = (pairs: number, extra: Partial<BusinessOverview> = {}): BusinessOverview => ({
  names: ['Customer', 'Order'],
  domain: [0, 0],
  degree: [1, 1],
  status: [3, 3],
  domains: ['Sales'],
  links: Array.from({ length: pairs }, () => [0, 1]).flat(),
  ...extra,
});

const summary: BusinessSummary = {
  concepts: 8,
  valueTypes: 0,
  attributes: 0,
  links: 6,
  domains: [{ name: 'Sales', concepts: 8, attention: { none: 0, partial: 0, conflicting: 0 } }],
  domainLinks: [],
  status: { mapped: 8, partial: 0, conflicting: 0, none: 0 },
  notConnected: 0,
  calculated: 0,
};

const listRow: ConceptListRow = {
  name: 'Customer',
  type: 'entity',
  displayName: null,
  domain: 'Sales',
  kindOf: [],
  summary: null,
  linkCount: 1,
  attributeCount: 1,
  degree: 1,
  status: 'mapped',
  statusReason: null,
  calculated: false,
};

describe('LayerNotice', () => {
  it('gives the true totals of a truncated layer', () => {
    render(<LayerNotice slice={CUT} />);
    const notice = screen.getByRole('status');
    expect(notice).toHaveTextContent(LAYER_NOTICE_TITLE);
    expect(notice).toHaveTextContent('It has 142,000 concepts (with value types) and 310,000 relationships.');
    expect(notice).toHaveTextContent('cover only the part that is loaded');
    expect(notice).not.toHaveTextContent('Open a concept to see its links');
  });

  it('is not there when the layer is whole and no link was cut', () => {
    render(<LayerNotice slice={summary} linksCut={null} />);
    expect(screen.queryByTestId(NOTICE)).not.toBeInTheDocument();
    render(<LayerNotice slice={null} />);
    expect(screen.queryByTestId(NOTICE)).not.toBeInTheDocument();
  });

  it('says only how many links are shown when only links were cut', () => {
    render(<LayerNotice slice={summary} linksCut={{ shown: 1200, total: 3400 }} />);
    expect(screen.getByTestId(NOTICE)).toHaveTextContent(/^Showing 1,200 of 3,400 links\. Open a concept to see its links\.$/);
  });

  it('leaves the numbers out when the totals are missing', () => {
    expect(layerNoticeText(undefined)).toMatch(/^Lists, filters/);
  });

  it('counts the links a neighbourhood and the overview leave out', () => {
    const shown = salesNeighbourhood.relationships.length;
    expect(neighbourhoodLinksCut(null)).toBeNull();
    expect(neighbourhoodLinksCut(salesNeighbourhood)).toBeNull();
    expect(neighbourhoodLinksCut({ ...salesNeighbourhood, relationshipsTruncated: true, relationshipTotal: 900 })).toEqual({ shown, total: 900 });
    expect(overviewLinksCut(overview(3))).toBeNull();
    expect(overviewLinksCut(overview(3, { linksTruncated: true, linkTotal: 7 }))).toEqual({ shown: 3, total: 7 });
    // The canvas draws at most OVERVIEW_MAX_LINES of the pairs it receives.
    expect(overviewLinksCut(overview(OVERVIEW_MAX_LINES + 1))).toEqual({ shown: OVERVIEW_MAX_LINES, total: OVERVIEW_MAX_LINES + 1 });
  });
});

describe('OntologyGraphPanel: a model above the safety limit (#699)', () => {
  beforeEach(() => {
    resetCytoscapeMock();
    window.localStorage.clear();
    vi.clearAllMocks();
    mocked.getBusinessModel.mockResolvedValue({
      ontologyId: 'o1',
      exists: true,
      name: 'Sales',
      description: null,
      specVersion: '0.3.0.dev0',
      version: 3,
      counts: { concepts: 142000, entityTypes: 104000, valueTypes: 38000, relationships: 310000, mappings: 6 },
      updatedAt: null,
    });
    mocked.getBusinessSummary.mockResolvedValue({ ...summary, ...CUT });
    mocked.getBusinessOverview.mockResolvedValue(overview(1, { ...CUT, linksTruncated: true, linkTotal: 40 }));
    mocked.getHierarchy.mockResolvedValue({ rows: [], total: 0, ...CUT });
    mocked.getMostConnectedConcept.mockResolvedValue('Order');
    mocked.getNeighbourhood.mockResolvedValue({ ...salesNeighbourhood, ...CUT, relationshipsTruncated: true, relationshipTotal: 900 });
    mocked.listConcepts.mockResolvedValue({ items: [listRow], total: 100000, page: 1, pageSize: 50, totalPages: 2000, ...CUT });
  });

  const renderPanel = (entry: string) =>
    render(<OntologyGraphPanel ontologyId="o1" canWrite={false} graph={null} />, { wrapperOptions: { route: `/?entry=${entry}` } });

  it.each([
    ['explore', 'of 900 links'],
    ['overview', 'Showing 1 of 40 links'],
    ['domains', null],
    ['browse', null],
  ])('shows one notice on %s', async (entry, links) => {
    renderPanel(entry);
    const notice = await screen.findByTestId(NOTICE);
    expect(notice).toHaveTextContent('It has 142,000 concepts');
    if (links) expect(notice).toHaveTextContent(links);
    else expect(notice).not.toHaveTextContent('Open a concept to see its links');
    expect(screen.getAllByTestId(NOTICE)).toHaveLength(1);
  });

  it('keeps the list total of Browse, which counts the loaded part, beside the notice with the true size', async () => {
    renderPanel('browse');
    expect(await screen.findByText('100,000 concepts')).toBeInTheDocument();
    expect(await screen.findByTestId(NOTICE)).toHaveTextContent('It has 142,000 concepts');
  });

  it('shows no notice for a whole layer', async () => {
    mocked.getNeighbourhood.mockResolvedValue(salesNeighbourhood);
    renderPanel('explore');
    await screen.findByText(/Centred on/);
    await waitFor(() => expect(mocked.getNeighbourhood).toHaveBeenCalled());
    expect(screen.queryByTestId(NOTICE)).not.toBeInTheDocument();
  });
});
