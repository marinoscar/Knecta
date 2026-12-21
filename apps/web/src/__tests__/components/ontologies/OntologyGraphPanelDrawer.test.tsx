import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('@uiw/react-codemirror', () => ({ default: ({ value }: { value: string }) => <pre>{value}</pre> }));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

const service = vi.hoisted(() => ({
  getBusinessModel: vi.fn(),
  getMostConnectedConcept: vi.fn(),
  getNeighbourhood: vi.fn(),
  listConcepts: vi.fn(),
  seedBusinessModel: vi.fn(),
  getConcept: vi.fn(),
  getConceptMapping: vi.fn(),
}));
vi.mock('../../../services/businessOntology', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/businessOntology')>()),
  ...service,
}));

import { render } from '../../utils/test-utils';
import { OntologyGraphPanel } from '../../../components/ontologies/business/OntologyGraphPanel';
import { lastCy, resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { salesNeighbourhood } from '../../fixtures/businessNeighbourhood';
import { wellDetail, wellMapping } from '../../fixtures/conceptDetail';

function Location() {
  const loc = useLocation();
  return <output data-testid="location">{loc.search}</output>;
}

function renderPanel(route: string, canWrite = true) {
  return render(
    <>
      <OntologyGraphPanel ontologyId="onto-1" canWrite={canWrite} graph={null} semanticModelName="sales_model" />
      <Location />
    </>,
    { wrapperOptions: { route } },
  );
}

const search = () => new URLSearchParams(screen.getByTestId('location').textContent ?? '');

beforeEach(() => {
  resetCytoscapeMock();
  Object.values(service).forEach((fn) => fn.mockReset());
  service.getBusinessModel.mockResolvedValue({
    ontologyId: 'onto-1',
    exists: true,
    name: 'Sales',
    description: null,
    specVersion: '0.3.0.dev0',
    version: 4,
    counts: { concepts: 9, entityTypes: 8, valueTypes: 1, relationships: 9, mappings: 7 },
    updatedAt: null,
  });
  service.getMostConnectedConcept.mockResolvedValue('Order');
  service.getNeighbourhood.mockResolvedValue(salesNeighbourhood);
  service.listConcepts.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5 });
  service.getConcept.mockImplementation((_id: string, name: string) =>
    Promise.resolve(name === 'Well' ? wellDetail : { ...wellDetail, name, displayName: name, attributes: [], flags: [], links: [], inherited: [], referencedBy: [] }),
  );
  service.getConceptMapping.mockResolvedValue(wellMapping);
});

describe('OntologyGraphPanel and the concept drawer', () => {
  it('opens the drawer on the tab of a deep link', async () => {
    renderPanel('/?concept=Well&tab=data');
    const drawer = await screen.findByTestId('concept-drawer');
    await within(drawer).findByTestId('concept-summary');
    expect(within(drawer).getByRole('tab', { name: 'Data' })).toHaveAttribute('aria-selected', 'true');
    // The mapping name follows the business model's name; the semantic model comes from the page.
    expect(await within(drawer).findByText('sales_mapping')).toBeInTheDocument();
    expect(within(drawer).getByText('sales_model')).toBeInTheDocument();
    expect(service.getConcept).toHaveBeenCalledWith('onto-1', 'Well');
  });

  it('selecting a card opens it; changing tab and closing update the URL', async () => {
    const user = userEvent.setup();
    renderPanel('/');
    await waitFor(() => expect(lastCy().nodeIds()).toContain('c:Customer'));
    act(() => lastCy().tapNode('c:Customer'));
    const drawer = await screen.findByTestId('concept-drawer');
    await within(drawer).findByTestId('concept-summary');
    expect(search().get('concept')).toBe('Customer');

    await user.click(within(drawer).getByRole('tab', { name: /^Rules/ }));
    expect(search().get('tab')).toBe('rules');

    await user.click(within(drawer).getByRole('button', { name: 'Close concept details' }));
    expect(search().get('concept')).toBeNull();
    expect(search().get('tab')).toBeNull();
    await waitFor(() => expect(screen.queryByTestId('concept-summary')).not.toBeInTheDocument());
  });

  it('a concept link in the drawer recentres the graph on it', async () => {
    const user = userEvent.setup();
    renderPanel('/?concept=Well&tab=relationships');
    const drawer = await screen.findByTestId('concept-drawer');
    await within(drawer).findByTestId('concept-summary');
    await user.click(within(within(drawer).getByRole('list', { name: 'Its own relationships' })).getAllByRole('button', { name: 'Field' })[0]);
    await waitFor(() => expect(service.getNeighbourhood).toHaveBeenLastCalledWith('onto-1', 'Field', expect.anything()));
    expect(search().get('concept')).toBe('Field');
  });

  it('"Open in Physical view" switches the view and closes the drawer', async () => {
    const user = userEvent.setup();
    renderPanel('/?concept=Well&tab=data');
    const drawer = await screen.findByTestId('concept-drawer');
    await user.click(await within(drawer).findByRole('button', { name: 'Open in Physical view' }));
    expect(search().get('view')).toBe('physical');
    expect(search().get('concept')).toBeNull();
  });

  it('a Viewer sees no Edit YAML button', async () => {
    renderPanel('/?concept=Well', false);
    const drawer = await screen.findByTestId('concept-drawer');
    await within(drawer).findByTestId('concept-summary');
    expect(within(drawer).queryByRole('button', { name: 'Edit YAML' })).not.toBeInTheDocument();
  });
});
