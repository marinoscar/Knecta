/** Domains of their own in the web app (#1292): add, describe, empty domains, the picker's descriptions. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('../../../services/businessOntology', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/businessOntology')>()),
  addBusinessDomain: vi.fn(),
  describeBusinessDomain: vi.fn(),
  getBusinessDomains: vi.fn(),
  getBusinessModel: vi.fn(),
  getBusinessSummary: vi.fn(),
  listConcepts: vi.fn(),
}));

import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { OntologyGraphPanel } from '../../../components/ontologies/business/OntologyGraphPanel';
import { ConceptDomainPicker } from '../../../components/ontologies/business/domains/ConceptDomainPicker';
import * as service from '../../../services/businessOntology';
import { ApiError } from '../../../services/api';

const mocked = vi.mocked(service);
const att = { none: 0, partial: 0, conflicting: 0 };

let domains: Array<{ name: string; description: string | null; concepts: number }>;
let version: number;

const record = () => ({
  ontologyId: 'o1', exists: domains.length > 0, name: 'Safety', description: null, specVersion: '0.3.0.dev0', version,
  counts: { concepts: 0, entityTypes: 0, valueTypes: 0, relationships: 0, mappings: 0, domains: domains.length }, updatedAt: null,
});
const written = () => ({ layerVersion: ++version, changed: 0, domains: [...domains] });

function show(props: { canWrite?: boolean } = {}) {
  render(<OntologyGraphPanel ontologyId="o1" canWrite={props.canWrite ?? true} semanticModelId={null} />, { wrapperOptions: { route: '/ontologies/o1' } });
}

beforeEach(() => {
  resetCytoscapeMock();
  vi.clearAllMocks();
  domains = [];
  version = 0;
  mocked.getBusinessModel.mockImplementation(async () => record());
  mocked.getBusinessDomains.mockImplementation(async () => ({ layerVersion: version, domains: [...domains], unassigned: 0 }));
  mocked.getBusinessSummary.mockImplementation(async () => ({
    concepts: 0, valueTypes: 0, attributes: 0, links: 0,
    domains: domains.map((d) => ({ name: d.name, concepts: 0, attention: att })),
    domainLinks: [], status: { mapped: 0, partial: 0, conflicting: 0, none: 0 }, notConnected: 0, calculated: 0,
  }));
  mocked.listConcepts.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5 } as never);
  mocked.addBusinessDomain.mockImplementation(async (_id, d) => {
    domains.push({ name: d.name, description: d.description, concepts: 0 });
    return written();
  });
});

describe('an ontology with neither concept nor domain', () => {
  it('adds two domains in a row, then shows them as domains without concepts', async () => {
    const user = userEvent.setup();
    show();
    expect(await screen.findByText(/Start with the areas of your business/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add domain' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add domain' });
    const name = within(dialog).getByRole('textbox', { name: /^Name/ });
    await user.type(name, 'Sites');
    await user.type(within(dialog).getByRole('textbox', { name: 'What belongs here?' }), 'Where we work');
    await user.click(within(dialog).getByRole('button', { name: 'Add and add another' }));
    await waitFor(() => expect(name).toHaveValue(''));
    expect(name).toHaveFocus();
    await user.type(name, 'sites');
    expect(within(dialog).getByText('There is already a domain called Sites.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Add domain' }));
    expect(mocked.addBusinessDomain).toHaveBeenCalledTimes(1);
    await user.clear(name);
    await user.type(name, 'Training');
    await user.click(within(dialog).getByRole('button', { name: 'Add domain' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocked.addBusinessDomain).toHaveBeenNthCalledWith(1, 'o1', { name: 'Sites', description: 'Where we work' }, 0);
    expect(mocked.addBusinessDomain).toHaveBeenNthCalledWith(2, 'o1', { name: 'Training', description: null }, 1);

    const nav = await screen.findByRole('navigation', { name: 'Domains' });
    await user.click(within(nav).getByRole('button', { name: 'New concept in Training, no concepts yet' }));
    const form = await screen.findByRole('dialog', { name: 'New concept' });
    expect(within(form).getByRole('combobox', { name: 'Domain' })).toHaveValue('Training');
  });

  it('keeps what was typed when the layer changed under the dialog', async () => {
    mocked.addBusinessDomain.mockRejectedValue(new ApiError('stale', 409, 'CONFLICT', { reason: 'stale' }));
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Add domain' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add domain' });
    await user.type(within(dialog).getByRole('textbox', { name: /^Name/ }), 'Sites');
    await user.click(within(dialog).getByRole('button', { name: 'Add domain' }));
    expect(await within(dialog).findByText(/Someone else changed this business model.*try again/)).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: /^Name/ })).toHaveValue('Sites');
  });
});

describe('domains without concepts', () => {
  beforeEach(() => {
    domains = [{ name: 'Sites', description: null, concepts: 0 }];
    version = 3;
  });

  it('adds a description from Edit domains', async () => {
    const restore = mockViewportWidth(1400);
    mocked.describeBusinessDomain.mockImplementation(async (_id, name, description) => {
      domains = domains.map((d) => (d.name === name ? { ...d, description } : d));
      return written();
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Edit domains' }));
    const manage = await screen.findByRole('dialog', { name: 'Edit domains' });
    expect(within(manage).getByText('No concepts yet')).toBeInTheDocument();
    await user.click(within(manage).getByRole('button', { name: 'Add a description to Sites' }));
    const dialog = await screen.findByRole('dialog', { name: 'Describe Sites' });
    await user.type(within(dialog).getByRole('textbox', { name: 'What belongs here?' }), 'Where we work');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocked.describeBusinessDomain).toHaveBeenCalledWith('o1', 'Sites', 'Where we work', 3));
    expect(await within(manage).findByText('Where we work')).toBeInTheDocument();
    restore();
  });

  it('shows a reader the domain and nothing to click', async () => {
    show({ canWrite: false });
    const nav = await screen.findByRole('navigation', { name: 'Domains' });
    expect(within(nav).getByText(/no concepts yet/i)).toBeInTheDocument();
    expect(within(nav).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add domain|Edit domains/ })).not.toBeInTheDocument();
  });
});

describe('the Domain list', () => {
  it('shows each description and count, and searches names only', async () => {
    const user = userEvent.setup();
    render(
      <ConceptDomainPicker
        domains={[{ name: 'Sites', description: 'Buildings and yards', concepts: 2 }, { name: 'Training', description: null, concepts: 0 }]}
        value={undefined}
        onChange={vi.fn()}
        label="Domain"
        fieldLabel="Domain"
      />,
    );
    const field = screen.getByRole('combobox', { name: 'Domain' });
    await user.click(field);
    const sites = screen.getByRole('option', { name: /Sites/ });
    expect(within(sites).getByText('Buildings and yards')).toBeInTheDocument();
    expect(within(sites).getByText('2')).toBeInTheDocument();
    await user.type(field, 'yards');
    expect(screen.queryByRole('option', { name: /^Sites/ })).not.toBeInTheDocument();
  });
});

describe('ConceptDomainPicker arrow (#1296)', () => {
  it('shows the arrow that opens the list of domains', async () => {
    const user = userEvent.setup();
    render(<ConceptDomainPicker domains={[{ name: 'People', description: null, concepts: 2 }]} value={null} onChange={vi.fn()} label="Domain" />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByRole('option', { name: /People/ })).toBeInTheDocument();
  });
});
