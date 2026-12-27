/** Where the concept form is opened from, and what a save does to the Graph tab (BF.4, #1231). */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('@uiw/react-codemirror', () => ({ default: ({ value }: { value: string }) => <pre>{value}</pre> }));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

const breakpoint = vi.hoisted(() => ({ isPhone: false }));
vi.mock('../../../ui/useBreakpoint', () => ({ useBreakpoint: () => ({ isPhone: breakpoint.isPhone, isTablet: false, isDesktop: !breakpoint.isPhone }) }));

const service = vi.hoisted(() => ({
  getBusinessModel: vi.fn(),
  getBusinessSummary: vi.fn(),
  getBusinessDomains: vi.fn(),
  getMostConnectedConcept: vi.fn(),
  getNeighbourhood: vi.fn(),
  getHierarchy: vi.fn(),
  listConcepts: vi.fn(),
  getConcept: vi.fn(),
  getConceptMapping: vi.fn(),
  getConceptForm: vi.fn(),
  composeConcept: vi.fn(),
  recomposeConcept: vi.fn(),
}));
vi.mock('../../../services/businessOntology', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/businessOntology')>()),
  ...service,
}));

import { render } from '../../utils/test-utils';
import { OntologyGraphPanel } from '../../../components/ontologies/business/OntologyGraphPanel';
import { resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { salesNeighbourhood } from '../../fixtures/businessNeighbourhood';
import { wellDetail, wellMapping } from '../../fixtures/conceptDetail';

const formView = (displayName: string) => ({
  name: displayName, displayName, domain: null, description: null, synonyms: [], attributes: [], relationships: [], notShown: ['rules'], layerVersion: 5,
});

const search = () => new URLSearchParams(screen.getByTestId('location').textContent ?? '');
function Location() {
  return <output data-testid="location">{useLocation().search}</output>;
}
const renderPanel = (route: string, canWrite = true) =>
  render(
    <>
      <OntologyGraphPanel ontologyId="onto-1" canWrite={canWrite} semanticModelName="sales_model" />
      <Location />
    </>,
    { wrapperOptions: { route } },
  );

beforeEach(() => {
  resetCytoscapeMock();
  breakpoint.isPhone = false;
  Object.values(service).forEach((fn) => fn.mockReset());
  service.getBusinessModel.mockResolvedValue({
    ontologyId: 'onto-1', exists: true, name: 'Sales', description: null, specVersion: '0.3.0.dev0', version: 4,
    counts: { concepts: 9, entityTypes: 8, valueTypes: 1, relationships: 9, mappings: 7 }, updatedAt: null,
  });
  service.getBusinessSummary.mockResolvedValue({ concepts: 8, valueTypes: 1, attributes: 3, links: 6, domains: [], domainLinks: [], status: { mapped: 8, partial: 0, conflicting: 0, none: 0 }, notConnected: 0, calculated: 0 });
  service.getBusinessDomains.mockResolvedValue({ layerVersion: 4, domains: [], unassigned: 8 });
  service.getMostConnectedConcept.mockResolvedValue('Order');
  service.getNeighbourhood.mockResolvedValue(salesNeighbourhood);
  service.getHierarchy.mockResolvedValue({ nodes: [], total: 0 });
  service.listConcepts.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5, totalPages: 1 });
  service.getConcept.mockImplementation((_id: string, name: string) =>
    Promise.resolve(name === 'Well' ? wellDetail : { ...wellDetail, name, displayName: name, attributes: [], flags: [], links: [], inherited: [], referencedBy: [] }),
  );
  service.getConceptMapping.mockResolvedValue(wellMapping);
  service.getConceptForm.mockImplementation((_id: string, name: string) => Promise.resolve(formView(name)));
  service.composeConcept.mockImplementation((_id: string, input: { displayName: string }) => Promise.resolve(formView(input.displayName)));
  service.recomposeConcept.mockImplementation((_id: string, _name: string, input: { displayName: string }) => Promise.resolve(formView(input.displayName)));
});

describe('the concept form in the Graph tab', () => {
  it('"New concept" in the toolbar: the saved concept is centred, open in the drawer, and the counts are read again', async () => {
    const user = userEvent.setup();
    renderPanel('/?entry=explore');
    await user.click(await screen.findByRole('button', { name: 'New concept' }));
    const form = await screen.findByRole('dialog', { name: 'New concept' });
    await user.type(within(form).getByRole('textbox', { name: 'Name' }), 'Supplier');
    await user.click(within(form).getByRole('button', { name: 'Save concept' }));
    await waitFor(() => expect(search().get('concept')).toBe('Supplier'));
    expect(search().get('centre')).toBe('Supplier');
    await waitFor(() => expect(service.getNeighbourhood).toHaveBeenLastCalledWith('onto-1', 'Supplier', expect.anything()));
    expect(service.getBusinessModel).toHaveBeenCalledTimes(2);
    expect(within(await screen.findByTestId('concept-drawer')).getByRole('heading', { name: 'Supplier' })).toBeInTheDocument();
  });

  it('"Edit" in the drawer: a rename is followed and the drawer reads the concept again', async () => {
    const user = userEvent.setup();
    renderPanel('/?concept=Well&centre=Well');
    const drawer = await screen.findByTestId('concept-drawer');
    await user.click(await within(drawer).findByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('dialog', { name: 'Edit Well' });
    const name = await within(form).findByRole('textbox', { name: 'Name' });
    await user.type(name, 'bore');
    await user.click(within(form).getByRole('button', { name: 'Save concept' }));
    await waitFor(() => expect(search().get('concept')).toBe('Wellbore'));
    expect(search().get('centre')).toBe('Wellbore');
    await waitFor(() => expect(service.getConcept).toHaveBeenCalledWith('onto-1', 'Wellbore'));
  });

  it('opens the YAML tab from the note about what the form does not show', async () => {
    const user = userEvent.setup();
    renderPanel('/?concept=Well');
    await user.click(await within(await screen.findByTestId('concept-drawer')).findByRole('button', { name: 'Edit' }));
    await user.click(await screen.findByRole('button', { name: 'Open the YAML tab' }));
    expect(search().get('tab')).toBe('yaml');
  });

  it('offers neither without ontologies:write', async () => {
    renderPanel('/?concept=Well&entry=explore', false);
    await within(await screen.findByTestId('concept-drawer')).findByTestId('concept-summary');
    await screen.findByRole('toolbar', { name: 'Graph tools' });
    expect(screen.queryByRole('button', { name: 'New concept' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('a value type has no "Edit": the form is for concepts', async () => {
    service.getConcept.mockResolvedValue({ ...wellDetail, name: 'Uwi', type: 'ValueType', attributes: [], flags: [], links: [] });
    renderPanel('/?concept=Uwi');
    const drawer = await screen.findByTestId('concept-drawer');
    await within(drawer).findByTestId('concept-summary');
    expect(within(drawer).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('on a phone both are there: in the tools menu of Browse, and in the drawer', async () => {
    breakpoint.isPhone = true;
    const user = userEvent.setup();
    renderPanel('/');
    await user.click(await screen.findByRole('button', { name: 'More graph tools' }));
    await user.click(await screen.findByRole('menuitem', { name: 'New concept' }));
    const form = await screen.findByRole('dialog', { name: 'New concept' });
    await user.type(within(form).getByRole('textbox', { name: 'Name' }), 'Supplier');
    await user.click(within(form).getByRole('button', { name: 'Save concept' }));
    const drawer = await screen.findByTestId('concept-drawer');
    expect(await within(drawer).findByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: 'Edit YAML' })).not.toBeInTheDocument();
  });
});
