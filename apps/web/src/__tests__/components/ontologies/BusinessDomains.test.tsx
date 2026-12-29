/** Domains of their own in the web app (#1292): add, describe, empty domains, the picker's descriptions. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('../../../services/businessOntology', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/businessOntology')>()),
  addBusinessDomain: vi.fn(),
  composeConcept: vi.fn(),
  describeBusinessDomain: vi.fn(),
  getBusinessDomains: vi.fn(),
  getBusinessModel: vi.fn(),
  getBusinessSummary: vi.fn(),
  // Read for the drawer and Explore after a save: left pending, those views are not what is tested here.
  getConcept: vi.fn(() => new Promise(() => {})),
  getConceptMapping: vi.fn(() => new Promise(() => {})),
  getMostConnectedConcept: vi.fn(),
  getNeighbourhood: vi.fn(),
  listConcepts: vi.fn(),
}));

import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { lastCy, resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { OntologyGraphPanel } from '../../../components/ontologies/business/OntologyGraphPanel';
import { DomainsView } from '../../../components/ontologies/business/DomainsView';
import { attentionText } from '../../../components/ontologies/business/domainsModel';
import { ConceptDomainPicker } from '../../../components/ontologies/business/domains/ConceptDomainPicker';
import { salesNeighbourhood } from '../../fixtures/businessNeighbourhood';
import * as service from '../../../services/businessOntology';
import { ApiError } from '../../../services/api';

const mocked = vi.mocked(service);
const att = { none: 0, partial: 0, conflicting: 0 };

let domains: Array<{ name: string; description: string | null; concepts: number }>;
let version: number;

const conceptTotal = () => domains.reduce((n, d) => n + d.concepts, 0);
const record = () => ({
  ontologyId: 'o1', exists: domains.length > 0, name: 'Safety', description: null, specVersion: '0.3.0.dev0', version,
  counts: { concepts: conceptTotal(), entityTypes: conceptTotal(), valueTypes: 0, relationships: 0, mappings: 0, domains: domains.length }, updatedAt: null,
});
const written = () => ({ layerVersion: ++version, changed: 0, domains: [...domains] });

function show(props: { canWrite?: boolean; route?: string } = {}) {
  render(<OntologyGraphPanel ontologyId="o1" canWrite={props.canWrite ?? true} semanticModelId={null} />, { wrapperOptions: { route: props.route ?? '/ontologies/o1' } });
}

beforeEach(() => {
  resetCytoscapeMock();
  vi.clearAllMocks();
  domains = [];
  version = 0;
  mocked.getMostConnectedConcept.mockResolvedValue('Order');
  mocked.getNeighbourhood.mockResolvedValue(salesNeighbourhood);
  mocked.getBusinessModel.mockImplementation(async () => record());
  mocked.getBusinessDomains.mockImplementation(async () => ({ layerVersion: version, domains: [...domains], unassigned: 0 }));
  mocked.getBusinessSummary.mockImplementation(async () => ({
    concepts: conceptTotal(), valueTypes: 0, attributes: 0, links: 0,
    domains: domains.map((d) => ({ name: d.name, concepts: d.concepts, attention: att })),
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

  it('changes a description from Edit domains, then removes it', async () => {
    const restore = mockViewportWidth(1400);
    domains = [{ name: 'Sites', description: 'Where we work', concepts: 0 }];
    mocked.describeBusinessDomain.mockImplementation(async (_id, name, description) => {
      domains = domains.map((d) => (d.name === name ? { ...d, description } : d));
      return written();
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Edit domains' }));
    const manage = await screen.findByRole('dialog', { name: 'Edit domains' });
    const describeSites = async () => {
      await user.click(within(manage).getByRole('button', { name: 'Actions for Sites' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Describe…' }));
      return screen.findByRole('dialog', { name: 'Describe Sites' });
    };

    let dialog = await describeSites();
    const field = within(dialog).getByRole('textbox', { name: 'What belongs here?' });
    expect(field).toHaveValue('Where we work');
    await user.clear(field);
    await user.type(field, 'Yards and offices');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocked.describeBusinessDomain).toHaveBeenLastCalledWith('o1', 'Sites', 'Yards and offices', 3));
    expect(await within(manage).findByText('Yards and offices')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Describe Sites' })).not.toBeInTheDocument());

    dialog = await describeSites();
    await user.clear(within(dialog).getByRole('textbox', { name: 'What belongs here?' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocked.describeBusinessDomain).toHaveBeenLastCalledWith('o1', 'Sites', null, 4));
    expect(await within(manage).findByRole('button', { name: 'Add a description to Sites' })).toBeInTheDocument();
    expect(within(manage).queryByText('Yards and offices')).not.toBeInTheDocument();
    restore();
  });

  it('draws only the domain without concepts dashed and unfilled', async () => {
    domains = [
      { name: 'Sites', description: null, concepts: 0 },
      { name: 'People', description: null, concepts: 2 },
    ];
    // With concepts the tab does not open on Domains by itself.
    show({ route: '/ontologies/o1?entry=domains' });
    await screen.findByRole('navigation', { name: 'Domains' });
    await waitFor(() => expect(lastCy().node('d:Sites')).toBeDefined());
    expect(lastCy().node('d:Sites')?.classes?.split(' ')).toContain('empty');
    expect(lastCy().node('d:Sites')?.data.label).toBe('Sites\nNo concepts yet');
    expect(lastCy().node('d:People')?.classes?.split(' ')).not.toContain('empty');
    const sheet = lastCy().calls.style.at(-1) as Array<{ selector: string; style: Record<string, unknown> }>;
    const rule = (selector: string) => sheet.find((r) => r.selector === selector)?.style;
    expect(rule('node.domain.empty')).toMatchObject({ 'border-style': 'dashed', 'background-opacity': 0 });
    expect(rule('node.domain')?.['border-style']).toBeUndefined();
    expect(Number(rule('node.domain')?.['background-opacity'])).toBeGreaterThan(0);
  });

  it('fills the bubble and says "1 concept" once a concept is saved from it', async () => {
    const restore = mockViewportWidth(1400);
    mocked.composeConcept.mockImplementation(async (_id, input) => {
      domains = domains.map((d) => (d.name === input.domain ? { ...d, concepts: d.concepts + 1 } : d));
      return { name: 'Depot', displayName: input.displayName, domain: input.domain ?? null, description: null, synonyms: [], attributes: [], relationships: [], notShown: [], layerVersion: ++version, createdConcepts: [] } as never;
    });
    const user = userEvent.setup();
    show();
    const nav = await screen.findByRole('navigation', { name: 'Domains' });
    await user.click(within(nav).getByRole('button', { name: 'New concept in Sites, no concepts yet' }));
    const form = await screen.findByRole('dialog', { name: 'New concept' });
    await user.type(within(form).getByRole('textbox', { name: 'Name' }), 'Depot');
    await user.click(within(form).getByRole('button', { name: 'Save concept' }));
    await waitFor(() => expect(mocked.composeConcept).toHaveBeenCalledWith('o1', expect.objectContaining({ displayName: 'Depot', domain: 'Sites' }), 3));
    // With a concept the tab leaves Domains for the concept just saved: back through the switch.
    await user.click(await screen.findByRole('button', { name: 'Domains' }));
    expect(await screen.findByRole('button', { name: 'Explore Sites, 1 concept' })).toBeInTheDocument();
    await waitFor(() => expect(lastCy().node('d:Sites')?.data.label).toBe('Sites\n1 concept'));
    expect(lastCy().node('d:Sites')?.classes?.split(' ')).not.toContain('empty');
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

describe('the descriptions of the domains (#1319)', () => {
  const REGION = { name: 'What belongs in each domain' };
  const LONG = `Courses, attendance and certificates. ${'More about it. '.repeat(20)}`.trim();

  beforeEach(() => {
    domains = [
      { name: 'People', description: 'Who works with us', concepts: 2 },
      { name: 'Sites', description: null, concepts: 1 },
      { name: 'Training', description: LONG, concepts: 0 },
    ];
    version = 3;
  });

  it('shows them to a reader beside the drawing, as text that the keyboard can scroll', async () => {
    const restore = mockViewportWidth(1400);
    show({ canWrite: false, route: '/ontologies/o1?entry=domains' });
    const region = await screen.findByRole('region', REGION);
    expect(within(region).getAllByRole('term').map((e) => e.textContent)).toEqual(['People', 'Training']);
    expect(within(region).getAllByRole('definition').map((e) => e.textContent)).toEqual(['Who works with us', LONG]);
    expect(region).toHaveAttribute('tabindex', '0');
    expect(within(region).queryByRole('button')).not.toBeInTheDocument();
    expect(within(region).queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByTestId('graph-canvas')).toBeVisible();
    expect(mocked.getBusinessDomains).toHaveBeenCalledTimes(1);
    restore();
  });

  it('shows no region when no domain has a description', async () => {
    const restore = mockViewportWidth(1400);
    domains = [{ name: 'Sites', description: null, concepts: 1 }];
    show({ canWrite: false, route: '/ontologies/o1?entry=domains' });
    await screen.findByRole('navigation', { name: 'Domains' });
    await waitFor(() => expect(mocked.getBusinessDomains).toHaveBeenCalled());
    expect(screen.queryByRole('region', REGION)).not.toBeInTheDocument();
    restore();
  });

  it('shows them to a reader in the rows on a phone, beside what needs attention', async () => {
    const restore = mockViewportWidth(390);
    const summary = await service.getBusinessSummary('o1');
    summary.domains[0].attention = { none: 2, partial: 0, conflicting: 0 };
    // Without a semantic model the tab leaves out what needs attention, so the view is rendered by itself.
    render(<DomainsView summary={summary} onOpenDomain={vi.fn()} toolbarProps={{} as never} ontologyId="o1" />);
    const nav = await screen.findByRole('navigation', { name: 'Domains' });
    expect(await within(nav).findByText('Who works with us')).toBeInTheDocument();
    const people = within(nav).getByRole('button', { name: 'Explore People, 2 concepts' });
    expect(people).toHaveAccessibleDescription('Who works with us');
    expect(within(people).getByText(attentionText(summary.domains[0].attention))).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: 'Explore Sites, 1 concept' })).not.toHaveAttribute('aria-describedby');
    // A domain without concepts opens nothing for a reader: its description is plain text in the row.
    expect(within(nav).getByText(LONG).closest('button, [role="button"]')).toBeNull();
    expect(within(nav).getAllByRole('button')).toHaveLength(2);
    expect(screen.queryByRole('region', REGION)).not.toBeInTheDocument();
    restore();
  });

  it.each([1400, 390])('changes nothing for a writer at %i px', async (width) => {
    const restore = mockViewportWidth(width);
    show({ route: '/ontologies/o1?entry=domains' });
    await screen.findByRole('navigation', { name: 'Domains' });
    await waitFor(() => expect(mocked.getBusinessDomains).toHaveBeenCalled());
    await mocked.getBusinessDomains.mock.results[0].value;
    expect(mocked.getBusinessDomains).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('region', REGION)).not.toBeInTheDocument();
    expect(screen.queryByText('Who works with us')).not.toBeInTheDocument();
    restore();
  });

  it.each([1400, 390])('shows a reader the domains without them, and no error, when they cannot be read at %i px', async (width) => {
    const restore = mockViewportWidth(width);
    mocked.getBusinessDomains.mockRejectedValue(new ApiError('boom', 500, 'INTERNAL'));
    show({ canWrite: false, route: '/ontologies/o1?entry=domains' });
    const nav = await screen.findByRole('navigation', { name: 'Domains' });
    await waitFor(() => expect(mocked.getBusinessDomains).toHaveBeenCalled());
    expect(within(nav).getByRole('button', { name: 'Explore People, 2 concepts' })).toBeInTheDocument();
    expect(screen.queryByRole('region', REGION)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    restore();
  });

  it('does not read them again when the tab only renders again', async () => {
    const restore = mockViewportWidth(1400);
    const panel = (name: string) => <OntologyGraphPanel ontologyId="o1" canWrite={false} semanticModelId={null} semanticModelName={name} />;
    const { rerender } = render(panel('a'), { wrapperOptions: { route: '/ontologies/o1?entry=domains' } });
    await screen.findByText('Who works with us');
    rerender(panel('b'));
    rerender(panel('c'));
    expect(mocked.getBusinessDomains).toHaveBeenCalledTimes(1);
    restore();
  });

  it('reads them again when the summary changes', async () => {
    const restore = mockViewportWidth(1400);
    const toolbarProps = {} as never;
    const summary = await service.getBusinessSummary('o1');
    const { rerender } = render(<DomainsView summary={summary} onOpenDomain={vi.fn()} toolbarProps={toolbarProps} ontologyId="o1" />);
    expect(await screen.findByText('Who works with us')).toBeInTheDocument();
    domains = domains.map((d) => (d.name === 'People' ? { ...d, description: 'Staff and contractors' } : d));
    rerender(<DomainsView summary={{ ...summary }} onOpenDomain={vi.fn()} toolbarProps={toolbarProps} ontologyId="o1" />);
    expect(await screen.findByText('Staff and contractors')).toBeInTheDocument();
    expect(mocked.getBusinessDomains).toHaveBeenCalledTimes(2);
    restore();
  });
});

describe('with the keyboard only', () => {
  /**
   * Tabs until the focused element is the one asked for. It takes the element, not a query:
   * a role query of the whole page is the slowest step here, so each button is looked up once.
   */
  async function tabTo(user: ReturnType<typeof userEvent.setup>, target: HTMLElement) {
    for (let i = 0; i < 60; i += 1) {
      if (document.activeElement === target) return;
      await user.tab();
    }
    throw new Error(`Tab never reached ${target.outerHTML.slice(0, 120)}`);
  }

  it('adds a domain, describes it, and opens New concept from it', async () => {
    const restore = mockViewportWidth(1400);
    mocked.describeBusinessDomain.mockImplementation(async (_id, name, description) => {
      domains = domains.map((d) => (d.name === name ? { ...d, description } : d));
      return written();
    });
    // No timer between key presses: on a loaded machine each one waits for its turn.
    const user = userEvent.setup({ delay: null });
    show();

    await tabTo(user, await screen.findByRole('button', { name: 'Add domain' }));
    await user.keyboard('{Enter}');
    const add = await screen.findByRole('dialog', { name: 'Add domain' });
    const name = within(add).getByRole('textbox', { name: /^Name/ });
    await waitFor(() => expect(name).toHaveFocus());
    await user.keyboard('Sites{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocked.addBusinessDomain).toHaveBeenCalledWith('o1', { name: 'Sites', description: null }, 0);

    await tabTo(user, await screen.findByRole('button', { name: 'Edit domains' }));
    await user.keyboard('{Enter}');
    const manage = await screen.findByRole('dialog', { name: 'Edit domains' });
    await tabTo(user, within(manage).getByRole('button', { name: 'Add a description to Sites' }));
    await user.keyboard('{Enter}');
    const describing = await screen.findByRole('dialog', { name: 'Describe Sites' });
    const field = within(describing).getByRole('textbox', { name: 'What belongs here?' });
    await waitFor(() => expect(field).toHaveFocus());
    await user.keyboard('Where we work');
    await tabTo(user, within(describing).getByRole('button', { name: 'Save' }));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(mocked.describeBusinessDomain).toHaveBeenCalledWith('o1', 'Sites', 'Where we work', 1));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Describe Sites' })).not.toBeInTheDocument());
    await tabTo(user, within(manage).getByText('Close').closest('button')!);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await tabTo(user, screen.getByRole('button', { name: 'New concept in Sites, no concepts yet' }));
    await user.keyboard('{Enter}');
    const form = await screen.findByRole('dialog', { name: 'New concept' });
    expect(within(form).getByRole('combobox', { name: 'Domain' })).toHaveValue('Sites');
    restore();
  }, 30_000);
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
